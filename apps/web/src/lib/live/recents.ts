import type { HistoryChat } from "@companion/shared";
import type { HistoryRow } from "@/lib/historyList";

// Chat's home is a phone, and this is its recents: the same rows the History
// drawer reads, ordered the one way the person asked for — newest first, or A
// to Z by the title the row actually shows. Pure, so the ordering is testable
// without a browser and the list reads one clock and one title map.

export type RecentsSort = "date" | "name";

export const RECENTS_SORT: { id: RecentsSort; label: string; title: string }[] = [
  { id: "date", label: "Date", title: "Newest call first" },
  { id: "name", label: "Name", title: "By name, A to Z" },
];

/** The title the row shows: an OpenLive-side override (CLI sessions), else the real one. */
export const recentsTitle = (c: HistoryChat, titles: Record<string, string>): string => titles[c.id] ?? c.title;

/** Imperial Daily's own threads first, the agents' CLI sessions after. Recents
 *  keeps what you made here at the top and offers the rest below, so the list
 *  never buries your calls under a machine's. Stable: each half keeps its order. */
export function splitRecents(rows: HistoryRow[]): { own: HistoryRow[]; other: HistoryRow[] } {
  const own: HistoryRow[] = [];
  const other: HistoryRow[] = [];
  for (const r of rows) (r.chat.source === "external" ? other : own).push(r);
  return { own, other };
}

/** The same list as one, Imperial Daily's own first. For the stage's short
 *  recents, where the two halves share one column. O(n). */
export const appFirst = (rows: HistoryRow[]): HistoryRow[] => {
  const { own, other } = splitRecents(rows);
  return [...own, ...other];
};

/** Date leaves the list as it arrives (flattenHistory is newest first); Name is A to Z,
 *  then newest first to break ties. O(n log n), and Date is O(1). */
export function orderRecents(rows: HistoryRow[], sort: RecentsSort, titles: Record<string, string> = {}): HistoryRow[] {
  if (sort === "date") return rows;
  return [...rows].sort((a, b) => {
    const byName = recentsTitle(a.chat, titles).localeCompare(recentsTitle(b.chat, titles), undefined, { sensitivity: "base" });
    if (byName) return byName;
    return a.chat.updatedAt < b.chat.updatedAt ? 1 : a.chat.updatedAt > b.chat.updatedAt ? -1 : 0;
  });
}

/** Search matches the title or the folder, as the History drawer's does. */
export function matchesRecents(r: HistoryRow, query: string, titles: Record<string, string> = {}): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return recentsTitle(r.chat, titles).toLowerCase().includes(q) || r.cwd.toLowerCase().includes(q);
}

/** The model tag under a row's title: the first model that answered, and "+N"
 *  when the call switched mid-talk. Empty when nothing was recorded. */
export function modelsTag(models: string[] | undefined): string {
  if (!models?.length) return "";
  return models.length === 1 ? models[0]! : `${models[0]} +${models.length - 1}`;
}

export function recentsWhere(cwd: string, agent: string, external: boolean): string {
  const folder = cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd : "No folder";
  return `${folder} · ${agent}${external ? " · CLI" : ""}`;
}
