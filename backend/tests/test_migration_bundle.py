import json
import sys
import uuid
from pathlib import Path
from tempfile import TemporaryDirectory

BACKEND_DIR = Path(__file__).resolve().parents[1]

sys.path.insert(0, str(BACKEND_DIR.parent))

from sqlalchemy import create_engine

from app.db import Base
from app import models  # noqa: F401
from scripts.migrate_supabase import import_bundle, safe_bundle_path


def test_import_defaults_to_dry_run_and_is_idempotent(monkeypatch):
    with TemporaryDirectory(prefix="pennywise-bundle-test-") as directory:
        root = Path(directory)
        bundle_root = root / "bundle"
        bundle_root.mkdir()
        database_url = f"sqlite:///{root / 'target.db'}"
        private_storage = root / "private"
        monkeypatch.setenv("DATABASE_URL", database_url)
        monkeypatch.setenv("PRIVATE_STORAGE_DIR", str(private_storage))
        target_engine = create_engine(database_url)
        Base.metadata.create_all(bind=target_engine)
        user_id = str(uuid.uuid4())
        payload = {
            "users": [{
                "id": user_id,
                "email": f"{user_id}@example.com",
                "display_name": "Imported User",
                "created_at": "2026-03-01T00:00:00+00:00",
            }],
        }
        (bundle_root / "data.json").write_text(json.dumps(payload), encoding="utf-8")

        dry_run = import_bundle(bundle_root, apply=False)
        assert dry_run["mode"] == "dry-run"
        assert dry_run["inserted"]["users"] == 1

        applied = import_bundle(bundle_root, apply=True)
        assert applied["inserted"]["users"] == 1
        repeated = import_bundle(bundle_root, apply=True)
        assert repeated["inserted"]["users"] == 0
        assert repeated["skipped"]["users"] == 1
        target_engine.dispose()


def test_bundle_receipt_paths_reject_parent_traversal():
    with TemporaryDirectory(prefix="pennywise-bundle-path-test-") as directory:
        bundle_root = Path(directory)
        try:
            safe_bundle_path(bundle_root, "../outside.pdf")
        except ValueError:
            return
        raise AssertionError("A parent path must not be accepted as a receipt location.")
