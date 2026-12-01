// Home Assistant REST client (long-lived access token).
// Errors are HaError with a message meant for people.

export class HaError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export const OUTLET_DOMAINS = ["switch", "light", "input_boolean"];
export const ENTITY_RE = /^(switch|light|input_boolean)\.[a-z0-9_]+$/;

export function normalizeHaUrl(url) {
  const s = String(url || "").trim().replace(/\/+$/, "").replace(/\/api$/, "");
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return u.origin + u.pathname.replace(/\/+$/, "");
}

export class HaClient {
  constructor({ url, token, timeoutMs = 8000 }) {
    this.url = normalizeHaUrl(url);
    this.token = token;
    this.timeoutMs = timeoutMs;
  }

  async #call(method, path, body) {
    if (!this.url) throw new HaError("Home Assistant URL is not set or invalid");
    if (!this.token) throw new HaError("Home Assistant token is not set");
    let r;
    try {
      r = await fetch(this.url + path, {
        method,
        headers: { authorization: "Bearer " + this.token, "content-type": "application/json", accept: "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "error",
      });
    } catch (e) {
      if (e?.name === "TimeoutError" || e?.name === "AbortError") throw new HaError(`Home Assistant at ${this.url} did not answer within ${this.timeoutMs / 1000} s`);
      const code = e?.cause?.code || e?.code || e?.message;
      throw new HaError(`cannot reach Home Assistant at ${this.url} (${code})`);
    }
    const text = await r.text().catch(() => "");
    if (r.status === 401 || r.status === 403) throw new HaError("Home Assistant rejected the access token (HTTP " + r.status + ")", r.status);
    if (r.status === 404) throw new HaError(`Home Assistant: not found (${path})`, 404);
    if (!r.ok) throw new HaError(`Home Assistant answered HTTP ${r.status}${text ? ": " + text.slice(0, 200) : ""}`, r.status);
    if (!text) return null;
    try { return JSON.parse(text); } catch { throw new HaError("Home Assistant sent invalid JSON"); }
  }

  // → { ok: true, version }
  async test() {
    const api = await this.#call("GET", "/api/");
    if (!api || typeof api.message !== "string") throw new HaError("that URL doesn't look like Home Assistant");
    let version;
    try { version = (await this.#call("GET", "/api/config"))?.version; } catch {}
    return { ok: true, version };
  }

  async states() {
    const list = await this.#call("GET", "/api/states");
    if (!Array.isArray(list)) throw new HaError("Home Assistant sent an unexpected /api/states answer");
    return list;
  }

  // → "on" | "off" | "unavailable" (anything else is reported as is)
  async getState(entityId) {
    if (!ENTITY_RE.test(entityId)) throw new HaError("invalid entity id: " + entityId);
    try {
      const s = await this.#call("GET", "/api/states/" + entityId);
      return String(s?.state ?? "unavailable");
    } catch (e) {
      if (e.status === 404) throw new HaError(`Home Assistant has no entity ${entityId}`, 404);
      throw e;
    }
  }

  async setPower(entityId, on) {
    if (!ENTITY_RE.test(entityId)) throw new HaError("invalid entity id: " + entityId);
    const domain = entityId.split(".")[0];
    await this.#call("POST", `/api/services/${domain}/${on ? "turn_on" : "turn_off"}`, { entity_id: entityId });
  }

  async entities(domains = OUTLET_DOMAINS) {
    const list = await this.states();
    return list
      .filter(s => s && typeof s.entity_id === "string" && domains.includes(s.entity_id.split(".")[0]))
      .map(s => ({ entity_id: s.entity_id, name: s.attributes?.friendly_name || s.entity_id, state: s.state }))
      .sort((a, b) => a.entity_id.localeCompare(b.entity_id));
  }
}
