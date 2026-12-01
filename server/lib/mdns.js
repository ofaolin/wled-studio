// Minimal mDNS browser for _wled._tcp (best effort, never throws).
// Sends a one-shot query from an ephemeral port: responders answer it with
// unicast ("legacy unicast", RFC 6762 §6.7), so no multicast membership or
// port 5353 is needed.
import dgram from "node:dgram";

const SERVICE = "_wled._tcp.local";
const T = { A: 1, PTR: 12, TXT: 16, AAAA: 28, SRV: 33 };

export function buildQuery(name = SERVICE, type = T.PTR) {
  const labels = name.split(".").filter(Boolean);
  const parts = [Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0])];
  for (const l of labels) { const b = Buffer.from(l); parts.push(Buffer.from([b.length]), b); }
  parts.push(Buffer.from([0, 0, type, 0x80, 0x01]));   // type, class IN + unicast-response bit
  return Buffer.concat(parts);
}

function readName(buf, off) {
  const labels = [];
  let jumped = false, end = off, guard = 0;
  for (;;) {
    if (off >= buf.length || ++guard > 128) throw new Error("bad name");
    const len = buf[off];
    if (len === 0) { if (!jumped) end = off + 1; break; }
    if ((len & 0xc0) === 0xc0) {
      if (!jumped) end = off + 2;
      off = ((len & 0x3f) << 8) | buf[off + 1];
      jumped = true;
      continue;
    }
    labels.push(buf.toString("utf8", off + 1, off + 1 + len));
    off += 1 + len;
  }
  return { name: labels.join("."), end };
}

export function parseResponse(buf) {
  const qd = buf.readUInt16BE(4), an = buf.readUInt16BE(6), ns = buf.readUInt16BE(8), ar = buf.readUInt16BE(10);
  let off = 12;
  for (let i = 0; i < qd; i++) off = readName(buf, off).end + 4;
  const records = [];
  for (let i = 0; i < an + ns + ar; i++) {
    const n = readName(buf, off); off = n.end;
    const type = buf.readUInt16BE(off), rdlen = buf.readUInt16BE(off + 8);
    const rd = off + 10; off = rd + rdlen;
    if (off > buf.length) break;
    const rec = { name: n.name.toLowerCase(), rawName: n.name, type };
    if (type === T.PTR) rec.data = readName(buf, rd).name;
    else if (type === T.SRV) rec.data = { port: buf.readUInt16BE(rd + 4), target: readName(buf, rd + 6).name.toLowerCase() };
    else if (type === T.A) rec.data = [...buf.subarray(rd, rd + 4)].join(".");
    else if (type === T.TXT) {
      const txt = {}; let p = rd;
      while (p < rd + rdlen) { const l = buf[p]; const s = buf.toString("utf8", p + 1, p + 1 + l); p += 1 + l; const i = s.indexOf("="); if (i > 0) txt[s.slice(0, i).toLowerCase()] = s.slice(i + 1); }
      rec.data = txt;
    } else continue;
    records.push(rec);
  }
  return records;
}

export function discover({ timeoutMs = 3000, log } = {}) {
  return new Promise(resolve => {
    const found = new Map();
    let sock;
    const finish = () => { try { sock?.close(); } catch {} resolve([...found.values()]); };
    try {
      sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    } catch (e) { log?.debug("mdns: " + e.message); return resolve([]); }
    sock.on("error", e => { log?.debug("mdns: " + e.message); });
    sock.on("message", (msg, rinfo) => {
      let recs;
      try { recs = parseResponse(msg); } catch { return; }
      for (const ptr of recs.filter(r => r.type === T.PTR && r.name === SERVICE)) {
        const inst = ptr.data.toLowerCase();
        const srv = recs.find(r => r.type === T.SRV && r.name === inst);
        const a = srv && recs.find(r => r.type === T.A && r.name === srv.data.target);
        const txt = recs.find(r => r.type === T.TXT && r.name === inst)?.data || {};
        const ip = a?.data || rinfo.address;
        const port = srv?.data.port || 80;
        const host = port === 80 ? ip : `${ip}:${port}`;
        found.set(host, { host, name: ptr.data.split("._wled")[0], mac: txt.mac || null });
      }
    });
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    try {
      sock.bind(0, () => {
        try { sock.setMulticastTTL(255); } catch {}
        const q = buildQuery();
        sock.send(q, 5353, "224.0.0.251", err => { if (err) log?.debug("mdns send: " + err.message); });
        // ask again shortly after, in case the first packet got lost
        setTimeout(() => { try { sock.send(q, 5353, "224.0.0.251", () => {}); } catch {} }, 800).unref?.();
      });
    } catch (e) { clearTimeout(timer); log?.debug("mdns: " + e.message); finish(); }
  });
}
