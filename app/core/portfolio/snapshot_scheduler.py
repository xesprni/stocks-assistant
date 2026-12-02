"""应用级资产快照轮询。"""

from collections.abc import Callable
from threading import Event

from app.constants.portfolio import SNAPSHOT_POLL_SECONDS, SNAPSHOT_SHUTDOWN_SECONDS
from app.core.polling import PollingWorker


class PortfolioSnapshotScheduler(PollingWorker):
    def __init__(self, capture: Callable[[Event], None]):
        super().__init__(
            capture,
            SNAPSHOT_POLL_SECONDS,
            SNAPSHOT_SHUTDOWN_SECONDS,
            "stocks-assistant.portfolio.snapshot_scheduler",
        )
