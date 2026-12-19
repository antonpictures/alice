"use strict";
// The tray (menu bar) menu as data: what it says in each state and which action
// each item runs. main.cjs owns the state and the actions, and rebuilds the menu
// whenever what it would say changes.

/** Plain words for every state the menu can be in. */
const STATUS = {
  ready: "Computer Use is ready",
  open: "Computer Use is open",
  access: "Computer Use needs permission",
  stopped: "Computer Use stopped listening",
  off: "Computer Use is off",
};
const DICTATE = {
  on: "Dictate is on",
  open: "Dictate is open",
  off: "Dictate is off",
  access: "Dictate needs permission",
  stopped: "Dictate stopped listening",
};

const KEYS = {
  darwin: { ctrl: "⌃", control: "⌃", option: "⌥", opt: "⌥", alt: "⌥", shift: "⇧", command: "⌘", cmd: "⌘", meta: "⌘", super: "⌘", win: "⌘", fn: "Fn" },
  win32: { ctrl: "Ctrl", control: "Ctrl", option: "Alt", opt: "Alt", alt: "Alt", shift: "Shift", command: "Win", cmd: "Win", meta: "Win", super: "Win", win: "Win", fn: "Fn" },
  linux: { ctrl: "Ctrl", control: "Ctrl", option: "Alt", opt: "Alt", alt: "Alt", shift: "Shift", command: "Super", cmd: "Super", meta: "Super", super: "Super", win: "Super", fn: "Fn" },
};

/** A binding (ol-input's grammar, e.g. "ctrl" or "ctrl_right+shift") as this platform writes keys. */
function keyNames(binding, platform) {
  const names = KEYS[platform] ?? KEYS.linux;
  const keys = String(binding).split("+").map((part) => {
    const [, name, side] = /^(.+?)(?:_(left|right))?$/.exec(part);
    const key = names[name] ?? name.charAt(0).toUpperCase() + name.slice(1);
    return side ? `${side === "left" ? "Left" : "Right"} ${key}` : key;
  });
  return keys.join(platform === "darwin" ? "" : "+");
}

/** Flow's or Dictate's gesture: two quick taps of the registered binding. Empty while nothing is registered. */
function hotkeyLabel(binding, platform) {
  return binding ? `Double-tap ${keyNames(binding, platform)}` : "";
}

/** Whose the orb is, for the two status lines: Flow's only when summoned as
 *  Flow. Dictate, and its download offer, summon it as Dictate. */
const orbOwner = (summoned, asFlow) => ({ open: summoned && asFlow, dictateOpen: summoned && !asFlow });

/** The status line: plain words, and the gesture while it would work. */
function statusLine({ readiness, open, binding, platform }) {
  const state = readiness === "ready" && open ? "open" : readiness;
  const hotkey = readiness === "ready" ? hotkeyLabel(binding, platform) : "";
  return [STATUS[state] ?? STATUS.off, hotkey].filter(Boolean).join("  ·  ");
}

/** Dictate's line. `dictate` is { on, binding }, its switch and the key the hook watches, null until read;
 *  `hook` is the key listener's own state, which Flow's off switch does not touch; `dictateOpen`, the orb showing Dictate. */
function dictateLine({ dictate, hook, platform, dictateOpen }) {
  if (!dictate?.on) return DICTATE.off;
  const state = hook === "ready" ? (dictateOpen ? "open" : "on") : hook === "access" ? "access" : "stopped";
  const key = hook === "ready" ? hotkeyLabel(dictate.binding, platform) : "";
  return [DICTATE[state], key].filter(Boolean).join("  ·  ");
}

/** The tray menu. Flow's own switch lives in Settings, but the orb is one click
 *  away from here too: Start Flow fires the same gesture the key does, and
 *  Stop Flow dismisses an orb that is already up. */
function trayTemplate(state, act, name = "Alice") {
  return [
    { label: `Open ${name}`, click: act.open },
    { type: "separator" },
    { label: state.open ? "Stop Computer Use" : "Start Computer Use", click: state.open ? act.stopFlow : act.startFlow },
    { type: "separator" },
    { label: "Settings…", accelerator: "CmdOrCtrl+,", click: act.settings },
    { type: "separator" },
    { label: `Quit ${name}`, click: act.quit },
  ];
}

module.exports = { trayTemplate, statusLine, dictateLine, hotkeyLabel, orbOwner, STATUS, DICTATE };
