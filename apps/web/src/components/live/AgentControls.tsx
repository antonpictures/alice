"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { AntIcon } from "@/components/AntIcon";
import { useQuery } from "@tanstack/react-query";
import { agentLabel, isAgentId } from "@companion/shared";
import { api, type AgentStatus } from "@/lib/api";
import { BUILTIN_PROVIDERS } from "@companion/harness/registry";
import { useApiModeChoice } from "@/lib/live/useApiModeChoice";
import { agentState, API_KEY } from "@/components/settings/WhoAnswers";
import { useLiveStore } from "@/lib/live/liveStore";
import { useCallLines } from "@/lib/live/useCallLines";
import { selectedLineId } from "@/lib/live/castPick";
import type { AgentId } from "@/lib/live/liveClient";
import { AgentIcon } from "./AgentIcon";
import { OpenLiveOrb } from "@/components/OpenLiveOrb";
import { ModalVoiceInput } from "./ModalVoiceInput";
import { AskLine } from "./AskLine";
import { usePresence } from "@/lib/usePopIn";
import { useFocusTrap } from "@/lib/useFocusTrap";
import { isHosted } from "@/lib/hosted";
import { cn } from "@/lib/cn";
import { useNoDrag } from "@/lib/useNoDrag";
import { Button, groupLabel, menuItem, menuPanel, MenuCheck, useMenu, pill, sidePanel } from "@/components/ui";

/** What Chat can talk to, in the two groups every "who answers" place uses:
 *  the API key, then the coding agents set up on this machine, then one line
 *  for those that are not. Agents hidden in Settings stay out, but the bound
 *  one is always listed, so an old conversation still shows what it talks to. */
function useTalkTo(boundAgent: AgentId | null, enabled = true) {
  const { data: rows } = useQuery({ queryKey: ["agents"], queryFn: api.agents, enabled });
  const shown = (rows ?? []).filter((r): r is AgentStatus & { id: AgentId } => isAgentId(r.id) && (!r.hidden || r.id === boundAgent));
  // Before the probe answers, the bound agent is all that is known.
  const agents: { id: AgentId; label: string; state?: string }[] = rows
    ? shown.filter((r) => r.installed || r.id === boundAgent).map((r) => ({ id: r.id, label: r.label, state: agentState(r).text }))
    : boundAgent ? [{ id: boundAgent, label: agentLabel(boundAgent) }] : [];
  return { agents, missing: shown.filter((r) => !r.installed && r.id !== boundAgent), loaded: !!rows };
}

/** Top-bar selector: what THIS conversation talks to: your API key or a coding
 *  agent (Claude Code / Codex / Cursor). Persisted per conversation. The menu
 *  flips above the trigger when there is no room below — a selector low on the
 *  screen (the lobby's) used to open off the bottom edge and be unreachable.
 *  `pending` while the default it shows is still being read, so it never says
 *  the API key meanwhile. */
export function AgentSelect({ pending = false }: { up?: boolean; pending?: boolean }) {
  const boundAgent = useLiveStore((s) => s.boundAgent);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const noDrag = useNoDrag();
  const { open, mounted, requestClose, toggle } = useMenu(ref, menuRef);
  const [up, setUp] = useState(false);
  // Where it opens from, not a guess: below when there is room, above otherwise.
  useEffect(() => {
    if (!mounted) return;
    const r = ref.current?.getBoundingClientRect();
    if (r) setUp(window.innerHeight - r.bottom < 280 && r.top > window.innerHeight - r.bottom);
  }, [mounted]);
  // The probe runs the person's login shell, so it waits for the menu to open.
  const { agents } = useTalkTo(boundAgent, mounted);
  // The owner's own names win: what Settings > Call lines calls each inference
  // character is the name people see, over the vendor's or the card's.
  const cast = useLiveStore((s) => s.cast);
  const choice = useApiModeChoice();
  const hosted = isHosted();
  // The Cast roster and the one pick, shared with the ticker: a provider line
  // saves its provider+model, an agent line binds that agent, so the line and
  // model pills below always name what was picked.
  const { settings, savedLines, savedById, pick: pickLine } = useCallLines({ enabled: mounted });
  const mine = (id: string) => savedLines.find((l) => l.operator === id)?.name?.trim() || "";
  const lineName = (id: AgentId, fallback: string) => mine(id) || cast.find((c) => c.id === id)?.name?.trim() || fallback;
  const freeName = mine("alice") || (settings?.siteFreeName ?? "").trim() || "Alice of SIFTA Free";
  // The call line this thread runs on: every character is served by it. Before a
  // call (the lobby), the live store has no lines yet — fall back to the saved
  // Cast list, so every inference character is here to see and pick, every load.
  const lines = useLiveStore((s) => s.lines);
  const activeLine = useLiveStore((s) => s.activeLine);
  const defaultLine = savedLines.find((l) => l.id === settings?.callLine) ?? savedLines.find((l) => l.operator === "alice") ?? savedLines[0];
  // ONE list: the Cast. Before a call the saved list is the roster (healed into
  // the store by the settings route, defaults when nothing is saved yet); during
  // a call the live lines are. No separate MODEL/AGENT groups underneath — the
  // same ten characters used to appear three times with three name sets.
  // On the website the lobby has no live lines and settings is owner-only
  // (401 for visitors): the cast endpoint is the public roster with the
  // owner's saved names, so the lobby list matches the call's.
  const { data: serverCast } = useQuery({ queryKey: ["characters"], queryFn: () => api.characters(), enabled: mounted && hosted, retry: 1 });
  const baseRows = lines?.length ? lines : serverCast?.lines?.length ? serverCast.lines : savedLines.map((l) => ({ id: l.id, name: l.name, operator: l.operator, hasBrain: !!l.provider, provider: l.provider, model: l.model }));
  // One checked row, always: the pick wins over the legacy provider+model
  // match (liveProviderId can coincidentally name another line's model —
  // OR-ing both showed two checkmarks).
  const providerMatchId = savedLines.find((l) => l.provider && choice.providerId === l.provider && !!l.model && choice.model === l.model)?.id;
  // A key can be cleared while its automatic line is still selected. Never
  // leave the checkmark on a row that is no longer in the roster.
  const checkedLineId = selectedLineId(baseRows, activeLine, providerMatchId, defaultLine?.id);
  const menuRows = baseRows.map((l) => {
    // An automatic line is not in the saved Cast JSON; fall back to the live
    // line row so its provider/model detail and pick behave like any other.
    const saved = savedById.get(l.id) ?? l;
    const provider = saved.provider || l.provider || "";
    const model = saved.model || l.model || "";
    const agent = !provider ? agents.find((a) => a.id === l.operator) : undefined;
    // Provider+model detail only when this browser actually loaded the owner's
    // saved list; for a website visitor (settings is owner-only) the defaults
    // would invent a provider the line doesn't run — say inference/agent only.
    const detail = provider && settings
      ? `${BUILTIN_PROVIDERS.find((p) => p.id === provider)?.name ?? provider}${model ? ` · ${model}` : ""}`
      : provider ? (l.hasBrain ? "Our inference" : "Its agent answers")
      : agent ? agent.state ?? "Its agent answers" : "Its agent answers";
    const checked = boundAgent
      ? (!provider && l.operator === boundAgent)
      : l.id === checkedLineId;
    return { id: l.id, name: l.name, operator: l.operator, provider, detail, checked };
  });
  // The pill names the checked row — the lobby pick included (activeLine),
  // not just a live call's line. A local pick also beats the loading "…".
  const currentLine = baseRows.find((l) => l.id === checkedLineId)?.name ?? (hosted ? defaultLine?.name : undefined);
  const label = boundAgent ? lineName(boundAgent, agentLabel(boundAgent)) : hosted ? (currentLine ?? freeName) : pending ? "\u2026" : API_KEY;
  // Picking a cast member switches this thread's inference for real: a provider
  // row runs on that provider+model (desktop), an agent row binds that agent,
  // and a live line switch tells the server who leads. On the website a visitor
  // only ever picks the line — never the owner's keys.
  const pickRow = (row: (typeof menuRows)[number]) => {
    requestClose();
    pickLine(row);
  };

  return (
    <div ref={ref} className={cn("relative min-w-0 max-w-full", noDrag)}>
      <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label={`Who answers: ${label}`}
        className={cn(pill, "min-w-0 max-w-full gap-2 pl-1")}>
        <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-foreground/[0.06]">
          {pending ? null : boundAgent ? <AgentIcon id={boundAgent} className="size-3.5" /> : <OpenLiveOrb size={16} />}
        </span>
        <span data-chip-label className="min-w-0 truncate">{label}</span>
        <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition", open && "rotate-180")} />
      </button>
      {mounted && (
        <div ref={menuRef} role="menu" aria-label="Who answers" className={cn("openlive-scroll absolute left-0 z-overlay max-h-[min(24rem,60vh)] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto text-left", up ? "bottom-full mb-1.5" : "mt-1.5", menuPanel)}>
          {/* The Cast: every inference character, once. Picking one is the whole
              switch — its provider+model, or its agent, on this thread. */}
          <div role="group" aria-label="Cast">
            <p aria-hidden className={cn("px-2.5 pb-1 pt-1.5", groupLabel)}>Cast</p>
            {/* On the website visitors see only the Cast names — no "Our
                inference" / "Signed in · version" provider detail. Desktop
                still shows it. */}
            {menuRows.map((row) => (
              <Item key={row.id} checked={row.checked} onClick={() => pickRow(row)}
                icon={row.provider ? <AntIcon className="size-4 text-muted-foreground" /> : isAgentId(row.operator) ? <AgentIcon id={row.operator} className="size-4" /> : <AntIcon className="size-4 text-muted-foreground" />} name={row.name}
                detail={hosted ? undefined : row.detail} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Item({ checked, onClick, icon, name, detail }: { checked: boolean; onClick: () => void; icon: React.ReactNode; name: string; detail?: string }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={checked} onClick={onClick} className={cn(menuItem, "text-body text-foreground")}>
      <span className="grid size-4 shrink-0 place-items-center">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{name}</span>
        {detail && <span className="block truncate text-caption text-muted-foreground">{detail}</span>}
      </span>
      {checked && <MenuCheck />}
    </button>
  );
}

/** Seconds until the server's auto-deny, ticking once a second. Null without a
 *  deadline (older server) or once it has passed. */
function useCountdown(expiresAt?: number): number | null {
  const [left, setLeft] = useState(() => (expiresAt ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)) : null));
  useEffect(() => {
    if (!expiresAt) { setLeft(null); return; }
    const tick = () => setLeft(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresAt]);
  return left;
}

/** Overlay shown when a bound agent asks permission (run a command, edit files).
 *  The question is also spoken; answer by tapping a chip OR saying yes/no. An
 *  unanswered ask auto-denies server-side — the countdown makes that visible. */
export function PermissionPrompt({ answerPermission }: { answerPermission: (optionId: string) => void }) {
  const live = useLiveStore((s) => s.permission);
  const rootRef = useRef<HTMLDivElement>(null);
  const open = !!live;
  // Retain the last ask through the exit fade (it's null the instant it's answered).
  const last = useRef(live);
  if (live) last.current = live;
  const permission = live ?? last.current;
  const left = useCountdown(permission?.expiresAt);
  const mounted = usePresence(rootRef, open);
  const titleId = useId();
  // Esc is a "no": the conservative answer, never an approval.
  const reject = permission?.options.find((o) => o.id === "deny" || o.kind?.startsWith("reject"));
  useFocusTrap(rootRef, mounted, () => { if (live && reject) answerPermission(reject.id); });
  if (!mounted || !permission) return null;
  const firstAllow = permission.options.findIndex((o) => o.id !== "deny" && !o.kind?.startsWith("reject"));
  const mmss = left != null ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : null;
  return (
    // A real centered modal: the agent is blocked on this answer, so it owns the
    // stage. Dim backdrop (no click-through — an approval needs an explicit
    // answer), card centered in the main view. z-modal keeps it above Settings if
    // that's open mid-call (else the ask renders behind it and auto-denies).
    <div ref={rootRef} className="ol-over-settings fixed inset-0 z-modal grid place-items-center scrim px-4">
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className={cn(sidePanel(true), "animate-modal-in w-full max-w-md gap-3 p-4")}>
        <AskLine id={titleId} question={permission.question} />
        <ModalVoiceInput hint="Say “yes” to allow, or “no” to reject" />
        <div className="flex flex-wrap justify-end gap-2">
          {permission.options.map((o, i) => (
            <Button key={o.id} size="sm" onClick={() => answerPermission(o.id)}
              variant={o.id === "deny" || o.kind?.startsWith("reject") ? "ghost" : i === firstAllow ? "primary" : "secondary"}>
              {o.label}
            </Button>
          ))}
        </div>
        {mmss && <p className="text-center text-caption text-faint">
          <span className={cn("tabular-nums", (left ?? 0) <= 30 && "text-danger")}>Auto-deny in {mmss}.</span>
        </p>}
      </div>
    </div>
  );
}
