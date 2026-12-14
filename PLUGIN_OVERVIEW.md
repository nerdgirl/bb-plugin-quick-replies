```
 (\(\
 ( ^.^)   [ Yes, push it ]  [ Not yet ]  [ Show the diff ]
 o_(")(")       ^-- tap!
```

## What you get

When an agent finishes a turn, a row of buttons appears above the message box with the replies you would most likely send next, written from what the agent just said and what you last asked. If the agent asked a question, the first buttons answer it; otherwise they offer next steps such as continue, show me, test it or commit.

- **Tap to send**, or tap the pencil to put the text in the message box and edit it first. A setting switches a plain tap to fill-only.
- The row hides while the agent works and while you type your own message. Refresh writes new suggestions; close hides them until the next reply.
- One compact row that scrolls sideways, so it fits phones and narrow folded screens.

## How it works

Suggestions are made only for the thread you have open, once per agent reply, and cached. The plugin runs your own `claude` CLI with Haiku, with tools, hooks, MCP servers and session saving turned off. It sends the agent's last reply and your last message and gets back short labels and the text to send. A request takes about 2 seconds.

## Requirements

- Claude Code installed and signed in on the machine that runs bb. Each suggestion is a short Haiku request on your Claude account.
- Without the CLI, or if a request fails, the buttons fall back to generic replies such as Yes, No and Continue.
