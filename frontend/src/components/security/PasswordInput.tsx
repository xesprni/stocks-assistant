import { Eye, EyeOff } from "lucide-react";
import type { ComponentProps } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n/react";
import { cn } from "@/lib/utils";

type PasswordInputProps = Omit<ComponentProps<typeof Input>, "type"> & {
  id: string;
  fieldLabel: string;
  visible: boolean;
  onToggle: () => void;
};

export function PasswordInput({ fieldLabel, visible, onToggle, className, ...props }: PasswordInputProps) {
  const { t } = useI18n();
  const visibilityLabel = t(visible ? "passwordCopy.hidePassword" : "passwordCopy.showPassword", { field: fieldLabel });
  return (
    <div className="relative">
      <Input
        {...props}
        autoCapitalize="none"
        className={cn("min-h-11 pe-12 aria-[invalid=true]:border-destructive", className)}
        spellCheck={false}
        type={visible ? "text" : "password"}
      />
      <Button
        aria-controls={props.id}
        aria-label={visibilityLabel}
        aria-pressed={visible}
        className="absolute inset-y-0 end-0 h-full w-11 text-muted-foreground"
        disabled={props.disabled}
        onClick={onToggle}
        onMouseDown={(event) => { if (event.button === 0) event.preventDefault(); }}
        size="icon"
        title={visibilityLabel}
        type="button"
        variant="ghost"
      >
        {visible ? <EyeOff /> : <Eye />}
      </Button>
    </div>
  );
}
