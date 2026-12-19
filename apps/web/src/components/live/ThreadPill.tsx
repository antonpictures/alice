"use client";

import { useQuery } from "@tanstack/react-query";
import { MessagesSquare } from "lucide-react";
import { api } from "@/lib/api";
import { chatOnScreen, useUi } from "@/lib/uiStore";
import { useLiveStore } from "@/lib/live/liveStore";
import { setConversationBind } from "@/lib/live/useLiveSession";
import type { AgentId } from "@/lib/live/liveClient";
import { useDefaultAgent } from "@/components/settings/WhoAnswers";
import { Button, Tooltip, pill } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { HistoryChat } from "@companion/shared";

// The conversation you are in, always on screen; + starts a fresh thread.
// A new thread has no history row until it has said something, and its name
// is set from your first message.

const titleOf = (chats: { chats: HistoryChat[] }[], id: string): string | null => {
  for (const ws of chats) for (const c of ws.chats) if (c.id === id) return c.title || null;
  return null;
};

export function ThreadPill({ className }: { className?: string }) {
  const activeChatId = useUi((s) => s.activeChatId);
  const onScreen = useUi(chatOnScreen);
  const defaultAgent = useDefaultAgent();
  const { data: workspaces = [] } = useQuery({
    queryKey: ["history", "v2", "pill", onScreen],
    queryFn: () => api.history(onScreen),
    refetchInterval: 5_000,
    staleTime: 0,
  });
  const title = titleOf(workspaces, activeChatId) ?? "New conversation";

  const newChat = () => {
    // One press, two actions mid-call: hang up FIRST — synchronously, so
    // the store reads inactive before the new conversation's dock mounts
    // and its dial can't be eaten by the old call still reading active —
    // then switch and dial. (Switching alone also ends the call via the
    // keyed dock's unmount teardown; the explicit hang-up removes the race.
    // Reading the fresh id matters too: a snapshot taken before
    // newConversation binds the default agent to the OLD conversation.)
    useLiveStore.getState().hangUp?.();
    useUi.getState().newConversation();
    setConversationBind(useUi.getState().activeChatId, (defaultAgent ?? null) as AgentId | null);
    // A new call dials straight in.
    useUi.getState().setAutoStart(true);
    useUi.getState().setLiveOpen(true);
  };

  return (
    <span className={cn("flex min-w-0 items-center gap-1", className)}>
      <Tooltip label={title} truncated>
        <span className={cn(pill, "min-w-0 max-w-[18rem] truncate font-medium")}>
          <MessagesSquare aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{title}</span>
        </span>
      </Tooltip>
      <Tooltip label="New call">
        <Button variant="call" size="sm" onClick={newChat} aria-label="New call">New Call</Button>
      </Tooltip>
    </span>
  );
}
