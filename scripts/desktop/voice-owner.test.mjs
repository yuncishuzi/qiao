// dsh-qiao-desktop: 只听录过声音的人（lib/voice-owner.js；用户 12-23：旁边的人说话不能操控快捷输入）。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/voice-owner.test.mjs
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
const LIB = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop/lib");
const { MODEL, RECENT_MS, createVoiceOwner, together, verdictOf } = await import(join(LIB, "voice-owner.js"));
const { voiced } = await import(join(LIB, "voice-owner-core.mjs"));

test("谁说的：两条线、长句前后不像、短的一声看刚才听到过本人没有、外放时更严", () => {
  const v = (score, secs = 2, low = null, o) => verdictOf({ score, secs, low }, o);
  assert.equal(v(0.62), "me");
  assert.equal(v(0.21), "other");
  assert.equal(v(0.42), "unsure");
  assert.equal(v(0.7, 5, 0.1), "unsure", "后半句是别人");
  assert.equal(v(0.7, 0.4), "me");
  assert.equal(v(0.3, 0.4), "other");
  assert.equal(v(0.3, 0.4, null, { recent: true }), "unsure");
  assert.equal(v(null, 0), "other");
  assert.equal(v(0.52, 2, null, { playing: true }), "unsure");
  assert.equal(together(["me", null, "me"]), "me");
  assert.equal(together(["me", "other"]), "unsure");
  assert.equal(together([null]), null);
});

test("只留有声音的部分", () => {
  const a = new Float32Array(16000 * 3);
  for (let i = 16000; i < 32000; i += 1) a[i] = 0.3 * Math.sin(i / 5);
  const { samples, secs } = voiced(a);
  assert.ok(Math.abs(secs - 1) < 0.05, `${secs}`);
  assert.ok(samples.length < 16000 * 1.3);
  assert.equal(voiced(new Float32Array(16000)).samples.length, 0);
});

function setup({ on = true, answer = { secs: 2, score: 0.8, low: null }, silent = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "voice-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "profile.json"), JSON.stringify({ version: 1, model: MODEL.id, on, people: [{ id: 1, vectors: [[1, 0], [0, 1]] }] }));
  writeFileSync(join(dir, MODEL.file), "");
  truncateSync(join(dir, MODEL.file), MODEL.size);
  const forks = [];
  const logs = [];
  const forkImpl = () => {
    const c = new EventEmitter();
    c.send = (m) => setImmediate(() => {
      if (m.type === "init") c.emit("message", { type: "ready" });
      else if (!silent) c.emit("message", { type: "checked", id: m.id, ...answer });
    });
    c.kill = () => {};
    forks.push(c);
    return c;
  };
  const make = (o = {}) => createVoiceOwner({ env: {}, dir, forkImpl, locate: () => ({ ok: true, sherpaEntry: "x" }), checkMs: 40, log: (m) => logs.push(m), ...o });
  return { dir, forks, logs, make, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("录过：开始听就拉起来，认得出；没录过、关了、开关关了：不认，也不起子进程", async () => {
  const s = setup();
  const v = s.make();
  assert.equal(await v.check(Buffer.alloc(3200)), null, "还没开始听");
  v.begin();
  assert.equal(v.on(), true);
  assert.equal(await v.check(Buffer.alloc(3200), { final: true }), "me");
  assert.match(s.logs.join("\n"), /voice: me 0\.80, 2\.0 s/);
  v.dispose();
  for (const [t, o] of [[setup({ on: false }), {}], [s, { dir: "/nowhere" }], [s, { env: { QIAO_VOICE_OWNER: "0" } }]]) {
    const n = t.forks.length;
    const off = t.make(o);
    off.begin();
    assert.equal(off.on(), false);
    assert.equal(await off.check(Buffer.alloc(3200)), null);
    assert.equal(t.forks.length, n);
    if (t !== s) t.done();
  }
  s.done();
});

test("子进程不回、没了：回 null，不挡话；没了以后下一句再拉起来", async () => {
  const s = setup({ silent: true });
  const v = s.make();
  v.begin();
  assert.equal(await v.check(Buffer.alloc(3200), { final: true }), null);
  const p = v.check(Buffer.alloc(3200));
  await new Promise((r) => setTimeout(r, 5));
  s.forks[0].emit("exit", 1);
  assert.equal(await p, null);
  await v.check(Buffer.alloc(3200));
  assert.equal(s.forks.length, 2);
  v.dispose();
  s.done();
});

test("短的一声：刚听到过本人（整句）才算认不准，隔久了当不是", async () => {
  let t = 0;
  const s = setup({ answer: { secs: 0.4, score: 0.2, low: null } });
  const v = s.make({ now: () => t });
  v.begin();
  assert.equal(await v.check(Buffer.alloc(3200), { final: true }), "unsure");
  t += RECENT_MS + 1;
  assert.equal(await v.check(Buffer.alloc(3200), { final: true }), "other");
  assert.equal(await v.check(Buffer.alloc(3200)), "unsure", "半句还太短，不算别人");
  v.dispose();
  s.done();
});
