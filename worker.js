// partyline on Cloudflare Workers.
//
// The Worker is a thin door: it serves the page and the logo, and sends every
// other request to one Durable Object named "room", which holds the messages,
// the open connections and the waiters. Push works the same way it does in the
// local binary: a message is written to every connection it belongs to and
// wakes whoever is blocked, in the same step it is stored.
import ui from "./ui.html";
import logo from "./logo.svg";
import { Room } from "./room.js";

export { Room };

const PAGE = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
const SVG = { "content-type": "image/svg+xml", "cache-control": "public, max-age=3600" };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(ui, { headers: PAGE });
    }
    if (url.pathname === "/logo.svg") {
      return new Response(logo, { headers: SVG });
    }
    if (url.pathname === "/healthz") {
      return new Response("ok", { headers: { "content-type": "text/plain" } });
    }

    // One room, so one object id.
    const stub = env.ROOM.get(env.ROOM.idFromName("room"));
    return stub.fetch(request);
  },
};
