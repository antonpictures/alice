import { expect, test } from "vitest";
import { broadestAllow, mergeAlwaysAllowed, parseAlwaysAllowed, parseDefaultAllow } from "./always-allow.js";

test("parseAlwaysAllowed: stored array, and junk reads as nothing remembered", () => {
  expect(parseAlwaysAllowed(undefined)).toEqual([]);
  expect(parseAlwaysAllowed("")).toEqual([]);
  expect(parseAlwaysAllowed('["click","keypress"]')).toEqual(["click", "keypress"]);
  expect(parseAlwaysAllowed("not json")).toEqual([]);
  expect(parseAlwaysAllowed('{"click":true}')).toEqual([]);
  expect(parseAlwaysAllowed('[1,"click",null,""]')).toEqual(["click"]);
});

test("mergeAlwaysAllowed: remembers once, keeps order, survives a round trip", () => {
  const once = mergeAlwaysAllowed(undefined, "click");
  expect(parseAlwaysAllowed(once)).toEqual(["click"]);
  const twice = mergeAlwaysAllowed(once, "click");
  expect(parseAlwaysAllowed(twice)).toEqual(["click"]); // no duplicate
  const more = mergeAlwaysAllowed(twice, "screenshot");
  expect(parseAlwaysAllowed(more)).toEqual(["click", "screenshot"]);
  // A corrupted store heals to just the new entry, never throws.
  expect(parseAlwaysAllowed(mergeAlwaysAllowed("garbage", "click"))).toEqual(["click"]);
});

test("parseDefaultAllow: only an explicit \"1\" turns the standing default on", () => {
  expect(parseDefaultAllow("1")).toBe(true);
  expect(parseDefaultAllow("0")).toBe(false);
  expect(parseDefaultAllow(undefined)).toBe(false);
  expect(parseDefaultAllow("")).toBe(false);
  expect(parseDefaultAllow("true")).toBe(false);
  expect(parseDefaultAllow(" 1")).toBe(false);
});

test("broadestAllow: the widest yes first, so an ask stops repeating", () => {
  const opts = [{ id: "once", kind: "allow_once" }, { id: "always", kind: "allow_always" }, { id: "no", kind: "reject_once" }];
  expect(broadestAllow(opts)).toBe("always");
  // No allow_always offered: any non-reject yes.
  expect(broadestAllow([{ id: "no", kind: "reject_once" }, { id: "yes", kind: "allow_once" }])).toBe("yes");
  // Nothing to say yes to: no auto-answer, the person is asked.
  expect(broadestAllow([{ id: "no", kind: "reject_once" }, { id: "never", kind: "reject_always" }])).toBe("");
  expect(broadestAllow([])).toBe("");
});
