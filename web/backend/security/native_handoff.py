"""The native Complete contract; ordinary account/profile storage is unchanged."""
import json
import re
import unicodedata
from uuid import UUID

from fastapi import HTTPException

TOKEN_BYTES = 16_384
PROFILE_BYTES = 1_024
# Fixed Complete/user JSON shape, including a canonical 36-byte UUID: 132.
# Native tokens never escape; two profiles can each double when quoting ASCII.
COMPLETE_WIRE_BYTES = 132 + 2 * TOKEN_BYTES + 4 * PROFILE_BYTES
# ensure_ascii=True: each UTF-8 byte needs at most three JSON bytes (including
# non-BMP surrogate pairs). This retains the existing protected JSON encoding.
COMPLETE_PLAINTEXT_BYTES = 132 + 2 * TOKEN_BYTES + 6 * PROFILE_BYTES
COMPATIBILITY_DETAIL = 'Sign-in response is incompatible with this client.'
_TOKEN = re.compile(r'[A-Za-z0-9._-]+', re.ASCII)
_UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', re.ASCII)


class NativeHandoffIncompatible(HTTPException):
    """A content-free refusal, never authority to erase a historical receipt."""

    def __init__(self):
        super().__init__(status_code=503, detail=COMPATIBILITY_DETAIL)


def native_profile(user: object) -> dict:
    if not isinstance(user, dict) or set(user) != {'id', 'email', 'name'}:
        raise NativeHandoffIncompatible()
    owner = user['id']
    if not isinstance(owner, str) or not _UUID.fullmatch(owner) or UUID(owner).int == 0:
        raise NativeHandoffIncompatible()
    for field in ('email', 'name'):
        value = user[field]
        if not isinstance(value, str) or len(value) > PROFILE_BYTES or (field == 'email' and not value):
            raise NativeHandoffIncompatible()
        try:
            size = len(value.encode('utf-8'))
        except UnicodeEncodeError:
            raise NativeHandoffIncompatible() from None
        # Rust char::is_control is Unicode General_Category=Cc, not printable.
        if size > PROFILE_BYTES or any(unicodedata.category(char) == 'Cc' for char in value):
            raise NativeHandoffIncompatible()
    return {'id': owner, 'email': user['email'], 'name': user['name']}


def marshal_complete(payload: object, *, ensure_ascii: bool = False) -> bytes:
    """Validate issuance/replay identically and bound the actual serialized bytes."""
    if not isinstance(payload, dict) or set(payload) != {'status', 'access_token', 'refresh_token', 'user'}:
        raise NativeHandoffIncompatible()
    if payload['status'] != 'complete':
        raise NativeHandoffIncompatible()
    for field in ('access_token', 'refresh_token'):
        value = payload[field]
        if not isinstance(value, str) or not 1 <= len(value) <= TOKEN_BYTES or not _TOKEN.fullmatch(value):
            raise NativeHandoffIncompatible()
    result = {'status': 'complete', 'access_token': payload['access_token'],
        'refresh_token': payload['refresh_token'], 'user': native_profile(payload['user'])}
    raw = json.dumps(result, ensure_ascii=ensure_ascii, separators=(',', ':'), allow_nan=False).encode('utf-8')
    if len(raw) > (COMPLETE_PLAINTEXT_BYTES if ensure_ascii else COMPLETE_WIRE_BYTES):
        raise NativeHandoffIncompatible()
    return raw
