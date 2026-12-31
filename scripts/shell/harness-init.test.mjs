// The shell's own page scripts that live in Go strings (internal/app):
// laneJS (lane.go) and cloudGateJS (cloudgate.go).
// Run: node --test scripts/shell/harness-init.test.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const APP = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app");

/** The Go raw string `var <name> = \`…\`` (with `+ strconv.Itoa(x) +` pieces filled from consts). */
function goScript(file, name) {
  const src = readFileSync(join(APP, file), "utf8");
  const start = src.indexOf(`var ${name} = \``);
  assert.ok(start >= 0, `${name} in ${file}`);
  let body = src.slice(start + `var ${name} = \``.length);
  body = body.slice(0, body.indexOf("`\n"));
  return body.replace(/` \+ strconv\.Itoa\((\w+)\) \+ `/g, (_, c) => {
    const m = src.match(new RegExp(`\\b${c}\\s+= (\\d+)`));
    assert.ok(m, c);
    return m[1];
  });
}

const laneJS = goScript("lane.go", "laneJS");
const gateJS = goScript("cloudgate.go", "cloudGateJS");

function laneWindow(windows) {
  const posts = [];
  const post = (m) => posts.push(m);
  const window = windows ? { chrome: { webview: { postMessage: post } } } : { webkit: { messageHandlers: { external: { postMessage: post } } } };
  new Function("window", laneJS)(window);
  const lastRequest = () => JSON.parse(posts.filter((m) => m.startsWith("qiao:lane:")).at(-1).slice("qiao:lane:".length));
  return { window, posts, lastRequest };
}

for (const windows of [false, true]) {
  test(`lane (${windows ? "WebView2" : "WebKit"}): request, answer, refusal, abort`, async () => {
    const { window, posts, lastRequest } = laneWindow(windows);
    const first = window.__qiaoLane.request("api/bot", '{"endpoint":"chat"}');
    const req = lastRequest();
    assert.equal(req.path, "api/bot");
    assert.equal(req.body, '{"endpoint":"chat"}');
    assert.match(req.id, /^[a-z0-9]+-1$/);
    // A late answer for another page's call settles nothing here.
    window.__qiaoLaneReply("other-1", 200, "stale", "");
    window.__qiaoLaneReply(req.id, 200, "ok", "");
    assert.deepEqual(await first, { status: 200, text: "ok" });

    const refused = window.__qiaoLane.request("api/bot", "{}");
    window.__qiaoLaneReply(lastRequest().id, 0, "dsh is not running", "unavailable");
    await assert.rejects(refused, (error) => error.code === "unavailable");

    const controller = new AbortController();
    const aborted = window.__qiaoLane.request("api/bot", "{}", controller.signal);
    const id = lastRequest().id;
    controller.abort();
    await assert.rejects(aborted, (error) => error.name === "AbortError");
    assert.equal(posts.at(-1), `qiao:lane-cancel:${id}`);
    // WebView2 runs the shell's answers only after this (Wails' ExecJS); WebKit needs nothing.
    assert.equal(posts.filter((m) => m === "wails:runtime:ready").length, windows ? 1 : 0);
  });
}

test("lane stream: head opens it, chunks arrive as bytes, end closes it; a stale id is cancelled; abort cancels (2026-12-07)", async () => {
  const { window, posts } = laneWindow(false);
  const lastStream = () => JSON.parse(posts.filter((m) => m.startsWith("qiao:lane-stream:")).at(-1).slice("qiao:lane-stream:".length));
  const opening = window.__qiaoLane.stream("api/remote/feed?device=d1");
  const req = lastStream();
  assert.equal(req.path, "api/remote/feed?device=d1");
  assert.match(req.id, /^[a-z0-9]+-s1$/);
  window.__qiaoLaneHead(req.id, 200);
  const { status, body } = await opening;
  assert.equal(status, 200);
  window.__qiaoLaneChunk(req.id, "event: hello\ndata: {}\n\n");
  window.__qiaoLaneChunk(req.id, "data: \"中文\"\n\n");
  window.__qiaoLaneEnd(req.id, "", "");
  assert.equal(await new Response(body).text(), "event: hello\ndata: {}\n\ndata: \"中文\"\n\n");

  // A chunk for an id this page never opened (left from before a reload): cancelled.
  window.__qiaoLaneChunk("old-s9", "data: x\n\n");
  assert.equal(posts.at(-1), "qiao:lane-cancel:old-s9");

  // The shell could not open it: unavailable, so the page goes over HTTP.
  const refused = window.__qiaoLane.stream("api/bot/feed");
  window.__qiaoLaneEnd(lastStream().id, "unavailable", "lane busy");
  await assert.rejects(refused, (error) => error.code === "unavailable");

  // Broken after it opened: the body errors (the feed reconnects).
  const broken = window.__qiaoLane.stream("api/bot/feed");
  const brokenId = lastStream().id;
  window.__qiaoLaneHead(brokenId, 200);
  const reader = (await broken).body.getReader();
  window.__qiaoLaneEnd(brokenId, "failed", "reset");
  await assert.rejects(reader.read(), (error) => error.code === "failed");

  // Abort: cancel posted, the open body errors with AbortError.
  const controller = new AbortController();
  const aborted = window.__qiaoLane.stream("api/bot/feed", controller.signal);
  const abortedId = lastStream().id;
  window.__qiaoLaneHead(abortedId, 200);
  const abortedReader = (await aborted).body.getReader();
  controller.abort();
  assert.equal(posts.at(-1), `qiao:lane-cancel:${abortedId}`);
  await assert.rejects(abortedReader.read(), (error) => error.name === "AbortError");
});

test("lane: no shell, no lane", () => {
  const window = {};
  new Function("window", laneJS)(window);
  assert.equal(window.__qiaoLane, undefined);
});

/** A page with the gate over a fetch whose calls the test settles by hand. */
function gatedPage() {
  const calls = [];
  const fetch = (input, init) => new Promise((resolve, reject) => calls.push({ url: String(input), init, resolve, reject }));
  const window = { fetch };
  const location = { href: "http://127.0.0.1:4000/", origin: "http://127.0.0.1:4000" };
  new Function("window", "location", gateJS)(window, location);
  return { window, calls };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("cloud gate: at most two cloud calls of a kind at once, the rest wait in the page", async () => {
  const { window, calls } = gatedPage();
  const answers = [1, 2, 3, 4].map(() => window.fetch("api/remote", { method: "POST" }));
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(window.__qiaoCloudGate.waiting(), 2);
  // Local calls and the events stream are not held.
  window.fetch("api/bot", { method: "POST" });
  window.fetch("api/remote/events");
  window.fetch("/api/session.export");
  await tick();
  assert.deepEqual(calls.slice(2).map((c) => c.url), ["api/bot", "api/remote/events", "/api/session.export"]);
  // Headers in (or a failure): the slot goes to the next one in line.
  calls[0].resolve({ ok: true });
  calls[1].reject(new TypeError("Failed to fetch"));
  assert.deepEqual(await answers[0], { ok: true });
  await assert.rejects(answers[1], TypeError);
  await tick();
  assert.equal(window.__qiaoCloudGate.inFlight(), 2);
  assert.deepEqual(calls.slice(5).map((c) => c.url), ["api/remote", "api/remote"]);
});

test("cloud gate: relay calls filling their slots do not hold up the account (2026-12-07)", async () => {
  const { window, calls } = gatedPage();
  for (let i = 0; i < 6; i++) window.fetch("api/remote", { method: "POST" });
  window.fetch("/qiao-kb/v1/account");
  window.fetch("/qiao-kb/v1/workspace");
  window.fetch("/qiao-kb/v1/models");
  await tick();
  assert.deepEqual(calls.map((c) => c.url), ["api/remote", "api/remote", "/qiao-kb/v1/account", "/qiao-kb/v1/workspace"]);
  assert.equal(window.__qiaoCloudGate.waiting(), 5);
  // A knowledge-base slot freeing goes to the next knowledge-base call, not a relay one.
  calls[2].resolve({ ok: true });
  await tick();
  assert.equal(calls.at(-1).url, "/qiao-kb/v1/models");
});

test("cloud gate: a call aborted while waiting leaves the line and never starts", async () => {
  const { window, calls } = gatedPage();
  window.fetch("/qiao-kb/v1/models");
  window.fetch("/qiao-kb/v1/models");
  const controller = new AbortController();
  const waiting = window.fetch("/qiao-kb/v1/account", { signal: controller.signal });
  const after = window.fetch("/qiao-kb/v1/feedback");
  controller.abort();
  await assert.rejects(waiting, (error) => error.name === "AbortError");
  assert.equal(window.__qiaoCloudGate.waiting(), 1);
  calls[0].resolve({ ok: true });
  await tick();
  assert.deepEqual(calls.map((c) => c.url), ["/qiao-kb/v1/models", "/qiao-kb/v1/models", "/qiao-kb/v1/feedback"]);
  calls[2].resolve({ ok: true });
  assert.deepEqual(await after, { ok: true });
});

test("cloud gate: other origins pass through", async () => {
  const { window, calls } = gatedPage();
  for (let i = 0; i < 4; i++) window.fetch("https://example.com/api/remote");
  await tick();
  assert.equal(calls.length, 4);
});

test("cloud gate: a call that hangs gives its slot up after the hold limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const fetch = (input) => new Promise((resolve) => calls.push({ url: String(input), resolve }));
  const window = { fetch };
  const location = { href: "http://127.0.0.1:4000/", origin: "http://127.0.0.1:4000" };
  new Function("window", "location", "setTimeout", "clearTimeout", gateJS)(window, location, setTimeout, clearTimeout);
  const hold = Number(readFileSync(join(APP, "cloudgate.go"), "utf8").match(/cloudGateHoldMs = (\d+)/)[1]);
  window.fetch("api/remote");
  window.fetch("api/remote");
  window.fetch("api/remote");
  assert.equal(calls.length, 2);
  t.mock.timers.tick(hold - 1);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  assert.equal(calls.length, 3);
  // The hung ones answering later does not free slots twice.
  calls[0].resolve({ ok: true });
  calls[1].resolve({ ok: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(window.__qiaoCloudGate.inFlight(), 1);
});
