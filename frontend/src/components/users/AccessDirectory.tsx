import { Pencil, ShieldCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { formatTemplate } from "@/i18n";
import { useI18n } from "@/i18n/react";
import type { RoleInfo, RoleListResponse } from "@/types/app";
import { permissionLabel, roleLabel, type UserCopy } from "./management";

export function RoleDirectory({ catalog, copy, onEdit }: {
  catalog: RoleListResponse;
  copy: UserCopy;
  onEdit: (role: RoleInfo) => void;
}) {
  return <section className="access-panel" aria-label={copy.roleDirectory}>
    <div className="access-panel-head"><h2 className="access-panel-title">{copy.roleDirectory}
      <span className="access-panel-count">{catalog.roles.length}</span></h2></div>
    {catalog.roles.length ? <table className="access-table" aria-label={copy.roleDirectory}>
      <thead><tr><th scope="col" className="w-[42%]">{copy.role}</th><th scope="col">{copy.type}</th>
        <th scope="col">{copy.permissions}</th><th scope="col" className="w-[14%]"><span className="sr-only">{copy.edit}</span></th></tr></thead>
      <tbody>{catalog.roles.map((role) => <tr key={role.id}>
        <td><div className="flex items-center gap-3"><span className="access-token"><ShieldCheck className="size-5" aria-hidden="true" /></span>
          <div className="min-w-0"><p className="font-semibold">{roleLabel(role.name, copy)}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{role.builtin && role.description === `Built-in ${role.name} role` ? role.name : role.description}</p>
          </div></div></td>
        <td>{role.builtin ? copy.builtin : copy.custom}</td>
        <td>{role.permissions.includes("*") ? copy.allPermissions : formatTemplate(copy.permissionCount, { count: role.permissions.length })}</td>
        <td><Button variant="ghost" size="sm" className="text-primary" aria-label={`${copy.editRole} · ${role.name}`}
          onClick={() => onEdit(role)}><Pencil />{copy.edit}</Button></td>
      </tr>)}</tbody>
    </table> : <p className="access-empty">{copy.noRoles}</p>}
  </section>;
}

export function PageDirectory({ catalog, copy, onEdit }: {
  catalog: RoleListResponse;
  copy: UserCopy;
  onEdit: (page: string, label: string, permission: string) => void;
}) {
  const { messages } = useI18n();
  const pages = Object.entries(catalog.page_permissions ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const nav = messages.ui.nav;
  return <section className="access-panel" aria-label={copy.pageDirectory}>
    <div className="access-panel-head"><div><h2 className="access-panel-title">{copy.pageDirectory}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{copy.pageHint}</p></div></div>
    {pages.length ? <table className="access-table" aria-label={copy.pageDirectory}>
      <thead><tr><th scope="col" className="w-[38%]">{copy.page}</th><th scope="col">{copy.requiredPermission}</th>
        <th scope="col" className="w-[14%]"><span className="sr-only">{copy.edit}</span></th></tr></thead>
      <tbody>{pages.map(([page, permission]) => {
        const label = Object.prototype.hasOwnProperty.call(nav, page) ? nav[page as keyof typeof nav][0] : page;
        return <tr key={page}>
          <td className="font-semibold">{label}</td>
          <td><p>{permissionLabel(permission, copy, catalog.permissions)}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{permission}</p></td>
          <td><Button variant="ghost" size="sm" className="text-primary" aria-label={`${copy.editPage} · ${label}`}
            onClick={() => onEdit(page, label, permission)}><Pencil />{copy.edit}</Button></td>
        </tr>;
      })}</tbody>
    </table> : <p className="access-empty">{copy.noPages}</p>}
  </section>;
}
