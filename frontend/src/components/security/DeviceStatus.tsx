import { Laptop, Smartphone, Tablet } from "lucide-react";

import { securityCopy, type AppLanguage } from "@/i18n";
import type { LoginRecord } from "@/types/app";
import { dateValue, deviceInfo, hasValidLogin } from "./session-utils";

export function DeviceIcon({ userAgent }: { userAgent: string }) {
  const { kind } = deviceInfo(userAgent, "");
  const Icon = kind === "phone" ? Smartphone : kind === "tablet" ? Tablet : Laptop;
  return <Icon aria-hidden="true" className="size-5" />;
}

export function StatusBadge({ record, language, now }: { record: LoginRecord; language: AppLanguage; now: number }) {
  const t = securityCopy[language];
  const active = hasValidLogin(record, now);
  const expired = !record.revoked_at && dateValue(record.expires_at) <= now;
  return <span className="access-status" data-active={active} data-online={active && record.is_online}>
    {active ? (record.is_online ? t.online : t.active) : (expired ? t.expired : t.inactive)}
  </span>;
}
