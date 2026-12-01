import { Pencil } from "lucide-react";
import { useState } from "react";

import { AccessSearch } from "@/components/common/AccessWorkspace";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { useI18n } from "@/i18n/react";
import type { AuthUser } from "@/types/app";
import { roleLabel, type UserCopy } from "./management";

export function AccountDirectory({ accounts, names, currentId, copy, onEdit }: {
  accounts: AuthUser[];
  names: string[];
  currentId: string;
  copy: UserCopy;
  onEdit: (user: AuthUser) => void;
}) {
  const { date } = useI18n();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [role, setRole] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const filtered = accounts.filter((user) =>
    (status === "all" || user.is_active === (status === "active"))
    && (!role || user.roles.includes(role))
    && [user.username, user.display_name].some((value) => value?.toLocaleLowerCase().includes(needle)));
  return <section className="access-panel" aria-label={copy.directory}>
    <div className="access-panel-head"><h2 className="access-panel-title">{copy.directory}
      <span className="access-panel-count" aria-live="polite">{filtered.length === accounts.length ? accounts.length : `${filtered.length} / ${accounts.length}`}</span>
    </h2></div>
    <div className="access-tools">
      <AccessSearch label={copy.search} value={query} onChange={setQuery} />
      <Select aria-label={copy.role} className="min-w-28 max-sm:flex-1 sm:w-40" value={role} onValueChange={setRole}
        options={[{ value: "", label: copy.allRoles }, ...names.map((name) => ({ value: name, label: roleLabel(name, copy) }))]} />
      <Select aria-label={copy.status} className="min-w-28 max-sm:flex-1 sm:w-32" value={status} onValueChange={setStatus}
        options={[{ value: "all", label: copy.allStatuses }, { value: "active", label: copy.active }, { value: "disabled", label: copy.disabled }]} />
    </div>
    {filtered.length ? <table className="access-table" aria-label={copy.directory}>
      <thead><tr><th scope="col" className="w-[31%]">{copy.account}</th><th scope="col" className="w-[23%]">{copy.roles}</th>
        <th scope="col">{copy.status}</th><th scope="col" className="w-[22%]">{copy.lastLogin}</th>
        <th scope="col" className="w-[12%]"><span className="sr-only">{copy.edit}</span></th></tr></thead>
      <tbody>{filtered.map((user) => {
        const label = user.display_name || user.username;
        const lastLogin = Date.parse(user.last_login_at ?? "");
        return <tr key={user.id}>
          <td><div className="flex min-w-0 items-center gap-3">
            <span aria-hidden="true" className={`access-token rounded-full font-semibold ${user.id === currentId ? "access-token-primary" : ""}`}>{Array.from(label)[0]?.toLocaleUpperCase()}</span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2"><span className="font-semibold">{label}</span>
                {user.id === currentId && <span className="text-xs text-primary">{copy.current}</span>}</div>
              {user.display_name && <p className="mt-0.5 break-all text-xs text-muted-foreground">@{user.username}</p>}
            </div>
          </div></td>
          <td><div className="flex flex-wrap gap-1.5">{user.roles.map((name) => <Badge key={name} variant="muted">{roleLabel(name, copy)}</Badge>)}</div></td>
          <td className="access-row-status"><span className="access-status" data-active={user.is_active}>{user.is_active ? copy.active : copy.disabled}</span></td>
          <td className="text-xs text-muted-foreground">{Number.isFinite(lastLogin)
            ? <><span className="me-1 sm:hidden">{copy.lastLogin}</span><time dateTime={user.last_login_at ?? undefined}>
              {date(lastLogin, { year: "numeric", month: "short", day: "numeric" })}
            </time></> : copy.never}</td>
          <td><Button size="sm" variant="ghost" className="text-primary" aria-label={`${copy.editUser} · ${user.username}`}
            onClick={() => onEdit(user)}><Pencil />{copy.edit}</Button></td>
        </tr>;
      })}</tbody>
    </table> : <div className="access-empty" role="status"><p>{accounts.length ? copy.noMatches : copy.noUsers}</p>
      {accounts.length > 0 && <Button size="sm" variant="outline" className="mt-3" onClick={() => { setQuery(""); setRole(""); setStatus("all"); }}>{copy.clearFilters}</Button>}
    </div>}
  </section>;
}
