from collections import deque
from dataclasses import dataclass
import os
from pathlib import Path
import re
from time import monotonic
from typing import Callable
from urllib.parse import quote, urljoin, urlsplit

import httpx
from pydantic import BaseModel, Field, SecretStr

from .extract import EXTENSIONS, MAX_ARCHIVE, MAX_FILE, MAX_FILES, checked_read, extension


class SourceError(ValueError):
    pass


class SourceRequest(BaseModel):
    provider: str = Field(pattern=r"^(folder|google|yandex|bitrix)$")
    location: str = Field(max_length=1024)
    token: SecretStr = Field(default=SecretStr(""), max_length=2048)


@dataclass
class Entry:
    name: str
    read: Callable[[], bytes]


def limit_for(name):
    return MAX_ARCHIVE if extension(name) in {".zip", ".rar"} else MAX_FILE


def trusted_url(url, domains):
    try:
        parts = urlsplit(url)
        host = parts.hostname or ""
        if parts.scheme != "https" or parts.username or parts.password or parts.port not in {None, 443}:
            raise SourceError("Источник вернул недопустимую ссылку.")
        if not any(host == domain or (domain.startswith(".") and host.endswith(domain)) for domain in domains):
            raise SourceError("Источник вернул ссылку с неподдерживаемым доменом.")
        return host
    except ValueError as error:
        raise SourceError("Источник вернул недопустимую ссылку.") from error


def download(client, url, domains, limit, headers=None):
    original = trusted_url(url, domains)
    for _ in range(5):
        host = trusted_url(url, domains)
        with client.stream("GET", url, headers=headers if host == original else None) as response:
            if response.is_redirect:
                url = urljoin(url, response.headers["location"])
                continue
            response.raise_for_status()
            output = bytearray()
            for chunk in response.iter_bytes(chunk_size=65_536):
                output.extend(chunk)
                if len(output) > limit:
                    raise SourceError("Превышен допустимый размер файла.")
            return bytes(output)
    raise SourceError("Слишком много перенаправлений при скачивании.")


def local_entries(location):
    configured = Path(os.getenv("IMPORT_ROOT", Path(__file__).resolve().parents[1] / "imports")).resolve()
    selected = (configured / location).resolve()
    if not selected.is_relative_to(configured) or not selected.is_dir():
        raise SourceError("Укажите существующую подпапку каталога импорта.")
    for directory, subfolders, filenames in os.walk(selected, followlinks=False):
        root = Path(directory)
        subfolders[:] = sorted(f for f in subfolders if (root / f).resolve().parent == root)
        for filename in sorted(filenames):
            path = root / filename
            resolved = path.resolve()
            if extension(filename) not in EXTENSIONS or resolved != path or not path.is_file():
                yield None, None
                continue

            def read_file(path=path):
                if path.resolve() != path or not path.is_file():
                    raise SourceError("Файл переместился или больше недоступен.")
                with path.open("rb") as stream:
                    return checked_read(stream, limit_for(path.name))

            yield None, Entry(path.relative_to(selected).as_posix(), read_file)


def google_folder_id(location):
    if re.fullmatch(r"[a-zA-Z0-9_-]+", location):
        return location
    message = "Укажите ссылку на папку Google Drive или её ID."
    try:
        trusted_url(location, {"drive.google.com"})
        match = re.fullmatch(r"/drive/(?:u/[0-9]+/)?folders/([a-zA-Z0-9_-]+)/?", urlsplit(location).path)
    except ValueError as error:
        raise SourceError(message) from error
    if not match:
        raise SourceError(message)
    return match[1]


def google_page(client, request, folder, prefix):
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", folder):
        raise SourceError("Укажите ID папки Google Drive.")
    api = "https://www.googleapis.com/drive/v3/files"
    headers = {"Authorization": "Bearer " + request.token.get_secret_value()}
    params = {
        "q": f"'{folder}' in parents and trashed = false",
        "fields": "nextPageToken,files(id,name,mimeType)",
        "pageSize": 100,
        "supportsAllDrives": "true",
        "includeItemsFromAllDrives": "true",
    }
    while True:
        response = client.get(api, params=params, headers=headers)
        response.raise_for_status()
        payload = response.json()
        for item in payload.get("files", []):
            name = prefix + item["name"]
            mime = item["mimeType"]
            file_id = quote(item["id"], safe="")
            if mime == "application/vnd.google-apps.folder":
                yield (item["id"], name + "/"), None
                continue
            url = f"{api}/{file_id}?alt=media&supportsAllDrives=true"
            if mime == "application/vnd.google-apps.document":
                name += ".txt"
                url = f"{api}/{file_id}/export?mimeType=text%2Fplain"
            if extension(name) not in EXTENSIONS:
                yield None, None
                continue

            def read_google(url=url, name=name):
                return download(client, url, ("www.googleapis.com", ".googleusercontent.com"), limit_for(name), headers)

            yield None, Entry(name, read_google)
        token = payload.get("nextPageToken")
        if not token:
            break
        params["pageToken"] = token
        yield None, None


def yandex_page(client, request, folder, prefix):
    api = "https://cloud-api.yandex.net/v1/disk/resources"
    headers = {"Authorization": "OAuth " + request.token.get_secret_value()}
    offset = 0
    while True:
        response = client.get(api, headers=headers, params={"path": folder, "limit": 100, "offset": offset})
        response.raise_for_status()
        node = response.json().get("_embedded")
        if node is None:
            raise SourceError("Указанный путь Яндекс Диска должен быть папкой.")
        items = node.get("items", [])
        for item in items:
            name = prefix + item["name"]
            if item["type"] == "dir":
                yield (item["path"], name + "/"), None
                continue
            if extension(name) not in EXTENSIONS:
                yield None, None
                continue

            def read_yandex(path=item["path"], name=name):
                link = client.get(api + "/download", headers=headers, params={"path": path})
                link.raise_for_status()
                return download(client, link.json()["href"], (
                    "downloader.disk.yandex.ru", "downloader.disk.yandex.com", "downloader.disk.yandex.net",
                    ".storage.yandex.net", ".disk.yandex.net", ".disk.yandex.ru",
                ), limit_for(name))

            yield None, Entry(name, read_yandex)
        offset += len(items)
        if not items or offset >= node.get("total", offset):
            break
        yield None, None


def bitrix_webhook(credentials):
    allowed = (".bitrix24.ru", ".bitrix24.com", ".bitrix24.eu", ".bitrix24.kz", ".bitrix24.by")
    custom = os.getenv("BITRIX_HOST", "").strip().lower()
    host = trusted_url(credentials, (*allowed, custom) if custom else allowed)
    parts = urlsplit(credentials)
    if not re.fullmatch(r"/rest/\d+/[a-zA-Z0-9_-]+/?", parts.path) or parts.query or parts.fragment:
        raise SourceError("Укажите URL входящего вебхука Битрикс24 без имени метода.")
    return host, credentials.rstrip("/")


def bitrix_page(client, request, folder, prefix):
    host, webhook = bitrix_webhook(request.token.get_secret_value())
    if not folder.isdecimal():
        raise SourceError("Укажите числовой ID папки Битрикс24.")

    def call(method, **params):
        response = client.post(f"{webhook}/{method}.json", json=params)
        response.raise_for_status()
        result = response.json()
        if "error" in result:
            raise SourceError("Битрикс24 отклонил запрос. Проверьте вебхук, права и ID папки.")
        return result

    start = 0
    while True:
        page = call("disk.folder.getchildren", id=folder, start=start)
        for item in page["result"]:
            name = prefix + item["NAME"]
            if item["TYPE"] == "folder":
                yield (str(item["ID"]), name + "/"), None
                continue
            if extension(name) not in EXTENSIONS:
                yield None, None
                continue

            def read_bitrix(file_id=item["ID"], name=name):
                url = call("disk.file.get", id=file_id)["result"]["DOWNLOAD_URL"]
                return download(client, url, (host,), limit_for(name))

            yield None, Entry(name, read_bitrix)
        if "next" not in page:
            break
        start = page["next"]
        yield None, None


def entries(request):
    if request.provider == "folder":
        yield from local_entries(request.location)
        return
    if not request.token.get_secret_value() or not request.location.strip():
        raise SourceError("Укажите папку и учётные данные источника.")
    provider = {"google": google_page, "yandex": yandex_page, "bitrix": bitrix_page}[request.provider]
    location = request.location.strip()
    if request.provider == "google":
        location = google_folder_id(location)
    queue = deque([(location, "")])
    seen = set()
    with httpx.Client(timeout=12, follow_redirects=False, trust_env=False) as client:
        while queue:
            folder, prefix = queue.popleft()
            if folder in seen:
                continue
            seen.add(folder)
            for subfolder, file in provider(client, request, folder, prefix):
                if subfolder:
                    queue.append(subfolder)
                yield subfolder, file


def read_source(request, ingest, results):
    scanned = 0
    fetched = 0
    size = 0
    deadline = monotonic() + 120
    stream = entries(request)
    try:
        for _, file in stream:
            scanned += 1
            if scanned > 2500 or fetched >= MAX_FILES or size >= 100 * 1024 * 1024 or monotonic() >= deadline:
                results["errors"].append({"name": "Источник", "message": "Достигнут лимит одной операции импорта."})
                break
            if file is None:
                continue
            fetched += 1
            try:
                data = file.read()
                size += len(data)
                if size > 100 * 1024 * 1024:
                    results["errors"].append({"name": file.name, "message": "Превышен общий лимит загрузки 100 МБ."})
                    break
                ingest(file.name, data, request.provider, results)
            except ValueError as error:
                results["errors"].append({"name": file.name, "message": str(error)})
            except (httpx.HTTPError, OSError, KeyError, TypeError):
                results["errors"].append({"name": file.name, "message": "Не удалось получить файл из источника."})
    finally:
        stream.close()
