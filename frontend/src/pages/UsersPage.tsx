import { CircleAlert, PanelsTopLeft, Plus, RefreshCw, ShieldCheck, UserPlus, Users } from "lucide-react";
import { useState } from "react";

import { AccessNavigation, AccessWorkspace } from "@/components/common/AccessWorkspace";
import { useToast } from "@/components/common/Toast";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { AccountDirectory } from "@/components/users/AccountDirectory";
import { PageDirectory, RoleDirectory } from "@/components/users/AccessDirectory";
import { PageAccessEditor, RoleEditor } from "@/components/users/RoleEditor";
import { UserEditor } from "@/components/users/UserEditor";
import { useDirectoryResource } from "@/components/users/management";
import { getMessages, type AppLanguage } from "@/i18n";
import { listRoles, listUsers } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { AuthUser, RoleInfo } from "@/types/app";

type Editor =
  | { kind: "user"; user?: AuthUser }
  | { kind: "role"; role?: RoleInfo }
  | { kind: "page"; page: string; label: string; permission: string };

export function UsersPage({ language }: { language: AppLanguage }) {
  const auth = useAuth();
  const admin = Boolean(auth.user?.roles.includes("admin"));
  const users = admin || auth.can("users:manage");
  const roles = admin || auth.can("roles:manage");
  return auth.user && <ManagementWorkspace key={`${auth.user.id}:${users}:${roles}`} user={auth.user}
    canManageUsers={users} canManageRoles={roles} language={language} />;
}

function ManagementWorkspace({ user, canManageUsers, canManageRoles, language }: {
  user: AuthUser;
  canManageUsers: boolean;
  canManageRoles: boolean;
  language: AppLanguage;
}) {
  const copy = getMessages(language).users;
  const { refreshUser } = useAuth();
  const { showToast } = useToast();
  const [tab, setTab] = useState(canManageUsers ? "accounts" : "roles");
  const [editor, setEditor] = useState<Editor | null>(null);
  const viewingAccounts = tab === "accounts";
  const accounts = useDirectoryResource(canManageUsers && viewingAccounts, listUsers, copy.loadFailed);
  const roles = useDirectoryResource(canManageRoles && !viewingAccounts, listRoles, copy.loadFailed);
  const resource = viewingAccounts ? accounts : roles;
  const items = [
    ...(canManageUsers ? [{ value: "accounts", label: copy.accounts, icon: Users }] : []),
    ...(canManageRoles ? [{ value: "roles", label: copy.roles, icon: ShieldCheck }, { value: "pages", label: copy.pages, icon: PanelsTopLeft }] : []),
  ];
  // 兼容尚未返回角色目录的后端，编辑旧账号时也保留其已分配的角色。
  const accountList = accounts.data?.users ?? [];
  const names = [...new Set([...(accounts.data?.role_names ?? ["user", "readonly", "admin"]),
    ...accountList.flatMap((account) => account.roles)])];
  const busy = resource.loading || Boolean(editor);
  function notice(message: string) {
    showToast({ kind: "success", message });
  }
  function refreshAccess() {
    void refreshUser().catch(() => showToast({ kind: "error", message: copy.refreshAccountFailed }));
  }
  function userSaved(updated: AuthUser) {
    const creating = editor?.kind === "user" && !editor.user;
    accounts.commit((last) => {
      const users = creating ? [...last.users, updated] : last.users.map((item) => item.id === updated.id ? updated : item);
      return { ...last, users, total: users.length };
    });
    notice(creating ? copy.userCreated : copy.userSaved);
    if (updated.id === user.id) refreshAccess();
  }
  function roleSaved(saved: RoleInfo) {
    roles.commit((last) => {
      const found = last.roles.some((role) => role.id === saved.id);
      return { ...last, roles: found ? last.roles.map((role) => role.id === saved.id ? saved : role) : [...last.roles, saved] };
    });
    notice(copy.roleSaved);
    if (user.roles.includes(saved.name)) refreshAccess();
  }

  return <AccessWorkspace title={copy.title} actions={items.length > 0 && <>
    <Button variant="outline" size="sm" disabled={busy} onClick={() => void resource.reload()}>
      <RefreshCw className={resource.loading ? "animate-spin" : ""} />{copy.refresh}
    </Button>
    {viewingAccounts && <Button size="sm" disabled={busy || !accounts.data} onClick={() => setEditor({ kind: "user" })}><UserPlus />{copy.newUser}</Button>}
    {tab === "roles" && <Button size="sm" disabled={busy || !roles.data} onClick={() => setEditor({ kind: "role" })}><Plus />{copy.newRole}</Button>}
  </>}>
    {items.length ? <Tabs value={tab} onValueChange={setTab}>
      <AccessNavigation label={copy.title} items={items} />
      {resource.error && <div role="alert" className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-card p-4 text-sm">
        <CircleAlert className="size-4 shrink-0 text-destructive" />
        <p className="min-w-0 flex-1 break-words">{resource.error}</p>
        <Button size="sm" variant="outline" onClick={() => void resource.reload()} disabled={busy}>{copy.retry}</Button>
      </div>}
      {resource.loading && !resource.data && <div className="access-panel mt-5 p-5" role="status">
        <p className="text-sm text-muted-foreground">{copy.loading}</p><div className="mt-4 h-14 animate-pulse rounded-md bg-muted/45" />
      </div>}
      {canManageUsers && <TabsContent value="accounts" className="mt-5">
        {accounts.data && <AccountDirectory accounts={accountList} names={names} currentId={user.id} copy={copy}
          onEdit={(account) => setEditor({ kind: "user", user: account })} />}
      </TabsContent>}
      {canManageRoles && <>
        <TabsContent value="roles" className="mt-5">{roles.data && <RoleDirectory catalog={roles.data} copy={copy}
          onEdit={(role) => setEditor({ kind: "role", role })} />}</TabsContent>
        <TabsContent value="pages" className="mt-5">{roles.data && <PageDirectory catalog={roles.data} copy={copy}
          onEdit={(page, label, permission) => setEditor({ kind: "page", page, label, permission })} />}</TabsContent>
      </>}
    </Tabs> : <p className="access-empty">{copy.noAccess}</p>}

    {editor?.kind === "user" && canManageUsers && <UserEditor key={editor.user?.id ?? "create"} user={editor.user} accounts={accountList}
      currentId={user.id} names={names} copy={copy} onSaved={userSaved} onClose={() => setEditor(null)} />}
    {editor?.kind === "role" && canManageRoles && roles.data && <RoleEditor key={editor.role?.id ?? "create"} role={editor.role}
      catalog={roles.data} copy={copy} onSaved={roleSaved} onClose={() => setEditor(null)} />}
    {editor?.kind === "page" && canManageRoles && roles.data && <PageAccessEditor page={editor.page} pageLabel={editor.label}
      current={editor.permission} catalog={roles.data} copy={copy} onClose={() => setEditor(null)}
      onSaved={(updated) => { roles.commit(() => updated); notice(copy.pageSaved); refreshAccess(); }} />}
  </AccessWorkspace>;
}
