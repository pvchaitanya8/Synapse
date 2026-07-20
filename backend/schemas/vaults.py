from pydantic import BaseModel


class CreateVaultRequest(BaseModel):
    name: str
    vault_type: str
    icon_emoji: str | None = None


class UpdateVaultRequest(BaseModel):
    name: str | None = None
    icon_emoji: str | None = None


class VaultResponse(BaseModel):
    id: str
    name: str
    vault_type: str
    icon_emoji: str | None = None
    created_at: str
    updated_at: str
