"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { FlowConfig } from "@companion/flow-store";
import { flowBrain, flowTurn } from "@companion/flow-store/shared";
import { desktopPlatform, isDesktop, isMac } from "@/lib/platform";
import { Switch, Button, ListGroup, ListRow, Segmented, type DotTone } from "@/components/ui";
import { flowBridge, type FlowPermissionName, type PermissionAskedFrom } from "@/lib/flow/bridge";
import { useFlowConfig, type FlowConfigPatch } from "@/lib/flow/useFlowConfig";
import { useFlowCapabilities } from "@/lib/flow/useCapabilities";
import { useWindowShown } from "@/lib/windowShown";
import { effectiveWait } from "@/lib/flow/wait";
import { dndNote } from "@/lib/flow/quiet";
import { keyListenerNote } from "@/lib/flow/failure";
import { keyName, silenceLabel, type Talk } from "@/lib/flow/hotkey";
import { loadPipelineConfig, onPipelineConfig, turnPresetOf, TURN_PRESETS } from "@/lib/live/pipelineConfig";
import { api, type ComputerGrant, type ComputerStatus } from "@/lib/api";
import { Section } from "@/components/settings/Section";
import { LinkRow, useSettingsNav } from "@/components/settings/nav";
import { KeyRow } from "@/components/settings/HowYouTalk";
import { ModeOnLine, MoreMenu, QueryState, StatusDot } from "@/components/settings/common";
import { useDefaultBrain } from "@/components/settings/WhoAnswers";
import { InferencePick, type InferencePickValue } from "@/components/settings/InferencePick";
import { HistorySection } from "@/components/settings/HistorySection";
import { SharedSettings } from "@/components/settings/SharedSettings";
import { SurfaceSpeech } from "@/components/settings/SurfaceSpeech";
import { clearFlowSessions, refreshFlowSessions, useFlowSessionCount } from "@/lib/flow/sessions";
import { AddonCard } from "./AddonCard";
import { InputAccessFix } from "./InputAccessFix";

// The Flow tab of Settings: only what Flow does that Chat does not, plus rows
// that show the shared settings Flow follows and go to them. Every control
// writes straight through to the store, and what comes back from the write is
// what the screen then shows: the parse is the authority, so a clamped value is
// visible rather than silently different from what was clicked.

const presetName = (v: Parameters<typeof turnPresetOf>[0]) => TURN_PRESETS.find((p) => p.id === turnPresetOf(v))?.name ?? "Custom";

export function FlowSettings() {
  const { config, save, error, loading, refetch } = useFlowConfig();
  const answers = useDefaultBrain();
  const go = useSettingsNav();
  const [pipeline, setPipeline] = useState(() => loadPipelineConfig());
  useEffect(() => onPipelineConfig(setPipeline), []);
  const { caps, refresh } = useFlowCapabilities();
  const keyNote = keyListenerNote(caps, "flow");

  // Computer Use keeps its own model from the first time this tab opens: it
  // takes a copy of today's pick, so changing one never moves the other.
  const hasOwnProvider = !!config?.brain.providerId;
  useEffect(() => {
    if (!config || hasOwnProvider || !answers.settings) return;
    const d = flowBrain(config, answers.settings);
    save({
      brain: { ...d, override: true, providerId: answers.settings.liveProviderId ?? "", model: answers.settings.liveModel ?? "", effort: answers.settings.liveEffort ?? "" },
    });
  }, [hasOwnProvider, answers.settings]);

  if (!config) return <QueryState loading={loading} error={error || null} retrying={false} onRetry={refetch} what="read Computer Use's settings" />;

  const quiet = config.voice.autoQuiet;
  const flowValue: InferencePickValue = {
    kind: config.brain.kind,
    providerId: config.brain.providerId,
    model: config.brain.model,
    effort: config.brain.effort,
    agentId: config.brain.agentId,
    agentModel: config.brain.agentModel,
    agentEffort: config.brain.agentEffort,
  };
  const changeFlowBrain = (p: Partial<InferencePickValue>) => {
    const next = { ...flowValue, ...p };
    save({ brain: {
      override: true, kind: next.kind,
      agentId: next.agentId, agentModel: next.agentModel, agentEffort: next.agentEffort,
      providerId: next.providerId, model: next.model, effort: next.effort,
    } });
  };
  const ownWait = flowTurn(config) !== null;
  const shared = effectiveWait("chat", pipeline, null);
  const own = config.voice.turn;
  const ownPace = turnPresetOf(own);

  return (
    <div className="flex flex-col gap-7">
      {caps && <ModeOnLine id="set-flow-status" mode="flow" on={caps.armed} />}
      <Section id="set-flow-trigger" title="Trigger" desc="How you open it, from any app.">
        {caps?.addonError
          ? <AddonCard error={caps.addonError} packaged={caps.packaged} user="flow" onRetry={refresh} />
          : (
            <ListGroup>
              <KeyRow role="flowKey" id="set-flow-open-key" label="Open and close" detail="Double-tap in any app." fallback="ctrl" talk={config.talk} save={save} />
              <TalkLinks talk={config.talk} />
              {keyNote && <div className="py-2"><StatusDot tone={caps?.hookError ? "danger" : "arc"}>{keyNote}</StatusDot></div>}
            </ListGroup>
          )}
      </Section>
      {error && <p className="text-label text-destructive-text">{error}</p>}

      <div id="set-flow-brain">
        <InferencePick value={flowValue} onChange={changeFlowBrain} />
      </div>

      <SharedSettings id="set-flow-shared" insertion={config.insertion} speaks />

      <Section id="set-flow-voice" title="Voice" desc="How Computer Use talks back.">
        <ListGroup>
          <Toggle label="Say replies out loud" on={config.voice.speakReplies} onFlip={(speakReplies) => save({ voice: { speakReplies } })} />
          {!ownWait && (
            <LinkRow label="Wait before answering" value={presetName(shared)} onGo={() => go("voice", "set-voice-wait")} />
          )}
          <div id="set-flow-wait">
            <Toggle label="Use a different pace for Computer Use" on={ownWait} onFlip={(turnOverride) => save({ voice: { turnOverride } })}
              detail="Computer Use can wait longer" info="Dictating is slower than chatting, so Computer Use can wait longer before it answers." />
          </div>
          {ownWait && (
            <div className="flex flex-col gap-2 py-3">
              <Segmented label="Computer Use's wait before answering" className="grid w-full" value={ownPace === "custom" ? null : ownPace}
                options={TURN_PRESETS.map((p) => ({ id: p.id, label: p.name, sub: `Up to ${p.values.holdMs / 1000} s`, title: p.desc }))}
                onChange={(id) => save({ voice: { turn: TURN_PRESETS.find((p) => p.id === id)!.values } })} />
              {ownPace === "custom" && <p className="text-caption text-faint">Custom: Computer Use keeps timings from an earlier version. Pick one to replace them.</p>}
            </div>
          )}
        </ListGroup>
      </Section>

      <SurfaceSpeech id="set-flow-speech" surface="flow" config={config} save={save} />

      <Section id="set-flow-speed" title="Speed and care" desc="How fast it acts, and when it stops to ask.">
        <ListGroup>
          <div className="flex flex-col gap-2 py-3">
            <Segmented label="How fast Computer Use acts" className="grid w-full" value={config.speed}
              options={[
                { id: "default", label: "Default", title: "Lets each page finish painting before the next look." },
                { id: "fastest", label: "Fastest", title: "Shorter settle after each action, for the quickest run." },
              ]}
              onChange={(id) => save({ speed: id === "fastest" ? "fastest" : "default" })} />
            <p className="text-caption text-faint">Fastest shortens the pause after each click or key. It can say “go faster” out loud too, for this session only.</p>
          </div>
          <Toggle label="Ask before something that cannot be undone" on={config.confirmActions}
            detail="Sending, paying, deleting" info="Computer Use takes your permission to act once. With this on, an action that cannot be taken back is named and asked about again, and silence counts as no."
            onFlip={(confirmActions) => save({ confirmActions })} />
        </ListGroup>
      </Section>

      <Section id="set-flow-quiet" title="Go quiet when" desc="Replies switch to text for that turn.">
        <ListGroup>
          <Toggle label="A meeting app is in front" on={quiet.meetingApps}
            onFlip={(meetingApps) => save({ voice: { autoQuiet: { ...quiet, meetingApps } } })} />
          <Toggle label="Another app is using the mic" on={quiet.micContention}
            onFlip={(micContention) => save({ voice: { autoQuiet: { ...quiet, micContention } } })} />
          <Toggle label="Do Not Disturb is on" on={quiet.systemDnd} info={dndNote(desktopPlatform) || undefined}
            onFlip={(systemDnd) => save({ voice: { autoQuiet: { ...quiet, systemDnd } } })} />
        </ListGroup>
      </Section>

      <Section id="set-flow-stream" title="Live stream" desc="A steady look at the screen while Computer Use is open.">
        <ListGroup>
          <Toggle label="Stream the screen while Computer Use is open" on={config.stream.enabled}
            detail="Applies the next time Computer Use opens"
            info="Computer Use samples the screen a couple of times a second and sends it to whoever answers, so a turn starts knowing what is there. Frames are kept in memory only, never saved, and the stream pauses while a password field has the keyboard."
            onFlip={(enabled) => save({ stream: { enabled } })} />
          {config.stream.enabled && (
            <div className="flex flex-col gap-2 py-3">
              <Segmented label="How often it looks" className="grid w-full" value={String(config.stream.screen.fps)}
                options={[1, 2, 3, 4].map((n) => ({ id: String(n), label: `${n} a second`, title: `${n} screen capture${n === 1 ? "" : "s"} a second` }))}
                onChange={(id) => save({ stream: { screen: { fps: Number(id) } } })} />
              <p className="text-caption text-faint">More looks a second see faster changes and cost more. Two is the default.</p>
            </div>
          )}
        </ListGroup>
      </Section>

      <Section id="set-flow-access" title="Access" desc="What this machine lets Computer Use do.">
        <AccessRows config={config} save={save} />
      </Section>

      <FlowHistory keep={config.history} save={save} />
    </div>
  );
}

/** How long Flow's sessions and their screenshots stay, and Clear all. The list is on Flow's home. */
function FlowHistory({ keep, save }: { keep: FlowConfig["history"]; save: (patch: FlowConfigPatch) => void }) {
  const qc = useQueryClient();
  const { data: stored } = useFlowSessionCount();
  // The store prunes to the new length on its next read, which has to wait for the save to land.
  const kept = useRef(keep);
  useEffect(() => {
    if (kept.current === keep) return;
    kept.current = keep;
    void refreshFlowSessions(qc);
  }, [keep, qc]);
  return (
    <HistorySection id="set-flow-history" mode="flow" noun="sessions" desc="What you asked and the screenshots Computer Use took, kept on this machine only."
      keep={keep} onKeep={(history) => save({ history })} count={stored?.total} held={stored?.running ? "running" : undefined} offDetail="Each one goes once it ends"
      onClear={() => clearFlowSessions(qc)}>
      A session still running is never deleted.
    </HistorySection>
  );
}

/** How you talk and Close after silence, set in General for every mode. A call never closes on silence, so Chat leaves that row out. */
export function TalkLinks({ talk, silence: closes = true }: { talk: Talk; silence?: boolean }) {
  const go = useSettingsNav();
  const silence = talk.closeAfterSilenceMs;
  return (
    <>
      <LinkRow label="How you talk" onGo={() => go("general", "set-general-talk")}
        value={talk.mode === "ptt" ? `Push to talk, hold ${keyName(talk.pttKey, desktopPlatform)}` : "Hands-free"} />
      {closes && (
        <LinkRow label="Close after silence" onGo={() => go("general", "set-general-silence")}
          value={silence === null ? "Never" : silenceLabel(silence)} />
      )}
    </>
  );
}

/** The four grants Flow runs on. Shared with the first run so both screens
 *  describe the same switches in the same words. */
export function AccessRows({ config, save, askedFrom = "flow_settings" }: { config: FlowConfig | null; save: (patch: FlowConfigPatch) => void; askedFrom?: PermissionAskedFrom }) {
  // Polled while shown: macOS never calls back when a grant is given.
  const { caps, error, refresh } = useFlowCapabilities(true);
  // Windows has no grant to give the helper; macOS and Linux do.
  const computer = useComputerGrants(isDesktop && (isMac || desktopPlatform === "linux"));
  if (!isDesktop) return <p className="text-label text-muted-foreground">Available in the desktop app.</p>;

  const perms = caps?.permissions ?? null;
  const ask = (what: FlowPermissionName) => () => void flowBridge()?.request(what, askedFrom).then(refresh);
  // Where the platform has a settings page for the grant: all three on macOS, the microphone on Windows.
  const settings = (what: FlowPermissionName) =>
    isMac || (desktopPlatform === "win32" && what === "microphone") ? () => void flowBridge()?.openSettings(what) : undefined;
  const consent = !!config?.consent.granted;
  const micOk = perms?.microphone === "granted";
  const inputOk = !!perms?.accessibility && perms.postEvents !== false;
  const screenOk = !!perms?.screenRecording && caps?.report?.capture !== false;
  // A row with no ⋯ keeps its place while another row shows one, so every Allow lines up.
  const menuSlot = (!micOk && !!settings("microphone")) || (!inputOk && !!settings("accessibility")) || (!screenOk && !!settings("screen"));

  return (
    <div className="flex flex-col gap-3">
    <ListGroup>
      {error && (
        <ListRow label={<StatusDot tone="danger">{error}</StatusDot>}>
          <Button size="sm" onClick={refresh}>Check now</Button>
        </ListRow>
      )}
      <Status label="Microphone" ok={micOk}
        state={micOk ? "Allowed" : perms?.microphone === "denied" ? "Refused" : "Not asked"}
        tone={perms?.microphone === "denied" ? "danger" : undefined}
        action={{ label: "Allow", run: ask("microphone") }} settings={settings("microphone")} />
      <Status label={isMac ? "Accessibility" : "Input access"} ok={inputOk}
        state={inputOk ? "Allowed" : "Not allowed"}
        action={{ label: "Allow", run: ask("accessibility") }} settings={settings("accessibility")} />
      <Status label="Screen" ok={screenOk}
        state={!perms?.screenRecording ? "Not allowed" : caps?.report?.capture === false ? "Reopen Imperial Daily to use it" : "Allowed"}
        action={perms?.screenRecording ? undefined : { label: "Allow", run: ask("screen") }} settings={settings("screen")} />
      {computer.status?.available && computer.status.grants.map((g) => (
        <Status key={g.id} label={`Computer use: ${g.id === "accessibility" ? "Accessibility" : "Screen"}`} ok={g.granted}
          state={g.granted ? "Allowed" : "Not allowed"} action={{ label: "Allow", run: () => computer.request(g.id) }}
          detail={g.granted ? undefined : g.detail} menuSlot={menuSlot} />
      ))}
      <Status label="Act on this machine" ok={consent} state={consent ? "Allowed" : "Asks first"}
        action={{
          label: consent ? "Take it back" : "Allow",
          run: () => save({ consent: consent ? { granted: false, at: "" } : { granted: true, at: new Date().toISOString() } }),
        }} keep menuSlot={menuSlot} />
    </ListGroup>
    {caps?.hookError && <InputAccessFix access={caps.inputAccess} launchPath={caps.launchPath} onRetry={refresh} />}
    </div>
  );
}

/** The computer-use helper's grants, polled while shown for the same reason as Flow's. */
function useComputerGrants(enabled: boolean) {
  const [status, setStatus] = useState<ComputerStatus | null>(null);
  const shown = useWindowShown();
  useEffect(() => {
    if (!enabled || !shown) return;
    let live = true;
    const read = () => api.computerPermissions().then((s) => { if (live) setStatus(s); }).catch(() => {});
    void read();
    const timer = setInterval(read, 2000);
    return () => { live = false; clearInterval(timer); };
  }, [enabled, shown]);
  const request = (id: ComputerGrant["id"]) => void api.requestComputerPermission(id).then(setStatus).catch(() => {});
  return { status, request };
}

function Toggle({ label, detail, info, on, onFlip }: { label: string; detail?: string; info?: string; on: boolean; onFlip: (v: boolean) => void }) {
  return (
    <ListRow label={label} detail={detail} info={info} asLabel>
      <Switch on={on} onFlip={() => onFlip(!on)} />
    </ListRow>
  );
}

/** A grant: a dot, a word, and the one thing to do about it. The action hides
 *  once granted, except where granting is also the way back out (`keep`).
 *  `settings` is the way in by hand, for when the prompt is not wanted, under ⋯;
 *  `menuSlot` holds that ⋯'s room on a row without one. */
function Status({ label, ok, state, tone, action, keep, settings, detail, menuSlot }: {
  label: string; ok: boolean; state: string; tone?: DotTone; action?: { label: string; run: () => void }; keep?: boolean; settings?: () => void; detail?: string; menuSlot?: boolean;
}) {
  const acting = !!action && (keep || !ok);
  const menu = !!settings && !ok;
  return (
    <ListRow label={label} detail={detail}>
      <span className="shrink-0"><StatusDot tone={tone ?? (ok ? "success" : "arc")}>{state}</StatusDot></span>
      {acting && <Button size="sm" onClick={action.run}>{action.label}</Button>}
      {menu ? <MoreMenu label={`More for ${label}`} actions={[{ label: "Open system settings", run: settings }]} />
        : acting && menuSlot && <span aria-hidden className="size-control-sm shrink-0" />}
    </ListRow>
  );
}
