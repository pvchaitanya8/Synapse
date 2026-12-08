"""One-way credential verification for regular browser App Lock."""
import hashlib
import hmac
import secrets

def _derive(kind: str, secret: str, salt: bytes) -> str:
    material = f"browser-app-lock/{kind}/{secret}".encode()
    return hashlib.scrypt(material, salt=salt, n=2**15, r=8, p=1, maxmem=64 * 1024**2, dklen=32).hex()


def verifier(kind: str, secret: str) -> str:
    salt = secrets.token_bytes(16)
    return "scrypt-v1:" + salt.hex() + ":" + _derive(kind, secret, salt)


def matches(kind: str, secret: str, stored: str) -> bool:
    algorithm, salt, expected = stored.split(":", 2)
    if algorithm != "scrypt-v1":
        return False
    return hmac.compare_digest(_derive(kind, secret, bytes.fromhex(salt)), expected)


def create_enrollment(passphrase: str, recovery_key: str) -> tuple[str, str]:
    return verifier("passphrase", passphrase), verifier("recovery", recovery_key)
