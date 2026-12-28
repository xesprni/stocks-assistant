import { ToggleRow } from "@/components/common/ToggleRow";
import { ConfigSegmentedControl, ConfigField as Field } from "@/components/config/ConfigForm";
import { ConfigSection } from "@/components/config/ConfigSection";
import { REASONING_EFFORT_OPTIONS, TOOL_CHOICE_OPTIONS } from "@/components/config/settings-model";
import { MainAgentToolPermissions } from "@/components/config/ToolPermissions";
import type { ConfigPageState } from "@/components/config/useSettings";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Bot, Plug, TerminalSquare, Wrench } from "lucide-react";

type Props = Pick<
  ConfigPageState,
  | "copy"
  | "canManageSystem"
  | "draft"
  | "patchDraft"
  | "reasoningEffortLabels"
  | "toolChoiceLabels"
  | "builtinTools"
  | "dangerousTools"
  | "expandedMcpServers"
  | "isLoadingTools"
  | "mcpToolGroups"
  | "selectAllBuiltinTools"
  | "setExpandedMcpServers"
  | "toggleAgentTool"
  | "selectedTools"
> & { draft: NonNullable<ConfigPageState["draft"]> };

function safeNumber(raw: string, fallback: number): number {
  if (raw.trim() === "") return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function SettingsAgent({
  copy,
  canManageSystem,
  draft,
  patchDraft,
  reasoningEffortLabels,
  toolChoiceLabels,
  builtinTools,
  dangerousTools,
  expandedMcpServers,
  isLoadingTools,
  mcpToolGroups,
  selectAllBuiltinTools,
  setExpandedMcpServers,
  toggleAgentTool,
  selectedTools,
}: Props) {
  return (
    <TabsContent value="agent" className="mt-0 space-y-5">
      <ConfigSection
        description={copy.agentRuntimeHint}
        icon={<Bot className="size-4 text-primary" />}
        title={copy.agentRuntimeSection}
      >
        {canManageSystem ? (
          <div className="mb-5">
            <Field label={copy.workspace}>
              <Input
                className="font-mono text-xs sm:text-sm"
                value={draft.workspace_dir}
                onChange={(event) => patchDraft({ workspace_dir: event.target.value })}
              />
            </Field>
          </div>
        ) : null}

        <div className="grid items-start gap-x-5 gap-y-4 md:grid-cols-3">
          <Field label={copy.maxSteps}>
            <Input
              min={1}
              type="number"
              value={draft.agent_max_steps}
              onChange={(event) => patchDraft({ agent_max_steps: safeNumber(event.target.value, draft.agent_max_steps) })}
            />
          </Field>
          <Field description={copy.contextTokensHint} label={copy.contextTokens}>
            <Input
              min={0}
              type="number"
              value={draft.agent_max_context_tokens}
              onChange={(event) => patchDraft({ agent_max_context_tokens: safeNumber(event.target.value, draft.agent_max_context_tokens) })}
            />
          </Field>
          <Field label={copy.contextTurns}>
            <Input
              min={1}
              type="number"
              value={draft.agent_max_context_turns}
              onChange={(event) => patchDraft({ agent_max_context_turns: safeNumber(event.target.value, draft.agent_max_context_turns) })}
            />
          </Field>
        </div>

        <div className="config-subpanel mt-5 grid items-start gap-x-5 gap-y-4 md:grid-cols-2">
          <Field description={copy.temperatureHint} label={copy.temperature}>
            <Input
              max={2}
              min={0}
              step="any"
              type="number"
              placeholder={copy.modelDefault}
              value={draft.llm_temperature ?? ""}
              onChange={(event) => {
                if (event.target.value === "") {
                  patchDraft({ llm_temperature: null });
                  return;
                }
                const parsed = event.target.valueAsNumber;
                if (Number.isFinite(parsed)) patchDraft({ llm_temperature: parsed });
              }}
            />
          </Field>
          <Field description={copy.maxOutputTokensHint} label={copy.maxOutputTokens}>
            <Input
              min={0}
              type="number"
              value={draft.llm_max_output_tokens}
              onChange={(event) => patchDraft({ llm_max_output_tokens: safeNumber(event.target.value, draft.llm_max_output_tokens) })}
            />
          </Field>
          <Field description={copy.reasoningEffortHint} label={copy.reasoningEffort}>
            <Select
              options={REASONING_EFFORT_OPTIONS.map((value) => ({ value, label: reasoningEffortLabels[value] }))}
              value={draft.llm_reasoning_effort}
              onValueChange={(llm_reasoning_effort) => patchDraft({ llm_reasoning_effort })}
            />
          </Field>
          <Field label={copy.toolChoice}>
            <ConfigSegmentedControl
              label={copy.toolChoice}
              options={TOOL_CHOICE_OPTIONS.map((value) => ({ value, label: toolChoiceLabels[value] }))}
              value={draft.llm_tool_choice}
              onValueChange={(llm_tool_choice) => patchDraft({ llm_tool_choice })}
            />
          </Field>
        </div>
      </ConfigSection>

      {canManageSystem ? (
        <ConfigSection
          description={copy.mainToolHint}
          icon={<Wrench className="size-4 text-secondary" />}
          title={copy.mainToolSection}
        >
          <MainAgentToolPermissions
            builtinTools={builtinTools}
            copy={copy}
            dangerousTools={dangerousTools}
            draft={draft}
            expandedMcpServers={expandedMcpServers}
            isLoadingTools={isLoadingTools}
            mcpToolGroups={mcpToolGroups}
            onSelectAllBuiltinTools={selectAllBuiltinTools}
            onToggleAllMcp={(checked) => patchDraft({ agent_allow_all_mcp_tools: checked })}
            onToggleMcpServer={(server) => setExpandedMcpServers((current) => ({ ...current, [server]: !current[server] }))}
            onToggleTool={toggleAgentTool}
            selectedTools={selectedTools}
          />
        </ConfigSection>
      ) : null}

      <ConfigSection
        description={copy.multiAgentHint}
        icon={<Plug className="size-4 text-primary" />}
        title={copy.multiAgentSection}
      >
        <div className="mb-4">
          <ToggleRow
            checked={draft.multi_agent_enabled}
            icon={<Bot className="size-4 text-primary" />}
            label={copy.multiAgent}
            onCheckedChange={(checked) => patchDraft({ multi_agent_enabled: checked })}
          />
        </div>
        <div className={cn("config-subpanel grid items-start gap-x-5 gap-y-4 transition-opacity md:grid-cols-2 lg:grid-cols-3", !draft.multi_agent_enabled && "opacity-60")}>
          <Field label={copy.parallelLimit} description={copy.parallelLimitHint}>
            <Input
              min={1}
              max={8}
              type="number"
              value={draft.multi_agent_max_parallel_agents}
              onChange={(event) => patchDraft({ multi_agent_max_parallel_agents: safeNumber(event.target.value, draft.multi_agent_max_parallel_agents) })}
            />
          </Field>
          <Field label={copy.batchTaskLimit} description={copy.batchTaskLimitHint}>
            <Input
              min={1}
              max={32}
              type="number"
              value={draft.multi_agent_max_tasks_per_batch ?? 12}
              onChange={(event) => patchDraft({ multi_agent_max_tasks_per_batch: safeNumber(event.target.value, draft.multi_agent_max_tasks_per_batch ?? 12) })}
            />
          </Field>
          <Field label={copy.taskTimeout} description={copy.taskTimeoutHint}>
            <Input
              min={10}
              max={1800}
              type="number"
              value={draft.multi_agent_task_timeout_seconds ?? 180}
              onChange={(event) => patchDraft({ multi_agent_task_timeout_seconds: safeNumber(event.target.value, draft.multi_agent_task_timeout_seconds ?? 180) })}
            />
          </Field>
          <Field label={copy.subAgentSteps}>
            <Input
              min={1}
              max={100}
              type="number"
              value={draft.multi_agent_default_max_steps}
              onChange={(event) => patchDraft({ multi_agent_default_max_steps: safeNumber(event.target.value, draft.multi_agent_default_max_steps) })}
            />
          </Field>
          <Field label={copy.maxDepth} description={copy.maxDepthHint}>
            <Input
              min={0}
              max={1}
              type="number"
              value={draft.multi_agent_max_depth}
              onChange={(event) => patchDraft({ multi_agent_max_depth: safeNumber(event.target.value, draft.multi_agent_max_depth) })}
            />
          </Field>
        </div>
      </ConfigSection>

      {canManageSystem ? (
        <ConfigSection
          description={copy.promptSectionHint}
          icon={<TerminalSquare className="size-4 text-primary" />}
          title={copy.promptSection}
        >
          <Field label={copy.systemPrompt}>
            <Textarea
              className="min-h-[220px] font-mono text-xs leading-6 sm:text-[13px]"
              value={draft.system_prompt}
              onChange={(event) => patchDraft({ system_prompt: event.target.value })}
            />
          </Field>
        </ConfigSection>
      ) : null}
    </TabsContent>
  );
}
