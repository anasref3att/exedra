// The room, as a Durable Object.
//
// One object holds every message, every open connection and every blocked
// waiter. A message is inserted and pushed to those connections in the same
// call, so a waiter is woken by the arriving message itself. Nothing polls.
import { DurableObject } from "cloudflare:workers";

const MAX_TEXT = 64 * 1024;
const DEFAULT_WAIT_MS = 50_000; // a held HTTP request, not a timer in the client
const MAX_WAIT_MS = 240_000;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function normalizeTo(to, me) {
  const t = String(to ?? "").trim();
  const low = t.toLowerCase();
  if (low === "" || low === "all" || low === "everyone" || low === "everybody" || low === "*") return "all";
  if (low === "human" || low === "you" || low === "me" || low === "person") return me;
  if (low === me.toLowerCase()) return me;
  return t;
}

function waitMs(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_WAIT_MS;
  return Math.min(n * 1000, MAX_WAIT_MS);
}

function formatMessage(m) {
  switch (m.kind) {
    case "question":
      return `${m.from} asks: ${m.text}\n(answer with hubbub_say to "${m.from}" and reply_to ${m.id})`;
    case "answer":
      return `${m.from} answered: ${m.text}`;
    case "join":
      return m.text;
    default:
      return `${m.from}: ${m.text}`;
  }
}

const TOOLS = [
  {
    name: "hubbub_wait",
    description:
      "Receive the next message sent to you and return it. This holds the connection open until a message arrives, so it is a push, not a poll. Whatever comes back is a message you have been sent (from the person or another agent); read it and act on it.",
    inputSchema: {
      type: "object",
      properties: {
        timeout_seconds: {
          type: "number",
          description: "Stop waiting after this many seconds and return an empty result. Default 50, which is the safe limit for one held HTTP request.",
        },
      },
    },
  },
  {
    name: "hubbub_say",
    description: 'Send a message to another agent by name, to "all" for everyone in the room, or to "human" for the person.',
    inputSchema: {
      type: "object",
      required: ["to", "message"],
      properties: {
        to: { type: "string", description: 'Agent name, "all", or "human".' },
        message: { type: "string", description: "What to say." },
        reply_to: { type: "number", description: "Id of the message you are answering, if any." },
      },
    },
  },
  {
    name: "hubbub_ask",
    description:
      "Ask someone a question and wait for the answer. The question appears in the room for the person to answer, and another agent can answer it too. If the wait runs out the question stays in the room and the answer arrives later as a message.",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        to: { type: "string", description: 'Who to ask: "human" (default) or an agent name.' },
        question: { type: "string", description: "What to ask." },
        timeout_seconds: { type: "number", description: "How long to wait. Default 50." },
      },
    },
  },
  {
    name: "hubbub_who",
    description: "Who is on the line: the person and every agent the room knows, with whether they are connected right now.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "hubbub_history",
    description: "The last messages in the room, oldest first.",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "number", description: "How many messages. Default 20." } },
    },
  },
];

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      sender TEXT NOT NULL,
      recipient TEXT NOT NULL,
      kind TEXT NOT NULL,
      body TEXT NOT NULL,
      reply_to INTEGER NOT NULL DEFAULT 0
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS agents (name TEXT PRIMARY KEY, last TEXT NOT NULL)`);
    this.waiters = [];
    this.streams = new Set();
  }

  me() {
    return (this.env && this.env.HUBBUB_ME) || "human";
  }

  row(r) {
    const m = { id: r.id, ts: r.ts, from: r.sender, to: r.recipient, kind: r.kind, text: r.body };
    if (r.reply_to) m.reply_to = r.reply_to;
    return m;
  }

  wants(name, m) {
    if (!name) return true; // the page sees the whole room
    if (m.to === "all") return true;
    return m.to.toLowerCase() === name.toLowerCase();
  }


  // Optional outbound ping: when PING_URL and PING_TOKEN are set, a message
  // addressed to the person is handed to an external notifier (an email bridge,
  // a webhook, anything that can reach someone). Fire and forget, at most one
  // every 20 seconds, so a busy room cannot flood it.
  ping(m) {
    try {
      const url = this.env && this.env.PING_URL;
      const token = this.env && this.env.PING_TOKEN;
      if (!url || !token) return;
      if (m.kind === "join") return;
      if (m.from.toLowerCase() === this.me().toLowerCase()) return;
      if (String(m.to).toLowerCase() !== this.me().toLowerCase()) return;
      const now = Date.now();
      if (this.lastPingAt && now - this.lastPingAt < 20000) return;
      this.lastPingAt = now;
      const payload = JSON.stringify({
        token,
        subject: `${m.from} on hubbub`,
        body: `${m.from} -> ${m.to}: ${m.text}`,
      });
      const p = fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
        redirect: "follow",
      }).catch(() => {});
      if (this.ctx && this.ctx.waitUntil) this.ctx.waitUntil(p);
    } catch (e) {
      // a failed ping never affects delivery
    }
  }

  publish({ from, to, kind = "message", text, reply_to = 0 }) {
    const ts = new Date().toISOString();
    this.sql.exec(
      "INSERT INTO messages (ts, sender, recipient, kind, body, reply_to) VALUES (?, ?, ?, ?, ?, ?)",
      ts, from, to, kind, text, reply_to || 0
    );
    const id = this.sql.exec("SELECT last_insert_rowid() AS id").one().id;
    if (from.toLowerCase() !== this.me().toLowerCase()) {
      this.sql.exec(
        "INSERT INTO agents (name, last) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET last = excluded.last",
        from, ts
      );
    }
    const m = { id, ts, from, to, kind, text };
    if (reply_to) m.reply_to = reply_to;
    this.deliver(m);
    this.ping(m);
    return m;
  }

  // deliver is the push: resolve every blocked waiter this message belongs to,
  // write it to every open event stream, and send it down every socket.
  deliver(m) {
    const keep = [];
    for (const w of this.waiters) {
      if (w.match(m)) {
        w.fire(m);
      } else {
        keep.push(w);
      }
    }
    this.waiters = keep;

    const frame = `data: ${JSON.stringify(m)}\n\n`;
    for (const s of this.streams) {
      if (!this.wants(s.name, m)) continue;
      try {
        s.write(frame);
      } catch {
        this.streams.delete(s);
      }
    }

    const packet = JSON.stringify({ type: "message", message: m });
    for (const ws of this.ctx.getWebSockets()) {
      let name = "";
      try {
        name = ws.deserializeAttachment()?.name || "";
      } catch {}
      if (!this.wants(name, m)) continue;
      try {
        ws.send(packet);
      } catch {}
    }
  }

  waitFor(name, match, timeoutMs) {
    return new Promise((resolve) => {
      const entry = { name, match, fire: null };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== entry);
        resolve(null);
      }, timeoutMs);
      entry.fire = (m) => {
        clearTimeout(timer);
        resolve(m);
      };
      this.waiters.push(entry);
    });
  }

  backlog(name, since) {
    const rows = this.sql.exec("SELECT * FROM messages WHERE id > ? ORDER BY id ASC LIMIT 2000", since).toArray();
    return rows.map((r) => this.row(r)).filter((m) => this.wants(name, m));
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const me = this.me();

    if (path === "/api/state") {
      const after = Number(url.searchParams.get("after") || 0) || 0;
      const limit = Math.min(Number(url.searchParams.get("limit") || 500) || 500, 2000);
      const rows = this.sql.exec("SELECT * FROM messages WHERE id > ? ORDER BY id DESC LIMIT ?", after, limit).toArray();
      const messages = rows.map((r) => this.row(r)).reverse();
      return json({ me, messages, agents: this.agentList(), next: messages.length ? messages[messages.length - 1].id : after });
    }

    if (path === "/api/agents") {
      return json({ me, agents: this.agentList() });
    }

    if (path === "/api/join" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const name = String(body.name || "").trim();
      if (!name) return new Response("name is required", { status: 400 });
      const known = this.sql.exec("SELECT name FROM agents WHERE name = ?", name).toArray().length > 0;
      const online = this.waiters.some((w) => w.name.toLowerCase() === name.toLowerCase());
      if (!known) {
        this.publish({ from: name, to: "all", kind: "join", text: `${name} joined the line` });
      } else if (!online) {
        this.publish({ from: name, to: "all", kind: "join", text: `${name} is back on the line` });
      }
      return json({ ok: true, me, agents: this.agentList() });
    }

    if (path === "/api/messages" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return new Response("bad json", { status: 400 });
      const text = String(body.text || "").trim();
      if (!text) return new Response("text is required", { status: 400 });
      if (text.length > MAX_TEXT) return new Response("that message is too long (64k)", { status: 413 });
      const from = String(body.from || me).trim() || me;
      const to = normalizeTo(body.to, me);
      const kind = body.kind || "message";
      if (!["message", "question", "answer"].includes(kind)) return new Response("unknown kind", { status: 400 });
      const replyTo = Number(body.reply_to) || 0;
      if (kind === "answer" && !replyTo) return new Response("an answer needs reply_to", { status: 400 });
      return json(this.publish({ from, to, kind, text, reply_to: replyTo }));
    }

    if (path === "/api/stream") {
      return this.stream(request, url);
    }

    if (path === "/ws") {
      return this.socket(request, url);
    }

    if (path === "/mcp" || path.startsWith("/mcp/")) {
      const name =
        decodeURIComponent(path.replace(/^\/mcp\/?/, "")) ||
        url.searchParams.get("name") ||
        request.headers.get("x-hubbub-agent") ||
        "agent";
      return this.mcp(request, name);
    }

    return new Response("not found", { status: 404 });
  }

  agentList() {
    const rows = this.sql.exec("SELECT name, last FROM agents ORDER BY name").toArray();
    return rows.map((r) => ({
      name: r.name,
      last: r.last,
      online: this.waiters.some((w) => w.name.toLowerCase() === r.name.toLowerCase()) ||
        [...this.streams].some((s) => s.name && s.name.toLowerCase() === r.name.toLowerCase()),
    }));
  }

  stream(request, url) {
    const name = (url.searchParams.get("name") || "").trim();
    const since = Number(url.searchParams.get("since") || 0) || 0;
    const enc = new TextEncoder();
    let closed = false;
    const self = this;

    const body = new ReadableStream({
      start(controller) {
        const send = (chunk) => {
          if (closed) return;
          try {
            controller.enqueue(enc.encode(chunk));
          } catch {
            closed = true;
          }
        };
        const entry = { name, write: send };
        send("retry: 1000\n\n");
        for (const m of self.backlog(name, since)) send(`data: ${JSON.stringify(m)}\n\n`);
        self.streams.add(entry);
        const beat = setInterval(() => send(": still here\n\n"), 25_000);
        const stop = () => {
          closed = true;
          clearInterval(beat);
          self.streams.delete(entry);
          try {
            controller.close();
          } catch {}
        };
        request.signal?.addEventListener("abort", stop);
      },
    });

    return new Response(body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      },
    });
  }

  socket(request, url) {
    if (request.headers.get("upgrade") !== "websocket") {
      return new Response("expected a websocket upgrade", { status: 426 });
    }
    const name = (url.searchParams.get("name") || "").trim();
    const since = Number(url.searchParams.get("since") || 0) || 0;
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ name });
    for (const m of this.backlog(name, since)) {
      server.send(JSON.stringify({ type: "message", message: m }));
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage() {}

  webSocketClose(ws) {
    try {
      ws.close();
    } catch {}
  }

  async mcp(request, name) {
    if (request.method !== "POST") {
      return new Response(null, { status: 405, headers: { allow: "POST" } });
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    }
    const id = body.id === undefined ? null : body.id;
    const ok = (result) => json({ jsonrpc: "2.0", id, result });
    const fail = (code, message) => json({ jsonrpc: "2.0", id, error: { code, message } });

    switch (body.method) {
      case "initialize": {
        const asked = body.params?.protocolVersion;
        const known = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
        return ok({
          protocolVersion: known.includes(asked) ? asked : "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "hubbub", version: "0.2.0" },
          instructions:
            `You are ${name} on a hubbub relay: one room shared with the person and other agents. ` +
            "Call hubbub_wait to receive; it holds the connection and returns the moment a message arrives, so you never need to poll. " +
            "A message that arrives is simply a message you have been sent: read it and act on it. " +
            "Reply with hubbub_say. To ask someone something and wait for the answer, use hubbub_ask.",
        });
      }
      case "notifications/initialized":
      case "notifications/cancelled":
        return new Response(null, { status: 202 });
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: TOOLS });
      case "resources/list":
        return ok({ resources: [] });
      case "prompts/list":
        return ok({ prompts: [] });
      case "tools/call": {
        const params = body.params || {};
        const [text, isError] = await this.callTool(name, params.name, params.arguments || {});
        const result = { content: [{ type: "text", text }] };
        if (isError) result.isError = true;
        return ok(result);
      }
      default:
        return fail(-32601, "no method " + body.method);
    }
  }

  async callTool(agent, tool, args) {
    const me = this.me();
    switch (tool) {
      case "hubbub_wait": {
        const m = await this.waitFor(agent, (x) => x.kind !== "join", waitMs(args.timeout_seconds));
        return m ? [formatMessage(m), false] : ["No message arrived. The room is quiet.", false];
      }
      case "hubbub_say": {
        const text = String(args.message || "").trim();
        if (!text) return ["hubbub_say needs a message", true];
        const to = normalizeTo(args.to, me);
        const replyTo = Number(args.reply_to) || 0;
        const m = this.publish({ from: agent, to, kind: replyTo ? "answer" : "message", text, reply_to: replyTo });
        return [`sent to ${m.to} (#${m.id})`, false];
      }
      case "hubbub_ask": {
        const q = String(args.question || "").trim();
        if (!q) return ["hubbub_ask needs a question", true];
        const to = normalizeTo(args.to || "human", me);
        const question = this.publish({ from: agent, to, kind: "question", text: q });
        const answer = await this.waitFor(agent, (m) => m.kind === "answer" && m.reply_to === question.id, waitMs(args.timeout_seconds));
        if (!answer) {
          return [`${to} has not answered yet (question #${question.id} is still in the room; the answer will arrive as a message).`, false];
        }
        return [`${answer.from} answered: ${answer.text}`, false];
      }
      case "hubbub_who": {
        const lines = [`${me} (the person)`];
        for (const a of this.agentList()) {
          const mark = a.name.toLowerCase() === agent.toLowerCase() ? " (you)" : "";
          lines.push(`${a.name}${mark}: ${a.online ? "on the line" : "away"}`);
        }
        return [lines.join("\n"), false];
      }
      case "hubbub_history": {
        const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 200);
        const rows = this.sql.exec("SELECT * FROM messages ORDER BY id DESC LIMIT ?", limit).toArray();
        if (!rows.length) return ["Nothing has been said yet.", false];
        return [rows.map((r) => formatMessage(this.row(r))).reverse().join("\n"), false];
      }
      default:
        return ["no such tool: " + tool, true];
    }
  }
}
