import { test } from "node:test";
import assert from "node:assert/strict";
import { buildQuery, parseResponse, discover } from "../lib/mdns.js";
import { FifoQueue } from "../lib/queue.js";
import { delay } from "./helpers.js";

function name(n) { return Buffer.concat([...n.split(".").map(l => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])]); }
function rr(n, type, rdata) {
  const h = Buffer.alloc(10); h.writeUInt16BE(type, 0); h.writeUInt16BE(0x8001, 2); h.writeUInt32BE(120, 4); h.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([typeof n === "string" ? name(n) : n, h, rdata]);
}

test("mDNS: query shape and response parsing (PTR/SRV/A/TXT, compression)", () => {
  const q = buildQuery();
  assert.equal(q.readUInt16BE(4), 1);
  assert.ok(q.includes(Buffer.from("_wled")));
  const header = Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 3]);
  const inst = "roofline._wled._tcp.local";
  // PTR rdata uses a compression pointer to "_wled._tcp.local" at offset 12 (the first record's name)
  const ptrData = Buffer.concat([Buffer.from([8]), Buffer.from("roofline"), Buffer.from([0xc0, 12])]);
  const srv = Buffer.concat([Buffer.from([0, 0, 0, 0, 0x1f, 0x90]), name("wled-roof.local")]);
  const txt = Buffer.concat([Buffer.from([16]), Buffer.from("mac=aabbccddeeff")]);
  const pkt = Buffer.concat([header, rr("_wled._tcp.local", 12, ptrData), rr(inst, 33, srv), rr("wled-roof.local", 1, Buffer.from([192, 168, 1, 77])), rr(inst, 16, txt)]);
  const recs = parseResponse(pkt);
  assert.equal(recs.find(r => r.type === 12).data, inst);
  assert.deepEqual(recs.find(r => r.type === 33).data, { port: 8080, target: "wled-roof.local" });
  assert.equal(recs.find(r => r.type === 1).data, "192.168.1.77");
  assert.equal(recs.find(r => r.type === 16).data.mac, "aabbccddeeff");
  assert.throws(() => parseResponse(Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0xc0, 12])));
});

test("mDNS discover never throws and returns a list", async () => {
  const found = await discover({ timeoutMs: 300 });
  assert.ok(Array.isArray(found));
});

test("queue: FIFO order, one at a time, errors don't stall it", async () => {
  const q = new FifoQueue({ maxQueue: 10, waitMs: 1000 });
  const order = []; let active = 0, max = 0;
  const job = (i, fail) => q.run(async () => { active++; max = Math.max(max, active); await delay(5); order.push(i); active--; if (fail) throw new Error("x" + i); });
  const ps = [0, 1, 2, 3, 4].map(i => job(i, i === 2).catch(e => e.message));
  assert.deepEqual(await Promise.all(ps), [undefined, undefined, "x2", undefined, undefined]);
  assert.deepEqual(order, [0, 1, 2, 3, 4]);
  assert.equal(max, 1);
  // synchronous throw inside fn
  await assert.rejects(q.run(() => { throw new Error("sync"); }), /sync/);
  assert.equal(await q.run(async () => 7), 7);
});
