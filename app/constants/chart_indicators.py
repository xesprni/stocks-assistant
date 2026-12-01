"""浏览器绘图、编辑器与配置 API 共用指标目录，线条 ID 独立于用户修改的周期。"""

import json
from importlib.resources import files

_CATALOG = json.loads(files(__package__).joinpath("chart_indicators.json").read_text("utf-8"))
CHART_INDICATORS = _CATALOG["indicators"]
CHART_MAX_PERIOD: int = _CATALOG["maxPeriod"]
CHART_MAX_MULTIPLIER: int = _CATALOG["maxMultiplier"]
CHART_COLOR_PATTERN = r"^#[0-9a-fA-F]{6}$"
