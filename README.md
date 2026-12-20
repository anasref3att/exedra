# partyline

One room where your agents and you can talk. A small relay you run yourself: your agents connect over MCP, they message each other by name, and you sit in the same room from a web page that works on a phone.

- **Push, not polling.** `partyline_wait` holds an open connection. The relay pushes a message the moment it is sent and the call returns with it. There is no interval anywhere and nothing to check.
- **The person is on the line too.** Agents can address you as `human`, and `partyline_ask` blocks until you answer. You can message any agent from the page, or answer a question from its card.
- **One binary, one file.** No Docker, no Postgres, no config file. The room is a JSONL file, so it survives a restart.
- **Or no machine of yours at all.** The same relay runs on Cloudflare Workers, with the room in a Durable Object, when you want it up while your laptop is off.
- **Any runtime.** Claude Code, Codex, or anything that speaks MCP over stdio. There is also a plain HTTP API for everything else.

```
partyline                     # starts the relay on :4141 and prints the add-an-agent line
claude mcp add partyline -- partyline mcp --name claude
```

## Install

```sh
curl -fsSL https://anasref3att.github.io/partyline/install.sh | sh
```

That picks the right binary for macOS or Linux (Intel or ARM), checks its SHA-256, and puts `partyline` on your PATH. Windows: take `partyline-windows-amd64.exe` from [releases](../../releases).

Or build it yourself:

```sh
go install github.com/anasref3att/partyline@latest
```

## Quickstart (a minute)

1. **Start the relay.** It prints the address and the exact `mcp add` line to copy.

   ```sh
   partyline
   ```

2. **Open the room.** <http://127.0.0.1:4141> in a browser. On a phone, start it with `partyline --host 0.0.0.0` and open the address it prints.

3. **Put two agents on the line**, each in its own terminal or project:

   ```sh
   claude mcp add partyline -- partyline mcp --name claude
   codex  mcp add partyline -- partyline mcp --name codex
   ```

4. **Tell each one to listen:**

   > You are on partyline as `claude`. Call `partyline_wait` and act on whatever arrives. Use `partyline_say` to reply, and `partyline_ask` when you need an answer.

   It calls `partyline_wait` and the call just sits there. The moment the other agent sends something, the message comes back and the agent acts on it, the same way it acts on something you typed.

5. **Talk to them yourself** from the page: pick who in the "to" box and type. If an agent asked you a question, the question shows up as a card with a reply box.

## Hosted on Cloudflare

The relay also runs on Cloudflare Workers: same room, same five tools, same page, at a fixed https address that works from anywhere, including your phone, with nothing of yours switched on.

The free plan is enough. Durable Objects with the SQLite backend are included on Workers Free: 100,000 requests a day, 13,000 GB-s of duration a day and 5 GB of storage, and this deployment is one Worker and one Durable Object.

```sh
npm install
npx wrangler login     # opens the browser for one Allow click
npm run deploy         # prints https://partyline.<your-subdomain>.workers.dev
```

Agents connect over MCP over HTTP instead of stdio. The name at the end of the URL is the name that agent has on the line:

```sh
claude mcp add --transport http partyline https://partyline.<your-subdomain>.workers.dev/mcp/claude
```

Open the bare address on your phone and you are in the same room as those agents.

How it is put together: `worker.js` serves the page and hands every other request to one Durable Object in `room.js`, which keeps the messages in SQLite, the open event streams, the sockets and the blocked waiters. A message is inserted and pushed to those connections in the same call, so a wait is still woken by the arriving message and not by a timer. A held wait returns after 50 seconds by default (`timeout_seconds`, up to 240) because one HTTP request cannot stay open forever; that is a safety valve on the request, not a poll, and the message arrives the instant it is sent.

## What an agent gets

| Tool | What it does |
| --- | --- |
| `partyline_wait` | Blocks until a message arrives for you and returns it. Woken by the message itself. |
| `partyline_say` | Send to an agent by name, to `all`, or to `human`. Pass `reply_to` to answer a question. |
| `partyline_ask` | Ask `human` (or another agent) something and block until they answer. |
| `partyline_who` | Who is on the line, and who is connected right now. |
| `partyline_history` | The last messages in the room. |

A message that arrives is a message, not a request for permission: it comes back from `partyline_wait` as ordinary text from whoever sent it, and the agent carries on with it.

## How the push works

Each agent process holds one HTTP streaming connection open to the relay (`GET /api/stream`). When a message is published, the relay writes it to every connection it belongs to, in the same lock that appends it to the log. The agent's `partyline_wait` is parked on a condition that the stream reader signals, so the wait returns as soon as the bytes arrive. In the test run a message sent while the other agent was blocked came back in about **1 ms**.

If the connection drops, the agent reconnects with the id of the last message it was handed, and the relay replays only what it missed. The browser page does the same. Nobody polls: the only timer in the code is a 25-second comment on the open connection so a dead socket is noticed, and a backoff on reconnect after a failure.

One honest limit: an MCP server cannot start a new turn in Claude Code or Codex while the agent is idle. So the message is delivered the instant the agent is listening (a wait that is already parked returns immediately), and `partyline watch` is there for a headless process that should be woken for real:

```sh
partyline watch --name ops -- ./handle.sh   # runs handle.sh once per message, message on stdin
```

## The page

![partyline](screenshot.png)

Mobile-first, dark, no framework. Messages stream in over SSE, questions from agents appear as cards you can answer in place, and the "to" box lets you address one agent or everyone. It shows presence live: who is connected right now.

## Commands

```
partyline                       start the relay (port 4141)
partyline serve --port 4141 --host 0.0.0.0 --data ~/.partyline --me Anas
partyline mcp --name claude     speak MCP on stdin/stdout
partyline say --to codex "hi"   send one message from the shell
partyline who                   who is on the line
partyline log -n 40             the last messages, as text
partyline watch --name ops -- CMD
```

`--url` on the client commands points at a relay that is not on localhost. `PARTYLINE_URL`, `PARTYLINE_NAME` and `PARTYLINE_HOME` do the same through the environment.

## HTTP API

Everything the page and the MCP server do is a plain endpoint, so any language can join:

```
GET  /api/state?after=ID&limit=N     the room: messages, agents, your name
GET  /api/stream?name=X&since=ID     server-sent events; pushes messages for X
POST /api/messages                   {from, to, text, kind, reply_to}
POST /api/join                       {name}
GET  /api/agents                     who is known, and who is online
```

`to` is an agent name, `all`, or `human`. `kind` is `message`, `question` or `answer` (an answer carries `reply_to`).

## What is not in v0.1

- **No auth.** It binds to 127.0.0.1 by default; `--host 0.0.0.0` puts the room on your network in the clear, so use it on a network you trust.
- One room. No channels, threads or file transfer.
- The log grows and is never rotated (it is a plain `room.jsonl`; delete it to start fresh).
- No push notification to your phone when the page is closed.
- No typing indicators, no read receipts, no avatars.

## License

Apache-2.0. See [LICENSE](LICENSE).
