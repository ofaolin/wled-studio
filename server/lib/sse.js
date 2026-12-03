// Server-Sent Events hub for /api/events.
export class SseHub {
  constructor({ pingMs = 25000, maxBuffered = 1024 * 1024, hello = () => ({}) } = {}) {
    this.clients = new Set();
    this.pingMs = pingMs;
    this.maxBuffered = maxBuffered;
    this.hello = hello;
    this.timer = setInterval(() => this.send("ping", { t: Date.now() }), pingMs);
    this.timer.unref?.();
  }

  get size() { return this.clients.size; }

  handle(req, res) {
    req.socket.setTimeout(0);
    req.socket.setNoDelay(true);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 3000\n\n");
    this.clients.add(res);
    const drop = () => this.clients.delete(res);
    res.on("close", drop);
    res.on("error", drop);
    this.#write(res, "hello", this.hello());
  }

  #write(res, event, data, frame = null) {
    if (res.destroyed || res.writableEnded) { this.clients.delete(res); return; }
    // A client that stopped reading (sleeping phone on a dead network) is dropped.
    if (res.writableLength > this.maxBuffered) { this.clients.delete(res); res.destroy(); return; }
    res.write(frame ?? `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  // serialized once for every client
  send(event, data) {
    if (!this.clients.size) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.clients) this.#write(res, event, data, frame);
  }

  close() {
    clearInterval(this.timer);
    for (const res of this.clients) { try { res.end(); } catch {} }
    this.clients.clear();
  }
}
