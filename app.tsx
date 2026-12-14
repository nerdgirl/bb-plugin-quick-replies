// Quick Replies — frontend.
//
// A row of buttons above a thread's composer with the replies you'd most
// likely send next. Click one to send it; Shift-click (or the pencil on touch)
// puts it in the composer to edit first.
import { useCallback, useEffect, useState } from "react";
import type { MouseEvent } from "react";
import {
  definePluginApp,
  useComposer,
  useRealtime,
  useRpc,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract, Suggestion, SuggestionState } from "./server";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

const CHANGED = "quick-replies-changed";


/** Small stroke icons (lucide shapes) drawn inline so they never fall back. */
function Glyph({ d, className }: { d: string[]; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      {d.map((path) => <path key={path} d={path} />)}
    </svg>
  );
}
const PENCIL = ["M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z", "m15 5 4 4"];
const REFRESH = ["M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8", "M21 3v5h-5", "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16", "M8 16H3v5"];
const CLOSE = ["M18 6 6 18", "m6 6 12 12"];

function useSuggestions(threadId: string, enabled: boolean) {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<SuggestionState | null>(null);

  const load = useCallback(
    (method: "suggestions_get" | "suggestions_refresh") => {
      rpc.call(method, { threadId }).then(setState, () => setState(null));
    },
    [rpc, threadId],
  );

  useEffect(() => {
    setState(null);
    if (enabled) load("suggestions_get");
  }, [enabled, load]);

  useRealtime(CHANGED, (payload: unknown) => {
    if (
      enabled &&
      typeof payload === "object" &&
      payload !== null &&
      (payload as { threadId?: unknown }).threadId === threadId
    ) {
      load("suggestions_get");
    }
  });

  return { state, refresh: () => load("suggestions_refresh") };
}

function Chip({
  suggestion,
  disabled,
  autoSend,
  onSend,
  onEdit,
}: {
  suggestion: Suggestion;
  disabled: boolean;
  autoSend: boolean;
  onSend: () => void;
  onEdit: () => void;
}) {
  const click = (event: MouseEvent) => {
    // Shift/Alt/Cmd-click does the opposite of the setting.
    const modified = event.shiftKey || event.altKey || event.metaKey;
    if (autoSend !== modified) onSend();
    else onEdit();
  };
  return (
    <span className="group inline-flex max-w-full shrink-0 items-center rounded-full border border-input bg-background text-xs shadow-xs">
      <button
        type="button"
        disabled={disabled}
        onClick={click}
        title={`${suggestion.message}\n\n${autoSend ? "Click to send · Shift-click to edit first" : "Click to put in the box · Shift-click to send"}`}
        className={cn(
          "max-w-[16rem] truncate rounded-l-full py-1 pl-2.5 pr-1.5 text-left text-foreground",
          "cursor-pointer hover:bg-state-hover disabled:cursor-default disabled:opacity-50",
        )}
      >
        {suggestion.label}
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={onEdit}
        aria-label={`Edit "${suggestion.label}" before sending`}
        title="Put in the message box to edit"
        className="flex items-center self-stretch rounded-r-full border-l border-input px-1.5 text-muted-foreground hover:bg-state-hover hover:text-foreground disabled:opacity-50"
      >
        <Glyph d={PENCIL} className="size-3" />
      </button>
    </span>
  );
}

/** Resolve once `check()` is true, or after `timeoutMs` regardless. */
function waitFor(check: () => boolean, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      if (check() || Date.now() - started >= timeoutMs) resolve();
      else setTimeout(tick, 40);
    };
    tick();
  });
}

function QuickReplies({ threadId }: { threadId: string }) {
  const composer = useComposer();
  const [hiddenKey, setHiddenKey] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const settings = useSettings();
  // "Tap sends right away" (plugin setting); on unless turned off.
  const autoSend = settings.values?.autoSend !== false;
  const visible = !composer.isRunning;
  const { state, refresh } = useSuggestions(threadId, visible);

  if (!visible || state === null || state.status === "none") return null;
  if (state.key !== null && state.key === hiddenKey) return null;
  // Typing your own message: get out of the way.
  if (!composer.isEmpty && !sending) return null;

  const put = (message: string) => {
    composer.replace((current) => ({ ...current, text: message, mentions: [] }));
  };
  const send = async (message: string) => {
    setSending(true);
    try {
      put(message);
      // The editor applies the new text a moment later; sending before that
      // fails with "Type a message first", so wait until the box holds it.
      await waitFor(() => composer.draft.text.trim() === message.trim(), 2000);
      try {
        await composer.submit();
      } catch (error) {
        if (!/type a message/i.test(error instanceof Error ? error.message : "")) throw error;
        await new Promise((r) => setTimeout(r, 300));
        await composer.submit();
      }
    } catch {
      // bb already toasts send failures; leave the text in the box to retry.
    } finally {
      setSending(false);
    }
  };
  const edit = (message: string) => {
    put(message);
    composer.focus();
  };

  return (
    // One line: on narrow screens it scrolls sideways instead of stacking.
    <div className="flex items-center gap-1.5 px-1 pb-1.5" aria-label="Quick replies">
      <Icon name="Zap" className="size-3.5 shrink-0 text-muted-foreground" />
      <div
        className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto overscroll-x-contain"
        style={{ scrollbarWidth: "none" }}
      >
      {state.status === "loading" ? (
        <span className="whitespace-nowrap text-xs text-muted-foreground animate-pulse">Thinking of replies…</span>
      ) : (
        state.suggestions.map((suggestion) => (
          <Chip
            key={suggestion.label}
            suggestion={suggestion}
            disabled={sending}
            autoSend={autoSend}
            onSend={() => void send(suggestion.message)}
            onEdit={() => edit(suggestion.message)}
          />
        ))
      )}
      </div>
      <span className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={refresh}
          disabled={state.status === "loading" || sending}
          aria-label="New suggestions"
          title="New suggestions"
          className="rounded p-1 text-muted-foreground hover:bg-state-hover hover:text-foreground disabled:opacity-40"
        >
          <Glyph d={REFRESH} className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setHiddenKey(state.key)}
          aria-label="Hide quick replies"
          title="Hide until the next reply"
          className="rounded p-1 text-muted-foreground hover:bg-state-hover hover:text-foreground"
        >
          <Glyph d={CLOSE} className="size-3.5" />
        </button>
      </span>
    </div>
  );
}

function QuickRepliesBanner() {
  const { scope } = useComposer();
  return scope.kind === "thread" ? <QuickReplies threadId={scope.threadId} /> : null;
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "quick-replies",
    scopes: ["thread"],
    banners: [{ id: "quick-replies", chrome: "bare", component: QuickRepliesBanner }],
  });
});
