from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError

from app import main
from app.config import get_settings


def test_ready_checks_database_and_writable_receipt_storage(tmp_path, monkeypatch, request):
    receipt_dir = tmp_path / "receipts"
    receipt_dir.mkdir()
    request.addfinalizer(main.engine.dispose)
    settings = get_settings().model_copy(update={"private_storage_dir": str(receipt_dir)})
    monkeypatch.setattr(main, "get_settings", lambda: settings)

    response = TestClient(main.app).get("/ready")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ready",
        "checks": {"database": True, "receipt_storage": True},
    }
    assert list(receipt_dir.iterdir()) == []


def test_ready_returns_503_when_database_or_receipt_storage_is_unavailable(tmp_path, monkeypatch, request):
    receipt_dir = tmp_path / "receipts"
    receipt_dir.mkdir()
    database_engine = main.engine
    request.addfinalizer(database_engine.dispose)
    settings = get_settings().model_copy(update={"private_storage_dir": str(receipt_dir)})
    monkeypatch.setattr(main, "get_settings", lambda: settings)

    class UnavailableDatabase:
        def connect(self):
            raise SQLAlchemyError("database unavailable")

    monkeypatch.setattr(main, "engine", UnavailableDatabase())
    response = TestClient(main.app).get("/ready")

    assert response.status_code == 503
    assert response.json() == {
        "status": "not_ready",
        "checks": {"database": False, "receipt_storage": True},
    }

    missing_storage = tmp_path / "missing"
    monkeypatch.setattr(
        main,
        "get_settings",
        lambda: get_settings().model_copy(update={"private_storage_dir": str(missing_storage)}),
    )
    monkeypatch.setattr(main, "engine", database_engine)
    response = TestClient(main.app).get("/ready")

    assert response.status_code == 503
    assert response.json()["checks"] == {"database": True, "receipt_storage": False}
