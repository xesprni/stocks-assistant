"""日志系统配置

提供统一的日志格式和初始化接口。
所有模块使用 "stocks-assistant" 作为 logger 命名空间。
"""

import logging
import sys


def setup_logging(debug: bool = False) -> logging.Logger:
    """初始化全局日志配置

    Args:
        debug: 是否启用 DEBUG 级别（默认 INFO）

    Returns:
        根 logger 实例
    """
    logger = logging.getLogger("stocks-assistant")
    logger.setLevel(logging.DEBUG if debug else logging.INFO)

    # 避免重复添加 handler（热重载场景）
    if not logger.handlers:
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(
            logging.Formatter(
                "%(asctime)s [%(levelname)s] %(name)s: %(message)s",
                datefmt="%Y-%m-%d %H:%M:%S",
            )
        )
        logger.addHandler(handler)

    return logger


class OAuthAccessFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) == 5 and isinstance(args[2], str):
            path = args[2].partition("?")[0]
            if path == "/callback" or path.startswith("/api/v1/mcp/oauth/callback/"):
                record.args = (*args[:2], path, *args[3:])
        return True
