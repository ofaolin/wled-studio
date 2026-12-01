// WebSocket proxy: /c/:id/ws → ws://<controller>/ws.
// After the upgrade it is a raw TCP pipe in both directions. It is closed
// after `lifetimeMs` (the page reconnects), and either side closing or
// failing tears down the other.
import net from "node:net";

// maxPerController: websocket pipes open to one controller at once. Every pipe
// is a socket on the ESP32, which only has a handful: with one per open tab, a
// house full of tabs would leave none for the HTTP API (e2e: 15 tabs → 8 per
// controller; the 4-socket virtual ESP32 refused the server's own polls). Extra
// tabs get 503 and retry later; the controller stays usable.
export const WS_DEFAULTS = { lifetimeMs: 5 * 60 * 1000, dialTimeoutMs: 5000, handshakeTimeoutMs: 10000, maxPerController: 3 };

const HOP = new Set(["host", "connection", "upgrade", "proxy-connection", "keep-alive", "x-forwarded-for", "x-forwarded-proto", "x-forwarded-host"]);

export function rejectUpgrade(socket, status, message, extra = {}) {
  const body = JSON.stringify({ error: message, ...extra });
  const reason = { 400: "Bad Request", 404: "Not Found", 502: "Bad Gateway", 503: "Service Unavailable" }[status] || "Error";
  try {
    socket.end(`HTTP/1.1 ${status} ${reason}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
  } catch {}
  setTimeout(() => socket.destroy(), 1000).unref();
}

// Pipes an upgrade request to the controller. `link` is the ControllerLink.
export function proxyWebSocket(req, client, head, link, subPath = "/ws", opts = {}, log) {
  const o = { ...WS_DEFAULTS, ...opts };
  const target = link.target;
  if (!target) return rejectUpgrade(client, 502, "controller has an invalid host");
  link.lastActivity = Date.now();
  if (o.maxPerController > 0 && link.wsSockets.size >= o.maxPerController)
    return rejectUpgrade(client, 503, `live view is already open on ${link.wsSockets.size} pages for this controller; close one and it connects here`, { busy: true });

  let closed = false;
  const upstream = net.connect({ host: target.hostname, port: target.port });
  link.wsSockets.add(client);
  const timers = [];
  const teardown = (why) => {
    if (closed) return;
    closed = true;
    for (const t of timers) clearTimeout(t);
    link.wsSockets.delete(client);
    link.lastActivity = Date.now();
    log?.debug(`ws ${link.id}: closed (${why})`);
    upstream.destroy();
    client.destroy();
  };

  client.setNoDelay(true);
  upstream.setNoDelay(true);
  client.on("error", () => teardown("client error"));
  client.on("close", () => teardown("client closed"));
  upstream.on("close", () => teardown("controller closed"));
  // No half-open sockets: once either side has finished sending, give the
  // other a moment to flush, then close both.
  const endSoon = why => timers.push(setTimeout(() => teardown(why), 1000));
  client.on("end", () => endSoon("client ended"));
  upstream.on("end", () => endSoon("controller ended"));
  upstream.on("error", e => {
    if (!upgraded && !closed) {
      closed = true;
      for (const t of timers) clearTimeout(t);
      link.wsSockets.delete(client);
      upstream.destroy();
      rejectUpgrade(client, 502, `controller unreachable (${e.code || e.message})`);
      return;
    }
    teardown("controller error");
  });

  let upgraded = false;
  timers.push(setTimeout(() => {
    if (upstream.connecting && !closed) upstream.emit("error", Object.assign(new Error("dial timeout"), { code: "no answer" }));
  }, o.dialTimeoutMs));
  timers.push(setTimeout(() => { if (!upgraded) teardown("handshake timeout"); }, o.handshakeTimeoutMs));
  timers.push(setTimeout(() => teardown("lifetime"), o.lifetimeMs));

  upstream.once("connect", () => {
    if (closed) return;
    const lines = [`GET ${subPath} HTTP/1.1`, `Host: ${link.controller.host}`, "Connection: Upgrade", "Upgrade: websocket"];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      if (!HOP.has(k.toLowerCase())) lines.push(`${k}: ${req.rawHeaders[i + 1]}`);
    }
    upstream.write(lines.join("\r\n") + "\r\n\r\n");
    if (head?.length) upstream.write(head);
    // Bytes from the controller: the 101 response and then frames, unchanged.
    upstream.once("data", () => { upgraded = true; });
    upstream.pipe(client);
    client.pipe(upstream);
  });
}
