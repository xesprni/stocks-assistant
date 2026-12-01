import { useId, useState } from "react";

import { Field } from "@/components/common/Field";
import { PasswordInput } from "@/components/security/PasswordInput";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ApiHttpError, createUser, updateUser } from "@/lib/api";
import type { AuthUser, UserUpdateRequest } from "@/types/app";
import { EditorDrawer } from "./EditorDrawer";
import { roleLabel, type UserCopy } from "./management";

export function UserEditor({ user, currentId, names, accounts, copy, onSaved, onClose }: {
  user?: AuthUser;
  currentId: string;
  names: string[];
  accounts: AuthUser[];
  copy: UserCopy;
  onSaved: (user: AuthUser) => void;
  onClose: () => void;
}) {
  const isSelf = user?.id === currentId;
  const [username, setUsername] = useState(user?.username ?? "");
  const [displayName, setDisplayName] = useState(user?.display_name ?? "");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [resetPassword, setResetPassword] = useState(false);
  const [roles, setRoles] = useState<string[]>(user?.roles ?? (names.includes("user") ? ["user"] : []));
  const [active, setActive] = useState(user?.is_active ?? true);
  const id = useId();
  const showPasswordField = !user || resetPassword;
  const passwordLength = Array.from(password).length;
  const usernameLength = Array.from(username.trim()).length;
  const passwordValid = !showPasswordField || (passwordLength >= 8 && passwordLength <= 256);
  const usernameTaken = !user && accounts.some((item) => item.username === username.trim());
  const rolesChanged = user && (roles.length !== user.roles.length || roles.some((role) => !user.roles.includes(role)));
  const dirty = !user || displayName.trim() !== user.display_name || active !== user.is_active || rolesChanged || resetPassword;
  const usernameValid = Boolean(user) || (usernameLength >= 3 && usernameLength <= 64 && !usernameTaken);
  const rolesValid = roles.length > 0 || Boolean(user && !rolesChanged);
  const canSave = Boolean(dirty && passwordValid && usernameValid && rolesValid);

  async function save() {
    if (user) {
      const patch: UserUpdateRequest = {};
      if (displayName.trim() !== user.display_name) patch.display_name = displayName.trim();
      if (!isSelf && active !== user.is_active) patch.is_active = active;
      if (!isSelf && rolesChanged) patch.roles = roles;
      if (!isSelf && !user.two_factor_enabled && resetPassword) patch.password = password;
      onSaved(await updateUser(user.id, patch));
    } else {
      const payload = { username: username.trim(), display_name: displayName.trim(), password, roles, is_active: active };
      try {
        onSaved(await createUser(payload));
      } catch (error) {
        if (error instanceof ApiHttpError && error.status === 409) throw new Error(copy.duplicateUser);
        throw error;
      }
    }
  }
  const passwordField = <div className="space-y-2">
    <label htmlFor={id} className="text-sm font-medium">{user ? copy.newPassword : copy.password}</label>
    <PasswordInput id={id} fieldLabel={user ? copy.newPassword : copy.password} value={password} visible={showPassword}
      onToggle={() => setShowPassword(!showPassword)} onChange={(event) => setPassword(event.target.value)}
      autoComplete="new-password" aria-describedby={`${id}-hint`} required />
    <p id={`${id}-hint`} className="text-xs text-muted-foreground">{copy.passwordHint}</p>
  </div>;

  return <EditorDrawer title={user ? copy.editUser : copy.newUser} subtitle={user && `@${user.username}`}
    submitLabel={user ? copy.save : copy.create} canSave={canSave} onSave={save} onClose={onClose} copy={copy}>
    {!user && <Field label={copy.username} description={copy.usernameHint} error={usernameTaken ? copy.duplicateUser : undefined}>
      <Input required value={username} autoComplete="off" maxLength={64} onChange={(event) => setUsername(event.target.value)} />
    </Field>}
    <Field label={copy.displayName}>
      <Input value={displayName} maxLength={120} onChange={(event) => setDisplayName(event.target.value)} />
    </Field>
    {!user && passwordField}
    <fieldset className="space-y-2 border-t border-border/70 pt-4" disabled={isSelf}>
      <legend className="text-sm font-semibold">{copy.roles}</legend>
      <div className="flex flex-wrap gap-2">
        {names.map((name) => <label key={name} className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-border/75 px-3 text-sm has-[:checked]:border-primary/40 has-[:checked]:bg-primary/5">
          <input type="checkbox" className="size-4 accent-primary" checked={roles.includes(name)}
            onChange={(event) => setRoles(event.target.checked ? [...roles, name] : roles.filter((role) => role !== name))} />
          {roleLabel(name, copy)}
        </label>)}
      </div>
      {!roles.length && !isSelf && <p className="text-xs text-muted-foreground">{copy.chooseRoles}</p>}
    </fieldset>
    <div className="flex items-center justify-between gap-3">
      <label htmlFor={`${id}-active`} className="text-sm font-medium">{copy.allowLogin}</label>
      <Switch id={`${id}-active`} checked={active} disabled={isSelf} onCheckedChange={setActive} />
    </div>
    {isSelf && <p className="text-xs leading-5 text-muted-foreground">{copy.selfHint}</p>}
    {user && !isSelf && <div className="space-y-3 border-t border-border/70 pt-4">
      {user.two_factor_enabled ? <p className="text-xs leading-5 text-muted-foreground">{copy.passwordProtected}</p> : <>
        <Button size="sm" variant="outline" type="button" aria-expanded={resetPassword} onClick={() => {
          setResetPassword(!resetPassword); setPassword(""); setShowPassword(false);
        }}>{resetPassword ? copy.cancelReset : copy.resetPassword}</Button>
        {resetPassword && passwordField}
      </>}
    </div>}
  </EditorDrawer>;
}
