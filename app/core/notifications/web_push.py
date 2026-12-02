"""使用 VAPID 签名和 RFC 8291 内容加密向浏览器的推送服务发送通知。"""

import base64
import binascii
import logging
import time
from functools import lru_cache
from http import HTTPStatus
from http.client import HTTPException, HTTPSConnection
from urllib.parse import urlsplit

import http_ece  # type: ignore[import-untyped]
import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from app.constants.price_alerts import (
    APPLE_PUSH_DOMAIN,
    PUSH_AUTH_BYTES,
    PUSH_HOSTS,
    PUSH_PUBLIC_KEY_BYTES,
    PUSH_TIMEOUT_SECONDS,
    VAPID_CACHE_SIZE,
    VAPID_TOKEN_HOURS,
)
from app.schemas.price_alerts import PricePushMessage, PushDeviceWrite, TestPushMessage


def new_vapid_key() -> bytes:
    return ec.generate_private_key(ec.SECP256R1()).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    )


def public_key(pem: bytes) -> str:
    key = serialization.load_pem_private_key(pem, password=None)
    if not isinstance(key, ec.EllipticCurvePrivateKey):
        raise ValueError("Invalid VAPID key")
    raw = key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _decode(value: str) -> bytes:
    try:
        return base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("Invalid push subscription key") from None


def validate_subscription(device: PushDeviceWrite, origin: str) -> None:
    # 端点由客户端提交，仅允许受支持的推送服务。直连 HTTPS 不跟随重定向。
    url = urlsplit(device.endpoint)
    host = url.hostname or ""
    if (
        url.scheme != "https"
        or not url.path.strip("/")
        or url.netloc.lower() not in (host, f"{host}:443")
        or url.fragment
        or not (host.endswith("." + APPLE_PUSH_DOMAIN) or host in PUSH_HOSTS)
        or any(c.isspace() or ord(c) < 32 or c == "\\" for c in device.endpoint)
    ):
        raise ValueError("Unsupported push service endpoint")
    site = urlsplit(origin)
    if (
        site.scheme != "https"
        or not site.hostname
        or site.username is not None
        or site.password is not None
        or site.path
        or site.fragment
        or site.query
    ):
        raise ValueError("Open the workspace over HTTPS to enable push notifications")
    dh = _decode(device.keys.p256dh)
    if len(dh) != PUSH_PUBLIC_KEY_BYTES or len(_decode(device.keys.auth)) != PUSH_AUTH_BYTES:
        raise ValueError("Invalid push subscription keys")
    ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), dh)


@lru_cache(maxsize=VAPID_CACHE_SIZE)
def _authorization(pem: bytes, origin: str, audience: str, window: int) -> str:
    # 同一推送服务共用数小时有效的 JWT；浏览器订阅绑定的 VAPID 公钥跨重启保持稳定。
    expires = (window + 2) * VAPID_TOKEN_HOURS * 3600
    token = jwt.encode({"aud": audience, "sub": origin, "exp": expires}, pem, algorithm="ES256")
    return f"vapid t={token}, k={public_key(pem)}"


def send_push(
    device: PushDeviceWrite,
    origin: str,
    pem: bytes,
    message: PricePushMessage | TestPushMessage,
    ttl: int,
) -> int:
    validate_subscription(device, origin)
    url = urlsplit(device.endpoint)
    host = url.hostname
    assert host is not None
    content = http_ece.encrypt(
        message.model_dump_json().encode(),
        dh=_decode(device.keys.p256dh),
        auth_secret=_decode(device.keys.auth),
        private_key=ec.generate_private_key(ec.SECP256R1()),
        version="aes128gcm",
    )
    window = int(time.time()) // (VAPID_TOKEN_HOURS * 3600)
    headers = {
        "Authorization": _authorization(pem, origin, f"https://{host}", window),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "TTL": str(ttl),
        "Topic": message.tag,
        "Urgency": "high",
    }
    connection = HTTPSConnection(host, timeout=PUSH_TIMEOUT_SECONDS)
    try:
        connection.request(
            "POST", url.path + ("?" + url.query if url.query else ""), body=content, headers=headers
        )
        return connection.getresponse().status
    except (OSError, HTTPException) as exc:
        # 能力 URL 包含设备标识，日志只保留异常类别。
        logging.getLogger("stocks-assistant.web_push").warning(
            "Push transport failed (%s)", type(exc).__name__
        )
        return HTTPStatus.SERVICE_UNAVAILABLE
    finally:
        connection.close()
