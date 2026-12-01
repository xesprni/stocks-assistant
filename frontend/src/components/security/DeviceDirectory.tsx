import { ArrowDownWideNarrow, ArrowUpWideNarrow, ChevronRight } from "lucide-react";
import { useState } from "react";

import { AccessSearch } from "@/components/common/AccessWorkspace";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { formatTemplate, securityCopy, type AppLanguage } from "@/i18n";
import type { LoginSession } from "@/types/app";
import { DeviceDetails } from "./DeviceDetails";
import { DeviceIcon, StatusBadge } from "./DeviceStatus";
import { dateValue, deviceInfo, formatSessionDate, hasValidLogin, relativeSessionDate, sessionKey } from "./session-utils";
import type { DeviceActions } from "./useLoginDevices";

const DEVICES_PER_PAGE = 12;

export function DeviceDirectory({ sessions, userId, isAdmin, language, now, loading, actions }: {
  sessions: LoginSession[];
  userId: string;
  isAdmin: boolean;
  language: AppLanguage;
  now: number;
  loading: boolean;
  actions?: DeviceActions;
}) {
  const t = securityCopy[language];
  const [owner, setOwner] = useState("mine");
  const [status, setStatus] = useState("active");
  const [query, setQuery] = useState("");
  const [oldestFirst, setOldestFirst] = useState(false);
  const [limit, setLimit] = useState(DEVICES_PER_PAGE);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const owners = new Map<string, string>();
  if (isAdmin) {
    for (const device of sessions) {
      if (device.user_id !== userId) owners.set(device.user_id, device.display_name ? `${device.display_name} (@${device.username})` : device.username || t.unknownOwner);
    }
  }
  const showOwner = isAdmin && owner !== "mine";
  const scoped = sessions.filter((device) => showOwner ? owner === "all" || owner === `user:${device.user_id}` : device.user_id === userId);
  const active = scoped.filter((device) => hasValidLogin(device, now)).length;
  const online = scoped.filter((device) => device.is_online && hasValidLogin(device, now)).length;
  const counts = { all: scoped.length, active, online, history: scoped.length - active };
  const needle = query.trim().toLocaleLowerCase();
  const matches = scoped.filter((device) => {
    const valid = hasValidLogin(device, now);
    if (status === "active" && !valid || status === "history" && valid || status === "online" && !(valid && device.is_online)) return false;
    return [deviceInfo(device.user_agent, t.unknownDevice).name, device.user_agent, device.ip_address, device.last_ip_address,
      ...(showOwner ? [device.display_name, device.username] : [])].join(" ").toLocaleLowerCase().includes(needle);
  }).sort((a, b) => {
    const delta = dateValue(b.last_seen_at) - dateValue(a.last_seen_at);
    return Number(b.is_current) - Number(a.is_current) || (oldestFirst ? -delta : delta) || sessionKey(a).localeCompare(sessionKey(b));
  });
  const selected = scoped.find((device) => sessionKey(device) === selectedKey);
  const rowLabel = actions ? t.manageDevice : t.details;

  return <section className="access-panel" aria-label={actions ? t.deviceActions : t.devicesTitle}>
    <div className="access-panel-head">
      <h2 className="access-panel-title">{actions ? t.deviceActions : t.devicesTitle}</h2>
      {isAdmin && <Select aria-label={t.ownerFilter} className="w-full sm:w-48" value={owner}
        onValueChange={(value) => { setOwner(value); setSelectedKey(null); setLimit(DEVICES_PER_PAGE); }}
        options={[{ value: "mine", label: t.myDevices }, { value: "all", label: t.allUsers },
          ...[...owners].sort((a, b) => a[1].localeCompare(b[1])).map(([id, label]) => ({ value: `user:${id}`, label }))]} />}
    </div>
    <div className="access-tools">
      <AccessSearch label={showOwner ? t.adminSearch : t.search} value={query} onChange={(value) => { setQuery(value); setLimit(DEVICES_PER_PAGE); }} />
      <Select aria-label={t.status} className="min-w-32 max-sm:flex-1" value={status}
        onValueChange={(value) => { setStatus(value); setLimit(DEVICES_PER_PAGE); }}
        options={([["active", t.active], ["online", t.online], ["history", t.history], ["all", t.all]] as const)
          .map(([key, label]) => ({ value: key, label: `${label} (${counts[key]})` }))} />
      <Button variant="outline" size="icon" aria-label={`${t.sort} · ${oldestFirst ? t.oldestFirst : t.recentFirst}`}
        title={oldestFirst ? t.oldestFirst : t.recentFirst} aria-pressed={oldestFirst}
        onClick={() => { setOldestFirst(!oldestFirst); setLimit(DEVICES_PER_PAGE); }}>
        {oldestFirst ? <ArrowUpWideNarrow /> : <ArrowDownWideNarrow />}
      </Button>
    </div>
    {matches.length ? <>
      <table className="access-table" aria-label={actions ? t.deviceActions : t.devicesTitle}>
        <thead><tr><th scope="col" className="w-[39%]">{t.device}</th><th scope="col" className="w-[24%]">{t.activity}</th>
          <th scope="col">{t.status}</th><th scope="col" className="w-[15%]"><span className="sr-only">{rowLabel}</span></th></tr></thead>
        <tbody>{matches.slice(0, limit).map((device) => {
          const name = deviceInfo(device.user_agent, t.unknownDevice).name;
          return <tr key={sessionKey(device)}>
            <td><div className="flex min-w-0 items-center gap-2.5">
              <span className={`access-token ${device.is_current ? "access-token-primary" : ""}`}><DeviceIcon userAgent={device.user_agent} /></span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span className="font-semibold">{name}</span>
                  {device.is_current && <span className="text-xs text-primary">{t.currentDevice}</span>}
                </div>
                <p className="mt-0.5 break-all text-xs text-muted-foreground">
                  {showOwner && `${device.display_name || device.username || t.unknownOwner} · `}{device.last_ip_address || device.ip_address || "—"}
                </p>
              </div>
            </div></td>
            <td className="text-muted-foreground"><span className="me-1 sm:hidden">{t.activity}</span>
              <time dateTime={device.last_seen_at} title={formatSessionDate(device.last_seen_at, language)}>{relativeSessionDate(device.last_seen_at, language, now)}</time>
            </td>
            <td className="access-row-status"><StatusBadge record={device} language={language} now={now} /></td>
            <td><Button size="sm" variant="ghost" className="text-primary" aria-label={`${rowLabel} · ${name}${showOwner ? ` · ${device.username}` : ""}`}
              onClick={() => setSelectedKey(sessionKey(device))}>{actions ? t.manage : t.view}<ChevronRight className="!size-3.5" /></Button></td>
          </tr>;
        })}</tbody>
      </table>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-5 py-3">
        <p role="status" className="text-xs text-muted-foreground">{formatTemplate(t.showing, { shown: Math.min(matches.length, limit), total: matches.length })}</p>
        {matches.length > limit && <Button variant="outline" size="sm" onClick={() => setLimit(limit + DEVICES_PER_PAGE)}>{t.more}</Button>}
      </div>
    </> : <div className="access-empty" role="status">
      <p>{!scoped.length ? t.empty : needle ? t.noResults : status === "history" ? t.noHistory : status === "active" ? t.noActive : t.noResults}</p>
      {scoped.length > 0 && <Button className="mt-3" variant="outline" size="sm"
        onClick={() => { setQuery(""); setStatus("all"); setLimit(DEVICES_PER_PAGE); }}>{t.showAll}</Button>}
    </div>}
    <DeviceDetails key={selectedKey} selected={selected} language={language} now={now} actions={actions} loading={loading} onClose={() => setSelectedKey(null)} />
  </section>;
}
