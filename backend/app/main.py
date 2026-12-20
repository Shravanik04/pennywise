import logging
import tempfile
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.config import get_settings
from app.db import engine
from app.routes import auth, business, live, personal

logging.basicConfig(level=logging.INFO)

settings = get_settings()
app = FastAPI(title="Pennywise API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Last-Event-ID"],
)

app.include_router(auth.router)
app.include_router(personal.router)
app.include_router(business.router)
app.include_router(live.router)


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
def ready():
    checks = {"database": False, "receipt_storage": False}
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1")).scalar_one()
        checks["database"] = True
    except SQLAlchemyError:
        logging.getLogger(__name__).warning("Readiness database check failed.")

    try:
        storage_path = Path(get_settings().private_storage_dir).resolve(strict=True)
        if not storage_path.is_dir():
            raise NotADirectoryError("Receipt storage path is not a directory.")
        with tempfile.NamedTemporaryFile(mode="w+b", prefix=".pennywise-ready-", dir=storage_path) as probe:
            probe.write(b"ready")
            probe.flush()
            probe.seek(0)
            if probe.read() != b"ready":
                raise OSError("Receipt storage probe could not be read.")
        checks["receipt_storage"] = True
    except OSError:
        logging.getLogger(__name__).warning("Readiness receipt-storage check failed.")

    if not all(checks.values()):
        return JSONResponse(status_code=503, content={"status": "not_ready", "checks": checks})
    return {"status": "ready", "checks": checks}


@app.exception_handler(Exception)
async def unhandled_exception_handler(_: Request, error: Exception):
    logging.getLogger(__name__).exception("Unhandled API error", exc_info=error)
    return JSONResponse(status_code=500, content={"detail": "The server could not complete this request."})
