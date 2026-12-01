import { CircleAlert, Eye, KeyRound, LogOut, RefreshCw, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { useEffect, useState } from "react";

import { AccessNavigation, AccessWorkspace } from "@/components/common/AccessWorkspace";
import type { ConfirmFn } from "@/components/common/ConfirmDialog";
import { ChangePasswordDialog } from "@/components/security/ChangePasswordDialog";
import { DeviceDirectory } from "@/components/security/DeviceDirectory";
import { DeviceIcon } from "@/components/security/DeviceStatus";
import { TwoFactorSettings } from "@/components/security/TwoFactorSettings";
import { deviceInfo, hasValidLogin } from "@/components/security/session-utils";
import { useLoginDevices } from "@/components/security/useLoginDevices";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { formatTemplate, getMessages, localeFor, securityCopy, type AppLanguage } from "@/i18n";
import { useAuth } from "@/lib/auth";
import type { AuthUser } from "@/types/app";

type Props = { confirmAction: ConfirmFn; language: AppLanguage };

export function SecurityPage(props: Props) {
  const { user } = useAuth();
  return user && <SecurityCenter key={user.id} {...props} user={user} />;
}

function SecurityCenter({ confirmAction, language, user }: Props & { user: AuthUser }) {
  const t = securityCopy[language];
  const factor = getMessages(language).twoFactor;
  const { data, loading, load, updatedAt, error, isAdmin, actions, signOutOthers } = useLoginDevices(language, confirmAction);
  const [mode, setMode] = useState("overview");
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const now = Math.max(clock, updatedAt);
  const ownDevices = data?.sessions.filter((device) => device.user_id === user.id) ?? [];
  const active = ownDevices.filter((device) => hasValidLogin(device, now));
  const current = ownDevices.find((device) => device.is_current);
  const trusted = current?.records.some((record) => record.is_current && hasValidLogin(record, now));
  const others = active.filter((device) => !device.is_current).length;
  const directory = data ? <DeviceDirectory sessions={data.sessions} userId={user.id} isAdmin={isAdmin}
    language={language} now={now} loading={loading} actions={mode === "operate" ? actions : undefined} />
    : loading && <div className="access-panel p-5" role="status"><p className="text-sm text-muted-foreground">{t.loading}</p>
      <div className="mt-4 h-16 animate-pulse rounded-lg bg-muted/50" /></div>;

  return <AccessWorkspace title={t.title} actions={<>
    {updatedAt > 0 && <span className="hidden text-xs text-muted-foreground sm:block">
      {t.updated} {new Date(updatedAt).toLocaleTimeString(localeFor(language), { hour: "2-digit", minute: "2-digit" })}
    </span>}
    <Button variant="outline" size="sm" disabled={loading || Boolean(actions.pending)} onClick={() => void load()}>
      <RefreshCw className={loading ? "animate-spin" : ""} />{t.refresh}
    </Button>
  </>}>
    <Tabs value={mode} onValueChange={setMode}>
      <AccessNavigation label={t.title} items={[
        { value: "overview", label: t.overview, icon: Eye },
        { value: "operate", label: t.operations, icon: SlidersHorizontal },
      ]} />
      {error && <div role="alert" className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-destructive/25 bg-card p-4 text-sm">
        <CircleAlert className="size-4 shrink-0 text-destructive" />
        <div className="min-w-0 flex-1"><p>{data ? t.stale : t.loadFailed}</p><p className="mt-1 break-words text-xs text-muted-foreground">{error}</p></div>
        <Button size="sm" variant="outline" disabled={loading || Boolean(actions.pending)} onClick={() => void load()}>{t.retry}</Button>
      </div>}
      <TabsContent value="overview" className="mt-5">
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_17rem] xl:grid-cols-[minmax(0,1fr)_19rem]">
          <div className="min-w-0">{mode === "overview" && directory}</div>
          <aside className="access-panel p-5">
            <h2 className="access-panel-title">{t.myAccount}</h2>
            <p className="mt-1 break-words text-sm text-muted-foreground">{user.display_name || user.username}{user.display_name && ` · @${user.username}`}</p>
            <dl className="my-3 border-y border-border/65 py-2">
              <div className="access-summary-row"><dt>{t.activeDevices}</dt><dd className="tabular-nums">{data ? `${active.length} / ${data.max_devices_per_user}` : "—"}</dd></div>
              <div className="access-summary-row"><dt>{t.online}</dt><dd>{data ? active.filter((device) => device.is_online).length : "—"}</dd></div>
              <div className="access-summary-row"><dt>{factor.title}</dt><dd className="access-status" data-active={Boolean(user.two_factor_enabled)}>{user.two_factor_enabled ? factor.enabled : factor.disabled}</dd></div>
            </dl>
            <div className="flex items-center gap-3">
              <span className="access-token access-token-primary"><DeviceIcon userAgent={current?.user_agent ?? ""} /></span>
              <div className="min-w-0"><p className="text-xs text-muted-foreground">{t.currentDevice}</p>
                <p className="mt-0.5 break-words text-sm font-medium">{current ? deviceInfo(current.user_agent, t.unknownDevice).name : data ? t.noCurrent : "—"}</p>
                {current && <p className="break-all text-xs text-muted-foreground">{current.last_ip_address || current.ip_address}</p>}
              </div>
            </div>
            {data && <details className="mt-5 border-t border-border/65 pt-3 text-sm">
              <summary className="cursor-pointer rounded py-1 font-medium">{t.policyTitle}</summary>
              <ul className="mt-2 list-disc space-y-1.5 ps-4 text-xs leading-5 text-muted-foreground">
                <li>{formatTemplate(t.policyDevices, { count: data.max_devices_per_user })}</li>
                <li>{formatTemplate(t.policyDays, { count: data.max_lifetime_days })}</li>
                <li>{formatTemplate(t.policyRefresh, { count: data.refresh_token_days })}</li>
              </ul>
              <p className="mt-2 text-xs leading-5 text-muted-foreground">{t.policyHint}</p>
            </details>}
          </aside>
        </div>
      </TabsContent>
      {/* 切换到概览后保留双重验证流程，以便用户返回并保存只展示一次的恢复码。 */}
      <TabsContent value="operate" forceMount className="mt-5 data-[state=inactive]:hidden">
        <div className="grid items-start gap-5 xl:grid-cols-[22rem_minmax(0,1fr)]">
          <section className="access-panel p-5" aria-label={t.accountActions}>
            <div className="flex items-baseline justify-between gap-2"><h2 className="access-panel-title">{t.accountActions}</h2>
              <span className="truncate text-xs text-muted-foreground">@{user.username}</span></div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4">
              <h3 className="flex items-center gap-2 text-sm font-semibold"><KeyRound className="size-4 text-primary" />{t.passwordTitle}</h3>
              <Button size="sm" variant="outline" onClick={() => setPasswordOpen(true)}>{t.changePassword}</Button>
            </div>
            <TwoFactorSettings onChanged={load} />
            <div className="mt-5 border-t border-border/60 pt-4">
              <h3 className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck className="size-4 text-primary" />{t.otherDevices}</h3>
              <p className="my-2 text-xs leading-5 text-muted-foreground">{!data ? t.othersHint : !trusted ? t.noCurrentHint : others ? t.othersHint : t.othersEmpty}</p>
              <Button size="sm" variant="outline" onClick={signOutOthers} disabled={!trusted || !others || loading || Boolean(actions.pending)}>
                <LogOut />{t.signOutOthers}
              </Button>
            </div>
          </section>
          {mode === "operate" && directory}
        </div>
      </TabsContent>
    </Tabs>
    <ChangePasswordDialog open={passwordOpen} onClose={() => setPasswordOpen(false)} language={language} />
  </AccessWorkspace>;
}
