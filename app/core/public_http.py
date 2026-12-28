"""研究工具、配置校验与知识导入使用的公网地址边界与有界 GET。"""

import ipaddress
import socket
import time

import httpx

from app.constants.tools import PUBLIC_FETCH_CHUNK_BYTES, PUBLIC_FETCH_REDIRECT_LIMIT


def _is_public_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if not ip.is_global or ip.is_multicast:
        return False
    return not (
        isinstance(ip, ipaddress.IPv6Address)
        and (
            ip.ipv4_mapped
            or ip.sixtofour
            or ip.teredo
            or ip in ipaddress.ip_network("64:ff9b::/96")
        )
    )


def _is_local_or_internal_hostname(host: str) -> bool:
    clean = host.strip().lower().rstrip(".")
    if not clean:
        return True
    if clean in {"localhost", "ip6-localhost", "ip6-loopback"}:
        return True
    if clean.endswith((".localhost", ".local", ".localdomain", ".internal", ".arpa")):
        return True
    # 单标签主机名通常指向容器内服务（如 api/redis/db）或局域网主机。
    return "." not in clean


def validate_outbound_host(
    host: str,
    *,
    allow_local: bool = False,
    resolve_dns: bool = False,
    port: int = 443,
) -> str:
    """校验出站主机名或 IP；非管理员不允许指向回环、内网、元数据或单标签容器服务。"""
    clean = host.strip()
    if not clean or any(ch.isspace() or ord(ch) < 32 for ch in clean):
        raise ValueError("Invalid outbound host")
    stripped = clean.strip("[]")
    try:
        literal = ipaddress.ip_address(stripped)
    except ValueError:
        literal = None
    if literal is not None:
        if not allow_local and not _is_public_ip(literal):
            raise ValueError("Outbound host must be a public address")
        return clean
    if not allow_local and _is_local_or_internal_hostname(clean):
        raise ValueError("Outbound host must be a public domain name")
    if resolve_dns and not allow_local:
        addresses = socket.getaddrinfo(clean, port, type=socket.SOCK_STREAM)
        ips = [ipaddress.ip_address(item[4][0]) for item in addresses]
        if not ips or not all(_is_public_ip(ip) for ip in ips):
            raise ValueError("Destination must resolve only to public addresses")
    return clean


def validate_outbound_url(
    url: str,
    *,
    allow_local: bool = False,
    resolve_dns: bool = False,
) -> str:
    """校验用户配置的外部服务端点 URL，防止借自定义地址实施 SSRF。"""
    clean = url.strip()
    if not clean:
        return clean
    if any(ch.isspace() or ord(ch) < 32 for ch in clean):
        raise ValueError("Invalid outbound URL")
    try:
        parsed = httpx.URL(clean)
    except Exception as exc:
        raise ValueError("Invalid outbound URL") from exc
    if parsed.scheme not in {"http", "https"} or not parsed.host or parsed.userinfo:
        raise ValueError("Expected an HTTP(S) URL without embedded credentials")
    default_port = 443 if parsed.scheme == "https" else 80
    validate_outbound_host(
        parsed.host,
        allow_local=allow_local,
        resolve_dns=resolve_dns,
        port=parsed.port or default_port,
    )
    return clean


def validate_oauth_authorize_url(url: str) -> str:
    """校验上游返回的 OAuth 授权跳转地址，阻断 javascript:/data: 等非 HTTP(S) 方案。"""
    clean = url.strip()
    if not clean or any(ch.isspace() or ord(ch) < 32 for ch in clean):
        raise ValueError("Invalid OAuth authorization URL")
    try:
        parsed = httpx.URL(clean)
    except Exception as exc:
        raise ValueError("Invalid OAuth authorization URL") from exc
    if parsed.scheme not in {"https", "http"} or not parsed.host or parsed.userinfo:
        raise ValueError("OAuth authorization URL must be a valid HTTP(S) URL without credentials")
    if parsed.scheme == "http" and parsed.host.lower() not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("OAuth authorization URL must use HTTPS")
    return clean


def _public_address(url: httpx.URL) -> str:
    if url.scheme not in {"http", "https"} or not url.host or url.userinfo:
        raise ValueError("Expected a public HTTP(S) URL without credentials")
    addresses = socket.getaddrinfo(
        url.raw_host.decode("ascii"),
        url.port or (443 if url.scheme == "https" else 80),
        type=socket.SOCK_STREAM,
    )
    ips = [ipaddress.ip_address(item[4][0]) for item in addresses]
    for ip in ips:
        if not _is_public_ip(ip):
            raise ValueError("Destination must resolve only to public addresses")
    if not ips:
        raise ValueError("Destination has no public address")
    return str(ips[0])


def fetch_public(url: str, *, max_bytes: int, timeout: float) -> httpx.Response:
    target = httpx.URL(url)
    deadline = time.monotonic() + timeout
    for _hop in range(PUBLIC_FETCH_REDIRECT_LIMIT + 1):
        # 每一跳使用已检查的字面 IP 建连，保留原始 Host 与 TLS 证书名，并隔离连接池。
        ip = _public_address(target)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise httpx.TimeoutException("Public fetch timed out")
        headers = {
            "Host": target.netloc.decode("ascii"),
            "Accept-Encoding": "identity",
            "User-Agent": "stocks-assistant",
        }
        with (
            httpx.Client(timeout=remaining, trust_env=False) as client,
            client.stream(
                "GET",
                target.copy_with(host=ip),
                headers=headers,
                extensions={"sni_hostname": target.raw_host.decode("ascii")},
            ) as response,
        ):
            if response.has_redirect_location:
                target = target.join(response.headers["location"])
                continue
            response.raise_for_status()
            if response.headers.get("content-encoding", "identity").lower() != "identity":
                raise ValueError("Server did not honor the identity encoding request")
            data = bytearray()
            for chunk in response.iter_raw(chunk_size=PUBLIC_FETCH_CHUNK_BYTES):
                if len(data) + len(chunk) > max_bytes:
                    raise ValueError(f"url content is too large; limit is {max_bytes} bytes")
                if time.monotonic() > deadline:
                    raise httpx.TimeoutException("Public fetch timed out")
                data.extend(chunk)
            return httpx.Response(
                response.status_code,
                headers=response.headers,
                content=bytes(data),
                request=httpx.Request("GET", target),
            )
    raise ValueError("Too many redirects")
