"""Auto-updater manifest endpoint for Tauri's built-in updater plugin.

This is a PUBLIC route — no authentication required.
The Tauri client polls this endpoint to check for available updates.

For beta, returns 204 No Content (no update available).
Phase 18 will implement real update manifest delivery.
"""
from fastapi import APIRouter
from fastapi.responses import Response

router = APIRouter(prefix="/releases", tags=["releases"])


@router.get("/{target}/{arch}/{current_version}", status_code=204)
async def get_update_manifest(
    target: str,
    arch: str,
    current_version: str,
) -> Response:
    """Return update manifest for the Tauri auto-updater.

    Returns 204 No Content when no update is available (beta phase).
    Phase 18 will return a JSON manifest with version, notes, pub_date, and
    platform-specific download URLs + signatures.

    Expected manifest format when an update is available:
    {
      "version": "0.1.0-beta.2",
      "notes": "Bug fixes and performance improvements",
      "pub_date": "2026-05-07T00:00:00Z",
      "platforms": {
        "darwin-aarch64": { "url": "...", "signature": "..." },
        "darwin-x86_64":  { "url": "...", "signature": "..." },
        "windows-x86_64": { "url": "...", "signature": "..." }
      }
    }
    """
    del target, arch, current_version
    return Response(status_code=204)
