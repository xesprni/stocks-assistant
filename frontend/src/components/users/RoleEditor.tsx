import { useState } from "react";

import { AccessSearch } from "@/components/common/AccessWorkspace";
import { Field } from "@/components/common/Field";
import { Input } from "@/components/ui/input";
import { ApiHttpError, savePagePermission, saveRole } from "@/lib/api";
import type { RoleInfo, RoleListResponse } from "@/types/app";
import { EditorDrawer } from "./EditorDrawer";
import { permissionLabel, roleLabel, type UserCopy } from "./management";

export function RoleEditor({ role, catalog, copy, onSaved, onClose }: {
  role?: RoleInfo;
  catalog: RoleListResponse;
  copy: UserCopy;
  onSaved: (role: RoleInfo) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [grants, setGrants] = useState(role?.permissions ?? []);
  const wildcard = grants.includes("*");
  const nameTaken = !role && catalog.roles.some((item) => item.name === name.trim());
  const dirty = !role || role.description !== description.trim() || role.permissions.length !== grants.length
    || grants.some((key) => !role.permissions.includes(key));
  const keys = Object.keys(catalog.permissions).sort();
  const groups = [
    { label: copy.viewPermissions, keys: keys.filter((key) => key.endsWith(":read")) },
    { label: copy.actionPermissions, keys: keys.filter((key) => key !== "*" && !key.endsWith(":read")) },
  ];
  function toggle(key: string, checked: boolean) {
    setGrants(checked ? [...grants, key] : grants.filter((grant) => grant !== key));
  }
  async function save() {
    const payload = { name: name.trim(), description: description.trim(), permissions: grants };
    try {
      onSaved(await saveRole(payload.name, payload, { createOnly: !role }));
    } catch (error) {
      if (!role && error instanceof ApiHttpError && error.status === 409) throw new Error(copy.duplicateRole);
      throw error;
    }
  }
  return <EditorDrawer title={role ? copy.editRole : copy.newRole} subtitle={role && roleLabel(role.name, copy)}
    canSave={dirty && Array.from(name.trim()).length >= 2 && !nameTaken} onSave={save} onClose={onClose} copy={copy}
    submitLabel={role ? copy.save : copy.create}>
    <Field label={copy.roleName} error={nameTaken ? copy.duplicateRole : undefined}>
      <Input value={name} disabled={Boolean(role)} required minLength={2} maxLength={64} onChange={(event) => setName(event.target.value)} />
    </Field>
    <Field label={copy.description}><Input value={description} maxLength={240} onChange={(event) => setDescription(event.target.value)} /></Field>
    {keys.includes("*") && <label className="flex min-h-11 items-center gap-3 rounded-lg bg-muted/45 px-3 text-sm font-semibold">
      <input type="checkbox" className="size-4 accent-primary" checked={wildcard} onChange={(event) => toggle("*", event.target.checked)} />
      {copy.allPermissions}
    </label>}
    {groups.filter((group) => group.keys.length).map((group) => <fieldset key={group.label} disabled={wildcard} className="min-w-0">
      <legend className="mb-2 text-sm font-semibold">{group.label}</legend>
      <div className="divide-y divide-border/55 border-y border-border/60">
        {group.keys.map((key) => <label key={key} className="flex min-h-11 items-center gap-3 py-2 text-sm">
          <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={wildcard || grants.includes(key)}
            onChange={(event) => toggle(key, event.target.checked)} />
          <span className="min-w-0 flex-1">{permissionLabel(key, copy, catalog.permissions)}</span>
          <span className="break-all text-end text-xs text-muted-foreground">{key}</span>
        </label>)}
      </div>
    </fieldset>)}
  </EditorDrawer>;
}

export function PageAccessEditor({ page, pageLabel, current, catalog, copy, onSaved, onClose }: {
  page: string;
  pageLabel: string;
  current: string;
  catalog: RoleListResponse;
  copy: UserCopy;
  onSaved: (catalog: RoleListResponse) => void;
  onClose: () => void;
}) {
  const [permission, setPermission] = useState(current);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const options = Object.keys(catalog.permissions).sort().map((key) => ({
    key, label: permissionLabel(key, copy, catalog.permissions),
  })).filter(({ key, label }) => `${key} ${label}`.toLocaleLowerCase().includes(needle));
  async function save() {
    onSaved(await savePagePermission(page, { permission }));
  }
  return <EditorDrawer title={copy.editPage} subtitle={pageLabel} submitLabel={copy.save}
    canSave={Boolean(permission) && permission !== current} onSave={save} onClose={onClose} copy={copy}>
    <AccessSearch label={copy.searchPermissions} value={query} onChange={setQuery} />
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-semibold">{copy.requiredPermission}</legend>
      <div className="divide-y divide-border/60 border-y border-border/60">
        {options.map(({ key, label }) => <label key={key} className="flex min-h-11 cursor-pointer items-center gap-3 py-2.5 text-sm">
          <input type="radio" name="page-permission" value={key} checked={permission === key}
            className="size-4 shrink-0 accent-primary" onChange={() => setPermission(key)} />
          <span className="min-w-0"><span className="block font-medium">{label}</span>
            <span className="block break-all text-xs text-muted-foreground">{key}</span></span>
        </label>)}
      </div>
      {!options.length && <p role="status" className="py-4 text-sm text-muted-foreground">{copy.noMatchingPermissions}</p>}
    </fieldset>
  </EditorDrawer>;
}
