// 「手机」工作台：Manina 的找法和服务、连接几步、多部手机、归属和接管、面板接口、点按前询问（假的 Manina 服务）。
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
// Manina 的数据形状照 v0.2.10 源码（packages/contracts/src/things.ts IPhoneStatus、api.ts Screen / MacState）。
// 跑：node --test workbenches/phone/test/*.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { binaryIn, locateManina, ManinaServer, modelName, phoneReady, phoneSteps, receiverOf } from "../manina.js";
import { jpegSize, labelAt, piecesText, tapRisk, toScreen, viewSize } from "../gate.js";
import { create, nextName, stateOf } from "../kind.js";

const tmp = mkdtempSync(join(tmpdir(), "qwb-phone-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const dir = (name = "d") => {
  const d = join(tmp, `${name}-${++n}`);
  mkdirSync(d, { recursive: true });
  return d;
};
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), arrayBuffer: async () => Buffer.from(JSON.stringify(body)) });

const iphone = (over = {}) => ({ name: "main", receiver: "Manina", bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, pointerSeen: true, model: "iPhone15,2", phoneIp: "192.168.31.176", pairingSeconds: 0, ...over });

/** 一张假的 JPEG：只有 SOI + SOF0（宽高）。 */
function fakeJpeg(width, height) {
  return Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
}

/** 假的 Manina 服务：几部手机、记下每个动作。 */
function fakeManina(phones) {
  const config = dir("manina");
  writeFileSync(join(config, "server.json"), JSON.stringify({ port: 4999, token: "tok", pid: 1 }));
  writeFileSync(join(config, "iphone.json"), "{}");
  const calls = [];
  const acts = [];
  const state = { phones };
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname;
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push(`${init.method ?? "GET"} ${path}${u.search}`);
    if (path === "/health") return json(200, { version: "0.2.10" });
    if (path === "/iphones") return json(200, { phones: state.phones });
    if (path === "/devices") return json(200, { devices: state.phones.map((s) => ({ id: `iphone:${s.name}`, platform: "iphone", iphone: s })), mac: { app: "manina", bluetoothName: "nobu的Mac Mini" } });
    if (path === "/iphone/pair") {
      const name = body.phone.slice("iphone:".length);
      if (!state.phones.some((s) => s.name === name)) state.phones.push(iphone({ name, receiver: `Manina ${name}`, paired: false, keyboard: false, mirroring: false, pointerSeen: false, pairingSeconds: 180, phoneIp: null, model: "" }));
      return json(200, state.phones.find((s) => s.name === name));
    }
    if (path === "/iphone/forget") {
      state.phones = state.phones.filter((s) => `iphone:${s.name}` !== body.phone);
      return json(200, {});
    }
    if (path === "/mac/settings") return json(200, { ok: true });
    if (path === "/iphone/screen") return { ok: true, status: 200, arrayBuffer: async () => fakeJpeg(1179, 2556) };
    if (path === "/phones/screen") {
      const phone = u.searchParams.get("phone");
      return json(200, { phone, name: phone, width: 720, height: 1560, picture: Buffer.from("jpeg").toString("base64"), text: [
        { text: "发送", x: 600, y: 1500, left: 560, top: 1480, right: 640, bottom: 1520 },
        { text: "通用", x: 100, y: 300, left: 60, top: 280, right: 140, bottom: 320 },
        { text: "立即支付", x: 360, y: 1400, left: 280, top: 1380, right: 440, bottom: 1420 },
      ] });
    }
    if (path === "/phones/act") {
      acts.push(body);
      return json(200, { ok: true });
    }
    return json(404, { error: `no ${path}` });
  };
  return { config, calls, acts, state, fetchImpl };
}

/** 一个 kind（宿主接口齐全），两个「会话」：Bot 小满和一个 Agent 会话。 */
function harness({ phones = [iphone()], policy = "on-request", outcome = "allowed-once", images = true, now, placeOf } = {}) {
  const m = fakeManina(phones);
  const asked = [];
  const host = {
    approval: () => ({ effectivePolicy: () => policy, request: async (req) => (asked.push(req.displayReason.zh), outcome) }),
    attachments: () => ({ saveImage: async ({ data, mediaType }) => ({ attachmentId: "att", mediaType, bytes: data.length, width: 720, height: 1560 }) }),
    llm: () => ({ resolveModelInfo: async () => ({ inputModalities: images ? ["text", "image"] : ["text"] }), imageRequestTarget: () => ({ width: 360, height: 780 }) }),
    ownerOf: (id) => (id.startsWith("bot") ? "bot:b1" : `session:${id}`),
    placeOf: placeOf ?? ((id) => (id.startsWith("bot") ? "小满 的私聊" : "另一个对话")),
  };
  const kind = create({ home: dir("home"), env: { MANINA_CONFIG_DIR: m.config }, host, platform: "darwin", homeDir: dir("homedir"), fetchImpl: m.fetchImpl, pollMs: 10_000, actDelayMs: 0, takeoverWaitMs: 300, ...(now ? { now } : {}) });
  const tools = Object.fromEntries(kind.tools.map((t) => [t.name, t]));
  const exec = (session) => ({ agent: { session: { id: session, requestHeader: () => ({ config: { provider: "p", model: "m" } }) }, options: {} }, callId: "c" });
  after(() => kind.dispose());
  return { m, kind, tools, exec, asked };
}

// ── Manina ───────────────────────────────────────────────────────────────

test("找 Manina：依赖装好的、QIAO_MANINA_PATH、连接器装过的", () => {
  const dep = dir("dep");
  mkdirSync(join(dep, "manina-darwin-arm64"));
  writeFileSync(join(dep, "manina-darwin-arm64", "manina"), "");
  assert.equal(binaryIn(dep, "arm64"), join(dep, "manina-darwin-arm64", "manina"));
  const deps = { has: () => true, installed: () => true, path: () => dep };
  assert.equal(locateManina({ deps, env: {}, home: dir("h") }), binaryIn(dep));
  const given = join(dir("g"), "manina");
  writeFileSync(given, "");
  assert.equal(locateManina({ env: { QIAO_MANINA_PATH: given }, home: dir("h") }), given);
  const home = dir("h");
  const oa = join(home, "Library", "Application Support", "Qiao", "oa-cli", "manina", "0.2.10");
  mkdirSync(oa, { recursive: true });
  writeFileSync(join(oa, "manina"), "");
  assert.equal(locateManina({ env: {}, home }), join(oa, "manina"));
  assert.equal(locateManina({ env: {}, home: dir("empty") }), null);
});

test("服务：在跑的直接用，不起新的", async () => {
  const m = fakeManina([iphone()]);
  const server = new ManinaServer({ binary: async () => "/nope", configDir: m.config, logPath: join(dir("l"), "log"), fetchImpl: m.fetchImpl, spawnImpl: () => assert.fail("spawned") });
  assert.deepEqual(await server.ensure(), { url: "http://127.0.0.1:4999", token: "tok" });
  assert.equal((await server.request("GET", "/iphones")).phones.length, 1);
});

test("几步：第二部手机的名字是「Manina phone2」，权限写 Qiao", () => {
  const mac = { app: "manina", bluetoothName: "nobu的Mac Mini", accessibility: false };
  const fresh = iphone({ name: "phone2", receiver: "Manina phone2", paired: false, keyboard: false, mirroring: false, pointerSeen: false, pairingSeconds: 120, phoneIp: null });
  const steps = phoneSteps(fresh, mac);
  assert.match(steps.find((s) => s.key === "pair").text, /「Manina phone2」/);
  assert.match(steps.find((s) => s.key === "mirroring").text, /「Manina phone2」/);
  assert.match(steps.find((s) => s.key === "accessibility").text, /「Qiao」/);
  assert.equal(steps.find((s) => s.key === "pair").mark, "now");
  assert.equal(receiverOf({ name: "phone3" }), "Manina phone3");
  assert.equal(receiverOf({ name: "main" }), "Manina");
  // 窗口过了、还没投过屏：提示重新连接。
  assert.match(phoneSteps(iphone({ mirroring: false, phoneIp: null, pairingSeconds: 0 }), mac).find((s) => s.key === "mirroring").aside, /重新连接/);
  assert.equal(phoneReady(iphone()), true);
  assert.equal(modelName("iPhone15,2"), "iPhone 14 Pro");
  assert.equal(modelName("iPhone99,9"), "iPhone99,9");
});

test("Manina 名字和状态", () => {
  assert.equal(nextName([]), "main");
  assert.equal(nextName(["main"]), "phone2");
  assert.equal(nextName(["main", "phone2", "phone4"]), "phone3");
  assert.equal(stateOf(iphone()), "ready");
  assert.equal(stateOf(iphone({ mirroring: false })), "not_mirroring");
  assert.equal(stateOf(iphone({ keyboard: false })), "bluetooth");
  assert.equal(stateOf(undefined), "not_found");
});

// ── 点按前询问、坐标 ─────────────────────────────────────────────────────

test("tapRisk、labelAt、坐标换算、JPEG 大小", () => {
  assert.equal(tapRisk("发送"), "outward");
  assert.equal(tapRisk("立即支付"), "pay");
  assert.equal(tapRisk("Recall"), null);
  assert.equal(tapRisk("我明天发送给你那份文件，记得查收一下谢谢"), null);
  assert.equal(labelAt([{ text: "设置", left: 80, top: 190, right: 120, bottom: 210 }], 100, 200), "设置");
  const view = { width: 720, height: 1560, shownWidth: 360, shownHeight: 780, text: [{ text: "通用", x: 100, y: 300 }] };
  assert.deepEqual(toScreen(view, 50, 150), [100, 300]);
  assert.match(piecesText(view), /"通用" @ 50,150/);
  assert.deepEqual(viewSize(1179, 2556), [720, 1560]);
  assert.deepEqual(viewSize(480, 1040), [480, 1040]);
  assert.deepEqual(jpegSize(fakeJpeg(1179, 2556)), { width: 1179, height: 2556 });
  assert.equal(jpegSize(Buffer.from("nope")), null);
});

// ── 工具 ─────────────────────────────────────────────────────────────────

test("phone_list 和只连一部时不用说是哪部；截图按模型真正看到的大小换算", async () => {
  const { tools, exec, m } = harness();
  assert.match((await tools.phone_list.execute({}, exec("botA"))).text, /iPhone 14 Pro.*可以用/);
  const value = await tools.phone_screen.execute({}, exec("botA"));
  assert.match(value.text, /360×780/);
  assert.match(value.text, /"通用" @ 50,150/);
  assert.deepEqual(tools.phone_screen.output.render({}, value).map((b) => b.type), ["text", "image"]);
  await tools.phone_act.execute({ op: "tap", x: 50, y: 150 }, exec("botA"));
  assert.deepEqual(m.acts.at(-1), { op: "tap", x: 100, y: 300, phone: "iphone:main" });
});

test("几部手机：要说是哪部，按显示名或 Manina 名找；坐标只对那一部的截图", async () => {
  const { tools, exec, m, kind } = harness({ phones: [iphone(), iphone({ name: "phone2", receiver: "Manina phone2", model: "iPhone14,5" })] });
  await assert.rejects(tools.phone_screen.execute({}, exec("botA")), /连着 2 部手机，phone 要说是哪部/);
  kind._internal.rename("phone2", "客服");
  await tools.phone_screen.execute({ phone: "客服" }, exec("botA"));
  await assert.rejects(tools.phone_act.execute({ phone: "main", op: "tap", x: 1, y: 1 }, exec("botA")), /先用 phone_screen 看一眼/);
  // 两部同时动：各自排队，互不等。
  await tools.phone_screen.execute({ phone: "main" }, exec("botA"));
  await Promise.all([tools.phone_act.execute({ phone: "main", op: "home" }, exec("botA")), tools.phone_act.execute({ phone: "phone2", op: "back" }, exec("botA"))]);
  assert.deepEqual(m.acts.slice(-2).map((a) => a.phone).sort(), ["iphone:main", "iphone:phone2"]);
});

test("一部手机同一时间只归一个对话：Bot 的私聊和群算同一个，别的对话被告知谁在用", async () => {
  const { tools, exec } = harness();
  await tools.phone_act.execute({ op: "home" }, exec("botA"));
  await tools.phone_act.execute({ op: "home" }, exec("botSeatInGroup"));
  await assert.rejects(tools.phone_act.execute({ op: "home" }, exec("agent1")), /正被小满 的私聊使用/);
  // 看不受限。
  await tools.phone_screen.execute({}, exec("agent1"));
});

test("面板上看得到哪部被别的对话占着，用户能点「放开」；2 分钟没动自己放开", async () => {
  let t = 1_000_000;
  const { kind, tools, exec } = harness({ now: () => t });
  const { call } = await panel(kind);
  await tools.phone_act.execute({ op: "home" }, exec("botA"));
  let state = await (await call("GET", "/api/state")).json();
  assert.equal(state.devices[0].claimed, true);
  assert.equal(state.devices[0].holder, "小满 的私聊");
  await assert.rejects(tools.phone_act.execute({ op: "home" }, exec("agent1")), /force: true/);
  state = await (await call("POST", "/api/release", { phone: "main" })).json();
  assert.equal(state.devices[0].claimed, false);
  await tools.phone_act.execute({ op: "home" }, exec("agent1"));
  t += 2 * 60_000 + 1;
  await tools.phone_act.execute({ op: "home" }, exec("botA"));
});

test("Agent 会话占着时说它的标题；用户让当前对话强行接管（force）就拿过来", async () => {
  const { tools, exec } = harness({ placeOf: () => null });
  const titled = (id, title) => {
    const e = exec(id);
    e.agent.session.snapshotEvents = () => [{ type: "session/title", data: { title: "旧标题" } }, { type: "session/title", data: { title } }];
    return e;
  };
  await tools.phone_act.execute({ op: "home" }, titled("agent1", "播放网易云音乐热门榜单"));
  await assert.rejects(tools.phone_act.execute({ op: "home" }, titled("agent2", "")), /正被对话「播放网易云音乐热门榜单」使用/);
  await tools.phone_act.execute({ op: "back", force: true }, titled("agent2", ""));
  await assert.rejects(tools.phone_act.execute({ op: "home" }, titled("agent1", "播放网易云音乐热门榜单")), /正被另一个对话使用/);
});

test("用户接管：AI 等交还，交还后不接着点、先重新看", async () => {
  const { tools, exec, kind, m } = harness();
  kind._internal.takeover.add("main");
  const pending = tools.phone_act.execute({ op: "home" }, exec("botA"));
  setTimeout(() => kind._internal.takeover.delete("main"), 50);
  const value = await pending;
  assert.match(value.text, /用户刚操作过.*这一下没做/);
  assert.equal(m.acts.length, 0);
  // 一直不交还：超时报错。
  kind._internal.takeover.add("main");
  await assert.rejects(tools.phone_act.execute({ op: "home" }, exec("botA")), /用户还在操作/);
});

test("点「发送」先问，被拒就不点；完全访问下付款类不替点；输入不带换行", async () => {
  const declined = harness({ outcome: "rejected" });
  await declined.tools.phone_screen.execute({}, declined.exec("botA"));
  await assert.rejects(declined.tools.phone_act.execute({ op: "tap", text: "发送" }, declined.exec("botA")), /没有批准/);
  assert.equal(declined.m.acts.length, 0);
  assert.deepEqual(declined.asked, ["在「iPhone 14 Pro」上点「发送」（会真实生效）"]);

  const full = harness({ policy: "never" });
  await full.tools.phone_screen.execute({}, full.exec("botA"));
  await full.tools.phone_act.execute({ op: "tap", x: 300, y: 750 }, full.exec("botA"));
  assert.deepEqual(full.asked, []);
  await assert.rejects(full.tools.phone_act.execute({ op: "tap", x: 180, y: 700 }, full.exec("botA")), /付款类按钮/);
  await assert.rejects(full.tools.phone_act.execute({ op: "type", text: "你好\n" }, full.exec("botA")), /不能带换行/);
});

test("没有宿主接口（用户自己做的包）就没有工具；不是 Mac 不能用", () => {
  const m = fakeManina([iphone()]);
  const kind = create({ home: dir("home"), env: { MANINA_CONFIG_DIR: m.config }, platform: "darwin", homeDir: dir("hd"), fetchImpl: m.fetchImpl });
  assert.deepEqual(kind.tools, []);
  const win = create({ home: dir("home"), env: {}, host: {}, platform: "win32", homeDir: dir("hd"), fetchImpl: m.fetchImpl });
  assert.equal(win.status().ok, false);
});

// ── 面板接口 ─────────────────────────────────────────────────────────────

async function panel(kind) {
  const { url } = await kind.open({ theme: "dark", parent: "http://127.0.0.1:1" });
  const u = new URL(url);
  assert.equal(u.searchParams.get("theme"), "dark");
  const key = u.searchParams.get("key");
  const call = (method, path, body, headers = { "x-key": key }) => fetch(`${u.origin}${path}`, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { u, key, call };
}

test("面板：要 key；设备墙、加第二部、接管后自己点（相对位置换成截图像素）", async () => {
  const { kind, m } = harness();
  const { call, u } = await panel(kind);
  assert.equal((await call("GET", "/api/state", undefined, {})).status, 401);
  assert.equal((await call("GET", "/api/state", undefined, { "x-key": "wrong" })).status, 401);
  assert.match(await (await fetch(`${u.origin}/`)).text(), /<div id="app">/);
  let state = await (await call("GET", "/api/state")).json();
  assert.equal(state.devices.length, 1);
  assert.equal(state.devices[0].label, "iPhone 14 Pro");

  state = await (await call("POST", "/api/add", { label: "客服" })).json();
  assert.equal(state.adding.name, "phone2");
  assert.match(state.adding.steps.find((s) => s.key === "pair").text, /Manina phone2/);
  assert.ok(m.calls.includes("POST /iphone/pair"));

  // 没接管不能点。
  assert.equal((await call("POST", "/api/act", { phone: "main", op: "tap", rx: 0.5, ry: 0.5 })).status, 400);
  await call("POST", "/api/takeover", { phone: "main", on: true });
  assert.equal((await call("POST", "/api/act", { phone: "main", op: "tap", rx: 0.5, ry: 0.25 })).status, 200);
  assert.deepEqual(m.acts.at(-1), { op: "tap", x: 360, y: 390, phone: "iphone:main" });
  await call("POST", "/api/act", { phone: "main", op: "drag", rx: 0.5, ry: 0.8, rx2: 0.5, ry2: 0.2 });
  assert.deepEqual(m.acts.at(-1), { op: "drag", x: 360, y: 1248, toX: 360, toY: 312, hold: 0, phone: "iphone:main" });
  state = await (await call("GET", "/api/state")).json();
  assert.equal(state.devices.find((d) => d.name === "main").takeover, true);

  const frame = await call("GET", "/api/frame?phone=main");
  assert.equal(frame.headers.get("content-type"), "image/jpeg");
  assert.equal((await call("POST", "/api/settings", { pane: "camera" })).status, 404);
});

test("面板：别的域名指过来的请求不答（只认 127.0.0.1:端口）", async () => {
  const { kind } = harness();
  const { u, key } = await panel(kind);
  const http = await import("node:http");
  const status = await new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port: u.port, path: `/api/state?key=${key}`, headers: { host: `evil.example:${u.port}` } }, (res) => resolve(res.statusCode));
    req.end();
  });
  assert.equal(status, 403);
});

test("等审批时用户接管了：批了也不点（审查 B1）", async () => {
  const h = harness();
  // 审批卡在等的时候，用户点了「我来操作」，然后才批。
  const own = create({ home: dir("home"), env: { MANINA_CONFIG_DIR: h.m.config }, platform: "darwin", homeDir: dir("hd"), fetchImpl: h.m.fetchImpl, actDelayMs: 0, takeoverWaitMs: 300, host: { approval: () => ({ effectivePolicy: () => "on-request", request: async () => (own._internal.takeover.add("main"), "allowed-once") }), ownerOf: (s) => s, placeOf: () => "x" } });
  after(() => own.dispose());
  const t = Object.fromEntries(own.tools.map((x) => [x.name, x]));
  await t.phone_screen.execute({}, h.exec("botA"));
  const before = h.m.acts.length;
  const value = await t.phone_act.execute({ op: "tap", text: "发送" }, h.exec("botA"));
  assert.match(value.text, /接管了.*这一下没做/);
  assert.equal(h.m.acts.length, before);
});

test("面板页面用客户端带的 qiao-ui：只给那几份文件，没带时 404", async () => {
  const lib = dir("qiao-ui");
  for (const f of ["qiao-ui.js", "react.production.min.js", "react-dom.production.min.js", "tokens.css", "components.css", "secret.txt"]) writeFileSync(join(lib, f), `/* ${f} */`);
  const m = fakeManina([iphone()]);
  const kind = create({ home: dir("home"), env: { MANINA_CONFIG_DIR: m.config }, platform: "darwin", homeDir: dir("hd"), fetchImpl: m.fetchImpl, qiaoUi: lib });
  after(() => kind.dispose());
  const { u } = await panel(kind);
  assert.equal(await (await fetch(`${u.origin}/qiao-ui/tokens.css`)).text(), "/* tokens.css */");
  assert.equal((await fetch(`${u.origin}/qiao-ui/secret.txt`)).status, 404);
  assert.equal((await fetch(`${u.origin}/qiao-ui/../kind.js`)).status, 404);
  const bare = create({ home: dir("home"), env: { MANINA_CONFIG_DIR: m.config }, platform: "darwin", homeDir: dir("hd"), fetchImpl: m.fetchImpl });
  after(() => bare.dispose());
  const { u: u2 } = await panel(bare);
  assert.equal((await fetch(`${u2.origin}/qiao-ui/qiao-ui.js`)).status, 404);
});

test("等审批时用户接管又交还了：批了也不点", async () => {
  const h = harness();
  const own = create({ home: dir("home"), env: { MANINA_CONFIG_DIR: h.m.config }, platform: "darwin", homeDir: dir("hd"), fetchImpl: h.m.fetchImpl, actDelayMs: 0, host: { approval: () => ({ effectivePolicy: () => "on-request", request: async () => {
    own._internal.takeover.add("main");
    own._internal.takeovers.set("main", 1);
    own._internal.takeover.delete("main");
    return "allowed-once";
  } }), ownerOf: (s) => s, placeOf: () => "x" } });
  after(() => own.dispose());
  const t = Object.fromEntries(own.tools.map((x) => [x.name, x]));
  await t.phone_screen.execute({}, h.exec("botA"));
  const before = h.m.acts.length;
  assert.match((await t.phone_act.execute({ op: "tap", text: "发送" }, h.exec("botA"))).text, /接管了.*这一下没做/);
  assert.equal(h.m.acts.length, before);
});

// ── 安卓 ─────────────────────────────────────────────────────────────────

const { androidSteps, androidReady, locateAdb, parseDevices, PLATFORM_TOOLS } = await import("../android.js");
const { chmodSync, readFileSync: readText } = await import("node:fs");

/** 假的 adb：devices 读一个文件（测试里改它），pair / connect 照常回话，每次调用记一行。 */
function fakeAdb() {
  const d = dir("adb");
  const adb = join(d, "adb");
  writeFileSync(join(d, "devices.txt"), "List of devices attached\n");
  writeFileSync(adb, `#!/bin/sh\necho "$@" >> "${d}/calls.txt"\ncase "$1" in\n  devices) cat "${d}/devices.txt" ;;\n  pair) echo "Successfully paired to $2" ;;\n  connect) echo "connected to $2" ;;\n  disconnect) echo "disconnected $2" ;;\nesac\n`);
  chmodSync(adb, 0o755);
  return { adb, set: (text) => writeFileSync(join(d, "devices.txt"), `List of devices attached\n${text}\n`), calls: () => (() => { try { return readText(join(d, "calls.txt"), "utf8"); } catch { return ""; } })() };
}

test("adb：解析设备、几步、找 adb", () => {
  assert.deepEqual(parseDevices("List of devices attached\nABC123 device usb:1 product:x model:Mi_13 device:y\n192.168.31.20:41235 unauthorized\nnoise\n"), [
    { serial: "ABC123", state: "device", model: "Mi 13" },
    { serial: "192.168.31.20:41235", state: "unauthorized", model: "" },
  ]);
  const marks = (steps) => Object.fromEntries(steps.map((s) => [s.key, s.mark]));
  assert.deepEqual(marks(androidSteps(undefined)), { devmode: "now", debug: "todo", cable: "todo", allow: "todo" });
  assert.deepEqual(marks(androidSteps({ state: "unauthorized" })), { devmode: "done", debug: "done", cable: "done", allow: "now" });
  assert.equal(androidSteps({ state: "device", input: false, help: "打开 USB 调试（安全设置）" }).at(-1).mark, "fail");
  assert.equal(androidSteps(undefined, "downloading", 40)[0].aside, "40%");
  assert.equal(androidReady({ state: "device" }), true);
  assert.equal(androidReady({ state: "device", input: false }), false);
  const homeDir = dir("hd");
  mkdirSync(join(homeDir, "Library", "Android", "sdk", "platform-tools"), { recursive: true });
  writeFileSync(join(homeDir, "Library", "Android", "sdk", "platform-tools", "adb"), "");
  assert.equal(locateAdb({ env: { PATH: "" }, homeDir, home: dir("h") }), join(homeDir, "Library", "Android", "sdk", "platform-tools", "adb"));
  assert.equal(locateAdb({ env: { PATH: "" }, homeDir: dir("none"), home: dir("h") }), null);
  assert.match(PLATFORM_TOOLS.url, /^https:\/\/dl\.google\.com\/android\/repository\/platform-tools_r[\d.]+-darwin\.zip$/);
});

/** 有安卓手机的 kind：假 adb + 假 Manina（/android 说能点按，/phones/screen 认 android:序列号）。 */
function androidHarness() {
  const a = fakeAdb();
  const m = fakeManina([]);
  const plain = m.fetchImpl;
  const fetchImpl = async (url, init = {}) => (new URL(url).pathname === "/android" ? json(200, { phone: "android:ABC123", input: true, screen: "stream", touchscreen: true }) : plain(url, init));
  const host = { ownerOf: (id) => `session:${id}`, placeOf: () => "另一个对话", approval: () => ({ effectivePolicy: () => "never" }) };
  const kind = create({ home: dir("home"), env: { MANINA_CONFIG_DIR: m.config, QIAO_ADB_PATH: a.adb, PATH: "" }, host, platform: "darwin", homeDir: dir("hd"), fetchImpl, pollMs: 10_000, actDelayMs: 0 });
  after(() => kind.dispose());
  const tools = Object.fromEntries(kind.tools.map((t) => [t.name, t]));
  return { a, m, kind, tools, exec: { agent: { session: { id: "s1", requestHeader: () => ({ config: {} }) }, options: {} } } };
}

test("安卓：加一部（新冒出来的就是它）、能点按、AI 在它上面点", async () => {
  const { a, m, kind, tools, exec } = androidHarness();
  const { call } = await panel(kind);
  let state = await (await call("POST", "/api/add", { label: "客服 小米", platform: "android" })).json();
  assert.equal(state.adding.platform, "android");
  assert.equal(state.adding.steps.find((s) => s.key === "devmode").mark, "now");
  // 插上线、手机上点了允许。
  a.set("ABC123 device model:Mi_13");
  await kind._internal.refresh();
  state = kind._internal.snapshot();
  assert.equal(state.adding, null);
  const d = state.devices.find((x) => x.name === "android:ABC123");
  assert.deepEqual([d.platform, d.label, d.ready, d.model], ["android", "客服 小米", true, "Mi 13"]);
  assert.match((await tools.phone_list.execute({}, exec)).text, /客服 小米（安卓 Mi 13）：可以用/);
  await tools.phone_screen.execute({ phone: "客服 小米" }, exec);
  await tools.phone_act.execute({ phone: "客服 小米", op: "back" }, exec);
  assert.deepEqual(m.acts.at(-1), { op: "back", phone: "android:ABC123" });
  // 面板画面：安卓取截图。
  const frame = await call("GET", "/api/frame?phone=android%3AABC123");
  assert.equal(frame.status, 200);
  assert.equal(frame.headers.get("content-type"), "image/jpeg");
});

test("安卓：还没允许 USB 调试、无线配对和连接走 adb", async () => {
  const { a, kind } = androidHarness();
  const { call } = await panel(kind);
  a.set("192.168.31.20:41235 unauthorized");
  await kind._internal.refresh();
  const d = kind._internal.snapshot().devices[0];
  assert.deepEqual([d.state, d.ready], ["unauthorized", false]);
  assert.equal(d.steps.find((s) => s.key === "allow").mark, "now");
  assert.equal((await call("POST", "/api/android/pair", { address: "192.168.31.20:37099", code: "123456" })).status, 200);
  assert.equal((await call("POST", "/api/android/pair", { address: "nope", code: "1" })).status, 502);
  assert.equal((await call("POST", "/api/android/connect", { address: "192.168.31.20:41235" })).status, 200);
  assert.match(a.calls(), /pair 192\.168\.31\.20:37099 123456/);
  assert.match(a.calls(), /connect 192\.168\.31\.20:41235/);
  // 移除无线连的：adb disconnect。
  await call("POST", "/api/remove", { phone: "android:192.168.31.20:41235" });
  assert.match(a.calls(), /disconnect 192\.168\.31\.20:41235/);
});

test("安卓：Manina 的 PATH 里一直有下载的 adb 会在的地方（下好不用重起服务）；地址不能以 - 开头", async () => {
  const m = fakeManina([iphone()]);
  rmSync(join(m.config, "server.json"));
  const spawned = [];
  const home = dir("home");
  const fakeBin = join(dir("bin"), "manina");
  writeFileSync(fakeBin, "");
  const kind = create({ home, env: { MANINA_CONFIG_DIR: m.config, PATH: "/usr/bin", QIAO_MANINA_PATH: fakeBin }, host: {}, platform: "darwin", homeDir: dir("hd"), fetchImpl: async () => Promise.reject(new Error("down")),
    spawnImpl: (bin, args, options) => (spawned.push(options.env), Object.assign(new (require("node:events").EventEmitter)(), { exitCode: null, kill() {} })) });
  after(() => kind.dispose());
  void kind._internal.server.start().catch(() => {});
  await new Promise((r) => setTimeout(r, 50));
  kind._internal.server.stop();
  assert.equal(spawned[0].MANINA_CONFIG_DIR, m.config);
  assert.ok(spawned[0].PATH.split(":").includes(join(home, "platform-tools", PLATFORM_TOOLS.version, "platform-tools")));
  assert.ok(spawned[0].PATH.endsWith("/usr/bin"));
  const { adbPair, adbConnect } = await import("../android.js");
  await assert.rejects(adbConnect("/bin/echo", "-x:5555"), /IP:端口/);
  await assert.rejects(adbPair("/bin/echo", "--help:1", "123456"), /IP:端口/);
});
