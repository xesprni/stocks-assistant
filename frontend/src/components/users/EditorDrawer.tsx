import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import { SideDrawer } from "@/components/common/SideDrawer";
import type { UserCopy } from "./management";

export function EditorDrawer({ title, subtitle, submitLabel, canSave, onSave, onClose, copy, children }: {
  title: string;
  subtitle?: string;
  submitLabel: string;
  canSave: boolean;
  onSave: () => Promise<void>;
  onClose: () => void;
  copy: UserCopy;
  children: ReactNode;
}) {
  const formId = useId();
  const lock = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || !canSave) return;
    lock.current = true;
    setSaving(true);
    setError("");
    try {
      await onSave();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.saveFailed);
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }
  return <SideDrawer open title={title} subtitle={subtitle} formId={formId} onClose={onClose}
    dismissDisabled={saving} isSaving={saving} saveDisabled={!canSave} saveText={submitLabel} cancelText={copy.cancel}>
    <form id={formId} onSubmit={submit} aria-busy={saving} onChange={() => setError("")}>
      <fieldset disabled={saving} className="min-w-0 space-y-5">{children}</fieldset>
      {error && <p role="alert" className="mt-4 break-words rounded-md bg-destructive/5 p-3 text-sm text-destructive">{error}</p>}
    </form>
  </SideDrawer>;
}
