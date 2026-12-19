import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";

const { trayTemplate, statusLine, dictateLine, hotkeyLabel, orbOwner, STATUS, DICTATE } = createRequire(import.meta.url)("./tray-menu.cjs");

const act = { open: vi.fn(), newCall: vi.fn(), startFlow: vi.fn(), stopFlow: vi.fn(), flowOn: vi.fn(), flowOff: vi.fn(), dictateOn: vi.fn(), dictateOff: vi.fn(), talkHandsFree: vi.fn(), talkPtt: vi.fn(), allowAccess: vi.fn(), settings: vi.fn(), quit: vi.fn() };
const ready = { readiness: "ready", open: false, binding: "ctrl", platform: "darwin", hook: "ready", armed: true, dictate: { on: false, binding: "option_right" } };
const labels = (state: object) => trayTemplate(state, act).map((i: { label?: string; type?: string }) => i.label ?? i.type);

describe("the tray's status line", () => {
  it("says every state in plain words", () => {
    expect(statusLine({ ...ready })).toBe("Computer Use is ready  ·  Double-tap ⌃");
    expect(statusLine({ ...ready, open: true })).toBe("Computer Use is open  ·  Double-tap ⌃");
    expect(statusLine({ ...ready, readiness: "access" })).toBe("Computer Use needs permission");
    expect(statusLine({ ...ready, readiness: "stopped" })).toBe("Computer Use stopped listening");
    expect(statusLine({ ...ready, readiness: "off" })).toBe("Computer Use is off");
    expect(statusLine({ ...ready, readiness: "off", open: true })).toBe("Computer Use is off");
    expect(statusLine({ ...ready, readiness: "something new" })).toBe("Computer Use is off");
    for (const words of Object.values(STATUS)) expect(words).not.toMatch(/:|\(/);
  });

  it("shows the hotkey only once one is registered", () => {
    expect(statusLine({ ...ready, binding: null })).toBe("Computer Use is ready");
  });
});

describe("the tray's Dictate line", () => {
  it("says whether Dictate is on, and its gesture while it would work", () => {
    expect(dictateLine(ready)).toBe("Dictate is off");
    const on = { ...ready, dictate: { on: true, binding: "option" } };
    expect(dictateLine(on)).toBe("Dictate is on  ·  Double-tap ⌥");
    expect(dictateLine({ ...on, platform: "win32" })).toBe("Dictate is on  ·  Double-tap Alt");
    expect(dictateLine({ ...on, dictate: { on: true, binding: "option_left" }, platform: "linux" })).toBe("Dictate is on  ·  Double-tap Left Alt");
    expect(dictateLine({ ...on, dictate: { on: true, binding: null } })).toBe("Dictate is on");
    expect(dictateLine({ ...on, hook: "access" })).toBe("Dictate needs permission");
    expect(dictateLine({ ...on, hook: "stopped" })).toBe("Dictate stopped listening");
    expect(dictateLine({ ...on, hook: "off" })).toBe("Dictate stopped listening");
    expect(dictateLine({ ...ready, dictate: null })).toBe("Dictate is off");
    expect(dictateLine({ ...on, dictateOpen: true })).toBe("Dictate is open  ·  Double-tap ⌥");
    expect(dictateLine({ ...on, dictateOpen: true, hook: "access" })).toBe("Dictate needs permission");
    for (const words of Object.values(DICTATE)) expect(words).not.toMatch(/:|\(/);
  });

  it("follows Dictate's own switch, not Flow's", () => {
    expect(dictateLine({ ...ready, readiness: "off", dictate: { on: true, binding: "f20" } })).toBe("Dictate is on  ·  Double-tap F20");
  });
});

describe("whose the orb is", () => {
  it("is Flow's only when summoned as Flow: Dictate's download offer reads as Dictate", () => {
    expect(orbOwner(false, false)).toEqual({ open: false, dictateOpen: false });
    expect(orbOwner(true, true)).toEqual({ open: true, dictateOpen: false });
    const offer = { ...ready, dictate: { on: true, binding: "option" }, ...orbOwner(true, false) };
    expect(statusLine(offer)).toBe("Computer Use is ready  ·  Double-tap ⌃");
    expect(dictateLine(offer)).toBe("Dictate is open  ·  Double-tap ⌥");
  });
});

describe("hotkeyLabel", () => {
  it("writes the registered key the way each platform does", () => {
    expect(hotkeyLabel("ctrl", "darwin")).toBe("Double-tap ⌃");
    expect(hotkeyLabel("ctrl", "win32")).toBe("Double-tap Ctrl");
    expect(hotkeyLabel("ctrl", "linux")).toBe("Double-tap Ctrl");
    expect(hotkeyLabel("option+shift", "darwin")).toBe("Double-tap ⌥⇧");
    expect(hotkeyLabel("option+shift", "win32")).toBe("Double-tap Alt+Shift");
    expect(hotkeyLabel("command", "win32")).toBe("Double-tap Win");
    expect(hotkeyLabel("command", "linux")).toBe("Double-tap Super");
    expect(hotkeyLabel("ctrl_right", "linux")).toBe("Double-tap Right Ctrl");
    expect(hotkeyLabel("f13", "freebsd")).toBe("Double-tap F13");
    expect(hotkeyLabel(null, "darwin")).toBe("");
  });
});

describe("trayTemplate", () => {
  it("carries Flow's orb, Settings and Quit, in that order", () => {
    expect(labels(ready)).toEqual(["Open Alice", "separator", "Start Computer Use", "separator", "Settings…", "separator", "Quit Alice"]);
    expect(labels({ ...ready, open: true })).toContain("Stop Computer Use");
  });

  it("names the open/quit items after the assistant, defaulting to Alice", () => {
    const named = trayTemplate(ready, act, "Chad").map((i: { label?: string }) => i.label);
    expect(named).toContain("Open Chad");
    expect(named).toContain("Quit Chad");
  });

  it("keeps the status line read-only and shows Settings' own shortcut", () => {
    const items = trayTemplate(ready, act);
    expect(items.find((i: { label?: string }) => i.label === "Settings…").accelerator).toBe("CmdOrCtrl+,");
    // ⌘Q only closes to the menu bar, so Quit shows no shortcut.
    expect(items.find((i: { label?: string }) => i.label === "Quit Alice").accelerator).toBeUndefined();
  });

  it("runs the action each item names", () => {
    const items = [...trayTemplate(ready, act), ...trayTemplate({ ...ready, open: true }, act)];
    for (const [label, fn] of [["Open Alice", act.open], ["Start Computer Use", act.startFlow], ["Stop Computer Use", act.stopFlow], ["Settings…", act.settings], ["Quit Alice", act.quit]] as const) {
      expect(items.find((i: { label?: string }) => i.label === label).click).toBe(fn);
    }
  });
});
