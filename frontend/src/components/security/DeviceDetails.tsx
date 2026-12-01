import { Loader2, LogOut, Trash2 } from "lucide-react";
import { useState } from "react";

import { SideDrawer } from "@/components/common/SideDrawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { securityCopy, type AppLanguage } from "@/i18n";
import type { LoginSession } from "@/types/app";
import { StatusBadge } from "./DeviceStatus";
import { dateValue, deviceInfo, formatSessionDate, hasValidLogin, sessionKey } from "./session-utils";
import type { DeviceActions } from "./useLoginDevices";

const RECORDS_PER_PAGE = 12;

export function DeviceDetails({ selected, language, now, actions, loading, onClose }: {
  selected: LoginSession | undefined;
  language: AppLanguage;
  now: number;
  actions?: DeviceActions;
  loading: boolean;
  onClose: () => void;
}) {
  const t = securityCopy[language];
  const pending = actions?.pending;
  const disabled = Boolean(pending);
  const [recordCount, setRecordCount] = useState(RECORDS_PER_PAGE);
  const records = [...(selected?.records ?? [])].sort((a, b) => dateValue(b.created_at) - dateValue(a.created_at));
  return (
      <SideDrawer
        open={Boolean(selected)}
        onClose={onClose}
        dismissDisabled={disabled}
        title={selected ? deviceInfo(selected.user_agent, t.unknownDevice).name : t.details}
        subtitle={selected ? `${selected.display_name || selected.username} · ${t.devicesTitle}` : undefined}
        closeLabel={t.close}
        footer={selected && actions && <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            disabled={disabled || loading}
            onClick={() => actions.removeDevice(selected)}
          >
            {pending === `delete:${sessionKey(selected)}` ? <Loader2 className="animate-spin" /> : <Trash2 />}
            {t.deleteDevice}
          </Button>
          {hasValidLogin(selected, now) && <Button
            variant="outline"
            size="sm"
            disabled={disabled || loading}
            onClick={() => actions.signOut(selected)}
          >
            {pending === `revoke:${sessionKey(selected)}` ? <Loader2 className="animate-spin" /> : <LogOut />}
            {selected.is_current ? t.signOutHere : t.signOut}
          </Button>}
        </div>}
      >
        {selected && <div className="space-y-6">
          <div className="flex items-center gap-2">
            <StatusBadge record={selected} language={language} now={now} />
            {selected.is_current && <Badge variant="outline">{t.currentDevice}</Badge>}
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-5">
            {[[t.firstSeen, formatSessionDate(selected.created_at, language)], [t.lastSeen, formatSessionDate(selected.last_seen_at, language)], [t.expires, formatSessionDate(selected.expires_at, language)], [t.loginCount, String(selected.session_count || 1)], [t.loginIp, selected.ip_address || "—"], [t.lastIp, selected.last_ip_address || "—"]].map(([label, value]) => <div key={label} className="min-w-0">
              <dt className="text-[11px] text-muted-foreground">{label}</dt>
              <dd className="mt-1.5 break-words text-xs font-medium">{value}</dd>
            </div>)}
          </dl>
          <section className="border-t border-border/70 pt-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">{t.records}</h3>
              <Badge variant="outline">{records.length}</Badge>
            </div>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              {t.recordsHint} {t.minuteNote}
            </p>
            <ol className="mt-3 divide-y divide-border/60">
              {records.slice(0, recordCount).map((record) => <li key={record.id} className="py-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-medium">{formatSessionDate(record.created_at, language)}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <StatusBadge record={record} language={language} now={now} />
                      {record.is_current && <span className="text-[11px] text-primary">{t.sessionCurrent}</span>}
                    </div>
                  </div>
                  {actions && <Button
                    size="icon"
                    variant="ghost"
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                    disabled={disabled || loading}
                    aria-label={`${t.deleteRecord} · ${formatSessionDate(record.created_at, language)}`}
                    onClick={() => actions.removeRecord(selected, record)}
                  >
                    {pending === `record:${record.id}` ? <Loader2 className="animate-spin" /> : <Trash2 />}
                  </Button>}
                </div>
                <dl className="mt-3 space-y-1 text-[11px] text-muted-foreground">
                  <div className="flex flex-wrap justify-between gap-x-2">
                    <dt>{t.lastSeen}</dt>
                    <dd>{formatSessionDate(record.last_seen_at, language)}</dd>
                  </div>
                  <div className="flex flex-wrap justify-between gap-x-2">
                    <dt>{t.lastIp}</dt>
                    <dd className="break-all font-mono">{record.last_ip_address || record.ip_address || "—"}</dd>
                  </div>
                </dl>
                <details className="mt-2 text-[11px] text-muted-foreground">
                  <summary
                    className="cursor-pointer rounded py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {t.recordId}
                  </summary>
                  <p className="mt-1 break-all font-mono">{record.id}</p>
                </details>
              </li>)}
            </ol>
            {!records.length && <p className="py-6 text-xs text-muted-foreground">{t.noRecords}</p>}
            {recordCount < records.length && <Button
              size="sm"
              variant="outline"
              onClick={() => setRecordCount((value) => value + RECORDS_PER_PAGE)}
            >
              {t.more}
            </Button>}
          </section>
          <details className="rounded-xl border border-border/60 p-3">
            <summary
              className="cursor-pointer rounded text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t.technical}
            </summary>
            <dl className="mt-4 space-y-4 text-xs">
              <div>
                <dt className="text-muted-foreground">{t.deviceId}</dt>
                <dd className="mt-1 break-all font-mono text-[11px]">{selected.device_id || selected.id}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t.userAgent}</dt>
                <dd className="mt-1 break-all text-[11px] leading-5">{selected.user_agent || "—"}</dd>
              </div>
            </dl>
          </details>
          {actions && <p className="text-xs leading-5 text-muted-foreground">{t.dangerHint}</p>}
        </div>}
      </SideDrawer>
  );
}
