import { TelegramPhotoField } from "@/components/common/TelegramPhotoField";
import { ToggleRow } from "@/components/common/ToggleRow";
import { ConfigField as Field } from "@/components/config/ConfigForm";
import { ConfigSection } from "@/components/config/ConfigSection";
import type { ConfigPageState } from "@/components/config/useSettings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { MAX_TELEGRAM_PHOTOS, parseTelegramPhotos } from "@/lib/telegram";
import { cn } from "@/lib/utils";
import { Loader2, MessageCircle, Send } from "lucide-react";

type Props = Pick<
  ConfigPageState,
  | "copy"
  | "draft"
  | "patchDraft"
  | "telegramTestMessage"
  | "setTelegramTestMessage"
  | "setTelegramTestState"
  | "setTelegramTestResult"
  | "language"
  | "telegramTestPhotos"
  | "setTelegramTestPhotos"
  | "telegramTestState"
  | "handleTelegramTest"
  | "telegramTestResult"
> & { draft: NonNullable<ConfigPageState["draft"]> };

export function SettingsChannels({
  copy,
  draft,
  patchDraft,
  telegramTestMessage,
  setTelegramTestMessage,
  setTelegramTestState,
  setTelegramTestResult,
  language,
  telegramTestPhotos,
  setTelegramTestPhotos,
  telegramTestState,
  handleTelegramTest,
  telegramTestResult,
}: Props) {
  return (
    <TabsContent value="channels" className="mt-0 space-y-5">
      <ConfigSection
        badge={
          <Badge
            variant="outline"
            className={cn(
              "rounded-full text-[11px] font-medium",
              draft.telegram_enabled
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "text-muted-foreground",
            )}
          >
            {draft.telegram_enabled ? copy.settingsLayout.configured : copy.settingsLayout.optional}
          </Badge>
        }
        description={copy.telegramChannelHint}
        icon={<MessageCircle className="size-4 text-primary" />}
        title={copy.telegramChannel}
      >
        <div className="space-y-4">
          <ToggleRow
            checked={draft.telegram_enabled}
            icon={<MessageCircle className="size-4 text-primary" />}
            label={copy.telegramEnabled}
            onCheckedChange={(checked) => patchDraft({ telegram_enabled: checked })}
          />
          <div className={cn("config-subpanel grid items-start gap-x-5 gap-y-4 transition-opacity md:grid-cols-2", !draft.telegram_enabled && "opacity-70")}>
            <Field label={copy.telegramBotToken}>
              <Input
                placeholder={draft.has_telegram_bot_token ? draft.telegram_bot_token_masked : "123456:ABC..."}
                type="password"
                value={draft.telegram_bot_token}
                onChange={(event) => patchDraft({ telegram_bot_token: event.target.value })}
              />
            </Field>
            <Field label={copy.telegramChatId}>
              <Input
                placeholder={copy.telegramChatIdPlaceholder}
                value={draft.telegram_chat_id ?? ""}
                onChange={(event) => patchDraft({ telegram_chat_id: event.target.value })}
              />
            </Field>
            <Field label={copy.telegramApiBase}>
              <Input
                placeholder="https://api.telegram.org"
                value={draft.telegram_api_base ?? ""}
                onChange={(event) => patchDraft({ telegram_api_base: event.target.value })}
              />
            </Field>
            <Field label={copy.telegramParseMode}>
              <Input
                placeholder={copy.telegramParseModePlaceholder}
                value={draft.telegram_parse_mode ?? ""}
                onChange={(event) => patchDraft({ telegram_parse_mode: event.target.value })}
              />
            </Field>
          </div>
        </div>
      </ConfigSection>

      <ConfigSection
        data-autosave-ignore
        description={copy.channelTestSavedHint}
        icon={<Send className="size-4 text-secondary" />}
        title={copy.channelTestMessage}
      >
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
          <div className="grid flex-1 gap-3">
            <Field label={copy.telegramTestMessage}>
              <Textarea
                className="min-h-[76px]"
                placeholder={copy.telegramTestMessagePlaceholder}
                value={telegramTestMessage}
                onChange={(event) => {
                  setTelegramTestMessage(event.target.value);
                  setTelegramTestState("idle");
                  setTelegramTestResult("");
                }}
              />
            </Field>
            <TelegramPhotoField
              className="config-field space-y-0"
              language={language}
              value={telegramTestPhotos}
              onChange={(value) => {
                setTelegramTestPhotos(value);
                setTelegramTestState("idle");
                setTelegramTestResult("");
              }}
            />
          </div>
          <Button
            size="sm"
            className="shrink-0 lg:mb-0.5"
            disabled={
              telegramTestState === "sending"
              || (!telegramTestMessage.trim() && !telegramTestPhotos.trim())
              || parseTelegramPhotos(telegramTestPhotos).length > MAX_TELEGRAM_PHOTOS
            }
            onClick={handleTelegramTest}
          >
            {telegramTestState === "sending" ? <Loader2 className="animate-spin" /> : <Send />}
            {copy.telegramTestSend}
          </Button>
        </div>
        {telegramTestResult ? (
          <p
            role="status"
            className={cn(
              "mt-3 rounded-xl px-3 py-2 text-xs",
              telegramTestState === "error"
                ? "border border-destructive/30 bg-destructive/10 text-destructive"
                : "border border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
            )}
          >
            {telegramTestResult}
          </p>
        ) : null}
      </ConfigSection>
    </TabsContent>
  );
}
