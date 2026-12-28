import { ConfigField as Field } from "@/components/config/ConfigForm";
import { ConfigSection } from "@/components/config/ConfigSection";
import type { ConfigPageState } from "@/components/config/useSettings";
import { TwoFactorSettings } from "@/components/security/TwoFactorSettings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TabsContent } from "@/components/ui/tabs";
import { KeyRound, LockKeyhole, ShieldCheck } from "lucide-react";

type Props = Pick<ConfigPageState, "copy" | "setIsPasswordDialogOpen" | "canManageSystem" | "draft" | "patchDraft"> & {
  draft: NonNullable<ConfigPageState["draft"]>;
};

export function SettingsSecurity({ copy, setIsPasswordDialogOpen, canManageSystem, draft, patchDraft }: Props) {
  return (
    <TabsContent value="security" className="mt-0 space-y-5">
      <ConfigSection
        description={copy.accountSecurityHint}
        icon={<LockKeyhole className="size-4 text-secondary" />}
        title={copy.accountSecurity}
      >
        <div className="config-subpanel flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">{copy.changePassword}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{copy.accountSecurityHint}</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => setIsPasswordDialogOpen(true)}>
            <KeyRound />
            {copy.changePassword}
          </Button>
        </div>

        {/* 2FA 表单由独立提交流程控制，不参与配置页的自动保存与失焦校验。 */}
        <div data-autosave-ignore="">
          <TwoFactorSettings />
        </div>

        {canManageSystem ? (
          <div className="config-subpanel mt-5 grid gap-4 sm:grid-cols-[minmax(0,1fr)_168px] sm:items-center">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" />
              <div className="min-w-0">
                <p className="text-sm font-semibold">{copy.maxLoginDevices}</p>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">{copy.maxLoginDevicesHint}</p>
              </div>
            </div>
            <Field label={copy.maxLoginDevicesValue}>
              <Input
                min={1}
                max={50}
                type="number"
                value={draft.auth_max_devices_per_user}
                onChange={(event) => {
                  const parsed = Number(event.target.value);
                  if (Number.isFinite(parsed)) patchDraft({ auth_max_devices_per_user: parsed });
                }}
              />
            </Field>
          </div>
        ) : null}
      </ConfigSection>
    </TabsContent>
  );
}
