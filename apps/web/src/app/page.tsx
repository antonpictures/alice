"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useQueryClient } from "@tanstack/react-query";
import { EXIT, SHEET } from "@/lib/motion";
import { APP_MODES, useUi } from "@/lib/uiStore";
import { LiveDock } from "@/components/live/LiveDock";
import { PhoneHome } from "@/components/live/PhoneHome";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { useTourGate } from "@/components/SpotlightTour";
import { useAppVersion } from "@/lib/useAppVersion";
import { useHydrated } from "@/lib/useHydrated";
import { setConversationBind } from "@/lib/live/useLiveSession";
import { useLiveStore } from "@/lib/live/liveStore";
import { useDefaultAgent } from "@/components/settings/WhoAnswers";
import { loadModels, modelsCached, modelsReady } from "@/lib/live/models";
import { wirePanelCmdRouter } from "@/lib/live/panelBridge";
import { flowBridge } from "@/lib/flow/bridge";
import { FlowShell } from "@/components/flow/FlowShell";
import { CommandPalette } from "@/components/CommandPalette";
import { ShortcutsSheet } from "@/components/ShortcutsSheet";
import { ConnectionBanner } from "@/components/ConnectionBanner";
import { PrivacyNotice } from "@/components/PrivacyNotice";
import { FeedbackPrompt } from "@/components/FeedbackPrompt";

import { isHosted } from "@/lib/hosted";

// Views slide the way the switch reads: Chat, Flow, Dictate, left to right.
// `custom` is the direction (1 rightward, -1 leftward, 0 to only cross-fade).
const VIEW = {
  variants: {
    enter: (d: number) => ({ x: `${d * 6}%`, opacity: 0 }),
    // The leaving view clears out before the arriving one is half in: at equal
    // speeds both heroes sat on screen at half strength, a double-exposed orb.
    shown: { x: "0%", opacity: 1, transition: { ...SHEET, delay: 0.08 } },
    exit: (d: number) => ({ x: `${d * -6}%`, opacity: 0, transition: EXIT }),
  },
  initial: "enter", animate: "shown", exit: "exit",
  transition: SHEET,
} as const;

export default function Home() {
  const appVersion = useAppVersion();
  const liveOpen = useUi((s) => s.liveOpen);
  const setLiveOpen = useUi((s) => s.setLiveOpen);
  const openSettings = useUi((s) => s.openSettings);
  const activeChatId = useUi((s) => s.activeChatId);
  const newConversation = useUi((s) => s.newConversation);
  const mode = useUi((s) => s.mode);
  const reduce = useReducedMotion();
  const hydrated = useHydrated();
  // The first-run notice goes first: two overlays would contend for the same first look.
  const [noticePending, setNoticePending] = useState(false);
  const [welcomePending] = useState(false);
  // Every tour, in any mode, waits for both.
  useEffect(() => useTourGate.setState({ firstRun: noticePending || welcomePending }), [noticePending, welcomePending]);
  // The home's "Who answers" is what the next new chat talks to: the default each
  // time the home comes back, and whenever the default changes.
  const defaultAgent = useDefaultAgent();
  // Before paint, so the chip never renders the old bind beside a default that has loaded.
  // The website starts on Alice: a coding agent there is bound by name (and is the
  // owner's alone), never inherited from the desktop default.
  useLayoutEffect(() => { if (!liveOpen && defaultAgent !== undefined) useLiveStore.getState().set({ boundAgent: isHosted() ? null : defaultAgent }); }, [liveOpen, defaultAgent]);

  // Warm the on-device voice models in the background as soon as the app loads, so
  // opening Live doesn't stall on "Preparing…". Only when the weights are already
  // cached — a fresh install still downloads via the explicit pre-call button (we
  // don't silently pull hundreds of MB on first launch).
  useEffect(() => {
    if (modelsCached() && !modelsReady()) void loadModels(() => {}, "launch_warm").catch(() => {});
  }, []);

  // Desktop: route the orb's call controls (mute / end) to the live call.
  useEffect(() => {
    wirePanelCmdRouter();
    // Flow's orb asked for the whole window. It opens on Flow, because that is
    // what the person was already in, and on the settings page the fix is on.
    flowBridge()?.onShow?.((to) => {
      useUi.getState().setMode("flow");
      const [, tab, anchor] = /^([a-z]+)-settings(?:#([a-z0-9-]+))?$/.exec(to) ?? [];
      if (tab) useUi.getState().openSettingsTab(tab, anchor ? { anchor } : undefined);
    });
  }, []);

  // The tray turns Dictate on and off with this window out of the loop; main says so here.
  const qc = useQueryClient();
  useEffect(() => flowBridge()?.onSettingsChanged?.(() => void qc.invalidateQueries({ queryKey: ["flow-config"] })), [qc]);

  // There is no hero reveal: the home is a list, and a list that animates itself
  // into place every time you hang up is a list that gets in the way. The mark
  // inside PhoneHome keeps its own idle motion.

  const startNew = (opts?: { dial?: boolean }) => {
    // Mid-call (the palette's new chat, the home under the stage): hang up
    // first, synchronously, then switch+dial — see ThreadPill.
    useLiveStore.getState().hangUp?.();
    newConversation();
    // Carry the home's "Who answers" pick onto the freshly created conversation,
    // the API key too, so a later change of default never moves it.
    setConversationBind(useUi.getState().activeChatId, useLiveStore.getState().boundAgent);
    // Dialed from the phone: the stage starts the call at once; anything it
    // still needs is named on the stage itself, never a setup screen.
    if (opts?.dial) useUi.getState().setAutoStart(true);
    setLiveOpen(true);
  };

  // The tray's New call dials like the home's does; a call already on is left alone.
  const startNewRef = useRef(startNew);
  startNewRef.current = startNew;
  useEffect(() => flowBridge()?.onNewCall?.(() => {
    useUi.getState().closeSettings();
    if (useLiveStore.getState().active) return;
    useUi.getState().setMode("chat");
    startNewRef.current({ dial: true });
  }), []);

  // Flow and Dictate swap the whole window rather than sharing the lobby's
  // centred layout. Their keys are armed by the owner renderer either way, so
  // this only changes what is on screen. A call in progress keeps Chat up: you
  // cannot switch mid-call. The switch and Settings sit outside the sliding
  // views, so changing mode never moves or remounts them.
  const view = liveOpen ? "chat" : mode;
  // The direction is fixed on the render the view changes in; a re-render keeps it.
  const shown = useRef({ view, dir: 0 });
  if (shown.current.view !== view) shown.current = { view, dir: Math.sign(APP_MODES.indexOf(view) - APP_MODES.indexOf(shown.current.view)) };
  const dir = reduce ? 0 : shown.current.dir;

  return (
    // The one stacking context the views used to own: at rest the views add none,
    // so Settings, tours and the switch layer exactly as before. x-clip stops the
    // slide from flashing a horizontal scrollbar.
    <div className="relative z-10 overflow-x-clip">
      {/* Layers (globals.css "Layers under glass"): under the glass look the window
          is see-through, so a full-window surface hides the layers it covers. */}
      <div data-layer="view" className="relative">
      <AnimatePresence initial={false} mode="popLayout" custom={dir}>
        {view === "flow" ? (
          <motion.main key="flow" custom={dir} {...VIEW} className="relative flex min-h-dvh flex-col text-left">
            {hydrated && <FlowShell />}
          </motion.main>
        ) : (
          <motion.main key="chat" custom={dir} {...VIEW} className="openlive-scroll fade-top fade-under-switch relative h-dvh overflow-y-auto">
            <div className="relative flex min-h-full flex-col">
              {/* Frameless-window drag handle: a title-bar-high strip clear of the macOS
                  traffic lights and the Windows/Linux caption buttons, both (the
                  server cannot tell which this window has). Desktop only (.desktop). The
                  hole is the mode switch's; see SwitchHole for why the strip has to cut
                  it rather than the switch. */}
              <div className="app-drag fixed left-traffic-lights right-window-controls top-0 z-0 h-14" />

              <div data-tour-root className="min-h-full">
                <PhoneHome version={appVersion} onNewCall={startNew} onOpenSettings={openSettings} />
              </div>

            </div>
          </motion.main>
        )}
      </AnimatePresence>
      </div>
      {liveOpen && <div data-layer="stage"><LiveDock key={activeChatId} chatId={activeChatId} onExit={() => setLiveOpen(false)} /></div>}
      <SettingsPage />
      <CommandPalette onNewChat={() => startNew({ dial: true })} />
      <ShortcutsSheet />
      <ConnectionBanner />
      <PrivacyNotice onPending={setNoticePending} />
      <FeedbackPrompt hold={noticePending || welcomePending || liveOpen} />
    </div>
  );
}

