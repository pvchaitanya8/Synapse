"""Bounded raw upload envelope shared by cloud files and images."""
import hashlib
import re
from dataclasses import dataclass
from urllib.parse import unquote

from fastapi import HTTPException, Request

MAX_UPLOAD_BYTES = 25 * 1024 * 1024


@dataclass(frozen=True)
class UploadedFile:
    filename: str
    mime: str
    sha256: str
    data: bytes


async def receive_file(request: Request, file_name: str, file_sha256: str) -> UploadedFile:
    try:
        filename = unquote(file_name, errors="strict").replace("\\", "/").rsplit("/", 1)[-1].strip()
    except UnicodeDecodeError as exc:
        raise HTTPException(422, "The file name encoding is invalid.") from exc
    if not filename or filename in {".", ".."} or len(filename) > 255 or any(ord(c) < 32 or ord(c) == 127 for c in filename):
        raise HTTPException(422, "Choose a file with a valid name (up to 255 characters).")
    mime = request.headers.get("content-type", "application/octet-stream").lower()
    if not re.fullmatch(r"[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+", mime) or mime == "application/x-synapse-link":
        raise HTTPException(422, "The file content type is invalid.")
    if not re.fullmatch(r"[0-9a-f]{64}", file_sha256):
        raise HTTPException(422, "A valid file checksum is required.")
    length = request.headers.get("content-length")
    if length and (not length.isdecimal() or int(length) > MAX_UPLOAD_BYTES):
        raise HTTPException(413, "Files must be 25 MB or smaller.")
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "Files must be 25 MB or smaller.")
        data.extend(chunk)
    if not data:
        raise HTTPException(422, "Empty files cannot be attached.")
    if hashlib.sha256(data).hexdigest() != file_sha256:
        raise HTTPException(422, "The file checksum did not match. Select the file again.")
    return UploadedFile(filename, mime, file_sha256, bytes(data))
