"""长桥 OAuth 授权状态，不包含 SDK Token。"""

from typing import Literal

from pydantic import Field, SecretStr

from app.constants.longbridge import OAUTH_DEFAULT_TOKEN_LIFETIME
from app.schemas.base import AppModel as BaseModel


class LongbridgeOAuthStart(BaseModel):
    browser_origin: str | None = None


class LongbridgeOAuthCallback(BaseModel):
    state: str = Field(min_length=1)
    code: SecretStr | None = None
    error: str | None = None


class LongbridgeTokenGrant(BaseModel):
    """授权码交换的长桥响应，只在写入 SDK 私有缓存时取出明文。"""

    access_token: SecretStr = Field(min_length=1)
    refresh_token: SecretStr | None = None
    expires_in: int = Field(default=OAUTH_DEFAULT_TOKEN_LIFETIME, gt=0)


class LongbridgeOAuthStatus(BaseModel):
    status: Literal["disconnected", "pending", "connected", "error"]
    auth_mode: Literal["apikey", "oauth"] = "apikey"
    client_id: str = ""
    authorization_url: str | None = None
    expires_at: str | None = None
    error: str | None = None
    scope: Literal["system", "personal"]
    callback_url: str | None = None
