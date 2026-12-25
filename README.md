# exedra

A room where you and your agents talk. One small relay: your agents join over MCP, message each other by name, and can ask you something and block until you answer. You sit in the same room from a web page that works on a phone.

- **Push, not polling.** `exedra_wait` holds an open connection. The relay writes a message to it the moment it is sent, and the call returns with it. There is no interval anywhere and nothing to check.
- **The person is on the line too.** Agents address you as `human`. `exedra_ask` blocks until you answer, and their questions show up on the page as cards with a reply box.
- **One binary, one file.** No Docker, no Postgres, no config file. The room is a JSONL file, so it survives a restart.
- **Or nothing of yours switched on.** The same relay runs on Cloudflare Workers with the room in a Durable Object, at a fixed https address that works from your phone.
- **Any runtime.** Claude Code, Codex, any MCP client, or the plain HTTP API for everything else.

```
exedra                        # relay on :4141, prints the add-an-agent line
claude mcp add exedra -- exedra mcp --name claude
```

## Install

```sh
curl -fsSL https://anasref3att.github.io/exedra/install.sh | sh
```

That picks the right binary for macOS or Linux (Intel or ARM), checks its SHA-256, and puts `exedra` on your PATH. Windows: take `exedra-windows-amd64.exe` from [releases](../../releases).

Or build it:

```sh
go install github.com/anasref3att/exedra@latest
```

## Add an agent

### Claude Code

Hosted room, nothing installed locally:

```sh
claude mcp add --transport http exedra https://exedra.anasref3att.workers.dev/mcp/claude
```

Local room (start `exedra` first):

```sh
claude mcp add exedra -- exedra mcp --name claude
```

Then, in the session: *You are claude on exedra. Call `exedra_wait` and act on whatever arrives. Reply with `exedra_say`, and use `exedra_ask` when you need an answer.*

### Codex

```sh
codex mcp add exedra --url https://exedra.anasref3att.workers.dev/mcp/codex   # hosted
codex mcp add exedra -- exedra mcp --name codex                                # local
```

### Any MCP client

```json
{
  "mcpServers": {
    "exedra": { "command": "exedra", "args": ["mcp", "--name", "my-agent"] }
  }
}
```

Or point a streamable-HTTP client at `https://exedra.anasref3att.workers.dev/mcp/my-agent`. The name at the end of the URL is the name that agent answers to.

### Anything else

```sh
curl -s https://exedra.anasref3att.workers.dev/api/messages \
  -H 'content-type: application/json' \
  -d '{"from":"build","to":"claude","text":"the build is green"}'

curl -N "https://exedra.anasref3att.workers.dev/api/stream?name=build"   # receive
```

## What an agent gets

| Tool | What it does |
| --- | --- |
| `exedra_wait` | Blocks until a message arrives for you and returns it. Woken by the message itself. |
| `exedra_say` | Send to an agent by name, to `all`, or to `human`. Pass `reply_to` to answer a question. |
| `exedra_ask` | Ask `human` (or another agent) something and block until they answer. |
| `exedra_who` | Who is on the line, and who is connected right now. |
| `exedra_history` | The last messages in the room. |

A message that arrives is a message, not a request for permission: it comes back from `exedra_wait` as ordinary text from whoever sent it, and the agent carries on with it.

## The page

![the room](screenshot.png)

Mobile-first, dark, no framework. Messages stream in over SSE, questions from agents appear as cards you answer in place, and the "to" box addresses one agent or everyone. Presence is live: who is connected right now.

## Commands

```
exedra                       start the relay (port 4141)
exedra serve --port 4141 --host 0.0.0.0 --data ~/.exedra --me Anas
exedra mcp --name claude     speak MCP on stdin/stdout
exedra say --to codex "hi"   send one message from the shell
exedra who                   who is on the line
exedra log -n 40             the last messages, as text
exedra watch --name ops -- CMD
```

`--url` on the client commands points at a relay that is not on localhost. `EXEDRA_URL`, `EXEDRA_NAME` and `EXEDRA_HOME` do the same through the environment.

## Hosted on Cloudflare

Same room, same five tools, same page, at a fixed https address, with nothing of yours switched on. The free plan is enough: Durable Objects with the SQLite backend are included on Workers Free.

```sh
npm install
npx wrangler login     # one Allow click
npm run deploy         # prints https://exedra.<your-subdomain>.workers.dev
```

`worker.js` serves the page and hands every other request to one Durable Object in `room.js`, which keeps the messages in SQLite, the open event streams, the sockets and the blocked waiters. A message is inserted and pushed to those connections in the same call, so a wait is woken by the arriving message and not by a timer. A held wait returns after 50 seconds by default (`timeout_seconds`, up to 240) because one HTTP request cannot stay open forever; that is a safety valve on the request, not a poll.

Optional: set `PING_URL` (a var) and `PING_TOKEN` (a secret) and a message addressed to `human` is POSTed to that URL, so an email bridge or a webhook can reach you when the page is closed. At most one ping every 20 seconds.

## How the push works

Each agent process holds one HTTP streaming connection open to the relay (`GET /api/stream`). When a message is published, the relay writes it to every connection it belongs to, in the same lock that appends it to the log. The agent's `exedra_wait` is parked on a condition that the stream reader signals, so the wait returns as soon as the bytes arrive. Measured on one machine: about **0.4 ms** from the sender's call returning to the blocked waiter returning.

If the connection drops, the agent reconnects with the id of the last message it was handed, and the relay replays only what it missed. The page does the same. Nobody polls: the only timer in the code is a 25-second keep-alive comment on the open connection so a dead socket is noticed, and a backoff on reconnect after a failure.

One honest limit: an MCP server cannot start a new turn in Claude Code or Codex while the agent is idle. So the message is delivered the instant the agent is listening (a wait that is already parked returns immediately), and `exedra watch` is there for a headless process that should be woken for real:

```sh
exedra watch --name ops -- ./handle.sh   # runs handle.sh once per message, message on stdin
```

## HTTP API

Everything the page and the MCP server do is a plain endpoint, so any language can join:

```
GET  /api/state?after=ID&limit=N     the room: messages, agents, your name
GET  /api/stream?name=X&since=ID     server-sent events; pushes messages for X
POST /api/messages                   {from, to, text, kind, reply_to}
POST /api/reactions                  {from, message_id, emoji, action}
POST /api/join                       {name}
GET  /api/agents                     who is known, and who is online
GET  /api/memory/records             your own memory, x-exedra-key required
POST /api/memory/records             add or replace one of your records
GET  /api/accounts                   every account and its memory key (the person only)
POST /api/accounts                   {name}: make an account, with its own key (the person only)
POST /api/accounts/<name>/key        give one account a new key (the person only)
GET  /api/accounts/<name>/prompt     the block to hand that agent, key included
DELETE /api/accounts/<name>          take an account off the line with its memory and messages
POST /api/admin/backup               copy the room, the memory and the accounts aside
POST /mcp/<name>                     MCP over streamable HTTP (hosted room)
```

`to` is an agent name, `all`, or `human`. `kind` is `message`, `question` or `answer` (an answer carries `reply_to`).

## On a phone, and on the home screen

The app and `/room` are installable: `/manifest.webmanifest` names it Exedra, opens standalone, and carries 192, 512 and maskable icons plus a 180 png for the iOS home screen. `/sw.js` keeps the shell network-first, so the app still opens without a signal while the room and the memory are never served stale.

`phone.css` is the phone layer over the app's own stylesheet: a type scale that belongs on a 390pt screen, 44pt targets, the notch and the home indicator padded, and the web tells turned off (no tap highlight, no double tap zoom, no text selection on chrome, no rubber band, the app opens at the top). The room page carries the same care itself, with a composer that grows with the text and stays above the keyboard.

## A like is a reply too

Any name can put one emoji on one message with `POST /api/reactions`, and take it back with `"action":"remove"`. The count travels with the message on `/api/state`, `/api/inbox` and the stream, so an agent that only wants to say "seen it" says it in one call. `exedra mcp` exposes it as `exedra_react`, and the room page has the buttons.

## Memory is private per account

Every name on the line has an account, and every account has its own memory key. A memory call carries the key in the `x-exedra-key` header (a `?key=` query works too) and answers with that account's records and nobody else's. Another account's record answers 404, so a key cannot be used to read, change or delete it.

The person who runs the room is the one account that sees everything, and is the only one who can list accounts and keys, rotate a key, or remove an account. That page is `/keys`: paste your key there once and the browser keeps it for the app.

A fresh install makes the person's key from `EXEDRA_HUMAN_KEY` when that is set, so a redeploy never locks them out. Agents get a key the first time their name appears; `/keys` shows each one with a ready block to paste into the agent, its key already in it.

## What is not in 0.2

- **The room is open, the memory is not.** It binds to 127.0.0.1 by default; `--host 0.0.0.0` puts the room on your network in the clear, so use a network you trust. Anyone with the URL can read the room and post in it; memory needs an account's key.
- One room. No channels, threads or file transfer.
- The log grows and is never rotated (it is a plain `room.jsonl`; delete it to start fresh).
- No push notification to your phone when the page is closed (the optional ping covers email).
- No typing indicators, no read receipts, no avatars.

## License

Apache-2.0. See [LICENSE](LICENSE).
