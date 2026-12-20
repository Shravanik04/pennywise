import hashlib
import uuid
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]

import sys

sys.path.insert(0, str(BACKEND_DIR))

from fastapi.testclient import TestClient

from app.db import Base, engine
from app.main import app

client = TestClient(app)


@pytest.fixture(scope="module", autouse=True)
def database():
    Base.metadata.create_all(bind=engine)
    yield
    Base.metadata.drop_all(bind=engine)
    engine.dispose()


def register(email: str) -> tuple[str, str]:
    response = client.post("/auth/register", json={"email": email, "password": "safe-test-password"})
    assert response.status_code == 201
    body = response.json()
    return body["access_token"], body["user"]["id"]


def expense_payload(expense_id: str, version: int | None = None) -> dict:
    return {
        "id": expense_id,
        "merchant": "Coffee Shop",
        "date": "2026-03-01",
        "amount": "1.20",
        "category": "Food & drink",
        "entryType": "expense",
        "items": [],
        "tax": None,
        "subtotal": None,
        "icon": "receipt",
        "tone": "mint",
        "createdAt": 1772323200000,
        **({"version": version} if version is not None else {}),
    }


def test_personal_records_and_receipts_are_account_scoped():
    owner_token, _ = register("owner@example.com")
    other_token, _ = register("other@example.com")
    expense_id = str(uuid.uuid4())
    owner_headers = {"Authorization": f"Bearer {owner_token}"}
    other_headers = {"Authorization": f"Bearer {other_token}"}

    saved = client.put(f"/expenses/{expense_id}", json=expense_payload(expense_id), headers=owner_headers)
    assert saved.status_code == 200
    assert saved.json()["version"] == 1
    assert client.get("/expenses", headers=other_headers).json() == []
    assert client.put(f"/expenses/{expense_id}", json=expense_payload(expense_id), headers=other_headers).status_code == 404

    uploaded = client.post(
        "/receipts",
        data={"expense_id": expense_id},
        files={"file": ("receipt.jpg", b"private-test-file", "image/jpeg")},
        headers=owner_headers,
    )
    assert uploaded.status_code == 201
    receipt_id = uploaded.json()["id"]
    assert client.get(f"/receipts/{receipt_id}/file", headers=other_headers).status_code == 404
    assert client.put(f"/expenses/{expense_id}", json=expense_payload(expense_id, version=1), headers=owner_headers).status_code == 200


def test_business_access_and_bank_fingerprint_validation():
    owner_token, _ = register("business-owner@example.com")
    other_token, _ = register("outside-user@example.com")
    owner_headers = {"Authorization": f"Bearer {owner_token}"}
    other_headers = {"Authorization": f"Bearer {other_token}"}
    created = client.post("/businesses", json={"name": "Test Business"}, headers=owner_headers)
    assert created.status_code == 201
    business_id = created.json()["id"]
    assert client.get(f"/businesses/{business_id}/workspace", headers=other_headers).status_code == 404

    fields = "2026-03-01|coffee|1.20|ref-7"
    fingerprint = hashlib.sha256(fields.encode()).hexdigest()
    transaction = {
        "date": "2026-03-01",
        "description": "Coffee",
        "amount": "1.20",
        "currency": "INR",
        "reference": "ref-7",
        "fingerprint": fingerprint,
    }
    preview = client.post("/bank-transactions/preview", json={"transactions": [transaction]}, headers=owner_headers)
    assert preview.status_code == 200
    assert preview.json()["validCount"] == 1
    imported = client.post("/bank-transactions/import", json={"transactions": [transaction]}, headers=owner_headers)
    assert imported.status_code == 200
    assert imported.json()["imported"] == 1
    assert client.get("/bank-transactions", headers=owner_headers).json()[0]["description"] == "Coffee"
    duplicate_preview = client.post("/bank-transactions/preview", json={"transactions": [transaction]}, headers=owner_headers)
    assert duplicate_preview.json()["duplicateCount"] == 1
    transaction["fingerprint"] = "0" * 64
    invalid = client.post("/bank-transactions/preview", json={"transactions": [transaction]}, headers=owner_headers)
    assert invalid.status_code == 422

    request_payload = {
        "purpose": "Coffee for team",
        "merchant": "Coffee",
        "amount": "1.20",
        "currency": "INR",
        "category": "Other",
        "date": "2026-03-01",
    }
    assert client.post(f"/businesses/{business_id}/requests", json=request_payload, headers=owner_headers).status_code == 201
    assert client.post(f"/businesses/{business_id}/requests", json=request_payload, headers=owner_headers).status_code == 201
    business_transactions = []
    for reference in ("business-ref-1", "business-ref-2"):
        row = {
            "date": "2026-03-01",
            "description": "Coffee",
            "amount": "1.20",
            "currency": "INR",
            "reference": reference,
        }
        source = f"2026-03-01|coffee|1.20|{reference}"
        row["fingerprint"] = hashlib.sha256(source.encode()).hexdigest()
        business_transactions.append(row)
    imported_business = client.post(
        "/bank-transactions/import",
        json={"business_id": business_id, "transactions": business_transactions},
        headers=owner_headers,
    )
    assert imported_business.status_code == 200
    reconciliation = client.post(f"/businesses/{business_id}/reconciliation/run", headers=owner_headers)
    reasons = {item["reason"] for item in reconciliation.json()["results"]}
    assert "duplicate_request" in reasons
    assert "duplicate_transaction" in reasons


def test_approval_otp_is_attempt_limited_and_single_use(monkeypatch):
    from app.config import Settings
    from app.routes import business as business_routes

    owner_token, _ = register("otp-owner@example.com")
    headers = {"Authorization": f"Bearer {owner_token}"}
    business = client.post("/businesses", json={"name": "OTP Test Business"}, headers=headers).json()
    request = client.post(
        f"/businesses/{business['id']}/requests",
        json={
            "purpose": "Office supplies",
            "merchant": "Office Store",
            "amount": "50.00",
            "currency": "INR",
            "category": "Other",
            "date": "2026-03-01",
        },
        headers=headers,
    ).json()
    messages = []
    monkeypatch.setattr(business_routes, "get_settings", lambda: Settings(
        environment="test",
        jwt_secret="test-jwt-secret-that-is-long-enough-123456",
        otp_hash_secret="test-otp-secret-that-is-long-enough-123456",
        smtp_host="smtp.example.com",
        smtp_from="Pennywise <noreply@example.com>",
    ))
    monkeypatch.setattr(business_routes, "send_email", lambda *args: messages.append(args[-1]))

    first = client.post(f"/requests/{request['id']}/authorization", headers=headers)
    assert first.status_code == 200
    first_reference = first.json()["qrReference"]
    first_code = messages[-1].split("is ")[-1].split(".")[0]
    wrong_code = f"{(int(first_code) + 1) % 1_000_000:06d}"
    for _ in range(5):
        wrong = client.post(
            f"/requests/{request['id']}/decision",
            headers=headers,
            json={"decision": "approved", "otp": wrong_code, "qrReference": first_reference},
        )
        assert wrong.status_code == 400
    expired = client.post(
        f"/requests/{request['id']}/decision",
        headers=headers,
        json={"decision": "approved", "otp": wrong_code, "qrReference": first_reference},
    )
    assert expired.status_code == 410

    second = client.post(f"/requests/{request['id']}/authorization", headers=headers)
    assert second.status_code == 200
    code = messages[-1].split("is ")[-1].split(".")[0]
    decision = client.post(
        f"/requests/{request['id']}/decision",
        headers=headers,
        json={"decision": "approved", "otp": code, "qrReference": second.json()["qrReference"]},
    )
    assert decision.status_code == 200
    replay = client.post(
        f"/requests/{request['id']}/decision",
        headers=headers,
        json={"decision": "approved", "otp": code, "qrReference": second.json()["qrReference"]},
    )
    assert replay.status_code == 410
