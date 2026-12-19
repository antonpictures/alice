"use client";

import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal, Phone } from "lucide-react";
import { agentLabel, isAgentId, type HistoryChat } from "@companion/shared";
import { api } from "@/lib/api";
import { canDelete, relativeTime, spanLabel } from "@/lib/historyList";
import { modelsTag, recentsWhere } from "@/lib/live/recents";
import { useUi } from "@/lib/uiStore";
import { useHistoryOverrides } from "@/lib/historyOverrides";
import { deferDelete } from "@/lib/deferredDelete";
import { AgentIcon } from "./AgentIcon";
import { OpenLiveOrb } from "@/components/OpenLiveOrb";
import { Button, ConfirmButton, Input, Tooltip, menuItem, menuPanel, useMenu } from "@/components/ui";
import { cn } from "@/lib/cn";

/** One call: who answered, what it was about, when, and how long. The whole row
 *  dials, and the handset appears on hover or focus so a press is never a guess.
 *  The ⋯ holds what the old drawer had: rename, delete, and for a CLI session,
 *  hide or delete it from the agent itself. Shared by Chat's home and the call
 *  stage, so recents read the same everywhere. */
export function CallRow({ chat, cwd, now, title, onDial }: {
  chat: HistoryChat; cwd: string; now: Date; title: string; onDial: () => void;
}) {
  const qc = useQueryClient();
  const override = useHistoryOverrides((st) => st.titles[chat.id]);
  const setOverride = useHistoryOverrides((st) => st.setTitle);
  const [editing, setEditing] = useState(false);
  const shown = override ?? title;
  const span = spanLabel(chat.createdAt, chat.updatedAt);
  const external = chat.source === "external";

  const hiddenKey = `${chat.agentId ?? ""}:${chat.resumeSessionId ?? chat.id}`;

  const commit = (val: string) => {
    setEditing(false);
    const t = val.trim();
    if (!t || t === shown) return;
    if (external) setOverride(chat.id, t); // can't rewrite the agent's file — Imperial Daily-side title
    else api.renameChat(chat.id, t).then(() => qc.invalidateQueries({ queryKey: ["history", "v2"] }));
  };

  // Nothing is deleted until the Undo toast is gone. An Imperial Daily conversation
  // takes everything it contributed. Hide is reversible and touches nothing on disk.
  const del = () => deferDelete(`chat:${chat.id}`, `Deleted “${shown}” — its words and memories are removed`, async () => {
    await api.deleteChat(chat.id);
    await qc.invalidateQueries({ queryKey: ["history", "v2"] });
  }, "Couldn’t delete that conversation. It’s back in the list.");
  const hide = () => useUi.getState().hideExternal(hiddenKey);
  const destroyExternal = () => deferDelete(`chat:${chat.id}`, `Deleted “${shown}” from ${agentLabel(chat.agentId)}`, async () => {
    await api.deleteExternalSession(chat.agentId ?? "", chat.resumeSessionId ?? chat.id);
    await qc.invalidateQueries({ queryKey: ["history", "v2"] });
  }, "Couldn’t delete that session. It’s back in the list.");

  if (editing) {
    return (
      <div className="flex min-h-12 items-center gap-2.5 px-2">
        <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-foreground/[0.06]">
          {chat.agentId && isAgentId(chat.agentId) ? <AgentIcon id={chat.agentId} className="size-3.5" /> : <OpenLiveOrb size={18} />}
        </span>
        <Input autoFocus defaultValue={shown} spellCheck={false} aria-label="Session title"
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit((e.target as HTMLInputElement).value);
            if (e.key === "Escape") { e.preventDefault(); setEditing(false); }
          }}
          className="flex-1" />
      </div>
    );
  }

  return (
    <div className="ol-call-row group/row relative flex items-center rounded-lg transition-colors after:absolute after:bottom-0 after:left-[3.125rem] after:right-2 after:h-px after:bg-hairline last:after:hidden hover:bg-foreground/[0.05] focus-within:bg-foreground/[0.05] active:bg-foreground/[0.08]">
      {/* Green alien hover: a bioluminescent glow and one scanning sheen across the row. */}
      <span aria-hidden className="ol-call-row-glow" />
      <button type="button" data-dial onClick={onDial} aria-label={`Call back ${shown} — ${recentsWhere(cwd, agentLabel(chat.agentId), external)}${chat.models?.length ? `, answered by ${chat.models.join(", ")}` : ""}, ${relativeTime(chat.updatedAt, now)}`}
        className="flex min-w-0 flex-1 items-center gap-2.5 py-2 pl-2 pr-1 text-left">
        <span aria-hidden className="ol-call-row-orb grid size-8 shrink-0 place-items-center rounded-full bg-foreground/[0.06]">
          {chat.agentId && isAgentId(chat.agentId) ? <AgentIcon id={chat.agentId} className="size-3.5" /> : <OpenLiveOrb size={18} />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <Tooltip label={shown} truncated>
            <span data-truncates className="truncate text-body font-medium text-foreground">{shown}</span>
          </Tooltip>
          <span className="flex min-w-0 items-center gap-1.5">
            <Tooltip label={cwd || "No folder"}>
              <span className="truncate text-caption text-muted-foreground">{recentsWhere(cwd, agentLabel(chat.agentId), external)}</span>
            </Tooltip>
            {modelsTag(chat.models) && (
              <Tooltip label={`Answered by ${chat.models!.join(", ")}`}>
                <span className="shrink-0 rounded-full bg-foreground/[0.06] px-1.5 py-px text-micro text-muted-strong">{modelsTag(chat.models)}</span>
              </Tooltip>
            )}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end pl-2 text-caption tabular-nums text-muted-foreground">
          <span>{relativeTime(chat.updatedAt, now)}</span>
          {span && <span className="text-faint">{span}</span>}
        </span>
      </button>
      <span aria-hidden className="ol-call-row-phone grid w-7 shrink-0 place-items-center pr-1.5 text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100">
        <Phone className="size-3.5" />
      </span>
      <RowMenu title={shown} onRename={() => setEditing(true)} onDelete={external ? undefined : del}
        external={external ? { name: agentLabel(chat.agentId), canDelete: canDelete(chat), onHide: hide, onDestroy: destroyExternal } : undefined} />
    </div>
  );
}

/** Rename and delete for one row; a CLI session hides instead, and deleting it
 *  from the agent itself asks first. */
function RowMenu({ title, onRename, onDelete, external }: {
  title: string; onRename: () => void; onDelete?: () => void;
  external?: { name: string; canDelete: boolean; onHide: () => void; onDestroy: () => void };
}) {
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { open, mounted, requestClose, toggle } = useMenu(root, panel);
  return (
    <div ref={root} className={cn("relative shrink-0 pr-1 transition-opacity", !open && "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100")}>
      <Tooltip label="Options">
        <Button variant="ghost" size="sm" icon onClick={toggle} aria-label={`Options for ${title}`} aria-haspopup="menu" aria-expanded={open}>
          <MoreHorizontal />
        </Button>
      </Tooltip>
      {mounted && (
        <div ref={panel} role="menu" aria-label="Session options"
          className={cn("absolute right-0 top-full z-overlay mt-1 flex w-max min-w-[9rem] max-w-[min(18rem,80vw)] origin-top-right flex-col", menuPanel)}>
          <button type="button" role="menuitem" onClick={() => { requestClose(); onRename(); }} className={cn(menuItem, "text-label font-medium")}>
            Rename
          </button>
          {onDelete && (
            <button type="button" role="menuitem" onClick={() => { requestClose(); onDelete(); }} className={cn(menuItem, "text-label font-medium text-destructive-text")}>
              Delete thread &amp; its memory
            </button>
          )}
          {external && (
            <>
              <div role="separator" className="-mx-1.5 my-1.5 border-t border-hairline" />
              <button type="button" role="menuitem" onClick={() => { requestClose(); external.onHide(); }} className={cn(menuItem, "text-label font-medium")}>
                Hide from Imperial Daily
              </button>
              {external.canDelete && (
                <ConfirmButton role="menuitem" label={`Delete from ${external.name}`} confirm="Really delete?"
                  className="text-left" onConfirm={() => { requestClose(); external.onDestroy(); }} />
              )}
              <p className="px-2.5 pb-1 pt-1 text-micro text-faint">Hiding keeps it safe; deleting removes it from {external.name} itself.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
