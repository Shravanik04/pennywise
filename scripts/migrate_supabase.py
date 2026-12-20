#!/usr/bin/env python3
"""Export legacy Supabase data and import a reviewed bundle into Pennywise.

Export reads the source only. Import defaults to a dry run; pass --apply only
after reviewing the bundle and its report.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen
from uuid import UUID

import psycopg
from psycopg.rows import dict_row
from sqlalchemy import MetaData, Table, create_engine, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert


TABLES = (
    "expenses",
    "budgets",
    "businesses",
    "business_memberships",
    "expense_requests",
    "approvals",
    "receipts",
    "payments",
    "bank_transactions",
    "reconciliation_results",
    "notifications",
    "audit_events",
)
IMPORT_ORDER = (
    "users",
    "businesses",
    "business_memberships",
    "expenses",
    "budgets",
    "expense_requests",
    "approvals",
    "receipts",
    "payments",
    "bank_transactions",
    "reconciliation_results",
    "notifications",
    "audit_events",
)


def json_default(value: Any) -> str:
    if isinstance(value, (UUID, date, datetime, Decimal)):
        return str(value)
    raise TypeError(f"Cannot serialize {type(value).__name__}.")


def safe_bundle_path(bundle: Path, storage_path: str) -> Path:
    relative = PurePosixPath(storage_path)
    if relative.is_absolute() or not relative.parts or any(part in {"", ".", ".."} for part in relative.parts):
        raise ValueError(f"Invalid receipt storage path: {storage_path!r}")
    target = (bundle / "receipts").joinpath(*relative.parts).resolve()
    root = (bundle / "receipts").resolve()
    if root not in target.parents:
        raise ValueError(f"Receipt path escapes the bundle: {storage_path!r}")
    return target


def read_source_rows(connection: psycopg.Connection, table: str) -> tuple[list[dict[str, Any]], bool]:
    with connection.cursor() as cursor:
        cursor.execute("select to_regclass(%s)", (f"public.{table}",))
        if cursor.fetchone()[0] is None:
            return [], False
        cursor.execute(f'SELECT * FROM public."{table}"')
        return [dict(row) for row in cursor.fetchall()], True


def download_receipt(base_url: str, service_key: str, bucket: str, storage_path: str, destination: Path) -> None:
    url = f"{base_url.rstrip('/')}/storage/v1/object/authenticated/{quote(bucket, safe='')}/{quote(storage_path, safe='/')}"
    request = Request(url, headers={"apikey": service_key, "Authorization": f"Bearer {service_key}"})
    destination.parent.mkdir(parents=True, exist_ok=True)
    with urlopen(request, timeout=30) as response:
        destination.write_bytes(response.read())


def export_bundle(bundle: Path) -> dict[str, Any]:
    source_url = os.environ.get("PENNYWISE_SUPABASE_DATABASE_URL", "").strip()
    if not source_url:
        raise RuntimeError("Set PENNYWISE_SUPABASE_DATABASE_URL in the environment to export.")
    bundle.mkdir(parents=True, exist_ok=True)
    report: dict[str, Any] = {"mode": "export", "counts": {}, "skipped": {}, "errors": [], "source_tables_missing": []}
    with psycopg.connect(source_url, row_factory=dict_row) as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT id, email, COALESCE(raw_user_meta_data->>'display_name', "
                "raw_user_meta_data->>'full_name') AS display_name, created_at "
                "FROM auth.users"
            )
            users = [
                {
                    "id": row["id"],
                    "email": row["email"],
                    "display_name": row["display_name"],
                    "created_at": row["created_at"],
                }
                for row in cursor.fetchall()
            ]
        data: dict[str, list[dict[str, Any]]] = {"users": users}
        report["counts"]["users"] = len(users)
        report["skipped"]["passwords"] = len(users)
        for table_name in TABLES:
            rows, exists = read_source_rows(connection, table_name)
            if not exists:
                report["source_tables_missing"].append(table_name)
            data[table_name] = rows
            report["counts"][table_name] = len(rows)

    receipt_rows = data["receipts"]
    storage_url = os.environ.get("PENNYWISE_SUPABASE_URL", "").strip()
    service_key = os.environ.get("PENNYWISE_SUPABASE_SERVICE_ROLE_KEY", "").strip()
    bucket = os.environ.get("PENNYWISE_SUPABASE_RECEIPT_BUCKET", "pennywise-receipts").strip()
    file_count = 0
    for row in receipt_rows:
        storage_path = str(row.get("storage_path", ""))
        try:
            destination = safe_bundle_path(bundle, storage_path)
            if not storage_url or not service_key:
                report["errors"].append(f"Receipt {row.get('id')} was not downloaded: Storage credentials are not configured.")
                continue
            download_receipt(storage_url, service_key, bucket, storage_path, destination)
            file_count += 1
        except (HTTPError, URLError, OSError, ValueError) as error:
            report["errors"].append(f"Receipt {row.get('id')} was not downloaded: {error}")
    report["counts"]["receipt_files"] = file_count
    report["skipped"]["request_authorizations"] = "Excluded because OTP/QR authorizations are short-lived."
    (bundle / "data.json").write_text(json.dumps(data, indent=2, default=json_default), encoding="utf-8")
    report["created_at"] = datetime.now().astimezone().isoformat()
    (bundle / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


def _python_type(column: Any) -> type | None:
    try:
        return column.type.python_type
    except (AttributeError, NotImplementedError):
        return None


def coerce_row(table: Table, row: dict[str, Any], bundle: Path) -> dict[str, Any]:
    mapped = dict(row)
    if table.name == "users":
        mapped["email"] = str(mapped["email"]).strip().lower()
        mapped["password_hash"] = None
        mapped["password_reset_required"] = True
    elif table.name == "expenses":
        mapped.setdefault("entry_type", "expense")
        mapped.setdefault("version", 1)
        mapped.setdefault("updated_at", datetime.now().astimezone())
    elif table.name == "budgets":
        mapped.setdefault("version", 1)
    elif table.name == "bank_transactions":
        mapped.setdefault("matched_request_id", None)
    if table.name == "receipts":
        file_path = safe_bundle_path(bundle, str(mapped["storage_path"]))
        if not file_path.is_file():
            raise FileNotFoundError(f"Receipt file missing from bundle: {mapped['storage_path']}")

    result: dict[str, Any] = {}
    for column in table.columns:
        if column.name not in mapped:
            continue
        value = mapped[column.name]
        target_type = _python_type(column)
        if value is not None and isinstance(value, str):
            if target_type is UUID:
                value = UUID(value)
            elif target_type is date:
                value = date.fromisoformat(value)
            elif target_type is datetime:
                value = datetime.fromisoformat(value)
            elif target_type is Decimal:
                value = Decimal(value)
            elif target_type is int:
                value = int(value)
        result[column.name] = value
    return result


def import_bundle(bundle: Path, apply: bool) -> dict[str, Any]:
    target_url = os.environ.get("DATABASE_URL", "").strip()
    if not target_url:
        raise RuntimeError("Set DATABASE_URL to the Pennywise target database.")
    data_file = bundle / "data.json"
    if not data_file.is_file():
        raise FileNotFoundError(f"Bundle data was not found: {data_file}")
    data = json.loads(data_file.read_text(encoding="utf-8"))
    engine = create_engine(target_url, pool_pre_ping=True)
    metadata = MetaData()
    metadata.reflect(bind=engine)
    report: dict[str, Any] = {
        "mode": "apply" if apply else "dry-run",
        "counts": {},
        "inserted": {},
        "skipped": {},
        "errors": [],
    }

    if "users" not in metadata.tables:
        raise RuntimeError("The target schema is missing. Run Alembic migrations before importing.")

    users_table = metadata.tables["users"]
    existing_users: dict[str, str] = {}
    existing_user_emails_by_id: dict[str, str] = {}
    with engine.connect() as connection:
        existing = connection.execute(select(users_table.c.id, users_table.c.email)).all()
        existing_users = {str(row.email).lower(): str(row.id) for row in existing}
        existing_user_emails_by_id = {str(row.id): str(row.email).lower() for row in existing}
    excluded_user_ids: set[str] = set()
    for row in data.get("users", []):
        email = str(row.get("email", "")).lower()
        source_id = str(row.get("id"))
        existing_id = existing_users.get(email)
        existing_email = existing_user_emails_by_id.get(source_id)
        if (existing_id and existing_id != source_id) or (existing_email and existing_email != email):
            excluded_user_ids.add(source_id)
            report["errors"].append(f"User {email} already exists with another ID; this user and dependent rows will be skipped.")
    excluded_business_ids = {
        str(row.get("id"))
        for row in data.get("businesses", [])
        if str(row.get("owner_id", "")) in excluded_user_ids
    }

    prepared: dict[str, list[dict[str, Any]]] = {}
    for table_name in IMPORT_ORDER:
        table = metadata.tables.get(table_name)
        source_rows = data.get(table_name, [])
        if table is None:
            report["errors"].append(f"Target table {table_name} is missing; run Alembic migrations.")
            report["counts"][table_name] = len(source_rows)
            report["skipped"][table_name] = len(source_rows)
            continue
        rows: list[dict[str, Any]] = []
        skipped = 0
        existing_ids: set[str] = set()
        if "id" in table.c and table_name != "live_events":
            with engine.connect() as connection:
                existing_ids = {str(value) for value in connection.execute(select(table.c.id)).scalars()}
        for original in source_rows:
            linked_user_ids = {
                str(original.get(field, ""))
                for field in ("user_id", "owner_user_id", "owner_id", "requester_id", "actor_id", "imported_by", "resolved_by", "uploaded_by")
                if original.get(field) is not None
            }
            if linked_user_ids & excluded_user_ids or str(original.get("business_id", "")) in excluded_business_ids:
                skipped += 1
                continue
            if str(original.get("id", "")) in existing_ids:
                skipped += 1
                continue
            try:
                rows.append(coerce_row(table, original, bundle))
            except (FileNotFoundError, ValueError, TypeError, KeyError) as error:
                skipped += 1
                report["errors"].append(f"{table_name} row {original.get('id', '?')} skipped: {error}")
        prepared[table_name] = rows
        report["counts"][table_name] = len(source_rows)
        report["skipped"][table_name] = skipped
        report["inserted"][table_name] = 0

    if apply:
        storage_root = Path(os.environ.get("PRIVATE_STORAGE_DIR", "./private-uploads")).resolve()
        copied_files: list[Path] = []
        try:
            for row in prepared.get("receipts", []):
                source = safe_bundle_path(bundle, str(row["storage_path"]))
                target = (storage_root / str(row["storage_path"])).resolve()
                if storage_root not in target.parents:
                    raise ValueError(f"Receipt path escapes private storage: {row['storage_path']!r}")
                target.parent.mkdir(parents=True, exist_ok=True)
                try:
                    with source.open("rb") as source_file, target.open("xb") as target_file:
                        shutil.copyfileobj(source_file, target_file)
                    copied_files.append(target)
                except FileExistsError:
                    report["errors"].append(f"Private receipt destination already exists; left unchanged: {row['storage_path']}")
            with engine.begin() as connection:
                for table_name in IMPORT_ORDER:
                    table = metadata.tables.get(table_name)
                    rows = prepared.get(table_name, [])
                    if table is None or not rows:
                        continue
                    dialect = connection.dialect.name
                    inserted = 0
                    for start in range(0, len(rows), 100):
                        statement = pg_insert(table).values(rows[start:start + 100]) if dialect == "postgresql" else sqlite_insert(table).values(rows[start:start + 100])
                        result = connection.execute(statement.on_conflict_do_nothing())
                        inserted += result.rowcount if result.rowcount >= 0 else 0
                    report["inserted"][table_name] = inserted
        except Exception:
            for path in copied_files:
                try:
                    path.unlink(missing_ok=True)
                except OSError as cleanup_error:
                    report["errors"].append(f"Could not remove incomplete copied receipt {path}: {cleanup_error}")
            raise
    else:
        for table_name, rows in prepared.items():
            report["inserted"][table_name] = len(rows)

    report["created_at"] = datetime.now().astimezone().isoformat()
    (bundle / "import-report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    engine.dispose()
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    export_parser = commands.add_parser("export", help="Read Supabase and create a local migration bundle.")
    export_parser.add_argument("--bundle", type=Path, required=True)
    import_parser = commands.add_parser("import", help="Validate a bundle, or import it with explicit --apply.")
    import_parser.add_argument("--bundle", type=Path, required=True)
    import_parser.add_argument("--apply", action="store_true", help="Write to the configured target database and private storage.")
    arguments = parser.parse_args()
    try:
        report = export_bundle(arguments.bundle) if arguments.command == "export" else import_bundle(arguments.bundle, arguments.apply)
    except (RuntimeError, FileNotFoundError, psycopg.Error, OSError, ValueError) as error:
        print(json.dumps({"mode": arguments.command, "errors": [str(error)]}, indent=2), file=sys.stderr)
        return 1
    print(json.dumps(report, indent=2))
    return 0 if not report.get("errors") else 2


if __name__ == "__main__":
    raise SystemExit(main())
