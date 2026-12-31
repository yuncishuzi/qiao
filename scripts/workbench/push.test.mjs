// 工作台的推送（lib/push.js、GET events、pageHub.watch）：页面不再每 1.5 / 2 秒问 ui-orphans、changes（用户 12-15）。
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { createPush } from "../../internal/app/plugins/dsh-qiao-workbench/lib/push.js";
import { createPageHub } from "../../internal/app/plugins/dsh-qiao-workbench/lib/pagetools.js";
import { createRoutes, PREFIX } from "../../internal/app/plugins/dsh-qiao-workbench/lib/routes.js";

function fakeTimers() {
  let now = 0;
  const list = [];
  const add = (fn, ms, every) => {
    const t = { fn, at: now + ms, every };
    list.push(t);
    return t;
  };
  const remove = (t) => {
    const i = list.indexOf(t);
    if (i !== -1) list.splice(i, 1);
  };
  return {
    setTimeout: (fn, ms) => add(fn, ms, 0),
    clearTimeout: remove,
    setInterval: (fn, ms) => add(fn, ms, ms),
    clearInterval: remove,
    get count() {
      return list.length;
    },
    tick(ms) {
      now += ms;
      for (const t of list.filter((t) => t.at <= now)) {
        if (t.every > 0) t.at += t.every;
        else remove(t);
        t.fn();
      }
    },
  };
}

function fakeStream() {
  const req = new EventEmitter();
  const res = new EventEmitter();
  Object.assign(res, {
    status: 0,
    headers: null,
    text: "",
    ended: false,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    write(chunk) {
      if (this.ended) throw new Error("ended");
      this.text += chunk;
    },
    end() {
      this.ended = true;
    },
  });
  return { req, res };
}

const events = (text) =>
  text
    .split("\n\n")
    .filter((block) => block.startsWith("event:"))
    .map((block) => {
      const [head, data] = block.split("\n");
      return [head.slice(7), JSON.parse(data.slice(6))];
    });

test("推送：连上先发 hello；publish 发给所有开着的页面；页面走了就不再写；keepalive；close 全关", () => {
  const timers = fakeTimers();
  let version = 3;
  const push = createPush({ hello: () => ({ version }), keepaliveMs: 1000, timers });
  const a = fakeStream();
  const b = fakeStream();
  push.open(a.req, a.res);
  version = 4;
  push.open(b.req, b.res);
  assert.equal(a.res.status, 200);
  assert.match(a.res.headers["content-type"], /^text\/event-stream/);
  assert.deepEqual(events(a.res.text), [["hello", { version: 3 }]]);
  assert.deepEqual(events(b.res.text), [["hello", { version: 4 }]]);
  push.publish("orphans", {});
  push.publish("changes", { version: 5 });
  assert.deepEqual(events(a.res.text).slice(1), [["orphans", {}], ["changes", { version: 5 }]]);
  assert.equal(push.size, 2);
  timers.tick(1000);
  assert.ok(a.res.text.endsWith(": keepalive\n\n"));
  a.req.emit("close");
  assert.equal(push.size, 1, "页面走了：放掉");
  const before = a.res.text;
  push.publish("orphans", {});
  assert.equal(a.res.text, before);
  push.close();
  assert.equal(push.size, 0);
  assert.ok(b.res.ended);
  assert.equal(timers.count, 0, "keepalive 都停了");
});

test("推送：写失败（连接断了）的页面放掉，不影响别的", () => {
  const push = createPush({ timers: fakeTimers() });
  const a = fakeStream();
  const b = fakeStream();
  push.open(a.req, a.res);
  push.open(b.req, b.res);
  a.res.ended = true;
  push.publish("orphans", {});
  assert.equal(push.size, 1);
  assert.deepEqual(events(b.res.text).at(-1), ["orphans", {}]);
});

test("pageHub.watch：调用排满 1 秒还没人领才叫，没领走每秒再叫；领走、1 秒内被领走的不叫；取消登记后不叫", () => {
  let now = 0;
  const timers = fakeTimers();
  const tick = (ms) => {
    now += ms;
    timers.tick(ms);
  };
  const hub = createPageHub({ now: () => now, timers, claimMs: 15000, resultMs: 60000 });
  let calls = 0;
  const off = hub.watch(() => (calls += 1));
  void hub.call({ packId: "ledger", label: "记账", sessionId: "s1", name: "add", args: {} }).catch(() => {});
  tick(999);
  assert.equal(calls, 0);
  tick(1);
  assert.equal(calls, 1);
  tick(1000);
  assert.equal(calls, 2, "还没人领：每秒再叫（那次没问成、当时找不到项目的补上）");
  hub.rememberProject("s1", "ledger", "/w/记账/a");
  assert.deepEqual(hub.orphans(), [{ packId: "ledger", sessionId: "s1", folder: "/w/记账/a" }], "叫的时候 orphans 拿得到");
  // 开着的页面马上领走：不叫
  hub.take("ledger", { session: "s1" });
  tick(1000);
  assert.equal(calls, 2, "领走了：不再叫");
  void hub.call({ packId: "ledger", label: "记账", sessionId: "s1", name: "add", args: {} }).catch(() => {});
  hub.take("ledger", { session: "s1" });
  tick(1000);
  assert.equal(calls, 2, "1 秒内被领走的不叫");
  off();
  void hub.call({ packId: "ledger", label: "记账", sessionId: "s2", name: "add", args: {} }).catch(() => {});
  tick(1000);
  assert.equal(calls, 2);
  tick(120000);
});

test("接口：GET events 接到推送上；没有推送 501", async () => {
  const registry = { packs: new Map(), kinds: new Map(), broken: [] };
  const push = createPush({ hello: () => ({ version: 7 }), timers: fakeTimers() });
  const handler = createRoutes({ reject: () => undefined, registry, cwdOf: async () => null, push });
  const s = fakeStream();
  s.req.method = "GET";
  s.req.url = `${PREFIX}/events`;
  s.req.headers = {};
  await handler(s.req, s.res);
  assert.equal(s.res.status, 200);
  assert.deepEqual(events(s.res.text), [["hello", { version: 7 }]]);
  assert.equal(s.res.ended, false, "一直开着");
  push.publish("orphans", {});
  assert.deepEqual(events(s.res.text).at(-1), ["orphans", {}]);
  push.close();

  const none = createRoutes({ reject: () => undefined, registry, cwdOf: async () => null });
  const t = fakeStream();
  t.req.method = "GET";
  t.req.url = `${PREFIX}/events`;
  t.req.headers = {};
  await none(t.req, t.res);
  assert.equal(t.res.status, 501);
});
