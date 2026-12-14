// Quick Replies — backend.
//
// When a thread's agent finishes a turn, read its last reply (and the user's
// last prompt), ask a small model for the replies the user would most likely
// send next, and hand them to the composer banner in app.tsx as buttons.
//
// Suggestions are made lazily: only when a thread's composer is on screen and
// asks for them, so idle threads in the background never cost a model call.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const suggestionSchema = z.object({
  /** Button text, a few words. */
  label: z.string().min(1).max(60),
  /** What gets sent when the button is clicked. */
  message: z.string().min(1).max(1000),
});
export type Suggestion = z.infer<typeof suggestionSchema>;

const stateSchema = z.object({
  status: z.enum(["none", "loading", "ready"]),
  /** Hash of the reply the suggestions answer; the banner hides stale ones. */
  key: z.string().nullable(),
  suggestions: z.array(suggestionSchema),
  /** "ai" when the model wrote them, "basic" for the built-in fallback. */
  source: z.enum(["ai", "basic"]).nullable(),
});
export type SuggestionState = z.infer<typeof stateSchema>;

export const rpcContract = defineRpcContract({
  suggestions_get: {
    input: z.object({ threadId: z.string().min(1) }),
    output: stateSchema,
  },
  suggestions_refresh: {
    input: z.object({ threadId: z.string().min(1) }),
    output: stateSchema,
  },
});

/** Realtime channel; payload `{ threadId }`. The banner refetches on it. */
export const CHANGED = "quick-replies-changed";

const MAX_CONTEXT_CHARS = 6000;
const MAX_PROMPT_CHARS = 1500;
const MODEL_TIMEOUT_MS = 30_000;
const MAX_CACHED_THREADS = 200;

type Entry = SuggestionState & { pending?: Promise<SuggestionState>; run?: object };

const EMPTY: SuggestionState = { status: "none", key: null, suggestions: [], source: null };

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    autoSend: {
      type: "boolean",
      label: "Tap sends right away",
      description:
        "On: tapping a button sends it. Off: tapping puts it in the message box so you can check it and press Send. Shift-click does the opposite; the pencil always only fills the box.",
      default: true,
    },
    useModel: {
      type: "boolean",
      label: "Write suggestions with Claude",
      description:
        "Ask a small Claude model (through your claude CLI) for replies that fit the conversation. Off: show a few generic replies instead.",
      default: true,
    },
    model: {
      type: "string",
      label: "Model",
      description: "Passed to claude --model. A fast model keeps the buttons quick.",
      default: "haiku",
    },
    claudePath: {
      type: "string",
      label: "claude CLI path",
      description: "Leave empty to find it in ~/.local/bin or on PATH.",
      default: "",
    },
  });
  const config = await settings.get();
  const claudeBin = resolveClaude(config.claudePath);

  const cache = new Map<string, Entry>();

  function remember(threadId: string, entry: Entry) {
    cache.delete(threadId);
    cache.set(threadId, entry);
    while (cache.size > MAX_CACHED_THREADS) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  function publish(threadId: string) {
    bb.realtime.publish(CHANGED, { threadId });
  }
  function view(entry: Entry): SuggestionState {
    return {
      status: entry.status,
      key: entry.key,
      suggestions: entry.suggestions,
      source: entry.source,
    };
  }

  async function lastUserPrompt(threadId: string): Promise<string | null> {
    try {
      const history = await bb.sdk.threads.promptHistory({ threadId, limit: 1 });
      const latest = history.at(0);
      if (latest === undefined) return null;
      const text = latest.input
        .map((part: unknown) =>
          typeof part === "object" && part !== null && "text" in part &&
          typeof (part as { text: unknown }).text === "string"
            ? (part as { text: string }).text
            : "",
        )
        .join("\n")
        .trim();
      return text === "" ? null : text;
    } catch {
      return null;
    }
  }

  async function build(threadId: string, force: boolean): Promise<SuggestionState> {
    const output = await bb.sdk.threads.output({ threadId });
    const reply = output.output?.trim() ?? "";
    if (reply === "") {
      const entry: Entry = { ...EMPTY };
      remember(threadId, entry);
      return view(entry);
    }
    const key = hash(reply);
    const cached = cache.get(threadId);
    if (!force && cached !== undefined && cached.key === key) {
      return cached.pending ?? view(cached);
    }

    const run = {};
    const pending = (async (): Promise<SuggestionState> => {
      // Yield first so the loading entry is cached before this body reads it.
      await Promise.resolve();
      let suggestions: Suggestion[] | null = null;
      if (config.useModel && claudeBin !== null) {
        try {
          const prompt = await lastUserPrompt(threadId);
          suggestions = await askModel(claudeBin, config.model || "haiku", reply, prompt);
        } catch (error) {
          bb.log.warn(
            `model suggestions failed for ${threadId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      const done: Entry = suggestions !== null && suggestions.length > 0
        ? { status: "ready", key, suggestions, source: "ai" }
        : { status: "ready", key, suggestions: basicSuggestions(reply), source: "basic" };
      // Only land if nothing newer replaced this run meanwhile.
      if (cache.get(threadId)?.run === run) {
        remember(threadId, done);
        publish(threadId);
      }
      return view(done);
    })();

    const loading: Entry = { status: "loading", key, suggestions: [], source: null, pending, run };
    remember(threadId, loading);
    publish(threadId);
    return view(loading);
  }

  bb.rpc.register(rpcContract, {
    suggestions_get: ({ threadId }) => build(threadId, false),
    suggestions_refresh: ({ threadId }) => build(threadId, true),
  });

  // A new turn makes the old suggestions wrong: clear them at once.
  bb.events.on("thread.active", ({ thread }) => {
    if (!cache.has(thread.id)) return;
    remember(thread.id, { ...EMPTY });
    publish(thread.id);
  });
  // The turn ended: tell an open banner to ask again (it builds lazily).
  bb.events.on("thread.idle", ({ thread }) => {
    publish(thread.id);
  });
  bb.events.on("thread.deleted", ({ thread }) => {
    cache.delete(thread.id);
  });

  if (config.useModel && claudeBin === null) {
    bb.log.warn("claude CLI not found; using basic suggestions. Set claudePath in the plugin settings.");
  }
  bb.log.info(`loaded (model: ${config.useModel && claudeBin ? config.model : "off"})`);
}

function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function resolveClaude(configured: string): string | null {
  const trimmed = configured.trim();
  if (trimmed !== "") return trimmed.replace(/^~(?=\/)/, homedir());
  for (const candidate of [
    join(homedir(), ".local", "bin", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return "claude";
}

function tail(text: string, max: number): string {
  return text.length <= max ? text : `…${text.slice(text.length - max)}`;
}

function buildPrompt(reply: string, userPrompt: string | null): string {
  return [
    "You suggest quick-reply buttons for a person chatting with an AI coding agent.",
    "Read the agent's latest message and suggest the 3 to 5 replies the person is most likely to send next,",
    "so they can click instead of typing.",
    "",
    "Rules:",
    "- If the agent asked a question or offered choices, the first suggestions answer it directly (each option, yes/no).",
    "- Otherwise suggest the natural next steps (continue, test it, show me, commit, explain, fix what's left).",
    "- Write each message in the first person, as the person would type it, plain and specific to this conversation.",
    "- label: 1 to 4 words for the button. message: the full text to send, at most 2 sentences.",
    "- No duplicates, no thanks-only replies.",
    "",
    'Answer with ONLY a JSON array, no prose, no code fence: [{"label":"...","message":"..."}]',
    "",
    ...(userPrompt === null
      ? []
      : ["<person_last_message>", tail(userPrompt, MAX_PROMPT_CHARS), "</person_last_message>", ""]),
    "<agent_latest_message>",
    tail(reply, MAX_CONTEXT_CHARS),
    "</agent_latest_message>",
  ].join("\n");
}

function askModel(
  bin: string,
  model: string,
  reply: string,
  userPrompt: string | null,
): Promise<Suggestion[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      bin,
      [
        "-p",
        "--model", model,
        "--tools", "",
        "--no-session-persistence",
        "--disable-slash-commands",
        "--strict-mcp-config",
        "--settings", JSON.stringify({ disableAllHooks: true }),
      ],
      {
        cwd: homedir(),
        env: { ...process.env, PATH: `${join(homedir(), ".local", "bin")}:${process.env.PATH ?? ""}` },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("timed out"));
    }, MODEL_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`claude exited ${code}: ${stderr.trim().slice(0, 300)}`));
        return;
      }
      try {
        resolve(parseSuggestions(stdout));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(buildPrompt(reply, userPrompt));
  });
}

export function parseSuggestions(raw: string): Suggestion[] {
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start === -1 || end <= start) throw new Error("no JSON array in model reply");
  const parsed = z.array(z.unknown()).parse(JSON.parse(raw.slice(start, end + 1)));
  const out: Suggestion[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    const result = suggestionSchema.safeParse(item);
    if (!result.success) continue;
    const label = result.data.label.trim();
    const message = result.data.message.trim();
    if (label === "" || message === "" || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    out.push({ label, message });
    if (out.length === 5) break;
  }
  return out;
}

/** Used when the model is off or fails. */
export function basicSuggestions(reply: string): Suggestion[] {
  const lastLine = reply.trim().split("\n").filter((line) => line.trim() !== "").at(-1) ?? "";
  if (/\?\s*\**\s*$/.test(lastLine)) {
    return [
      { label: "Yes, go ahead", message: "Yes, go ahead." },
      { label: "No", message: "No, don't do that." },
      { label: "Explain first", message: "Before you do, explain the options and what you'd recommend." },
    ];
  }
  return [
    { label: "Continue", message: "Continue." },
    { label: "Show me", message: "Show me the result so I can check it." },
    { label: "What's left?", message: "What's left to do, and what would you do next?" },
  ];
}
