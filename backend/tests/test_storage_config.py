from backend.utils import storage


def test_r2_configured_accepts_explicit_endpoint_url(monkeypatch) -> None:
    monkeypatch.setattr(storage.settings, "r2_account_id", "")
    monkeypatch.setattr(storage.settings, "r2_endpoint_url", "https://example.r2.cloudflarestorage.com")
    monkeypatch.setattr(storage.settings, "r2_access_key_id", "access")
    monkeypatch.setattr(storage.settings, "r2_secret_access_key", "secret")
    monkeypatch.setattr(storage.settings, "r2_bucket_name", "bucket")

    assert storage.r2_configured() is True
    assert storage._r2_endpoint_url() == "https://example.r2.cloudflarestorage.com"


def test_r2_endpoint_url_falls_back_to_account_id(monkeypatch) -> None:
    monkeypatch.setattr(storage.settings, "r2_account_id", "account-id")
    monkeypatch.setattr(storage.settings, "r2_endpoint_url", "")

    assert storage._r2_endpoint_url() == "https://account-id.r2.cloudflarestorage.com"
