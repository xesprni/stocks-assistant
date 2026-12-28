import { memo, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { formatTemplate } from "@/i18n";
import { cn } from "@/lib/utils";

/**
 * 独立承载 1 秒倒计时状态，避免每秒触发整张 PortfolioPage、SVG 图表与 5 个抽屉重渲染。
 */
export const PortfolioRefreshButton = memo(function PortfolioRefreshButton({
  autoRefresh,
  disabled,
  intervalSeconds,
  isSpinning,
  manualLabel,
  onRefresh,
  refreshEpoch,
  tooltipTemplate,
}: {
  autoRefresh: boolean;
  disabled: boolean;
  intervalSeconds: number;
  isSpinning: boolean;
  manualLabel: string;
  onRefresh: () => void;
  refreshEpoch: number;
  tooltipTemplate: string;
}) {
  const [countdown, setCountdown] = useState(intervalSeconds);

  useEffect(() => {
    setCountdown(intervalSeconds);
  }, [intervalSeconds, refreshEpoch, autoRefresh]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      setCountdown((current) => (current <= 1 ? intervalSeconds : current - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [autoRefresh, intervalSeconds]);

  return (
    <Button
      aria-label={manualLabel}
      title={autoRefresh ? formatTemplate(tooltipTemplate, { seconds: countdown }) : manualLabel}
      size={autoRefresh ? "sm" : "icon"}
      type="button"
      variant="outline"
      onClick={onRefresh}
      disabled={disabled}
      className={cn(
        "h-7 shrink-0",
        autoRefresh
          ? "min-w-[3.5rem] gap-1 px-1.5 font-mono text-xs tabular-nums sm:min-w-[4.25rem] sm:gap-1.5 sm:px-2"
          : "w-7",
      )}
    >
      <RefreshCw className={cn(isSpinning && "animate-spin")} />
      {autoRefresh ? <span>{countdown}s</span> : null}
    </Button>
  );
});
