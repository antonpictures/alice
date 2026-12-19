"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import { useUi } from "@/lib/uiStore";
import { isHosted } from "@/lib/hosted";
import { useLiveStore } from "@/lib/live/liveStore";
import { setConversationBind } from "@/lib/live/useLiveSession";
import { castPick, lineChoiceWrites, selectedLineId, type PickRow } from "@/lib/live/castPick";
import { effectiveCallLines } from "@/lib/live/effectiveLines";
import { useApiModeChoice } from "@/lib/live/useApiModeChoice";

// One pick for every place the Cast is chosen — the menu and the drifting
// ticker: the live switch (set_line, or local lobby state) plus the desktop
// choice it stands for, so the line and model pills always name the pick.
// Two pick paths drifting apart is how a ticker press left the pills on the
// previous character.

export function useCallLines({ enabled = true }: { enabled?: boolean } = {}) {
  const activeChatId = useUi((s) => s.activeChatId);
  const qc = useQueryClient();
  const saveChoice = useMutation({
    mutationFn: (b: Record<string, string>) => api.updateSettings(b),
    // A provider and its model are one choice: clearing liveModel lets that
    // provider's recommended model apply instead of a stale id from the old one.
    onSuccess: (s) => { qc.setQueryData(["settings"], s); void qc.invalidateQueries({ queryKey: ["models"] }); },
    onError: () => toast("Couldn’t save that choice. Try again."),
  });
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: api.settings, enabled });
  const { data: configuredProviders = [] } = useQuery({ queryKey: ["providers"], queryFn: api.providers, enabled });
  // Saved Cast lines plus the automatic one per saved API key: the same roster
  // the agent serves over the socket, so a pick resolves the same everywhere.
  const savedLines = effectiveCallLines(settings?.callLines, configuredProviders, settings?.providerDisplayNames);
  const savedById = new Map(savedLines.map((l) => [l.id, l]));

  const pick = (row: PickRow) => {
    const dest = castPick(useLiveStore.getState().active, row);
    if (dest.server) useLiveStore.getState().sendLine?.(dest.server);
    else if (dest.local) useLiveStore.setState(dest.local);
    const writes = lineChoiceWrites(row, {
      hosted: isHosted(),
      inCall: !!useLiveStore.getState().sendLine,
    });
    if (writes.bind !== undefined && activeChatId) setConversationBind(activeChatId, writes.bind);
    if (writes.settings) saveChoice.mutate(writes.settings);
  };

  return { settings, savedLines, savedById, saveChoice, pick };
}

/** The Cast row this window runs on, the same one the Cast menu checks: the
 *  live/lobby pick, then the legacy provider+model match, then the saved
 *  default. The model chip reads it so a character pick moves the model with
 *  the checkmark instead of leaving the old brain's name up. */
export function useSelectedLine() {
  const activeLine = useLiveStore((s) => s.activeLine);
  const liveLines = useLiveStore((s) => s.lines);
  const { providerId, model } = useApiModeChoice();
  const { settings, savedLines } = useCallLines();
  const defaultLine = savedLines.find((l) => l.id === settings?.callLine) ?? savedLines.find((l) => l.operator === "alice") ?? savedLines[0];
  const providerMatchId = savedLines.find((l) => l.provider && providerId === l.provider && !!l.model && model === l.model)?.id;
  // Mid-call the server's roster is the truth; in the lobby only the saved Cast exists.
  const rows = liveLines?.length ? liveLines : savedLines;
  const id = selectedLineId(rows, activeLine, providerMatchId, defaultLine?.id);
  const line = rows.find((l) => l.id === id) ?? rows[0];
  return { line, rows, savedLines, settings };
}
