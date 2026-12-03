// Home Assistant REST client (long-lived access token).
// Errors are HaError with a message meant for people.

export class HaError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export const OUTLET_DOMAINS = ["switch", "light", "input_boolean"];
export const ENTITY_RE = /^(switch|light|input_boolean)\.[a-z0-9_]+$/;
// entities a device (devices.json) may drive
export const DEVICE_DOMAINS = ["light", "switch", "input_boolean", "fan"];
export const DEVICE_ENTITY_RE = /^(light|switch|input_boolean|fan)\.[a-z0-9_]+$/;
const ANY_ENTITY_RE = /^[a-z_]+\.[a-z0-9_]+$/;
const RGB_MODES = ["rgb", "rgbw", "rgbww", "hs", "xy"];

const int255 = v => Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round(v))) : null;
const num = v => typeof v === "number" && Number.isFinite(v) ? v : null;

// What a light can do, from its HA attributes (supported_color_modes,
// effect_list; the legacy supported_features bits for old integrations).
export function entitySupports(entityId, attrs = {}) {
  const domain = String(entityId).split(".")[0];
  if (domain !== "light") return { brightness: false, rgb: false, kelvin: false, effect: false };
  const modes = Array.isArray(attrs.supported_color_modes) ? attrs.supported_color_modes : null;
  const feat = Number(attrs.supported_features) || 0;
  const effects = Array.isArray(attrs.effect_list) && attrs.effect_list.length > 0;
  if (!modes) return { brightness: !!(feat & 1), rgb: !!(feat & 16), kelvin: !!(feat & 2), effect: effects };
  return {
    brightness: modes.some(m => m !== "onoff" && m !== "unknown"),
    rgb: modes.some(m => RGB_MODES.includes(m)),
    kelvin: modes.includes("color_temp"),
    effect: effects,
  };
}

// One HA state object → the `entities[]` item of a DeviceStatus.
// `st` may be null/undefined (not known, or Home Assistant unreachable).
export function entityStatus(entityId, st) {
  const a = (st && st.attributes) || {};
  const state = st ? String(st.state ?? "unknown") : "unavailable";
  const available = !!st && state !== "unavailable";
  const on = state === "on" ? true : state === "off" ? false : null;
  const supports = entitySupports(entityId, a);
  const isLight = entityId.startsWith("light.");
  let kelvin = num(a.color_temp_kelvin);
  if (kelvin === null && num(a.color_temp)) kelvin = Math.round(1e6 / a.color_temp);
  let minK = num(a.min_color_temp_kelvin), maxK = num(a.max_color_temp_kelvin);
  if (minK === null && num(a.max_mireds)) minK = Math.round(1e6 / a.max_mireds);
  if (maxK === null && num(a.min_mireds)) maxK = Math.round(1e6 / a.min_mireds);
  const rgb = Array.isArray(a.rgb_color) && a.rgb_color.length >= 3 && a.rgb_color.slice(0, 3).every(Number.isFinite) ? a.rgb_color.slice(0, 3).map(int255) : null;
  return {
    entity_id: entityId,
    name: typeof a.friendly_name === "string" && a.friendly_name ? a.friendly_name : entityId,
    state, available, on: available ? on : null,
    brightness: isLight && on ? int255(a.brightness) : null,
    rgb: isLight && on ? rgb : null,
    kelvin: isLight && on && kelvin !== null ? Math.round(kelvin) : null,
    effect: isLight && on && typeof a.effect === "string" ? a.effect : null,
    color_mode: isLight && on && typeof a.color_mode === "string" ? a.color_mode : null,
    supports,
    effect_list: Array.isArray(a.effect_list) ? a.effect_list.filter(x => typeof x === "string").slice(0, 500) : [],
    min_kelvin: supports.kelvin ? minK ?? 2000 : null,
    max_kelvin: supports.kelvin ? maxK ?? 6500 : null,
  };
}

// HA state object → an item of GET /api/ha/entities.
export function entityListItem(st, reg) {
  const id = st.entity_id, a = st.attributes || {};
  const out = { entity_id: id, name: a.friendly_name || id, state: st.state, domain: id.split(".")[0], supports: entitySupports(id, a),
    effect_list: Array.isArray(a.effect_list) ? a.effect_list.filter(x => typeof x === "string").slice(0, 500) : [] };
  if (typeof a.device_class === "string") out.device_class = a.device_class;
  const r = reg?.entities?.get(id);
  if (r?.device_id) {
    out.group = r.device_id;
    const d = reg.devices?.get(r.device_id);
    if (d) out.group_name = d.name_by_user || d.name || null;
  }
  if (r?.platform) out.platform = r.platform;
  return out;
}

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

  // POST /api/services/<domain>/<service> → whatever HA answers (changed states)
  async callService(domain, service, data) {
    if (!/^[a-z_]+$/.test(domain) || !/^[a-z_]+$/.test(service)) throw new HaError(`invalid service ${domain}.${service}`);
    return this.#call("POST", `/api/services/${domain}/${service}`, data);
  }

  async setPower(entityId, on) {
    if (!ENTITY_RE.test(entityId)) throw new HaError("invalid entity id: " + entityId);
    const domain = entityId.split(".")[0];
    await this.#call("POST", `/api/services/${domain}/${on ? "turn_on" : "turn_off"}`, { entity_id: entityId });
  }

  async entities(domains = OUTLET_DOMAINS, { states, registry } = {}) {
    const list = states || await this.states();
    return entityList(list, domains, registry);
  }
}

export function entityList(states, domains, registry) {
  return states
    .filter(s => s && typeof s.entity_id === "string" && ANY_ENTITY_RE.test(s.entity_id) && domains.includes(s.entity_id.split(".")[0]))
    .map(s => entityListItem(s, registry))
    .sort((a, b) => a.entity_id.localeCompare(b.entity_id));
}
