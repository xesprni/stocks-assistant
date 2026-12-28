import { SettingsAgent } from "@/components/config/sections/SettingsAgent";
import { SettingsChannels } from "@/components/config/sections/SettingsChannels";
import { SettingsFeatures } from "@/components/config/sections/SettingsFeatures";
import { SettingsLongbridge } from "@/components/config/sections/SettingsLongbridge";
import { SettingsMarket } from "@/components/config/sections/SettingsMarket";
import { SettingsModel } from "@/components/config/sections/SettingsModel";
import { SettingsOverview } from "@/components/config/sections/SettingsOverview";
import { SettingsSecurity } from "@/components/config/sections/SettingsSecurity";
import { type SettingsTab } from "@/components/config/settings-model";
import { useSettings, type ConfigPageProps } from "@/components/config/useSettings";
import { ChangePasswordDialog } from "@/components/security/ChangePasswordDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatTemplate } from "@/i18n";
import { toDraft } from "@/lib/config";
import { cn } from "@/lib/utils";
import { AlertCircle, ArrowRight, CircleCheck, Loader2, RefreshCw, Save, WandSparkles } from "lucide-react";

export type { ConfigTab } from "@/components/config/settings-model";

export function ConfigPage(props: ConfigPageProps) {
  const {
    canManageSystem, canReadMarket, canWriteMarket, config, configError, configState,
    draft, enabledCount, handleSaveConfig, language, onConfigBlur,
    onConfigCompositionStart, onConfigCompositionEnd, onLongbridgeAuthChanged, marketSettings, patchDraft,
    setDraft, copy, layoutCopy, hasChanges, setActiveTab,
    wideNavigation, activeTab, navigationGroups, activeSection, readinessLoading,
    readiness, testingComponent, handleConnectionTest, connectionMessage, demoDataLoading,
    handleSeedDemoData, setIsPasswordDialogOpen, isCodexOAuth, selectLlmProvider, isEmbeddingCodexOAuth,
    selectEmbeddingProvider, reasoningEffortLabels, toolChoiceLabels, builtinTools, dangerousTools,
    expandedMcpServers, isLoadingTools, mcpToolGroups, selectAllBuiltinTools, setExpandedMcpServers,
    toggleAgentTool, selectedTools, telegramTestMessage, setTelegramTestMessage, setTelegramTestState,
    setTelegramTestResult, telegramTestPhotos, setTelegramTestPhotos, telegramTestState, handleTelegramTest,
    telegramTestResult, isPasswordDialogOpen,
  } = useSettings(props);

  const visualState = configState === "saving"
    ? "saving"
    : configState === "error"
      ? "error"
      : configState === "pending" || hasChanges
        ? "pending"
        : configState === "saved"
          ? "saved"
          : "idle";

  const needsAction = visualState === "pending" || visualState === "error";

  // 移动端由主页面滚动，面板按内容展开；桌面才约束高度并在分栏内滚动。
  return (
    <section
      id="config-form"
      className="panel motion-panel page-enter flex min-h-0 min-w-0 flex-none flex-col rounded-xl lg:h-full lg:flex-1 lg:overflow-hidden"
      onBlurCapture={(event) => {
        if (!(event.target instanceof Element) || !event.target.matches("input, textarea, select")) return;
        if (event.target.closest("[data-autosave-ignore]")) return;
        if (event.relatedTarget instanceof Element && event.relatedTarget.closest("[data-config-reset]")) return;
        onConfigBlur();
      }}
      onCompositionStartCapture={onConfigCompositionStart}
      onCompositionEndCapture={onConfigCompositionEnd}
    >
      <header className="shrink-0 border-b border-border/60 bg-card/45 px-4 py-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold tracking-tight sm:text-xl">{copy.title}</h1>
              <Badge variant="outline" className="rounded-full px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                {canManageSystem ? layoutCopy.systemScope : layoutCopy.personalScope}
              </Badge>
            </div>
            <p className="mt-1 text-xs leading-5 text-muted-foreground sm:text-sm">
              {layoutCopy.description}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {config ? (
              <span
                aria-live="polite"
                className="config-autosave-pill"
                data-state={visualState}
                title={layoutCopy.autosaveHint}
              >
                {visualState === "saving" ? (
                  <><Loader2 className="size-3.5 animate-spin" />{copy.saving}</>
                ) : visualState === "error" ? (
                  <><AlertCircle className="size-3.5" />{layoutCopy.saveFailed}</>
                ) : visualState === "pending" ? (
                  <><span className="size-1.5 animate-pulse rounded-full bg-amber-500" />{layoutCopy.unsaved}</>
                ) : (
                  <><CircleCheck className="size-3.5" />{visualState === "saved" ? layoutCopy.autosaved : layoutCopy.autosaveEnabled}</>
                )}
              </span>
            ) : null}
            <Button
              aria-label={copy.reload}
              data-config-reset
              disabled={!config || configState === "saving"}
              variant="outline"
              size="sm"
              onClick={() => config && setDraft(toDraft(config))}
            >
              <RefreshCw />
              <span className="hidden sm:inline">{copy.reload}</span>
            </Button>
            <Button
              size="sm"
              variant={needsAction ? "default" : "outline"}
              disabled={configState === "saving" || !draft}
              onClick={handleSaveConfig}
            >
              {configState === "saving" ? <Loader2 className="animate-spin" /> : <Save />}
              {configState === "saving" ? copy.saving : configState === "error" ? layoutCopy.retrySave : layoutCopy.saveNow}
            </Button>
          </div>
        </div>
        {visualState === "error" && configError ? (
          <div
            role="alert"
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
          >
            <span className="flex min-w-0 items-center gap-2">
              <AlertCircle className="size-4 shrink-0" />
              <span className="break-words">{configError}</span>
            </span>
          </div>
        ) : null}
      </header>

      {draft ? (
        <>
          <Tabs
            className="flex min-h-0 min-w-0 flex-1 flex-col lg:grid lg:grid-cols-[224px_minmax(0,1fr)] xl:grid-cols-[240px_minmax(0,1fr)]"
            onValueChange={(value) => setActiveTab(value as SettingsTab)}
            orientation={wideNavigation ? "vertical" : "horizontal"}
            value={activeTab}
          >
            <aside className="min-w-0 shrink-0 border-b border-border/60 bg-muted/[0.12] px-3 py-2.5 lg:flex lg:flex-col lg:overflow-y-auto lg:border-b-0 lg:border-r lg:p-4">
              <TabsList
                aria-label={layoutCopy.categories}
                className="flex h-auto w-full justify-start gap-1 overflow-x-auto rounded-none border-0 bg-transparent p-0 shadow-none lg:flex-col lg:items-stretch lg:gap-5"
              >
                {navigationGroups.map((group) => (
                  <div className="contents lg:block" key={group.label}>
                    <p className="mb-1.5 hidden px-3 text-[11px] font-semibold tracking-wide text-muted-foreground/75 lg:block">
                      {group.label}
                    </p>
                    <div className="contents lg:flex lg:flex-col lg:gap-0.5">
                      {group.items.map((item) => (
                        <TabsTrigger
                          className={cn(
                            "min-h-9 shrink-0 justify-start gap-2.5 rounded-xl px-3 text-[13px] font-medium text-muted-foreground transition-colors",
                            "hover:bg-foreground/[0.045] hover:text-foreground",
                            "data-[state=active]:bg-primary/10 data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none data-[state=active]:ring-1 data-[state=active]:ring-primary/20",
                            "[&_svg]:size-4 [&_svg]:shrink-0",
                          )}
                          key={item.value}
                          value={item.value}
                        >
                          {item.icon}
                          {item.label}
                        </TabsTrigger>
                      ))}
                    </div>
                  </div>
                ))}
              </TabsList>
              <div className="mt-auto hidden pt-6 lg:block">
                <div className="rounded-2xl border border-border/60 bg-card/70 p-3.5">
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                    <span className="flex items-center gap-1.5">
                      <WandSparkles className="size-3.5 text-primary" />
                      {copy.featureSection}
                    </span>
                    <span className="font-mono text-[11px] text-primary">{enabledCount}/4</span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted/70">
                    <div
                      className="h-full rounded-full bg-primary transition-[width] duration-300"
                      style={{ width: `${Math.min(100, Math.round((enabledCount / 4) * 100))}%` }}
                    />
                  </div>
                  <p className="mt-2 text-[11px] leading-4 text-muted-foreground">
                    {formatTemplate(layoutCopy.featuresEnabled, { count: enabledCount })}
                  </p>
                  <button
                    className="mt-2.5 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                    onClick={() => setActiveTab("features")}
                    type="button"
                  >
                    {layoutCopy.manageFeatures}
                    <ArrowRight className="size-3" />
                  </button>
                </div>
              </div>
            </aside>
            <div className="min-h-0 min-w-0 px-4 py-5 sm:px-6 lg:overflow-y-auto lg:px-8 lg:py-6" data-history-scroll="settings">
              <div className="mx-auto w-full max-w-[980px]">
                {activeSection ? (
                  <div className="mb-5 flex items-start gap-3 pb-1">
                    <div className="grid size-10 shrink-0 place-items-center rounded-2xl border border-primary/20 bg-primary/10 text-primary [&_svg]:size-5">
                      {activeSection.icon}
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-base font-semibold tracking-tight sm:text-lg">{activeSection.label}</h2>
                      <p className="mt-0.5 text-xs leading-5 text-muted-foreground sm:text-sm">{activeSection.description}</p>
                    </div>
                  </div>
                ) : null}
                <SettingsOverview language={language} readinessLoading={readinessLoading} copy={copy} readiness={readiness} layoutCopy={layoutCopy} testingComponent={testingComponent} handleConnectionTest={handleConnectionTest} connectionMessage={connectionMessage} demoDataLoading={demoDataLoading} handleSeedDemoData={handleSeedDemoData} />
                <SettingsSecurity copy={copy} setIsPasswordDialogOpen={setIsPasswordDialogOpen} canManageSystem={canManageSystem} draft={draft} patchDraft={patchDraft} />
                <SettingsModel canManageSystem={canManageSystem} copy={copy} isCodexOAuth={isCodexOAuth} selectLlmProvider={selectLlmProvider} patchDraft={patchDraft} draft={draft} isEmbeddingCodexOAuth={isEmbeddingCodexOAuth} selectEmbeddingProvider={selectEmbeddingProvider} />

                <SettingsAgent copy={copy} canManageSystem={canManageSystem} draft={draft} patchDraft={patchDraft} reasoningEffortLabels={reasoningEffortLabels} toolChoiceLabels={toolChoiceLabels} builtinTools={builtinTools} dangerousTools={dangerousTools} expandedMcpServers={expandedMcpServers} isLoadingTools={isLoadingTools} mcpToolGroups={mcpToolGroups} selectAllBuiltinTools={selectAllBuiltinTools} setExpandedMcpServers={setExpandedMcpServers} toggleAgentTool={toggleAgentTool} selectedTools={selectedTools} />

                <SettingsLongbridge canManageSystem={canManageSystem} copy={copy} draft={draft} language={language} onLongbridgeAuthChanged={onLongbridgeAuthChanged} patchDraft={patchDraft} layoutCopy={layoutCopy} />

                {canReadMarket ? (
                  <SettingsMarket language={language} marketSettings={marketSettings} canWriteMarket={canWriteMarket} />
                ) : null}

                <SettingsChannels copy={copy} draft={draft} patchDraft={patchDraft} telegramTestMessage={telegramTestMessage} setTelegramTestMessage={setTelegramTestMessage} setTelegramTestState={setTelegramTestState} setTelegramTestResult={setTelegramTestResult} language={language} telegramTestPhotos={telegramTestPhotos} setTelegramTestPhotos={setTelegramTestPhotos} telegramTestState={telegramTestState} handleTelegramTest={handleTelegramTest} telegramTestResult={telegramTestResult} />

                <SettingsFeatures canManageSystem={canManageSystem} copy={copy} draft={draft} patchDraft={patchDraft} language={language} />
              </div>
            </div>
          </Tabs>
          <ChangePasswordDialog
            language={language}
            onClose={() => setIsPasswordDialogOpen(false)}
            open={isPasswordDialogOpen}
          />
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center gap-2 px-6 py-16 text-sm text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin" />
          {copy.loading}
        </div>
      )}
    </section>
  );
}
