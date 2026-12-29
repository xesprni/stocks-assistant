import { ConfigSection } from "@/components/config/ConfigSection";
import type { ConfigPageState } from "@/components/config/useSettings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TabsContent } from "@/components/ui/tabs";
import { getMessages } from "@/i18n";
import { cn } from "@/lib/utils";
import { CheckCircle2, Loader2, RefreshCw, ShieldCheck, WandSparkles } from "lucide-react";

type Props = Pick<
  ConfigPageState,
  | "language"
  | "readinessLoading"
  | "copy"
  | "readiness"
  | "layoutCopy"
  | "testingComponent"
  | "handleConnectionTest"
  | "connectionMessage"
  | "demoDataLoading"
  | "handleSeedDemoData"
>;

export function SettingsOverview({
  language,
  readinessLoading,
  copy,
  readiness,
  layoutCopy,
  testingComponent,
  handleConnectionTest,
  connectionMessage,
  demoDataLoading,
  handleSeedDemoData,
}: Props) {
  const configuredCount = readiness?.checks.filter((check) => check.configured).length ?? 0;
  const totalCount = readiness?.checks.length ?? 0;

  return (
    <TabsContent value="overview" className="mt-0 space-y-5">
      <ConfigSection
        badge={
          readiness ? (
            <Badge
              variant="outline"
              className={cn(
                "rounded-full font-mono text-[11px]",
                configuredCount === totalCount && "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
              )}
            >
              {configuredCount}/{totalCount}
            </Badge>
          ) : null
        }
        description={getMessages(language).settings.readinessDescription}
        icon={<ShieldCheck className="size-4 text-primary" />}
        title={getMessages(language).settings.readinessTitle}
      >
        {readinessLoading ? (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {copy.loading}
          </div>
        ) : readiness ? (
          <div className="divide-y divide-border/50">
            {readiness.checks.map((check) => {
              const testable = check.component === "llm" || check.component === "embedding" || check.component === "longbridge";
              const label = {
                llm: copy.modelSection,
                embedding: copy.embeddingSection,
                longbridge: "Longbridge",
                telegram: "Telegram",
                web_search: copy.webSearchSection,
              }[check.component] ?? check.component;

              return (
                <div
                  className="flex min-w-0 items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  key={check.component}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          check.configured
                            ? "bg-emerald-500"
                            : check.status === "optional"
                              ? "bg-muted-foreground/45"
                              : "bg-amber-500",
                        )}
                      />
                      <p className="text-sm font-medium text-foreground">{label}</p>
                      <Badge
                        variant="outline"
                        className={cn(
                          "rounded-full px-2 py-0 text-[11px] font-medium",
                          check.configured
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            : check.status === "optional"
                              ? "text-muted-foreground"
                              : "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300",
                        )}
                      >
                        {check.configured
                          ? layoutCopy.configured
                          : check.status === "optional"
                            ? layoutCopy.optional
                            : layoutCopy.needsSetup}
                      </Badge>
                    </div>
                    <p className="mt-1 pl-3.5 text-xs leading-5 text-muted-foreground sm:pl-4">{check.detail}</p>
                  </div>
                  {testable ? (
                    <Button
                      className="shrink-0"
                      disabled={!check.configured || testingComponent !== null}
                      onClick={() => handleConnectionTest(check.component as "llm" | "embedding" | "longbridge")}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      {testingComponent === check.component ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                      {getMessages(language).settings.test}
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{getMessages(language).settings.readinessUnavailable}</p>
        )}

        {connectionMessage ? (
          <p
            role="status"
            className="mt-3.5 flex items-start gap-2 rounded-lg border border-border/60 bg-muted/35 px-3 py-2 text-xs leading-5 text-foreground"
          >
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
            <span>{connectionMessage}</span>
          </p>
        ) : null}

        <div className="config-subpanel mt-4 flex flex-wrap items-center justify-between gap-2.5 sm:mt-5">
          <span className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
            {getMessages(language).settings.sampleDataHint}
          </span>
          <Button className="shrink-0" disabled={demoDataLoading} onClick={handleSeedDemoData} size="xs" type="button" variant="outline">
            {demoDataLoading ? <Loader2 className="animate-spin" /> : <WandSparkles />}
            {getMessages(language).settings.loadSampleData}
          </Button>
        </div>
      </ConfigSection>
    </TabsContent>
  );
}
