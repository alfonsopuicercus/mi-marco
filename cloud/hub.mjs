// Only /events can be reached via the Worker. Authenticate inside the upgraded
// socket so a redirect never forwards the frame's bearer token in HTTP headers.
import { createHash } from "node:crypto";
import { frameAuth } from "./access.mjs";
import { snapshot } from "./snapshot.mjs";

const OPEN = 1;
const encoder = new TextEncoder();
function validEvent(text) {
  if (
    typeof text !== "string" ||
    !text ||
    text.length > 1024 ||
    /[\r\n\u2028\u2029]/.test(text) ||
    encoder.encode(text).byteLength > 1024
  )
    return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function close(socket, code) {
  try {
    socket.close(code);
  } catch {
    // The connection may already have gone away.
  }
}

function fingerprint(env) {
  const token = env.FRAME_TOKEN;
  if (typeof token !== "string" || token.length < 40) return null;
  return createHash("sha256")
    .update("mi-marco-socket-v1\0")
    .update(token)
    .digest("hex");
}

function authentic(message, env) {
  if (
    typeof message !== "string" ||
    !message.startsWith("auth:") ||
    message.length !== env.FRAME_TOKEN?.length + 5 ||
    /[^!-~]/.test(message)
  )
    return false;
  return frameAuth(
    new Request("https://internal/", {
      headers: { authorization: "Bearer " + message.slice(5) },
    }),
    env,
  );
}

export class MarcoHub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  // The runtime keeps attachments across hibernation. Discard old tokens,
  // legacy connections, and expired attempts on activity, without a timer.
  session(ws) {
    if (ws.readyState !== OPEN) return null;
    const saved = ws.deserializeAttachment();
    if (saved?.auth && saved.auth === fingerprint(this.env)) return "active";
    if (saved?.deadline > Date.now()) return "pending";
    close(ws, 4001);
    return null;
  }

  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/events" && req.method === "GET") {
      if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket")
        return new Response(null, {
          status: 426,
          headers: { Upgrade: "websocket" },
        });
      if (!fingerprint(this.env)) return new Response(null, { status: 503 });
      const pending = this.ctx
        .getWebSockets()
        .filter((ws) => this.session(ws) === "pending");
      if (pending.length >= 8) return new Response(null, { status: 429 });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ deadline: Date.now() + 30000 });
      return new Response(null, { status: 101, webSocket: client });
    }

    if (path === "/status" && req.method === "GET")
      return Response.json({
        connected: this.ctx
          .getWebSockets()
          .some((ws) => this.session(ws) === "active"),
      });

    if (path === "/notify" && req.method === "POST") {
      const event = await req.text();
      if (!validEvent(event)) return new Response(null, { status: 400 });
      let connected = false;
      for (const ws of this.ctx.getWebSockets()) {
        if (this.session(ws) !== "active") continue;
        try {
          ws.send(event);
          connected = true;
        } catch {
          close(ws, 1011);
        }
      }
      return Response.json({ connected });
    }
    return new Response(null, { status: 404 });
  }

  async webSocketMessage(ws, message) {
    const session = this.session(ws);
    if (!session) return;
    if (session === "pending") {
      const auth = fingerprint(this.env);
      if (!auth || !authentic(message, this.env)) return close(ws, 4001);
      // Serialize the short snapshot read with notifications. Otherwise a
      // selection between that read and activation could be missed.
      await this.ctx.blockConcurrencyWhile(async () => {
        try {
          const state = await snapshot(this.env.DB);
          if (!validEvent(state) || auth !== fingerprint(this.env))
            return close(ws, 1011);
          ws.serializeAttachment({ auth });
          ws.send(state);
        } catch {
          close(ws, 1011);
        }
      });
      return;
    }

    // Acknowledgements never trigger another notification. An older delivery
    // must not confirm or cancel a newer selection waiting in the database.
    if (typeof message !== "string") return;
    const now = Math.floor(Date.now() / 1000);
    if (message.length === 68 && /^ack:[0-9a-f]{64}$/.test(message)) {
      await this.env.DB.prepare(
        "UPDATE frame SET confirmed=tag,seen=? WHERE id=1 AND tag=?",
      )
        .bind(now, '"' + message.slice(4) + '"')
        .run();
    } else if (message === "local") {
      await this.env.DB.prepare(
        "UPDATE frame SET confirmed='local',seen=? WHERE id=1 AND confirmed=tag",
      )
        .bind(now)
        .run();
    }
  }

  webSocketClose(ws) {
    close(ws, 1000);
  }

  webSocketError(ws) {
    close(ws, 1011);
  }
}
