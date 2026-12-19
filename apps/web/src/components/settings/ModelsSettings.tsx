"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, Brain, Zap, AlertTriangle, KeyRound } from "lucide-react";
// Pure subpaths only — the barrel pulls in catalog/models (node:fs), which can't
// bundle into this client component.
import { BUILTIN_PROVIDERS } from "@companion/harness/registry";
import { allowedEfforts } from "@companion/harness/types";
import { effortName } from "@/lib/live/effort";
import { modelVision } from "@companion/shared";
import { api, type ModelInfo } from "@/lib/api";
import { toast } from "@/lib/toast";
import { ProviderKeyField } from "./ProviderKeyField";
import { AgentsSettings, AgentsRecheck } from "./AgentsSettings";
import { Cast } from "./Cast";
import { EmptyState, LoadingRows, StatusDot } from "./common";
import { Segmented, Notice, SearchSelect, Input, ListGroup, ListRow, type SearchOption } from "@/components/ui";
import { useApiModeChoice } from "@/lib/live/useApiModeChoice";
import { orderedProviders } from "@/lib/providerList";
import { Section } from "./Section";
import { InferencePick, type InferencePickValue } from "./InferencePick";

const fmtCtx = (n?: number) => (n ? (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`) : "unknown");

// Real image-input capability when the API reports it (models.dev / provider
// payload); fall back to the name heuristic when it doesn't.
const hasVision = (providerId: string, m: ModelInfo) => m.vision ?? modelVision(providerId, m.id);

// Every provider the harness supports. `protocol` drives which reasoning efforts
// a model can take.
const PROVIDERS = BUILTIN_PROVIDERS.map((p) => ({ id: p.id, name: p.name, protocol: p.protocol, keyless: !!p.keyless }));

function ModelBadges({ providerId, m }: { providerId: string; m?: ModelInfo }) {
  if (!m) return null;
  const vision = hasVision(providerId, m);
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground">
      {vision && <span className="inline-flex items-center gap-1 text-foreground"><Eye className="size-3.5" /> vision</span>}
      {m.reasoning
        ? <span className="inline-flex items-center gap-1 text-foreground"><Brain className="size-3.5" /> reasoning</span>
        : <span className="inline-flex items-center gap-1"><Zap className="size-3.5" /> fast</span>}
      <span>Context <b className="text-foreground">{fmtCtx(m.contextWindow)}</b></span>
      {m.maxOutput ? <span>Max out <b className="text-foreground">{Math.round(m.maxOutput / 1000)}k</b></span> : null}
      {m.cost ? <span>${m.cost.input}/M in</span> : null}
      {m.cost ? <span>${m.cost.output}/M out</span> : null}
    </div>
  );
}

export function ModelsSettings() {
  const { model: fallbackModel, providerId, usable, loading } = useApiModeChoice();
  const qc = useQueryClient();
  const { data: providers = [] } = useQuery({ queryKey: ["providers"], queryFn: api.providers });
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: api.settings });

  const { data: models = [], error: modelsError } = useQuery({ queryKey: ["models", providerId], queryFn: () => api.models(providerId), enabled: !!providerId, retry: false });

  const saveSetting = useMutation({
    mutationFn: (b: Record<string, string>) => api.updateSettings(b),
    // Flow's brainReady is derived from the chosen provider, so it goes stale here.
    // Renaming a provider renames its automatic Cast character too.
    onSuccess: (s, b) => { qc.setQueryData(["settings"], s); void qc.invalidateQueries({ queryKey: ["flow-config"] }); if ("providerDisplayNames" in b) void qc.invalidateQueries({ queryKey: ["characters"] }); },
    onError: () => toast("Couldn’t save that choice. Try again."),
  });

  const provider = PROVIDERS.find((p) => p.id === providerId);
  const model = models.find((m) => m.id === settings?.liveModel);
  const efforts = ["auto", ...allowedEfforts(provider?.protocol, model?.reasoning ?? true, providerId)];
  const effort = settings?.liveEffort ?? "auto";

  const options: SearchOption[] = models.map((m) => {
    const bits = [hasVision(providerId, m) && "vision", m.reasoning ? "reasoning" : "fast"].filter(Boolean);
    return { value: m.id, label: m.display_name, hint: bits.join(" · ") };
  });

  // Warn only when we KNOW it can't see (false), not when capability is unknown.
  const liveBlind = model ? hasVision(providerId, model) === false : false;

  // One name per provider: the box always shows the selected provider's own
  // saved name ("" to fall back to the provider's name), never the last one typed.
  // The same name is what every picker shows, so a rename is not a dead box.
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const providerDisplayNames: Record<string, string> = (() => {
    try { return JSON.parse(settings?.providerDisplayNames ?? "{}") as Record<string, string>; } catch { return {}; }
  })();
  const savedName = providerDisplayNames[providerId] ?? "";
  const shownName = nameDraft ?? savedName;
  const shownProvider = (id: string): string =>
    providerDisplayNames[id]?.trim() || PROVIDERS.find((p) => p.id === id)?.name || id;

  const providerOptions: SearchOption[] = orderedProviders.map((p) => ({
    value: p.id,
    label: shownProvider(p.id),
    hint: p.keyless ? "no key needed" : providers.some((r) => r.kind === p.id && r.hasKey) ? "key saved" : "needs a key",
  }));

  const saveName = (name: string) => {
    const next = { ...providerDisplayNames, [providerId]: name.trim() };
    saveSetting.mutate({ providerDisplayNames: JSON.stringify(next) });
  };

  const changeModel = (id: string) => {
    const m = models.find((x) => x.id === id);
    const eff = ["auto", ...allowedEfforts(provider?.protocol, m?.reasoning ?? true, providerId)];
    const patch: Record<string, string> = { liveModel: id };
    if (effort !== "auto" && !eff.includes(effort)) patch.liveEffort = "auto";
    saveSetting.mutate(patch);
  };

  if (loading) return <LoadingRows rows={5} />;

  return (
    <div className="flex flex-col gap-7">
      <Section id="set-models-default" title="Default" desc="The web's default, and what boots with it.">
        <DefaultPick />
      </Section>

      <Section id="set-models-key" title="Model" desc={'"Alice of SIFTA Free" served online'}>
        <div className="flex flex-col gap-4">
          {!usable && !settings?.defaultAgent && (
            <EmptyState icon={KeyRound}>
              No key yet. Paste one below, or pick an Agent instead.
            </EmptyState>
          )}
          <ListGroup>
            <ListRow label="Name" detail="Shown in calls">
              <div className="min-w-0 flex-1 basis-56">
                <Input
                  value={shownName}
                  onChange={(e) => setNameDraft(e.currentTarget.value)}
                  onBlur={(e) => { const v = e.currentTarget.value.trim(); if (v !== savedName) saveName(v); setNameDraft(null); }}
                  placeholder={provider?.name ? `Shown as ${provider.name}` : "Name you serve this provider as"}
                  maxLength={60}
                  aria-label="Name shown to users for this provider"
                />
              </div>
            </ListRow>
            <div id="set-models-provider">
              <ListRow label="Provider">
                <div className="min-w-0 flex-1 basis-56">
                  <SearchSelect value={providerId} onChange={(id) => saveSetting.mutate({ liveProviderId: id, liveModel: "" })}
                    options={providerOptions} placeholder="Select a provider…" searchPlaceholder="Search providers…" emptyText="No providers match" />
                </div>
              </ListRow>
            </div>
            <ListRow label={provider?.keyless ? "Server" : "API key"} detail={provider?.keyless ? undefined : "Encrypted on this machine"}>
              <div className="min-w-0 basis-full"><ProviderKeyField key={providerId} kind={providerId} /></div>
            </ListRow>

            <div id="set-models-model">
              <ListRow label="Model" info={`Fetched live from ${provider?.name ?? "the provider"}. A fast one with vision suits voice best.`}>
                <div className="min-w-0 flex-1 basis-56">
                  <SearchSelect value={settings?.liveModel ?? ""} onChange={changeModel} options={options}
                    placeholder={models.length ? `Recommended: ${fallbackModel}` : "Add a key to load models…"}
                    disabled={!models.length} emptyText="No models match" />
                </div>
                {modelsError && <div role="alert" className="basis-full"><StatusDot tone="danger">{modelsError.message}</StatusDot></div>}
                {model && <div className="basis-full"><ModelBadges providerId={providerId} m={model} /></div>}
                {liveBlind && (
                  <Notice className="basis-full">
                    <AlertTriangle aria-hidden />
                    <span>
                      <b>{model?.display_name}</b> can’t see images, so camera and screen won’t work with it. Pick a model with vision.
                    </span>
                  </Notice>
                )}
              </ListRow>
            </div>

            <div id="set-models-effort">
              <ListRow label="Reasoning effort" info="Lowest keeps voice snappy. Higher thinks deeper but pauses longer before speaking.">
                <Segmented label="Reasoning effort" value={effort} onChange={(liveEffort) => saveSetting.mutate({ liveEffort })} wrap
                  options={efforts.map((e) => ({ id: e, label: e === "auto" ? `${effortName(e)} ✦` : effortName(e) }))} />
              </ListRow>
            </div>
          </ListGroup>
        </div>
      </Section>

      <Section id="set-agents-list" title="Inference Providers">
        <div className="flex justify-end pb-2"><AgentsRecheck /></div>
        <AgentsSettings />
      </Section>

      <Cast />
    </div>
  );
}

/** Cortex's default, in the same connected pick Computer Use uses. */
function DefaultPick() {
  const qc = useQueryClient();
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const choice = useApiModeChoice();
  const save = useMutation({
    mutationFn: (b: Record<string, string>) => api.updateSettings(b),
    onSuccess: (s) => { qc.setQueryData(["settings"], s); void qc.invalidateQueries({ queryKey: ["models"] }); void qc.invalidateQueries({ queryKey: ["flow-config"] }); },
    onError: () => toast("Couldn\u2019t save that choice. Try again."),
  });
  const value: InferencePickValue = {
    kind: settings?.defaultAgent ? "acp" : "api",
    providerId: choice.providerId,
    model: settings?.liveModel ?? "",
    effort: settings?.liveEffort ?? "auto",
    agentId: settings?.defaultAgent ?? "",
    agentModel: settings?.defaultAgentModel ?? "",
    agentEffort: settings?.defaultAgentEffort ?? "",
  };
  const change = (p: Partial<InferencePickValue>) => {
    const next = { ...value, ...p };
    if (next.kind === "acp") save.mutate({ defaultAgent: next.agentId, defaultAgentModel: next.agentModel, defaultAgentEffort: next.agentEffort });
    else save.mutate({ liveProviderId: next.providerId, liveModel: next.model, liveEffort: next.effort, defaultAgent: "", defaultAgentModel: "", defaultAgentEffort: "" });
  };
  return <InferencePick value={value} onChange={change} />;
}
