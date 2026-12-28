import { ConfigChoiceCard, ConfigField as Field } from "@/components/config/ConfigForm";
import { ConfigSection } from "@/components/config/ConfigSection";
import { CODEX_DEFAULT_MODEL, CODEX_OAUTH_API_BASE, OPENAI_API_BASE } from "@/components/config/settings-model";
import type { ConfigPageState } from "@/components/config/useSettings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TabsContent } from "@/components/ui/tabs";
import { Cpu, Database, ImagePlus, KeyRound, ScanText, TerminalSquare } from "lucide-react";

type Props = Pick<
  ConfigPageState,
  | "canManageSystem"
  | "copy"
  | "isCodexOAuth"
  | "selectLlmProvider"
  | "patchDraft"
  | "draft"
  | "isEmbeddingCodexOAuth"
  | "selectEmbeddingProvider"
> & { draft: NonNullable<ConfigPageState["draft"]> };

export function SettingsModel({
  canManageSystem,
  copy,
  isCodexOAuth,
  selectLlmProvider,
  patchDraft,
  draft,
  isEmbeddingCodexOAuth,
  selectEmbeddingProvider,
}: Props) {
  return (
    <TabsContent value="model" className="mt-0 space-y-5">
      <ConfigSection
        badge={
          <Badge variant="outline" className="rounded-full text-[11px] font-normal">
            {isCodexOAuth ? copy.codexOauth : copy.openaiCompatible}
          </Badge>
        }
        description={copy.modelSectionHint}
        icon={<KeyRound className="size-4 text-primary" />}
        title={copy.modelSection}
      >
        <p className="mb-2.5 text-xs font-medium text-muted-foreground">{copy.invocationMode}</p>
        <div aria-label={copy.invocationMode} className="mb-4 grid gap-3 md:grid-cols-2" role="group">
          <ConfigChoiceCard
            description={copy.openaiCompatibleHint}
            icon={<Cpu className="size-4 text-primary" />}
            label={copy.openaiCompatible}
            selected={!isCodexOAuth}
            onSelect={() => selectLlmProvider("openai_compatible")}
          />
          <ConfigChoiceCard
            description={copy.codexOauthHint}
            icon={<TerminalSquare className="size-4 text-secondary" />}
            label={copy.codexOauth}
            selected={isCodexOAuth}
            onSelect={() => selectLlmProvider("openai_responses")}
          />
        </div>

        <div className="config-subpanel mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs leading-5 text-muted-foreground">
            {isCodexOAuth ? copy.codexProviderHint : copy.compatibleProviderHint}
          </p>
          {!isCodexOAuth ? (
            <Button
              className="shrink-0 self-start sm:self-center"
              size="sm"
              variant="outline"
              type="button"
              onClick={() => patchDraft({
                llm_provider: "openai_responses",
                llm_auth_mode: "codex",
                llm_codex_api_base: CODEX_OAUTH_API_BASE,
                llm_codex_model: CODEX_DEFAULT_MODEL,
              })}
            >
              <TerminalSquare />
              {copy.useCodexPreset}
            </Button>
          ) : null}
        </div>

        <div className="grid items-start gap-x-5 gap-y-4 md:grid-cols-2">
          {isCodexOAuth ? (
            <>
              <Field className="md:col-span-2" label={copy.codexApiBase}>
                <Input
                  disabled={!canManageSystem}
                  value={draft.llm_codex_api_base ?? ""}
                  onChange={(event) => patchDraft({ llm_codex_api_base: event.target.value })}
                />
              </Field>
              <Field label={copy.codexModel}>
                <Input
                  value={draft.llm_codex_model ?? ""}
                  onChange={(event) => patchDraft({ llm_codex_model: event.target.value })}
                />
              </Field>
              <Field label={copy.codexAuthFile}>
                <Input
                  disabled={!canManageSystem}
                  placeholder="~/.codex/auth.json"
                  value={draft.llm_codex_auth_file ?? ""}
                  onChange={(event) => patchDraft({ llm_codex_auth_file: event.target.value })}
                />
              </Field>
              <div className="config-subpanel text-xs leading-5 text-muted-foreground md:col-span-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={draft.has_codex_oauth ? "secondary" : "outline"} className="rounded-full">
                    {draft.has_codex_oauth ? copy.codexOauthReady : copy.codexOauthMissing}
                  </Badge>
                  {draft.codex_oauth_account_id_masked ? (
                    <span className="font-mono text-[11px]">{draft.codex_oauth_account_id_masked}</span>
                  ) : null}
                </div>
                <p className="mt-1.5">{draft.has_codex_oauth ? copy.codexOauthReadyHint : copy.codexOauthMissingHint}</p>
                {!draft.has_codex_oauth && draft.codex_oauth_error ? (
                  <p className="mt-1 text-destructive">{draft.codex_oauth_error}</p>
                ) : null}
              </div>
            </>
          ) : (
            <>
              <Field className="md:col-span-2" label={copy.llmApiBase}>
                <Input value={draft.llm_api_base} onChange={(event) => patchDraft({ llm_api_base: event.target.value })} />
              </Field>
              <Field label={copy.llmModel}>
                <Input
                  value={draft.llm_model}
                  onChange={(event) => patchDraft({ llm_model: event.target.value })}
                />
              </Field>
              <Field label={copy.llmApiKey}>
                <Input
                  placeholder={draft.has_llm_api_key ? draft.llm_api_key_masked : "sk-..."}
                  type="password"
                  value={draft.llm_api_key}
                  onChange={(event) => patchDraft({ llm_api_key: event.target.value })}
                />
              </Field>
            </>
          )}
        </div>
      </ConfigSection>

      <ConfigSection
        badge={
          <Badge variant="outline" className="rounded-full text-[11px] font-normal">
            {isEmbeddingCodexOAuth ? copy.codexOauth : copy.openaiCompatible}
          </Badge>
        }
        description={copy.embeddingSectionHint}
        icon={<Database className="size-4 text-secondary" />}
        title={copy.embeddingSection}
      >
        <p className="mb-2.5 text-xs font-medium text-muted-foreground">{copy.invocationMode}</p>
        <div aria-label={copy.invocationMode} className="mb-5 grid gap-3 md:grid-cols-2" role="group">
          <ConfigChoiceCard
            description={copy.embeddingCompatibleHint}
            icon={<Database className="size-4 text-secondary" />}
            label={copy.openaiCompatible}
            selected={!isEmbeddingCodexOAuth}
            onSelect={() => selectEmbeddingProvider("api_key")}
          />
          <ConfigChoiceCard
            description={copy.embeddingCodexHint}
            icon={<TerminalSquare className="size-4 text-secondary" />}
            label={copy.codexOauth}
            selected={isEmbeddingCodexOAuth}
            onSelect={() => selectEmbeddingProvider("codex")}
          />
        </div>
        <div className="grid items-start gap-x-5 gap-y-4 md:grid-cols-2">
          {isEmbeddingCodexOAuth ? (
            <>
              <Field className="md:col-span-2" label={copy.codexApiBase}>
                <Input
                  disabled={!canManageSystem}
                  value={draft.embedding_codex_api_base ?? ""}
                  onChange={(event) => patchDraft({ embedding_codex_api_base: event.target.value })}
                />
              </Field>
              <Field label={copy.embeddingModel}>
                <Input
                  value={draft.embedding_codex_model ?? ""}
                  onChange={(event) => patchDraft({ embedding_codex_model: event.target.value })}
                />
              </Field>
              <Field label={copy.codexAuthFile}>
                <Input
                  disabled={!canManageSystem}
                  placeholder="~/.codex/auth.json"
                  value={draft.embedding_codex_auth_file ?? ""}
                  onChange={(event) => patchDraft({ embedding_codex_auth_file: event.target.value })}
                />
              </Field>
              <div className="config-subpanel text-xs leading-5 text-muted-foreground md:col-span-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={draft.has_embedding_codex_oauth ? "secondary" : "outline"} className="rounded-full">
                    {draft.has_embedding_codex_oauth ? copy.codexOauthReady : copy.codexOauthMissing}
                  </Badge>
                  {draft.embedding_codex_oauth_account_id_masked ? (
                    <span className="font-mono text-[11px]">{draft.embedding_codex_oauth_account_id_masked}</span>
                  ) : null}
                </div>
                <p className="mt-1.5">{draft.has_embedding_codex_oauth ? copy.codexOauthReadyHint : copy.codexOauthMissingHint}</p>
                {!draft.has_embedding_codex_oauth && draft.embedding_codex_oauth_error ? (
                  <p className="mt-1 text-destructive">{draft.embedding_codex_oauth_error}</p>
                ) : null}
              </div>
            </>
          ) : (
            <>
              <Field className="md:col-span-2" label={copy.embeddingApiBase}>
                <Input
                  value={draft.embedding_api_base}
                  onChange={(event) => patchDraft({ embedding_api_base: event.target.value })}
                />
              </Field>
              <Field label={copy.embeddingModel}>
                <Input value={draft.embedding_model} onChange={(event) => patchDraft({ embedding_model: event.target.value })} />
              </Field>
              <Field label={copy.embeddingApiKey}>
                <Input
                  placeholder={draft.has_embedding_api_key ? draft.embedding_api_key_masked : copy.embeddingKeyFallback}
                  type="password"
                  value={draft.embedding_api_key}
                  onChange={(event) => patchDraft({ embedding_api_key: event.target.value })}
                />
              </Field>
            </>
          )}
        </div>
      </ConfigSection>

      {(["image_generation", "ocr"] as const).map((kind) => (
        <ConfigSection
          key={kind}
          title={kind === "ocr" ? copy.ocrSection : copy.imageGenerationSection}
          description={kind === "ocr" ? copy.ocrSectionHint : copy.imageGenerationSectionHint}
          icon={kind === "ocr" ? <ScanText className="size-4 text-secondary" /> : <ImagePlus className="size-4 text-primary" />}
        >
          <div className="grid items-start gap-x-5 gap-y-4 md:grid-cols-2">
            <Field className="md:col-span-2" label={copy.imageModelApiBase}>
              <Input
                placeholder={OPENAI_API_BASE}
                value={draft[`${kind}_api_base`]}
                onChange={(event) => patchDraft({ [`${kind}_api_base`]: event.target.value })}
              />
            </Field>
            <Field label={copy.imageModelName}>
              <Input
                value={draft[`${kind}_model`]}
                placeholder={copy.imageModelPlaceholder}
                onChange={(event) => patchDraft({ [`${kind}_model`]: event.target.value })}
              />
            </Field>
            <Field label={copy.imageModelApiKey}>
              <Input
                type="password"
                autoComplete="new-password"
                value={draft[`${kind}_api_key`]}
                placeholder={draft[`${kind}_api_key_masked`] || copy.imageModelKeyPlaceholder}
                onChange={(event) => patchDraft({ [`${kind}_api_key`]: event.target.value })}
              />
            </Field>
          </div>
        </ConfigSection>
      ))}
    </TabsContent>
  );
}
