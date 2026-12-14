# Quick Replies

```
      .-----------------------------------------.
      |  Want me to push this and open a PR?    |
      '-------------------.---------------------'
                           \
     (\(\                   \
     ( ^.^)   [ Yes, push it ]  [ Not yet ]  [ Show the diff ]
     o_(")(")       ^
                    '-- tap!   ...no typing required
```

**Tap a reply instead of typing it.** When an agent in [bb](https://getbb.app)
finishes a turn, Quick Replies reads what it said and puts the 3–5 answers you'd
most likely send next as buttons above the message box. Tap one and it's sent.

![Quick Replies buttons under an agent's reply](screenshots/buttons-desktop.png)

## What you get

- **Buttons that fit the conversation.** If the agent asked you a question, the
  first buttons answer it. Otherwise they offer the natural next steps:
  continue, show me, test it, commit.
- **Tap to send.** Or tap the ✎ pencil to drop the text in the message box and
  edit it first. On a computer, Shift-click does the opposite of a plain click.
- **Out of your way.** The row hides while the agent is working and while you're
  typing your own message. ↻ writes new suggestions; ✕ hides them until the next
  reply.
- **Made for phones.** One compact row you swipe sideways, so it fits even a
  narrow folded screen.

<p align="center">
  <img src="screenshots/buttons-phone.png" alt="Quick Replies on a phone" width="360">
</p>

## Settings

Settings → Plugins → **Quick Replies**

![Quick Replies settings](screenshots/settings.png)

| Setting | Default | What it does |
| --- | --- | --- |
| Tap sends right away | on | Off: a tap fills the message box and you press Send. |
| Write suggestions with Claude | on | Off: show a few generic replies (Yes / No / Continue…). |
| Model | `haiku` | Passed to `claude --model`. |
| claude CLI path | *(auto)* | Found in `~/.local/bin`, Homebrew or `PATH` if empty. |

## How it works

```
  agent finishes ──► last reply + your last message
                          │
                          ▼
              claude -p --model haiku      (≈2 s, no tools, no hooks)
                          │
                          ▼
        [ label ]  [ label ]  [ label ]   ──tap──►  sent as your message
```

- Suggestions are made **only for the thread you have open**, the first time
  its message box shows after a turn, then cached. Threads you aren't looking at
  never cost a model call.
- The model runs through your own `claude` CLI with tools, hooks, MCP servers and
  session saving turned off. It sees the agent's last reply (up to 6,000
  characters) and your last message (up to 1,500).
- If the CLI is missing or fails, you get generic buttons instead.

## Requirements

- bb with plugin support.
- [Claude Code](https://claude.com/claude-code) installed and signed in on the
  machine running bb, for suggestions that fit the conversation. Each one is a
  short Haiku request on your Claude account. Without it, the buttons are
  generic.

## Install

From bb's plugin marketplace, or:

```sh
bb plugin install quick-replies
```

## Develop

```sh
npm install
bb plugin build
bb plugin install .
```

`server.ts` writes the suggestions; `app.tsx` draws the buttons.

## License

MIT © nerdgirl

```
   (\(\
   ( -.-)  zzz   ...dreaming of replies you didn't have to type
   o_(")(")
```
