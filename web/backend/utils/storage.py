import boto3
from botocore.config import Config

from backend.config import settings


def r2_configured() -> bool:
    return bool(
        (settings.r2_account_id or settings.r2_endpoint_url)
        and settings.r2_access_key_id
        and settings.r2_secret_access_key
        and settings.r2_bucket_name
    )


def _r2_endpoint_url() -> str:
    if settings.r2_endpoint_url:
        return settings.r2_endpoint_url.rstrip("/")
    return f"https://{settings.r2_account_id}.r2.cloudflarestorage.com"


def _r2_client():
    return boto3.client(
        "s3",
        endpoint_url=_r2_endpoint_url(),
        aws_access_key_id=settings.r2_access_key_id,
        aws_secret_access_key=settings.r2_secret_access_key,
        config=Config(signature_version="s3v4", connect_timeout=10, read_timeout=30,
                      retries={"mode": "standard", "max_attempts": 2}),
        region_name="auto",
    )


def upload_file(key: str, data: bytes, content_type: str = "application/octet-stream") -> str:
    """Upload bytes to R2. Returns the object key."""
    _r2_client().put_object(
        Bucket=settings.r2_bucket_name,
        Key=key,
        Body=data,
        ContentType=content_type,
    )
    return key


def generate_presigned_upload_url(
    key: str,
    content_type: str = "application/octet-stream",
    expires_in: int = 300,
) -> str:
    """Generate a presigned PUT URL valid for `expires_in` seconds (default 5 min)."""
    return _r2_client().generate_presigned_url(
        "put_object",
        Params={"Bucket": settings.r2_bucket_name, "Key": key, "ContentType": content_type},
        ExpiresIn=expires_in,
    )


def generate_presigned_url(key: str, expires_in: int = 3600, filename: str | None = None) -> str:
    """Generate a presigned GET URL valid for `expires_in` seconds (default 1 h)."""
    from urllib.parse import quote

    params = {"Bucket": settings.r2_bucket_name, "Key": key}
    if filename is not None:
        params["ResponseContentDisposition"] = f"attachment; filename*=UTF-8''{quote(filename, safe='')}"
        params["ResponseContentType"] = "application/octet-stream"
    return _r2_client().generate_presigned_url(
        "get_object",
        Params=params,
        ExpiresIn=expires_in,
    )


def delete_object(key: str) -> None:
    """Delete an object from R2."""
    _r2_client().delete_object(Bucket=settings.r2_bucket_name, Key=key)


def read_object(key: str, max_bytes: int) -> bytes:
    """Read a bounded private object and always close the response stream."""
    result = _r2_client().get_object(Bucket=settings.r2_bucket_name, Key=key)
    body = result["Body"]
    try:
        if result.get("ContentLength", 0) > max_bytes:
            raise ValueError("Stored object exceeds its size limit.")
        data = body.read(max_bytes + 1)
        if len(data) > max_bytes:
            raise ValueError("Stored object exceeds its size limit.")
        return data
    finally:
        body.close()


def list_object_keys(prefix: str) -> list[str]:
    """Enumerate one authorized entity prefix, including unacknowledged uploads."""
    if not prefix or not prefix.endswith("/"):
        raise ValueError("A nonempty entity prefix is required.")
    pages = _r2_client().get_paginator("list_objects_v2").paginate(
        Bucket=settings.r2_bucket_name, Prefix=prefix,
    )
    return [item["Key"] for page in pages for item in page.get("Contents", [])
            if item["Key"].startswith(prefix)]
