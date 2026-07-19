from pydantic import BaseModel


class CreateFolderRequest(BaseModel):
    name: str
    parent_folder_id: str | None = None


class UpdateFolderRequest(BaseModel):
    name: str | None = None
    parent_folder_id: str | None = None


class FolderResponse(BaseModel):
    id: str
    vault_id: str
    parent_folder_id: str | None = None
    name: str
    created_at: str
    updated_at: str
