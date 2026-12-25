"""Run the installed copy of Reglatrix with its own local database."""
from contextlib import contextmanager, closing
import ctypes
import logging
import os
from pathlib import Path
import re
from secrets import token_urlsafe
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from uuid import uuid4

sys.dont_write_bytecode = True

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from dotenv import dotenv_values, load_dotenv

APP = Path(__file__).resolve().parent
DATA = Path(os.environ.get("REGLATRIX_DESKTOP_DATA_DIR") or Path(os.environ["LOCALAPPDATA"]) / "Reglatrix").resolve()
ENV_FILE = DATA / ".env"
ACTIVE_DB_FILE = DATA / "database-name.txt"
PASSWORD_FILE = DATA / "database-password.txt"
LOG = DATA / "startup.log"


class StartupError(Exception):
    pass


@contextmanager
def ascii_path(path):
    if str(path).isascii():
        yield path
        return
    # PostgreSQL's Windows bootstrap uses the active ANSI code page for paths.
    # Use an exact, private drive mapping until the database process stops.
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.DefineDosDeviceW.argtypes = (ctypes.c_ulong, ctypes.c_wchar_p, ctypes.c_wchar_p)
    kernel.QueryDosDeviceW.argtypes = (ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_ulong)
    raw, remove, exact, quiet = 1, 2, 4, 8
    target = '\\??\\' + str(path)
    buffer = ctypes.create_unicode_buffer(32768)
    for letter in "ZYXWVUTSRQPONMLKJIHGFED":
        device = letter + ":"
        if kernel.QueryDosDeviceW(device, buffer, len(buffer)) or ctypes.get_last_error() != 2:
            continue
        if not kernel.DefineDosDeviceW(raw | quiet, device, target):
            continue
        try:
            yield Path(device + "\\")
        finally:
            if not kernel.DefineDosDeviceW(raw | remove | exact | quiet, device, target):
                logging.error("Could not remove temporary PostgreSQL mapping to %s", device)
        return
    raise StartupError("Не найдено свободное локальное обозначение для папки базы данных.")


class DatabaseTools:
    def __init__(self, base, data):
        self.bin = base / "bin"
        self.data = data
        self.cluster = data / "postgres"

    def run(self, executable, *args, env=None, timeout=60, check=True):
        with LOG.open("ab") as log:
            command = [str(self.bin / (executable + ".exe")), *(str(arg) for arg in args)]
            process = subprocess.run(command, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                     creationflags=subprocess.CREATE_NO_WINDOW, timeout=timeout)
        if check and process.returncode:
            raise StartupError(f"PostgreSQL не завершил операцию ({executable}). Подробности в startup.log.")
        return process.returncode


def read_database_name():
    name = ACTIVE_DB_FILE.read_text(encoding="ascii").strip() if ACTIVE_DB_FILE.exists() else "postgres"
    if not re.fullmatch(r"postgres|reglatrix_[a-f0-9]{32}", name):
        raise StartupError("Не удалось прочитать имя локальной базы.")
    return name


def database_password():
    if not PASSWORD_FILE.exists():
        if (DATA / "postgres" / "PG_VERSION").exists():
            raise StartupError("Установленная база найдена, но отсутствует её файл пароля.")
        PASSWORD_FILE.write_text(token_urlsafe(32), encoding="ascii")
    return PASSWORD_FILE.read_text(encoding="ascii").strip()


def setup_postgres(tools):
    password = database_password()
    if not (tools.cluster / "PG_VERSION").exists():
        args = ("-D", tools.cluster, "-U", "reglatrix", "--auth=scram-sha-256",
                f"--pwfile={tools.data / PASSWORD_FILE.name}",
                "--encoding=UTF8", "--no-locale")
        tools.run("initdb", *args, timeout=120)
    return password


def bind_local(port=0):
    endpoint = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        endpoint.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        endpoint.bind(("127.0.0.1", port))
        return endpoint
    except OSError:
        endpoint.close()
        raise


def choose_pg_port():
    with closing(bind_local()) as endpoint:
        return endpoint.getsockname()[1]


@contextmanager
def database_session():
    with ascii_path(APP / "postgres") as base, ascii_path(DATA) as data:
        tools = DatabaseTools(base, data)
        password = setup_postgres(tools)
        pid_path = tools.cluster / "postmaster.pid"
        try:
            if tools.run("pg_ctl", "status", "-D", tools.cluster, check=False) == 0:
                port = int(pid_path.read_text(encoding="utf-8", errors="replace").splitlines()[3])
            else:
                port = choose_pg_port()
                tools.run("pg_ctl", "start", "-D", tools.cluster, "-l", data / "postgres.log",
                          "-o", f"-h 127.0.0.1 -p {port}", "-w", "-t", "45")
            connection = {"host":"127.0.0.1", "port":str(port), "user":"reglatrix", "password":password,
                          "dbname":read_database_name(), "connect_timeout":"5"}
            yield connection, tools
        finally:
            if tools.run("pg_ctl", "status", "-D", tools.cluster, check=False) == 0:
                tools.run("pg_ctl", "stop", "-D", tools.cluster, "-m", "fast", "-w", "-t", "20", check=False)


def legacy_connection(folder):
    if not (folder / "start-windows.cmd").is_file() or not (folder / "backend" / "main.py").is_file():
        raise StartupError("Выберите папку прежней копии Reglatrix со сценарием start-windows.cmd.")
    settings = dotenv_values(folder / ".env")
    database_url = settings.get("DATABASE_URL")
    if database_url:
        connection = conninfo_to_dict(database_url)
        if connection.get("host") not in {"localhost", "127.0.0.1", "::1"}:
            raise StartupError("Скопировать можно базу прежней копии на этом компьютере.")
    else:
        password_file = folder / ".runtime" / "postgres-password.txt"
        if not password_file.is_file():
            raise StartupError("В выбранной папке не найден пароль локальной базы.")
        pid_file = folder / ".runtime" / "postgres-data" / "postmaster.pid"
        port = pid_file.read_text(encoding="utf-8", errors="replace").splitlines()[3] if pid_file.exists() else "55467"
        connection = {"host":"127.0.0.1", "port":port, "user":"reglament", "dbname":"postgres",
                      "password":password_file.read_text(encoding="ascii").strip()}
    connection["connect_timeout"] = "5"
    return connection


def cli_environment(connection):
    env = {key:value for key,value in os.environ.items() if not key.upper().startswith("PG")}
    mapping = {"host":"PGHOST", "port":"PGPORT", "user":"PGUSER", "dbname":"PGDATABASE", "password":"PGPASSWORD",
               "sslmode":"PGSSLMODE", "connect_timeout":"PGCONNECT_TIMEOUT"}
    env.update({mapping[key]:value for key,value in connection.items() if key in mapping})
    return env


def document_count(db):
    return db.execute("SELECT count(*) FROM public.documents").fetchone()[0]


def migrate(folder):
    source = legacy_connection(folder.resolve())
    try:
        with psycopg.connect(**source) as current:
            document_count(current)
    except psycopg.Error as error:
        raise StartupError("Откройте прежний Reglatrix, затем повторите перенос. Его локальная база должна работать.") from error
    with database_session() as (target, tools):
        with psycopg.connect(**target, autocommit=True) as db:
            has_documents = db.execute("SELECT to_regclass('public.documents') IS NOT NULL").fetchone()[0]
            if target["dbname"] != "postgres" or (has_documents and document_count(db)):
                raise StartupError("Перенос доступен в пустую настольную копию. В ней уже сохранены данные.")
            database = "reglatrix_" + uuid4().hex
            db.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
            try:
                with TemporaryDirectory(prefix="import-", dir=tools.data) as temporary:
                    dump = Path(temporary) / "transfer.dump"
                    tools.run("pg_dump", "--format=custom", "--schema=public", "--no-owner", "--no-acl", "--file", dump,
                       env=cli_environment(source), timeout=600)
                    destination = {**target, "dbname": database}
                    tools.run("pg_restore", "--clean", "--if-exists", "--exit-on-error", "--single-transaction",
                              "--no-owner", "--no-acl", "--dbname", database, dump,
                       env=cli_environment(destination), timeout=600)
                    with psycopg.connect(**destination) as imported:
                        count = document_count(imported)
                marker = ACTIVE_DB_FILE.with_suffix(".tmp")
                marker.write_text(database, encoding="ascii")
                marker.replace(ACTIVE_DB_FILE)
            except Exception:
                db.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(database)))
                raise
    print(f"Перенесено регламентов: {count}.", flush=True)


def desktop_endpoint():
    path = DATA / "http-port.txt"
    desired = int(path.read_text(encoding="ascii")) if path.exists() else 8766
    try:
        endpoint = bind_local(desired)
    except OSError:
        endpoint = bind_local()
    path.write_text(str(endpoint.getsockname()[1]), encoding="ascii")
    return endpoint


def serve():
    import uvicorn

    load_dotenv(ENV_FILE, override=True)
    imports = DATA / "imports"
    imports.mkdir(exist_ok=True)
    os.environ.setdefault("IMPORT_ROOT", str(imports))
    with database_session() as (connection, _), closing(desktop_endpoint()) as endpoint:
        os.environ["DATABASE_URL"] = make_conninfo(**connection)
        os.environ["PYTHON_DOTENV_DISABLED"] = "1"
        from backend.main import app

        class DesktopServer(uvicorn.Server):
            async def startup(self, sockets=None):
                await super().startup(sockets=sockets)
                if self.started:
                    print(f"READY http://127.0.0.1:{endpoint.getsockname()[1]}/", flush=True)

        server = DesktopServer(uvicorn.Config(app, access_log=False, timeout_graceful_shutdown=5,
                                              log_config=None))
        def wait_for_close():
            sys.stdin.readline()
            server.should_exit = True

        Thread(target=wait_for_close, daemon=True).start()
        server.run(sockets=[endpoint])
        if not server.started:
            raise StartupError("Не удалось запустить локальное приложение. Подробности в startup.log.")


def main():
    DATA.mkdir(parents=True, exist_ok=True)
    if not ENV_FILE.exists():
        ENV_FILE.write_bytes((APP / ".env.example").read_bytes())
    logging.basicConfig(filename=LOG, level=logging.INFO, encoding="utf-8")
    try:
        if len(sys.argv) == 3 and sys.argv[1] == "migrate":
            migrate(Path(sys.argv[2]))
        else:
            serve()
    except (StartupError, OSError, subprocess.SubprocessError, psycopg.Error) as error:
        logging.exception("Desktop operation failed")
        message = str(error) if isinstance(error, StartupError) else "Операция завершилась ошибкой. Подробности в startup.log."
        print(f"ERROR {message}", flush=True)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
