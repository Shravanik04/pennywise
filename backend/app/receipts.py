import re
import uuid
from pathlib import Path

from fastapi import HTTPException, UploadFile

from app.config import get_settings

ALLOWED_RECEIPT_TYPES = {"image/jpeg", "image/png", "image/webp", "image/bmp", "application/pdf"}
MAX_RECEIPT_BYTES = 15 * 1024 * 1024


async def store_receipt(file: UploadFile, owner_id: str, parent_type: str, parent_id: str) -> tuple[str, int, str]:
    content_type = file.content_type or ""
    if content_type not in ALLOWED_RECEIPT_TYPES:
        raise HTTPException(status_code=415, detail="Choose a JPG, PNG, WEBP, BMP, or PDF receipt.")
    content = await file.read(MAX_RECEIPT_BYTES + 1)
    if not content:
        raise HTTPException(status_code=400, detail="The receipt file is empty.")
    if len(content) > MAX_RECEIPT_BYTES:
        raise HTTPException(status_code=413, detail="Receipt files must be 15 MB or smaller.")
    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(file.filename or "receipt").name)[-120:] or "receipt"
    relative = Path(owner_id) / parent_type / parent_id / f"{uuid.uuid4()}-{safe_name}"
    root = Path(get_settings().private_storage_dir).resolve()
    destination = (root / relative).resolve()
    if root not in destination.parents:
        raise HTTPException(status_code=400, detail="Invalid receipt file path.")
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(content)
    return relative.as_posix(), len(content), content_type


def receipt_file_path(storage_path: str) -> Path:
    root = Path(get_settings().private_storage_dir).resolve()
    target = (root / storage_path).resolve()
    if root not in target.parents:
        raise HTTPException(status_code=404, detail="Receipt file was not found.")
    return target


def delete_receipt_file(storage_path: str) -> None:
    target = receipt_file_path(storage_path)
    if target.exists():
        target.unlink()
