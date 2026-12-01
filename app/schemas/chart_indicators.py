"""个人图表偏好。参数名和线条 ID 在对应指标的目录内校验。"""

from typing import Annotated

from pydantic import AfterValidator, Field, FiniteFloat, StrictBool

from app.constants.chart_indicators import (
    CHART_COLOR_PATTERN,
    CHART_INDICATORS,
    CHART_MAX_MULTIPLIER,
    CHART_MAX_PERIOD,
)
from app.schemas.base import AppModel

type ChartColor = Annotated[str, Field(pattern=CHART_COLOR_PATTERN)]
type ChartParameter = Annotated[FiniteFloat, Field(strict=True)]


class ChartLineStyle(AppModel, extra="forbid"):
    visible: StrictBool | None = None
    color: ChartColor | None = None
    negative_color: ChartColor | None = None


class ChartIndicatorPreference(AppModel, extra="forbid"):
    params: dict[str, ChartParameter] = Field(default_factory=dict)
    lines: dict[str, ChartLineStyle] = Field(default_factory=dict)


def _validate_indicators(
    preferences: dict[str, ChartIndicatorPreference],
) -> dict[str, ChartIndicatorPreference]:
    for key, preference in preferences.items():
        spec = CHART_INDICATORS.get(key)
        if spec is None:
            raise ValueError(f"Unknown chart indicator: {key}")
        for name, value in preference.params.items():
            if name not in spec["params"]:
                raise ValueError(f"Unknown {key} parameter: {name}")
            if name == "multiplier":
                if not 0 < value <= CHART_MAX_MULTIPLIER:
                    raise ValueError(f"Invalid {key} band multiplier")
            elif not value.is_integer() or not 1 <= value <= CHART_MAX_PERIOD:
                raise ValueError(f"Invalid {key} period: {name}")
        # 允许仅覆盖一个周期，仍需和另一端的有效默认值一起复核。
        params = {**spec["params"], **preference.params}
        if key == "MACD" and params["fast"] >= params["slow"]:
            raise ValueError("MACD fast period must be shorter than the slow period")
        for line_id, style in preference.lines.items():
            line = spec["lines"].get(line_id)
            if line is None or (style.negative_color is not None and line["color"] != "signed"):
                raise ValueError(f"Invalid {key} line style: {line_id}")
    return preferences


type ChartIndicatorPreferences = Annotated[
    dict[str, ChartIndicatorPreference], AfterValidator(_validate_indicators)
]
