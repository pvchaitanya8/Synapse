from __future__ import annotations

from typing import Literal

from pydantic import BaseModel


class GoogleInitResponse(BaseModel):
    auth_url: str
    state_token: str


class AuthUser(BaseModel):
    id: str
    email: str
    name: str


class GooglePollResponse(BaseModel):
    status: Literal["pending", "complete", "expired", "failed"]
    access_token: str | None = None
    refresh_token: str | None = None
    user: AuthUser | None = None
    error: str | None = None


class TokenRefreshResponse(BaseModel):
    access_token: str
    refresh_token: str
