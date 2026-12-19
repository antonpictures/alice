import { useLiveStore } from "@/lib/live/liveStore";
import { featureUsed } from "@/lib/featureUse";
import { persisted, savedGroup, type Fields } from "@/lib/persist";
import { capabilityTab, resolveSettingsTab, type CapabilityTab } from "@/lib/settingsSearch";
import { isHosted } from "@/lib/hosted";

const newId = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `chat-${Date.now()}`);

// App-wide UI state: the settings modal, whether the live UI is open, the active
// conversation id (so the top bar can start a new one / resume a past one without
// prop-drilling), and which half of the app the window shows. What the main
// window shows is remembered in ui.json (lib/persist.ts) and comes back on the
// next launch: the mode, the open chat, the open Settings tab.
interface UiState {
  settingsOpen: boolean;
  settingsTab: string | null;             // deep-link a tab when opening (consumed by the modal)
  settingsOrigin: string;                 // where Settings was opened from, for its "Back to …"
  openSettings: () => void;
  /** Open Settings straight to a tab, and optionally to one row on it (a search result's anchor and reveal). */
  openSettingsTab: (tab: string, at?: SettingsJump) => void;
  /** The row a deep link asked for, consumed with `settingsTab`. */
  settingsJump: SettingsJump | null;
  closeSettings: () => void;
  /** The Settings tab on screen, kept by SettingsPage so a relaunch reopens it. */
  settingsShown: string | null;
  /** The Capabilities subtab: the one a deep link or this viewer last chose. */
  capabilitiesTab: CapabilityTab;
  setCapabilitiesTab: (t: CapabilityTab) => void;
  liveOpen: boolean;
  setLiveOpen: (v: boolean) => void;
  activeChatId: string;
  resumeChat: (id: string) => void;   // switch to a saved conversation
  newConversation: () => void;        // fresh id
  /** Which half of the app the window is showing. Flow's hotkey is armed in both. */
  mode: AppMode;
  setMode: (m: AppMode) => void;
  /** The ⌘K command palette and the "?" shortcuts sheet. Opening one closes the other. */
  paletteOpen: boolean;
  setPaletteOpen: (v: boolean) => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (v: boolean) => void;
  /** Chat's home is a phone: its recents are by date (newest first) or by name. */
  recentsSort: "date" | "name";
  setRecentsSort: (v: "date" | "name") => void;
  /** Set when a conversation is dialed (the phone home): the stage starts the call at once, unless something needs the person first. */
  autoStart: boolean;
  setAutoStart: (v: boolean) => void;
  /** CLI sessions hidden from Imperial Daily, reversibly. Nothing on disk was deleted. Keys `<agent>:<id>`. */
  hiddenExternal: readonly string[];
  hideExternal: (key: string) => void;   // hide one agent's session from this list
  unhideExternal: (key: string) => void; // bring it back
  clearHiddenExternal: () => void;       // unhide everything
  /** The call's transcript panel, open or not, and its width in px. */
  transcriptOpen: boolean;
  transcriptWidth: number;
}

export type AppMode = "chat" | "flow";
export const APP_MODES: readonly AppMode[] = ["chat", "flow"];
export const MODE_LABEL: Record<AppMode, string> = { chat: "Chat", flow: "Computer Use" };
/** The conversation open in the lobby or a call, which no history prune or Clear all takes; "" with none. */
export const chatOnScreen = (s: { liveOpen: boolean; activeChatId: string }): string => (s.liveOpen ? s.activeChatId : "");
interface SettingsJump { anchor: string; reveal?: string }

const TRANSCRIPT_WIDTH = { min: 280, max: 640, initial: 360 } as const;

// Only the main window says what is on screen: Flow's hidden windows hold this
// store too, and saving their idle copy would close the chat the person left open.
const mainWindow = () => typeof location !== "undefined" && location.pathname === "/";

/** Saved fields into state. The layout has already dropped a chat that is gone. */
function restore(f: Fields): Partial<UiState> {
  const out: Partial<UiState> = {};
  const mode = APP_MODES.find((m) => m === f.mode && (!isHosted() || m === "chat"));
  if (mode) out.mode = mode;
  const sub = capabilityTab(typeof f.capabilitiesTab === "string" ? f.capabilitiesTab : null);
  if (sub) out.capabilitiesTab = sub;
  // No openChat restore: booting always starts on the home screen. Persisting
  // a chat only remembers which conversation to call back, not whether the
  // stage is open. (The lobby and the home both offer a call, so restoring the
  // lobby was a second, duplicate front door.)
  const tab = resolveSettingsTab(typeof f.settings === "string" ? f.settings : null);
  // The desktop app reopens where it was left, Settings included. The website
  // always boots home: a tab closed mid-Settings must not greet the next visit
  // with Settings again (the saved tab is kept for the next open, unopened).
  if (tab && !isHosted()) Object.assign(out, { settingsOpen: true, settingsTab: tab, settingsShown: tab, settingsOrigin: out.liveOpen ? "Imperial Daily" : MODE_LABEL[out.mode ?? "chat"] });
  else if (tab) out.settingsShown = tab;
  if (Array.isArray(f.hiddenExternal)) out.hiddenExternal = f.hiddenExternal.filter((k): k is string => typeof k === "string" && k.length > 0 && k.length <= 400);
  if (f.recentsSort === "name" || f.recentsSort === "date") out.recentsSort = f.recentsSort;
  if (typeof f.transcriptOpen === "boolean") out.transcriptOpen = f.transcriptOpen;
  const w = f.transcriptWidth;
  if (typeof w === "number" && w >= TRANSCRIPT_WIDTH.min && w <= TRANSCRIPT_WIDTH.max) out.transcriptWidth = w;
  return out;
}

/** What Settings goes back to, named as the person sees it: the call, the
 *  pre-call lobby, or the mode the window is in (ModeSwitch's labels). Read at
 *  open time so every entry point, native menu included, gets it right. */
function settingsOrigin(s: UiState): string {
  if (s.settingsOpen) return s.settingsOrigin;
  if (useLiveStore.getState().active) return "call";
  if (s.liveOpen) return "Imperial Daily";
  return MODE_LABEL[s.mode];
}

export const useUi = persisted<UiState>("ui", (set, get) => ({
  settingsOpen: false,
  settingsShown: null,
  settingsTab: null,
  settingsJump: null,
  settingsOrigin: "Chat",
  // A fresh open starts at General; opening again while open keeps the tab.
  openSettings: () => {
    if (!get().settingsOpen) featureUsed("n_settings_open");
    set((s) => ({ settingsOpen: true, settingsOrigin: settingsOrigin(s), ...(s.settingsOpen ? {} : { settingsTab: "general" }) }));
  },
  openSettingsTab: (tab, at) => {
    if (!get().settingsOpen) featureUsed("n_settings_open");
    set((s) => ({ settingsOpen: true, settingsOrigin: settingsOrigin(s), settingsTab: tab, settingsJump: at ?? null }));
  },
  closeSettings: () => set({ settingsOpen: false }),
  capabilitiesTab: "tools",
  setCapabilitiesTab: (t) => set({ capabilitiesTab: t }),
  liveOpen: false,
  setLiveOpen: (v) => {
    if (v && !get().liveOpen) featureUsed("n_lobby_open");
    // Leaving the stage drops a dial that never got to start, so the next visit
    // to an open conversation is not silently a call.
    set(v ? { liveOpen: v } : { liveOpen: v, autoStart: false });
  },
  activeChatId: newId(),
  resumeChat: (id) => set({ activeChatId: id }),
  newConversation: () => set({ activeChatId: newId() }),
  mode: "chat",
  // The website has only Chat (see useSwitchModes): a stale saved "flow" or a
  // deep link must land on the call home, not a page the site does not have.
  setMode: (mode) => set({ mode: isHosted() && mode !== "chat" ? "chat" : mode }),
  paletteOpen: false,
  setPaletteOpen: (v) => {
    if (v && !get().paletteOpen) featureUsed("n_palette_open");
    set(v ? { paletteOpen: true, shortcutsOpen: false } : { paletteOpen: false });
  },
  shortcutsOpen: false,
  setShortcutsOpen: (v) => {
    if (v && !get().shortcutsOpen) featureUsed("n_shortcuts_sheet");
    set(v ? { shortcutsOpen: true, paletteOpen: false } : { shortcutsOpen: false });
  },
  recentsSort: "date",
  setRecentsSort: (recentsSort) => set({ recentsSort }),
  autoStart: false,
  setAutoStart: (autoStart) => set({ autoStart }),
  hiddenExternal: [],
  hideExternal: (key) => set((s) => s.hiddenExternal.includes(key) ? s : { hiddenExternal: [...s.hiddenExternal, key] }),
  unhideExternal: (key) => set((s) => ({ hiddenExternal: s.hiddenExternal.filter((k) => k !== key) })),
  clearHiddenExternal: () => set({ hiddenExternal: [] }),
  transcriptOpen: true,
  transcriptWidth: TRANSCRIPT_WIDTH.initial,
}), {
  partialize: (s) => (mainWindow() ? {
    mode: s.mode,
    capabilitiesTab: s.capabilitiesTab,
    settings: s.settingsOpen ? s.settingsShown : null,
    recentsSort: s.recentsSort,
    hiddenExternal: s.hiddenExternal,
    transcriptOpen: s.transcriptOpen,
    transcriptWidth: s.transcriptWidth,
  } : savedGroup("ui")),
  clean: restore,
  live: false,
});
