from io import BytesIO
from pathlib import Path, PurePosixPath
import re
import os
import shutil
import zipfile
from xml.etree.ElementTree import ParseError

from defusedxml.ElementTree import fromstring
from pypdf import PdfReader
from pypdf.errors import PyPdfError
import rarfile

MAX_FILE = 20 * 1024 * 1024
MAX_ARCHIVE = 50 * 1024 * 1024
MAX_EXPANDED = 100 * 1024 * 1024
MAX_FILES = 100
MAX_TEXT = 100_000
DOCUMENTS = {".docx", ".pdf", ".txt", ".md"}
EXTENSIONS = DOCUMENTS | {".zip", ".rar"}
if os.name == "nt":
    seven_zip = Path(os.getenv("ProgramFiles", "C:/Program Files")) / "7-Zip" / "7z.exe"
    if seven_zip.is_file():
        rarfile.SEVENZIP_TOOL = str(seven_zip)
    if tar := shutil.which("tar.exe"):
        rarfile.BSDTAR_TOOL = tar

WORD_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


class ImportError(ValueError):
    pass


def extension(name):
    return PurePosixPath(name.replace(chr(92), "/")).suffix.lower()


def checked_read(stream, limit=MAX_FILE):
    data = stream.read(limit + 1)
    if len(data) > limit:
        raise ImportError("Превышен допустимый размер файла.")
    return data


def word_text(data):
    with zipfile.ZipFile(BytesIO(data)) as archive:
        info = archive.getinfo("word/document.xml")
        if info.file_size > MAX_FILE:
            raise ImportError("Превышен размер XML документа Word.")
        with archive.open(info) as stream:
            root = fromstring(checked_read(stream))
    paragraphs = (
        "".join(node.text or "" for node in paragraph.iter(WORD_NS + "t"))
        for paragraph in root.iter(WORD_NS + "p")
    )
    return "\n".join(paragraphs)


def pdf_text(data):
    reader = PdfReader(BytesIO(data))
    if reader.is_encrypted:
        raise ImportError("PDF защищён паролем.")
    if len(reader.pages) > 250:
        raise ImportError("PDF превышает лимит в 250 страниц.")
    return "\n".join(page.extract_text() or "" for page in reader.pages)


def extract_text(name, data, allow_empty=False):
    if len(data) > MAX_FILE:
        raise ImportError("Размер документа превышает 20 МБ.")
    suffix = extension(name)
    if suffix == ".docx":
        try:
            content = word_text(data)
        except ParseError as error:
            raise ImportError("Не удалось прочитать XML документа Word.") from error
    elif suffix == ".pdf":
        try:
            content = pdf_text(data)
        except PyPdfError as error:
            raise ImportError("Не удалось прочитать PDF. Проверьте целостность файла.") from error
    elif suffix in {".txt", ".md"}:
        if data.startswith((b"\xff\xfe", b"\xfe\xff")):
            content = data.decode("utf-16")
        else:
            try:
                content = data.decode("utf-8-sig")
            except UnicodeDecodeError:
                content = data.decode("cp1251")
        if "\x00" in content:
            raise ImportError("Файл содержит двоичные данные.")
    else:
        raise ImportError("Поддерживаются DOCX, PDF, TXT и MD.")
    content = re.sub(r"[ \t]+", " ", content.replace("\r\n", "\n")).strip()
    if not content and not allow_empty:
        raise ImportError("Текст не найден. Для сканов PDF нужен предварительный OCR.")
    if len(content) > MAX_TEXT:
        raise ImportError("Текст превышает 100 000 символов. Разделите его на несколько документов.")
    return content


def archive_entries(name, data):
    if len(data) > MAX_ARCHIVE:
        raise ImportError("Размер архива превышает 50 МБ.")
    is_rar = extension(name) == ".rar"
    handler = rarfile.RarFile if is_rar else zipfile.ZipFile
    with handler(BytesIO(data)) as archive:
        all_entries = archive.infolist()
        if len(all_entries) > 1000:
            raise ImportError("В архиве слишком много записей.")
        entries = [
            entry for entry in all_entries
            if (entry.is_file() if is_rar else not entry.is_dir())
            and extension(entry.filename) in DOCUMENTS
            and "__MACOSX" not in entry.filename.split("/")
        ]
        if not entries:
            raise ImportError("В архиве нет документов поддерживаемых форматов.")
        if len(entries) > MAX_FILES or sum(e.file_size for e in entries) > MAX_EXPANDED:
            raise ImportError("Лимит архива — 100 документов и 100 МБ распакованных данных.")
        for entry in entries:
            try:
                if entry.file_size > MAX_FILE:
                    raise ImportError("Размер документа превышает 20 МБ.")
                if is_rar and entry.file_redir:
                    raise ImportError("Ссылки внутри RAR пропускаются.")
                if not is_rar and (entry.external_attr >> 16) & 0o170000 == 0o120000:
                    raise ImportError("Ссылки внутри ZIP пропускаются.")
                with archive.open(entry) as stream:
                    yield entry.filename, checked_read(stream), None
            except ImportError as error:
                yield entry.filename, None, str(error)
            except (RuntimeError, ValueError, OSError, zipfile.BadZipFile, rarfile.Error):
                yield entry.filename, None, "Не удалось прочитать запись архива. Проверьте пароль, целостность архива и поддержку RAR."
