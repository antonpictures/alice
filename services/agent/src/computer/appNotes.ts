import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PATHS } from "@companion/db";

// Short tips about the app in front, added to what the model sees after a look.
// They are the difference between a model that knows Safari's address bar and
// one that hunts for it: cheap, and only paid when a note exists.
//
// The idea (and the user-notes format, keyed by bundle id, an empty string
// hiding a built-in) is adapted from Glide (https://github.com/kendrekaran/glide,
// MIT, Copyright (c) Karan Kendre).

/** One line per app: the shortcut a person who uses it would reach for. */
export const BUILT_IN_NOTES: Readonly<Record<string, string>> = {
  "com.apple.Safari": "⌘L focuses the address bar; ⇧⌘G goes to a folder in open/save dialogs.",
  "com.google.Chrome": "⌘L focuses the address bar; ⇧⌘G goes to a folder in open/save dialogs.",
  "com.microsoft.edgemac": "⌘L focuses the address bar.",
  "org.mozilla.firefox": "⌘L focuses the address bar.",
  "com.apple.finder": "⇧⌘G goes to a folder by path; ⌘⇧A opens Applications; ⇧⌘U opens Utilities.",
  "com.apple.mail": "⇧⌘D sends; ⌘N starts a new message; ⌘R replies.",
  "com.apple.MobileSMS": "Return sends the message; ⌥Return adds a line.",
  "com.tinyspeck.slackmacgap": "Return sends a message; ⇧Return adds a line.",
  "com.hnc.Discord": "Return sends; ⇧Return adds a line.",
  "net.whatsapp.WhatsApp": "Return sends; ⇧Return adds a line.",
  "com.apple.Terminal": "A command runs only after Return; ⌘K clears the screen.",
  "com.googlecode.iterm2": "A command runs only after Return; ⌘K clears the screen.",
  "com.apple.Notes": "⌘N makes a note; the first line becomes its title.",
  "com.apple.TextEdit": "⌘S saves; ⇧⌘T switches between plain and rich text.",
};

/** Notes the person wrote, from AppNotes.json in the data folder. Read once per path; a broken file means none. */
const notesCache = new Map<string, Record<string, string>>();
export function loadUserNotes(file: string = join(PATHS.data, "AppNotes.json")): Record<string, string> {
  const cached = notesCache.get(file);
  if (cached) return cached;
  let out: Record<string, string> = {};
  try {
    const raw: unknown = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      out = Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([, note]) => typeof note === "string") as [string, string][]);
    }
  } catch {
    out = {};
  }
  notesCache.set(file, out);
  return out;
}

/** The note for this app, "" when there is none. A user note replaces a built-in one; "" hides it. */
export function appNote(bundleId: string | undefined, user: Record<string, string> = loadUserNotes()): string {
  if (!bundleId) return "";
  const note = Object.hasOwn(user, bundleId) ? user[bundleId]! : (BUILT_IN_NOTES[bundleId] ?? "");
  return note.trim();
}

/** The line the model reads after a look, "" when the app has no note. */
export function appNoteLine(appName: string, bundleId: string | undefined, user?: Record<string, string>): string {
  const note = appNote(bundleId, user);
  return note ? `${appName}: ${note}` : "";
}
