import { useCallback, useEffect, useRef, useState } from "react";

import { listPriceAlerts } from "@/lib/api";
import { RequestScope } from "@/lib/request-scope";
import type { PriceAlerts } from "@/types/price-alerts";

export function usePriceAlerts() {
  const [scope] = useState(() => new RequestScope("price-alerts"));
  const [data, setData] = useState<PriceAlerts | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);

  const refresh = useCallback(async () => {
    if (writing.current) return;
    const read = scope.begin();
    try {
      const result = await listPriceAlerts({ signal: read.signal });
      if (read.isCurrent()) { setData(result); setError(""); }
    } catch (e) {
      if (read.isCurrent()) setError(String(e instanceof Error ? e.message : e));
    }
  }, [scope]);
  useEffect(() => {
    void refresh();
    return () => scope.reset("price-alerts");
  }, [refresh, scope]);
  const seconds = data?.poll_seconds;
  useEffect(() => {
    const visible = () => { if (document.visibilityState === "visible") void refresh(); };
    const timer = seconds ? window.setInterval(visible, seconds * 1000) : undefined;
    document.addEventListener("visibilitychange", visible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [refresh, seconds]);

  async function mutate(command: () => Promise<PriceAlerts>) {
    if (writing.current) return false;
    writing.current = true;
    scope.cancel("read");
    const ticket = scope.capture();
    setBusy(true);
    setError("");
    try {
      const result = await command();
      if (!ticket.isCurrent()) return false;
      setData(result);
      return true;
    } catch (e) {
      if (ticket.isCurrent()) setError(String(e instanceof Error ? e.message : e));
      return false;
    } finally {
      writing.current = false;
      if (ticket.isCurrent()) setBusy(false);
    }
  }
  return { data, error, busy, refresh, mutate };
}
