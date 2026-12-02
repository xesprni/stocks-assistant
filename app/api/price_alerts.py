"""当前用户的股价提醒与当前登录设备的 Web Push 订阅。"""

from http import HTTPStatus
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request

from app.constants.security import Permission
from app.core.orm.repositories.price_alerts import PushTestThrottled
from app.core.security import CurrentUser, require_permissions
from app.deps import get_price_alert_service
from app.schemas.price_alerts import PriceAlertsResponse, PriceAlertWrite, PushDeviceWrite

router = APIRouter()
Reader = Annotated[
    CurrentUser, Depends(require_permissions(Permission.WATCHLIST_READ, Permission.MARKET_READ))
]
Editor = Annotated[
    CurrentUser,
    Depends(
        require_permissions(
            Permission.WATCHLIST_READ, Permission.WATCHLIST_WRITE, Permission.MARKET_READ
        )
    ),
]


@router.get("")
def list_alerts(user: Reader) -> PriceAlertsResponse:
    return get_price_alert_service().overview(user)


@router.put("/rules")
def save_alerts(body: PriceAlertWrite, user: Editor) -> PriceAlertsResponse:
    service = get_price_alert_service()
    try:
        service.save(user.id, body)
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    return service.overview(user)


def _change_rule(user: CurrentUser, rule_id: int, *, rearm: bool) -> PriceAlertsResponse:
    service = get_price_alert_service()
    try:
        service.change(user.id, rule_id, rearm=rearm)
    except KeyError:
        raise HTTPException(
            status_code=HTTPStatus.NOT_FOUND, detail="Price alert not found"
        ) from None
    return service.overview(user)


@router.post("/rules/{rule_id}/rearm")
def rearm_alert(rule_id: int, user: Editor) -> PriceAlertsResponse:
    return _change_rule(user, rule_id, rearm=True)


@router.delete("/rules/{rule_id}")
def delete_alert(rule_id: int, user: Editor) -> PriceAlertsResponse:
    return _change_rule(user, rule_id, rearm=False)


@router.put("/device")
def bind_device(body: PushDeviceWrite, request: Request, user: Editor) -> PriceAlertsResponse:
    service = get_price_alert_service()
    try:
        # VAPID 的联系地址来自工作台的 HTTPS 源；后端只会连接已校验的推送服务端点。
        service.bind(user, body, request.headers.get("origin", ""))
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    return service.overview(user)


@router.delete("/device")
def unbind_device(user: Editor) -> PriceAlertsResponse:
    service = get_price_alert_service()
    service.unbind(user)
    return service.overview(user)


@router.post("/device/test")
def send_device_test(user: Editor) -> PriceAlertsResponse:
    service = get_price_alert_service()
    try:
        service.send_test(user)
    except KeyError:
        raise HTTPException(
            status_code=HTTPStatus.NOT_FOUND, detail="Enable this device first"
        ) from None
    except PushTestThrottled as exc:
        raise HTTPException(status_code=HTTPStatus.TOO_MANY_REQUESTS, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    except ConnectionError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_GATEWAY, detail=str(exc)) from exc
    return service.overview(user)
