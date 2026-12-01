import { useI18n } from "@/i18n/react";
import { MarketClock } from "@/components/auth/MarketClock";
import { PasswordInput } from "@/components/security/PasswordInput";
import { TwoFactorCodeField } from "@/components/security/TwoFactorCodeField";
import { emptyTwoFactorInput, isCompleteTwoFactorInput, requiresTwoFactor, twoFactorError, type TwoFactorInput } from "@/components/security/two-factor-utils";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/lib/auth";
import { observeVisualViewport } from "@/lib/shell-layout";

export function AuthPage() {
  const auth = useAuth();
  const { messages } = useI18n();
  const copy = messages.auth;
  const id = useId();
  const pending = useRef(false);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const [twoFactorCode, setTwoFactorCode] = useState(emptyTwoFactorInput);
  const [needsCode, setNeedsCode] = useState(false);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [confirmTouched, setConfirmTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const isSetup = auth.setupRequired;
  const title = isSetup ? copy.setupTitle : copy.loginTitle;
  const subtitle = isSetup ? copy.setupHint : copy.loginHint;
  const confirmMismatch = isSetup && confirmTouched && Boolean(confirm) && password !== confirm;
  const passwordLength = Array.from(password).length;
  const ready = Boolean(username.trim()) && (isSetup
    ? passwordLength >= 8 && passwordLength <= 256 && password === confirm
    : password.length >= 8);
  const disabled = submitting || !ready || (!isSetup && needsCode && !isCompleteTwoFactorInput(twoFactorCode));

  useLayoutEffect(() => {
    const area = scrollAreaRef.current;
    if (!area) return;
    return observeVisualViewport((height, top) => {
      area.style.height = `${height}px`;
      area.style.top = `${top}px`;
    });
  }, []);

  async function authenticate(code: TwoFactorInput = twoFactorCode) {
    if (pending.current || !ready || (!isSetup && needsCode && !isCompleteTwoFactorInput(code))) return;
    pending.current = true;
    setSubmitting(true);
    setError("");
    setShowPassword(false);
    setShowConfirm(false);
    try {
      if (isSetup) {
        await auth.setup({ username: username.trim(), password, display_name: displayName.trim() });
      } else {
        await auth.login(username.trim(), password, code.code.trim() || undefined);
      }
    } catch (caught) {
      if (requiresTwoFactor(caught)) setNeedsCode(true);
      setError(twoFactorError(caught, messages.twoFactor));
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-workspace">
      <div ref={scrollAreaRef} className="auth-scroll-area absolute inset-x-0 top-0 flex h-full items-start justify-center overflow-y-auto overscroll-x-contain">
        <div className="auth-spread">
          <MarketClock />
          <form
            aria-busy={submitting}
            className="auth-form"
            onSubmit={(event) => { event.preventDefault(); void authenticate(); }}
          >
            <header className="auth-heading">
              <h1>{title}</h1>
              <p>{subtitle}</p>
            </header>

            <div className="space-y-4">
              <label className="block space-y-2 text-sm font-medium">
                <span>{copy.username}</span>
                <Input className="min-h-11" value={username} disabled={submitting} onChange={(event) => { setUsername(event.target.value); setNeedsCode(false); setTwoFactorCode(emptyTwoFactorInput()); setError(""); }} autoCapitalize="none" autoComplete="username" name="username" spellCheck={false} required />
              </label>
              {isSetup ? (
                <label className="block space-y-2 text-sm font-medium">
                  <span>{copy.displayName}</span>
                  <Input className="min-h-11" disabled={submitting} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
                </label>
              ) : null}
              <div className="space-y-2 text-sm font-medium">
                <label htmlFor={`${id}-password`}>{copy.password}</label>
                <PasswordInput
                  disabled={submitting}
                  fieldLabel={copy.password}
                  id={`${id}-password`}
                  name="password"
                  onToggle={() => setShowPassword((current) => !current)}
                  visible={showPassword}
                  value={password}
                  onChange={(event) => { setPassword(event.target.value); setError(""); }}
                  autoComplete={isSetup ? "new-password" : "current-password"}
                  aria-describedby={isSetup ? `${id}-password-rule` : undefined}
                  required
                />
                {isSetup && <p className="text-xs font-normal text-muted-foreground" id={`${id}-password-rule`}>{messages.passwordCopy.lengthRule}</p>}
              </div>
              {isSetup ? (
                <div className="space-y-2 text-sm font-medium">
                  <label htmlFor={`${id}-confirm`}>{copy.confirm}</label>
                  <PasswordInput
                    aria-describedby={confirmMismatch ? `${id}-mismatch` : undefined}
                    aria-invalid={confirmMismatch || undefined}
                    disabled={submitting}
                    fieldLabel={copy.confirm}
                    id={`${id}-confirm`}
                    name="confirm-password"
                    onBlur={() => setConfirmTouched(true)}
                    onToggle={() => setShowConfirm((current) => !current)}
                    value={confirm}
                    visible={showConfirm}
                    onChange={(event) => { setConfirm(event.target.value); setError(""); }}
                    autoComplete="new-password"
                    required
                  />
                  {confirmMismatch && <p role="status" id={`${id}-mismatch`} className="text-xs text-destructive">{messages.passwordCopy.mismatch}</p>}
                </div>
              ) : null}
              {!isSetup && needsCode && <TwoFactorCodeField autoFocus value={twoFactorCode}
                onChange={(code) => { if (code.method !== twoFactorCode.method) setError(""); setTwoFactorCode(code); }}
                onComplete={(code) => { void authenticate(code); }} disabled={submitting} />}
            </div>

            {error ? <p role="alert" className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p> : null}

            <Button className="auth-submit mt-6 w-full" disabled={disabled} size="lg" type="submit">
              {submitting ? (isSetup ? copy.creating : copy.signingIn) : (isSetup ? copy.create : copy.login)}
              {submitting ? <Loader2 className="animate-spin" /> : <ArrowRight />}
            </Button>
          </form>
        </div>
      </div>
    </main>
  );
}
