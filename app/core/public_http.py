"""研究工具与知识导入使用的有界公网 GET。"""

import ipaddress
import socket
import time

import httpx

from app.constants.tools import PUBLIC_FETCH_CHUNK_BYTES, PUBLIC_FETCH_REDIRECT_LIMIT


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
        if (
            not ip.is_global
            or ip.is_multicast
            or isinstance(ip, ipaddress.IPv6Address)
            and (
                ip.ipv4_mapped
                or ip.sixtofour
                or ip.teredo
                or ip in ipaddress.ip_network("64:ff9b::/96")
            )
        ):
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
