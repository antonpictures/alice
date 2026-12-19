"use client";

import { useQuery } from "@tanstack/react-query";
import { BUILTIN_PROVIDERS } from "@companion/harness/registry";
import { allowedEfforts } from "@companion/harness/types";
import { api } from "@/lib/api";
import { orderedProviders, providerLabel } from "@/lib/providerList";
import { effortName } from "@/lib/live/effort";
import { useUi } from "@/lib/uiStore";
import { ListGroup, ListRow, Select, linkClass } from "@/components/ui";
import { cn } from "@/lib/cn";
import { agentState } from "./WhoAnswers";

// One connected inference pick: a provider (an API provider or a coding agent),
// its model, and how hard it thinks. The same control sets Cortex's default and
// Computer Use's own brain; only the store it writes to differs.

export interface InferencePickValue {
  kind: "api" | "acp";
  /** API mode: the provider and model. */
  providerId: string;
  model: string;
  effort: string;
  /** Agent mode: the agent, its model and effort. */
  agentId: string;
  agentModel: string;
  agentEffort: string;
}

export function InferencePick({ value, onChange }: {
  value: InferencePickValue;
  /** A provider pick resets the model and effort of that side; a model or
   *  effort pick carries the rest unchanged. */
  onChange: (patch: Partial<InferencePickValue>) => void;
}) {
  const openSettingsTab = useUi((s) => s.openSettingsTab);
  const { data: providers = [] } = useQuery({ queryKey: ["providers"], queryFn: api.providers });
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const { data: agents = [] } = useQuery({ queryKey: ["agents"], queryFn: api.agents });
  const displayNames: Record<string, string> = (() => {
    try { return JSON.parse(settings?.providerDisplayNames ?? "{}") as Record<string, string>; } catch { return {}; }
  })();
  const installed = (agents ?? []).filter((a) => a.installed && !a.hidden);
  const onAgent = value.kind === "acp";
  const agent = installed.find((a) => a.id === value.agentId);
  const provider = BUILTIN_PROVIDERS.find((p) => p.id === value.providerId);

  const { data: models = [] } = useQuery({
    queryKey: ["models", value.providerId], queryFn: () => api.models(value.providerId),
    enabled: !onAgent && !!value.providerId, retry: false,
  });
  const { data: agentMeta } = useQuery({
    queryKey: ["agent-models", value.agentId], queryFn: () => api.agentModels(value.agentId),
    enabled: onAgent && !!value.agentId, staleTime: 5 * 60_000, retry: false,
  });

  const picked = models.find((m) => m.id === value.model);
  const efforts = ["auto", ...allowedEfforts(provider?.protocol, picked?.reasoning ?? true, value.providerId)];
  const agentEfforts = agentMeta?.effort?.values ?? [];
  const keyed = !!provider?.keyless || providers.some((r) => r.kind === value.providerId && r.hasKey);

  return (
    <ListGroup>
      <ListRow label="Inference provider" detail="One at a time: an API provider or an agent">
        <div className="min-w-0 flex-1 basis-56">
          <Select aria-label="Inference provider" value={onAgent ? `agent:${value.agentId}` : `api:${value.providerId}`}
            onChange={(e) => {
              const v = e.currentTarget.value;
              if (v.startsWith("agent:")) onChange({ kind: "acp", agentId: v.slice(6), agentModel: "", agentEffort: "" });
              else onChange({ kind: "api", providerId: v.slice(4), model: "", effort: "auto" });
            }}>
            <optgroup label="Inference providers">
              {orderedProviders.map((p) => (
                <option key={p.id} value={`api:${p.id}`}>
                  {providerLabel(p.id, displayNames)}{!p.keyless && providers.some((r) => r.kind === p.id && r.hasKey) ? " · key saved" : ""}
                </option>
              ))}
            </optgroup>
            <optgroup label="Coding agents">
              {installed.map((a) => <option key={a.id} value={`agent:${a.id}`}>{a.label} · {agentState(a).text}</option>)}
              {onAgent && value.agentId && !agent && <option value={`agent:${value.agentId}`}>{value.agentId} · not on this machine</option>}
            </optgroup>
          </Select>
        </div>
      </ListRow>
      <ListRow label="Model" detail={onAgent ? "The agent's own" : "The model the provider runs"}>
        <div className="min-w-0 flex-1 basis-56">
          {onAgent ? (
            <Select aria-label="Agent model" value={value.agentModel} onChange={(e) => onChange({ agentModel: e.currentTarget.value })}>
              <option value="">Agent default</option>
              {(agentMeta?.models ?? []).map((m) => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
            </Select>
          ) : (
            <Select aria-label="Model" value={value.model} onChange={(e) => onChange({ model: e.currentTarget.value })}>
              <option value="">Recommended</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
            </Select>
          )}
        </div>
      </ListRow>
      {(onAgent ? agentEfforts.length > 0 : efforts.length > 1) && (
        <ListRow label="Effort" detail="Lower answers faster">
          <div className="min-w-0 flex-1 basis-56">
            {onAgent ? (
              <Select aria-label="Agent effort" value={value.agentEffort} onChange={(e) => onChange({ agentEffort: e.currentTarget.value })}>
                <option value="">Agent default</option>
                {agentEfforts.map((v) => <option key={v.id} value={v.id}>{effortName(v.id) || v.name}</option>)}
              </Select>
            ) : (
              <Select aria-label="Effort" value={value.effort} onChange={(e) => onChange({ effort: e.currentTarget.value })}>
                {efforts.map((e) => <option key={e} value={e}>{effortName(e)}</option>)}
              </Select>
            )}
          </div>
        </ListRow>
      )}
      {onAgent && agent && !agentState(agent).ready && (
        <ListRow label="Sign in" detail="The agent needs you to sign in">
          <button type="button" onClick={() => openSettingsTab("models")} className={cn("text-label", linkClass)}>Set up in Agents &rsaquo;</button>
        </ListRow>
      )}
      {!onAgent && !keyed && (
        <ListRow label="Key" detail={`${provider?.name ?? value.providerId} needs an API key`}>
          <button type="button" onClick={() => openSettingsTab("models", { anchor: "set-models-provider" })} className={cn("text-label", linkClass)}>Paste its key &rsaquo;</button>
        </ListRow>
      )}
    </ListGroup>
  );
}
