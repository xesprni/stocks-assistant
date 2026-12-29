import { TwoFactorCodeField } from "@/components/security/TwoFactorCodeField";
import { emptyTwoFactorInput, isCompleteTwoFactorInput, requiresTwoFactor, twoFactorError, type TwoFactorInput } from "@/components/security/two-factor-utils";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { useI18n } from "@/i18n/react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { KeyRound, Loader2, LogOut, ShieldCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/lib/auth";

export function ReauthDialog() {
  const { messages } = useI18n();
  const copy = messages.shell.reauth;
  const auth = useAuth();
  const [twoFactorCode, setTwoFactorCode] = useState(emptyTwoFactorInput);
  const [needsCode, setNeedsCode] = useState(false);
  const showCode = needsCode || Boolean(auth.user?.two_factor_enabled);
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const dialogRef = useRef<HTMLFormElement | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const titleId = useId();
  const open = Boolean(auth.reauthRequired && auth.user);
  useDialogFocus(open, dialogRef, () => {}, passwordInputRef);

  useEffect(() => {
    if (!auth.reauthRequired) {
      setPassword("");
      setTwoFactorCode(emptyTwoFactorInput());
      setNeedsCode(false);
      setError("");
    }
  }, [auth.reauthRequired, auth.user?.id]);

  if (!auth.reauthRequired || !auth.user) return null;

  async function authenticate(code: TwoFactorInput = twoFactorCode) {
    if (!password || pending.current || (showCode && !isCompleteTwoFactorInput(code))) return;
    pending.current = true;
    setSubmitting(true);
    setError("");
    try {
      await auth.reauthenticate(password, code.code.trim() || undefined);
      setTwoFactorCode(emptyTwoFactorInput());
      setNeedsCode(false);
      setPassword("");
    } catch (caught) {
      if (requiresTwoFactor(caught)) setNeedsCode(true);
      setError(twoFactorError(caught, messages.twoFactor));
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[1300] overflow-y-auto overscroll-contain grid place-items-center bg-background/70 p-4 backdrop-blur-sm">
      <form
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="apple-material-thick motion-panel w-full max-w-[420px] rounded-2xl border p-5"
        onSubmit={(event) => { event.preventDefault(); void authenticate(); }}
      >
        <div className="mb-4 flex items-start gap-3">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-primary/30 bg-primary/10 text-primary">
            <ShieldCheck className="size-4" />
          </div>
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-semibold">{copy.title}</h2>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              {copy.hint}
            </p>
          </div>
        </div>

        {auth.reauthMessage ? (
          <p className="mb-3 rounded-md border border-border/80 bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
            {auth.reauthMessage}
          </p>
        ) : null}

        <div className="space-y-3">
          <label className="block space-y-1.5 text-sm font-medium">
            <span>{copy.username}</span>
            <Input value={auth.user.username} disabled autoComplete="username" />
          </label>
          <label className="block space-y-1.5 text-sm font-medium">
            <span>{copy.password}</span>
            <Input
              ref={passwordInputRef}
              disabled={submitting}
              autoFocus
              autoComplete="current-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          {showCode && <TwoFactorCodeField value={twoFactorCode}
            onChange={(code) => { if (code.method !== twoFactorCode.method) setError(""); setTwoFactorCode(code); }}
            onComplete={(code) => { void authenticate(code); }} disabled={submitting} />}
        </div>

        {error ? <p role="alert" className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p> : null}

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={auth.logout} disabled={submitting}>
            <LogOut />
            {copy.logout}
          </Button>
          <Button type="submit" disabled={submitting || !password || (showCode && !isCompleteTwoFactorInput(twoFactorCode))}>
            {submitting ? <Loader2 className="animate-spin" /> : <KeyRound />}
            {copy.continue}
          </Button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
