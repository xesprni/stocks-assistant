import { Field } from "@/components/common/Field";
import { useErrorToast } from "@/components/common/Toast";
import { MCPServersPanel } from "@/components/mcp/MCPServersPanel";
import { mcpPageCopy } from "@/components/mcp/model";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AppLanguage } from "@/i18n";
import { loadConfig, saveConfig } from "@/lib/api";
import type { AppConfig } from "@/types/app";
import { Loader2, Save } from "lucide-react";
import { useEffect, useState } from "react";

export function MCPPage({
  config,
  language,
  onSaved,
}: {
  config?: AppConfig | null;
  language: AppLanguage;
  onSaved?: (config: AppConfig) => void;
}) {
  const copy = mcpPageCopy[language];
  const [mcpServersText, setMcpServersText] = useState(() => JSON.stringify(config?.mcp_servers ?? {}, null, 2));
  const [toolTimeoutSeconds, setToolTimeoutSeconds] = useState(() => config?.mcp_tool_timeout_seconds ?? 60);
  const [isSavingTimeout, setIsSavingTimeout] = useState(false);
  const [error, setError] = useState("");
  useErrorToast(error, copy.title);

  useEffect(() => {
    if (config) {
      setMcpServersText(JSON.stringify(config.mcp_servers ?? {}, null, 2));
      setToolTimeoutSeconds(config.mcp_tool_timeout_seconds ?? 60);
      return;
    }
    let alive = true;
    loadConfig()
      .then((cfg) => {
        if (!alive) return;
        setMcpServersText(JSON.stringify(cfg.mcp_servers ?? {}, null, 2));
        setToolTimeoutSeconds(cfg.mcp_tool_timeout_seconds ?? 60);
      })
      .catch((e) => {
        if (alive) setError(e instanceof Error ? e.message : copy.loadFailed);
      });
    return () => { alive = false; };
  }, [config, copy.loadFailed]);

  async function handleServersChange(updated: Record<string, Record<string, unknown>>) {
    setError("");
    try {
      const next = await saveConfig({ mcp_servers: updated });
      setMcpServersText(JSON.stringify(next.mcp_servers ?? {}, null, 2));
      onSaved?.(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : copy.saveFailed);
    }
  }

  async function handleSaveTimeout() {
    setError("");
    setIsSavingTimeout(true);
    try {
      const timeout = Math.max(1, Number(toolTimeoutSeconds) || 60);
      const next = await saveConfig({ mcp_tool_timeout_seconds: timeout });
      setToolTimeoutSeconds(next.mcp_tool_timeout_seconds ?? timeout);
      onSaved?.(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : copy.saveFailed);
    } finally {
      setIsSavingTimeout(false);
    }
  }

  return (
    <section className="panel motion-panel page-enter flex min-h-0 min-w-0 flex-1 flex-col rounded-xl lg:h-full">
      <div className="page-toolbar flex flex-wrap items-end justify-start gap-2 sm:justify-end">
        <Field label={copy.toolTimeout}>
          <Input
            className="h-8 w-28"
            min={1}
            type="number"
            value={toolTimeoutSeconds}
            onChange={(event) => setToolTimeoutSeconds(Number(event.target.value))}
          />
        </Field>
        <Button size="sm" variant="outline" onClick={handleSaveTimeout} disabled={isSavingTimeout}>
          {isSavingTimeout ? <Loader2 className="animate-spin" /> : <Save />}
          {copy.save}
        </Button>
      </div>

      <div className="panel-body min-h-0 flex-1 lg:overflow-y-auto">
        <MCPServersPanel copy={copy} mcpServersText={mcpServersText} setMcpServersText={setMcpServersText} onServersChange={handleServersChange} />
      </div>
    </section>
  );
}
