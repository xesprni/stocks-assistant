import { ArrowDownToLine, ArrowUpToLine, RotateCcw, Trash2 } from "lucide-react";
import { useId, useState } from "react";

import { SideDrawer } from "@/components/common/SideDrawer";
import { useToast } from "@/components/common/Toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePriceAlerts } from "@/hooks/usePriceAlerts";
import { formatTemplate, getMessages, localeFor, type AppLanguage } from "@/i18n";
import { deletePriceAlert, rearmPriceAlert, savePriceAlerts } from "@/lib/api";
import type { WatchlistItem } from "@/types/app";
import { PushDeviceSection } from "./PushDeviceSection";

export function PriceAlertsDrawer({ initialSymbol, items, language, editable, onClose }: {
  initialSymbol: string; items: WatchlistItem[]; language: AppLanguage; editable: boolean; onClose: () => void;
}) {
  const { data, busy, error, mutate, refresh } = usePriceAlerts();
  const { showToast } = useToast();
  const messages = getMessages(language);
  const copy = messages.priceAlerts;
  const [symbol, setSymbol] = useState(initialSymbol);
  const [draft, setDraft] = useState<{ target?: string; stop?: string }>({});
  const code = symbol.trim().toUpperCase().replace(/^0+(?=\d+\.HK$)/, "");
  const current = data?.rules.filter((rule) => rule.symbol === code);
  const target = draft.target ?? current?.find((r) => r.kind === "target")?.price ?? "";
  const stop = draft.stop ?? current?.find((r) => r.kind === "stop_loss")?.price ?? "";
  const options = useId();
  const symbolInput = useId();
  function choose(value: string) { setSymbol(value); setDraft({}); }
  async function save() {
    if (await mutate(() => savePriceAlerts({ symbol: code, target_price: target.trim() || null, stop_loss_price: stop.trim() || null }))) {
      setDraft({});
      showToast({ kind: "success", title: copy.title, message: copy.saved });
    }
  }

  return (
    <SideDrawer open title={copy.title} onClose={onClose} dismissDisabled={busy}
      subtitle={data ? formatTemplate(copy.cadence, { seconds: data.poll_seconds }) : undefined}>
      <div className="space-y-5 pb-4">
        {error && <div role="alert" className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">
          {error} <Button variant="ghost" size="sm" disabled={busy} onClick={() => void refresh()}>{copy.retry}</Button>
        </div>}
        {!data && !error && <p role="status" className="text-sm text-muted-foreground">{messages.ui.common.loading}</p>}
        {data && <>
          {editable && <>
            <PushDeviceSection data={data} copy={copy} busy={busy} mutate={mutate} />
            <form className="space-y-3 border-b border-border pb-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
              <h3 className="text-sm font-semibold">{copy.rule}</h3>
              <fieldset disabled={busy} className="space-y-3">
                <label className="block space-y-1 text-xs font-medium" htmlFor={symbolInput}>
                  <span>{copy.symbol}</span>
                  <Input id={symbolInput} list={options} className="text-base sm:text-sm" autoCapitalize="characters" autoComplete="off" spellCheck={false}
                    placeholder="AAPL.US" required value={symbol} onChange={(e) => choose(e.target.value)} />
                </label>
                <datalist id={options}>{items.map((item) => <option key={item.symbol} value={item.symbol}>{item.name}</option>)}</datalist>
                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1 text-xs font-medium"><span>{copy.target}</span>
                    <Input className="text-base sm:text-sm" inputMode="decimal" placeholder={copy.optional} value={target}
                      onChange={(e) => setDraft({ ...draft, target: e.target.value })} /></label>
                  <label className="space-y-1 text-xs font-medium"><span>{copy.stop}</span>
                    <Input className="text-base sm:text-sm" inputMode="decimal" placeholder={copy.optional} value={stop}
                      onChange={(e) => setDraft({ ...draft, stop: e.target.value })} /></label>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">{copy.hint}</p>
                <Button size="sm" type="submit" disabled={!code || !(target.trim() || stop.trim())}>{copy.save}</Button>
              </fieldset>
            </form>
          </>}
          <section>
            <h3 className="mb-2 text-sm font-semibold">{copy.list}</h3>
            {!data.rules.length && <p className="py-2 text-sm text-muted-foreground">{copy.empty}</p>}
            <ul className="divide-y divide-border">
              {data.rules.map((rule) => {
                const kind = rule.kind === "target" ? copy.target : copy.stop;
                const Icon = rule.kind === "target" ? ArrowUpToLine : ArrowDownToLine;
                return <li key={rule.id} className="flex items-center gap-2 py-3">
                  <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                      {editable ? <button type="button" className="font-semibold text-primary hover:underline" disabled={busy}
                        aria-label={formatTemplate(copy.edit, { symbol: rule.symbol })}
                        onClick={() => { choose(rule.symbol); document.getElementById(symbolInput)?.focus(); }}>{rule.symbol}</button>
                        : <strong>{rule.symbol}</strong>}
                      <span className="tabular-nums">{kind} {rule.price}</span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">{rule.quote_at != null
                      ? formatTemplate(copy.triggered, { price: rule.triggered_price ?? "", time: new Date(rule.quote_at * 1000).toLocaleString(localeFor(language)) })
                      : !editable ? copy.readOnly : rule.quote_error ? copy.quoteError : copy.armed}</p>
                    {rule.quote_at != null && <p className="mt-1 text-xs text-muted-foreground">{rule.push_state ? copy[rule.push_state] : copy.noDevice}</p>}
                  </div>
                  {editable && <>
                    {rule.quote_at != null && <Button type="button" size="sm" variant="ghost" disabled={busy}
                      onClick={() => void mutate(() => rearmPriceAlert(rule.id))}><RotateCcw />{copy.rearm}</Button>}
                    <Button type="button" size="icon" variant="ghost" disabled={busy}
                      aria-label={formatTemplate(copy.remove, { symbol: rule.symbol, kind })}
                      onClick={() => void mutate(() => deletePriceAlert(rule.id))}><Trash2 /></Button>
                  </>}
                </li>;
              })}
            </ul>
          </section>
        </>}
      </div>
    </SideDrawer>
  );
}
