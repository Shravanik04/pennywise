import os
import sys
import tempfile
from pathlib import Path


BACKEND_DIR = Path(__file__).resolve().parents[1]
TEST_DATA = tempfile.TemporaryDirectory(prefix="pennywise-api-test-")
sys.path.insert(0, str(BACKEND_DIR))
os.environ["DATABASE_URL"] = f"sqlite:///{Path(TEST_DATA.name) / 'test.db'}"
os.environ["PRIVATE_STORAGE_DIR"] = str(Path(TEST_DATA.name) / "receipts")
os.environ["JWT_SECRET"] = "test-jwt-secret-that-is-long-enough-123456"
os.environ["OTP_HASH_SECRET"] = "test-otp-secret-that-is-long-enough-123456"
os.environ["ENVIRONMENT"] = "test"


def pytest_sessionfinish(session, exitstatus):
    TEST_DATA.cleanup()
