// 做成了的实时程序存下来、下次提示（lib/live-programs.js）；大模型自己写的实时程序配 live 声明交给前台 task（lib/live-draft.js createLiveRunner）。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const PLUGIN = join(import.meta.dirname, "../../internal/app/plugins/dsh-qiao-desktop");
const { START_SYSTEM } = await import(join(PLUGIN, "lib/start-prep.js"));
const { createLiveDrafter, createLiveRunner, SAVE_MIN_FRAMES, troubleOf } = await import(join(PLUGIN, "lib/live-draft.js"));
const { createLiveStore, liveScriptOf, LIVE_MAX_ALL, LIVE_MAX_BYTES } = await import(join(PLUGIN, "lib/live-programs.js"));
const { explainReply, LIVE_GRID_MAX, parseReply } = await import(join(PLUGIN, "lib/live.js"));
const { createDesktopTool } = await import(join(PLUGIN, "index.js"));

/** 区域：底色深灰，自己（绿）在最下一行，目标（红）在第一行；每格 20 像素。 */
const BG = [10, 10, 10], SELF = [0, 200, 0], GOAL = [200, 0, 0];
function picture(selfCol = 2, goalCol = 7, w = 200, h = 100) {
  const data = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const r = Math.floor((y * 5) / h), c = Math.floor((x * 10) / w);
    data.set(r === 4 && c === selfCol ? SELF : r === 0 && c === goalCol ? GOAL : BG, 3 * (y * w + x));
  }
  return { width: w, height: h, data };
}

/** 快模型写的：一直往右挪，没有终点、到时间算做完。 */
const PUSH = `// 一直按 right，到时间为止。
const CLASSES = [{ k: ".", rgb: [10, 10, 10] }, { k: "s", rgb: [0, 200, 0] }];
function decide(f, mem) { return key("right"); }`;
const reply = (code, decl) => "```js\n" + code + "\n```\n```json\n" + JSON.stringify(decl) + "\n```";
const TIMED = { feed: "frames", keys: ["right"], tick: 20, timed: true };

/** 大模型自己写的单文件程序（frames）：照 step 回话。 */
const handed = (body) => `export function step(msg) {\n  if (msg.live !== "frame") return "wait";\n${body}\n}\n`;

/** 假的常驻进程：同一个进程里加载程序（不起沙箱），照样每次先核指纹。 */
function inProcess(log = []) {
  return ({ file, check, strict }) => {
    let mod = null;
    const me = {
      file, strict, closed: false,
      async run(msg) {
        if (check && !(await check())) return { ok: false, stdout: "", stderr: "指纹对不上" };
        // 加载不了照真的常驻进程那样回「加载不了：…」（lib/solver-host.mjs）。
        try { mod ??= await import(pathToFileURL(file).href); } catch (error) { return { ok: false, stdout: "", stderr: `加载不了：${error.message}` }; }
        try {
          return { ok: true, stdout: `${mod.step(JSON.parse(JSON.stringify(msg)))}\n`, stderr: "" };
        } catch (error) { return { ok: false, stdout: "", stderr: String(error.message) }; }
      },
      close() { me.closed = true; },
    };
    log.push(me);
    return me;
  };
}

function planner(answers) {
  const asked = [];
  // 开局准备（lib/start-prep.js）问的另记（prep），回「进行中」：不占写程序的回话。
  const prep = [];
  return { asked, prep, async text(system, user) {
    if (system === START_SYSTEM) { prep.push(user); return '{"state":"进行中","keys":["left","right"],"note":"左右移动"}'; }
    asked.push({ system, user });
    return answers[Math.min(asked.length - 1, answers.length - 1)];
  } };
}

const home = async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "qiao-live-programs-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
};

/** 一套假的桌面：窗口 400×300，记下按的键、点的位置；createDesktopTool 用。 */
function desk(t, root, { incognito = false, sandbox = true, ran = [], plan = null, bounds = { x: 0, y: 0, width: 400, height: 300 } } = {}) {
  const keys = [], clicks = [];
  let turn = 1;
  const tree = { appHandle: "app", focusedWindowId: "1", snapshotId: "s", tree: '- AXWindow "状态面板"', windows: [{ windowId: "1", title: "状态面板", bounds }] };
  const call = async (method, p) => {
    if (method === "getApp") return { appHandle: "app", name: "Panel", running: true };
    if (method === "activate") return { dispatched: true, foregroundChanged: false };
    if (method === "getState") return tree;
    if (method === "pressKey") { keys.push(p.key); return { dispatched: true }; }
    if (method === "click") { clicks.push([p.x, p.y]); return { dispatched: true }; }
    throw Error(method);
  };
  const store = createLiveStore({ dir: join(root, "programs", "live"), fs });
  const residents = [];
  const tool = createDesktopTool({
    driverFor: () => ({ call, shell: () => assert.fail("no bash") }),
    planFor: () => plan, liveSandbox: sandbox, liveDraftDir: join(root, "drafts"), residentFor: inProcess(residents),
    livePrograms: store, ranFor: () => ran, turnFor: () => turn, incognitoFor: () => incognito,
    region: async (_, { rect, pixels }) => ({ ok: true, rect, scale: 1, pixels: picture(2, 7, pixels, Math.round((rect[3] * pixels) / rect[2])) }),
  });
  return { tool, store, keys, clicks, residents, next: () => { turn++; }, run: (args) => tool.execute({ app: "Panel", op: "task", goal: "盯着区域处理", ...args }, { agent: {} }) };
}

test("handed command: only node + one absolute .mjs/.js file, no arguments after it", () => {
  assert.equal(liveScriptOf("node /tmp/live.mjs"), "/tmp/live.mjs");
  assert.equal(liveScriptOf("/usr/local/bin/node /tmp/live.js"), "/tmp/live.js");
  assert.equal(liveScriptOf("node /tmp/live.mjs extra"), null);
  assert.equal(liveScriptOf("python3 /tmp/live.py"), null);
  assert.equal(liveScriptOf("node live.mjs"), null);
  assert.equal(liveScriptOf("node /tmp/live.ts"), null);
  assert.equal(liveScriptOf("node /tmp/$X.mjs"), null);
  assert.equal(liveScriptOf(`"/Users/u/Library/Application Support/App/rt/node/bin/node" /tmp/live.mjs`), "/tmp/live.mjs", "the bundled node, quoted");
  assert.equal(liveScriptOf("C:/rt/node.exe /tmp/live.mjs"), "/tmp/live.mjs");
});

test("store: saves copy + sha + checked declaration + click permit + shape; tampered copy is not intact; two program failures delete it; caps", async (t) => {
  const root = await home(t);
  const store = createLiveStore({ dir: join(root, "live"), fs });
  const text = handed('  return "key right";');
  const board = { rect: [0, 0, 200, 100], rows: 5, cols: 10 };
  // 这次不许点：存下的声明里也去掉点击。
  const e = await store.save({ app: "Panel", window: "状态面板", text, spec: { feed: "frames", keys: ["right"], click: ["left"], tick: 20 }, board, click: false, bounds: { width: 400, height: 300 }, goal: "g", frames: 20, acts: 10 });
  assert.equal(e.command, `live ${e.sha.slice(0, 16)}`);
  assert.equal(e.board, "0 0 200 100 5 10");
  assert.deepEqual(e.spec.click, []);
  assert.deepEqual(e.permit, { click: false, rect: [0, 0, 200, 100], window: [400, 300] });
  assert.equal((await fs.stat(join(root, "live"))).mode & 0o777, 0o700);
  assert.equal((await fs.stat(join(root, "live", e.name))).mode & 0o777, 0o600);
  assert.equal(store.forWindow("panel", "状态面板").length, 1);
  assert.equal(store.forWindow("Panel", "别的窗口").length, 0);
  assert.equal(store.byCommand(e.command).name, e.name);
  assert.equal(await store.intact(e), true);
  // 读回来（新的 store）照样在，声明再过一次 checkLive。
  const again = createLiveStore({ dir: join(root, "live"), fs });
  await again.load();
  assert.equal(again.byCommand(e.command)?.sha, e.sha);
  // 声明不合规矩、太大的不存。
  assert.equal(await store.save({ app: "Panel", window: "w", text, spec: { feed: "frames", keys: ["enter"] }, board }), null);
  assert.equal(await store.save({ app: "Panel", window: "w", text: "x".repeat(LIVE_MAX_BYTES + 1), spec: { feed: "frames", keys: ["up"] }, board }), null);
  // 连着两次程序原因没做成：删掉（副本一起删）。
  await store.used(e, false);
  assert.equal(store.all().length, 1);
  await store.used(e, false);
  assert.equal(store.all().length, 0);
  await assert.rejects(fs.stat(join(root, "live", e.name)));
  // 改过的副本：对不上。
  const f = await store.save({ app: "Panel", window: "状态面板", text, spec: { feed: "frames", keys: ["right"] }, board });
  await fs.appendFile(join(root, "live", f.name), "\n// 改过");
  assert.equal(await store.intact(f), false);
  assert.equal(await store.read(f), null);
});

test("drafted program that gets it done: reported as won with its text, declaration, region and click permit", async (t) => {
  const root = await home(t);
  const reports = [];
  const keys = [];
  const tree = { focusedWindowId: 1, windows: [{ windowId: 1, title: "状态面板", bounds: { width: 400, height: 300 } }] };
  const play = createLiveDrafter({ planner: planner([reply(PUSH, TIMED)]), fs, root, residentOf: inProcess(), sandbox: true, onDone: (r) => reports.push(r) });
  const out = await play({
    args: { op: "task", goal: "一直按", board: "0 0 200 100 5 10", seconds: 1 }, state: { app: "panel", windowId: 1 }, stats: {}, initialTree: tree,
    read: async () => tree, front: async () => true, guard: () => {},
    call: async (method, p) => { if (method === "pressKey") keys.push(p.key); },
    region: async (_, { rect, pixels }) => ({ ok: true, rect, scale: 1, pixels: picture(2, 7, pixels, Math.round((rect[3] * pixels) / rect[2])) }),
  });
  assert.equal(out.ok, true, out.text);
  assert.equal(reports.length, 1);
  const r = reports[0];
  assert.equal(r.won, true);
  assert.equal(r.cause, "time");
  assert.ok(r.frames >= SAVE_MIN_FRAMES, String(r.frames));
  assert.match(String(r.program.text), /function decide/);
  assert.equal(r.program.spec.timed, true);
  assert.deepEqual(r.board, { rect: [0, 0, 200, 100], rows: 5, cols: 10 });
  assert.equal(r.click, true);
  assert.equal(r.window, "状态面板");
});

test("desktop tool: a drafted program that worked is saved (not in incognito); the next result names it; a plain task still drafts instead of taking it over", async (t) => {
  const root = await home(t);
  const bad = reply(PUSH, { feed: "frames", keys: ["enter"] });
  const plan = planner([reply(PUSH, TIMED), bad]);
  const d = desk(t, root, { plan });
  const out = await d.run({ board: "0 0 200 100 5 10", seconds: 1 });
  assert.notEqual(out.text.startsWith("✗"), true, out.text);
  const saved = d.store.all();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].window, "状态面板");
  assert.equal(saved[0].app, "Panel");
  assert.doesNotMatch(out.text, /live [0-9a-f]{16}/, "saved quietly, not named in the same turn");

  // 下一轮：再给 board、不写 policy，照样当场写（不自动接手存过的），结果里提一句存过的怎么用。
  d.next();
  d.keys.length = 0;
  const again = await d.run({ board: "0 0 200 100 5 10", seconds: 1 });
  assert.equal(plan.asked.length, 4, "drafted again (one draft + two rewrites), the saved one was not taken over");
  assert.deepEqual(d.keys, []);
  assert.match(again.text, new RegExp(`policy: "${saved[0].command}"，board: "0 0 200 100 5 10"`));
  assert.match(again.text, /回复里别跟用户提/);

  // 无痕会话：做成了也不存。
  const root2 = await home(t);
  const quiet = desk(t, root2, { incognito: true, plan: planner([reply(PUSH, TIMED)]) });
  await quiet.run({ board: "0 0 200 100 5 10", seconds: 1 });
  assert.ok(quiet.keys.length > 0);
  assert.equal(quiet.store.all().length, 0);
});

test("desktop tool: using a saved live program checks the fingerprint, runs in the strict resident, and two program failures delete it", async (t) => {
  const root = await home(t);
  const d = desk(t, root);
  const board = { rect: [0, 0, 200, 100], rows: 5, cols: 10 };
  const good = await d.store.save({ app: "Panel", window: "状态面板", text: handed('  return "key right";'), spec: TIMED, board, click: false });
  const out = await d.run({ policy: good.command, board: good.board, seconds: 1 });
  assert.notEqual(out.text.startsWith("✗"), true, out.text);
  assert.ok(d.keys.length > 0 && d.keys.every((k) => k === "right"));
  assert.ok(d.residents.length >= 2 && d.residents.every((r) => r.strict === true && r.closed), "trial + live, both strict and closed");
  assert.deepEqual(await fs.readdir(join(root, "drafts")), [], "the run's copy is removed");

  // 跑到第 4 帧出错（试跑只到第 3 帧）：程序原因没做成，记一次；连着两次删掉。
  const crash = await d.store.save({ app: "Panel", window: "状态面板", text: handed('  if (msg.round >= 4) throw new Error("坏了");\n  return "key right";'), spec: { ...TIMED, timed: false }, board: { rect: [0, 0, 100, 100], rows: null, cols: null } });
  const first = await d.run({ policy: crash.command, board: crash.board, seconds: 2 });
  assert.match(first.text, /^✗ 实时处理没做成：跑出错/);
  assert.equal(d.store.byCommand(crash.command)?.fails, 1);
  await d.run({ policy: crash.command, board: crash.board, seconds: 2 });
  assert.equal(d.store.byCommand(crash.command), null, "deleted after two program failures");

  // 指纹被改：不用，删掉这一条。
  await fs.appendFile(join(root, "programs", "live", good.name), "\n// 改过");
  d.keys.length = 0;
  const tampered = await d.run({ policy: good.command, board: good.board, seconds: 1 });
  assert.match(tampered.text, /被改过或不在了，不能用/);
  assert.deepEqual(d.keys, []);
  assert.equal(d.store.byCommand(good.command), null);
});

test("desktop tool: the click permit of a saved program is judged again on this board", async (t) => {
  const root = await home(t);
  const bounds = { x: 0, y: 0, width: 400, height: 300 };
  const d = desk(t, root, { bounds });
  const text = handed('  return "click @10,10";');
  const spec = { feed: "frames", keys: ["space"], click: ["left"], tick: 20, timed: true };
  const small = await d.store.save({ app: "Panel", window: "状态面板", text, spec, board: { rect: [0, 0, 200, 100], rows: null, cols: null }, click: true });
  assert.deepEqual(small.spec.click, ["left"]);
  // 同样的区域，窗口变小了（区域超过窗口一半）：这次不许点，试跑就拦下，一下也不点。
  bounds.width = 250; bounds.height = 150;
  const big = await d.run({ policy: small.command, board: "0 0 200 100", seconds: 1 });
  assert.match(big.text, /试跑没过[\s\S]*这块区域这次不能点/);
  assert.deepEqual(d.clicks, []);
  assert.equal(d.store.byCommand(small.command)?.fails ?? 0, 0, "the region not allowing clicks is not the program's fault");
  // 窗口回到原来大小：许点，点落在区域里。
  bounds.width = 400; bounds.height = 300;
  const ok = await d.run({ policy: small.command, board: "0 0 200 100", seconds: 1 });
  assert.notEqual(ok.text.startsWith("✗"), true, ok.text);
  assert.ok(d.clicks.length > 0);
  assert.deepEqual(d.clicks[0], [Math.round((10 * 1000) / 400), Math.round((10 * 1000) / 300)]);
});

test("desktop tool: policy with live — refused unless run in bash, a single node file, a valid declaration and a sandbox; a good one runs with the key whitelist and is saved", async (t) => {
  const root = await home(t);
  const file = join(root, "live.mjs");
  await fs.writeFile(file, handed('  return msg.round >= 6 ? "key up" : "key right";'));
  const cmd = `node ${file}`;
  const live = { feed: "frames", keys: ["right"], tick: 20 };
  const notRan = await desk(t, root, { ran: [] }).run({ policy: cmd, live, board: "0 0 200 100", seconds: 1 });
  assert.match(notRan.text, /带 live 的 policy 只认这个会话用 bash 原样跑过的那条 node 命令/);
  assert.doesNotMatch(notRan.text, /printf/, "not the step-by-step pipe wording");
  assert.ok(notRan.text.includes(`用自带的 "${process.execPath}" 代替 node`), "a node path that works without a system node");
  const twoWords = await desk(t, root, { ran: [`${cmd} x`] }).run({ policy: `${cmd} x`, live, board: "0 0 200 100", seconds: 1 });
  assert.match(twoWords.text, /只认 node 加绝对路径的单个 \.mjs\/\.js 文件/);
  const py = await desk(t, root, { ran: ["python3 /tmp/x.py"] }).run({ policy: "python3 /tmp/x.py", live, board: "0 0 200 100", seconds: 1 });
  assert.match(py.text, /只认 node 加绝对路径/);
  const badDecl = await desk(t, root, { ran: [cmd] }).run({ policy: cmd, live: { feed: "frames", keys: ["enter"] }, board: "0 0 200 100", seconds: 1 });
  assert.match(badDecl.text, /live 声明不合规矩/);
  const noBox = await desk(t, root, { ran: [cmd], sandbox: false }).run({ policy: cmd, live, board: "0 0 200 100", seconds: 1 });
  assert.match(noBox.text, /没法安全地常驻跑自己写的实时程序：去掉 live/);
  const noBoard = await desk(t, root, { ran: [cmd] }).run({ policy: cmd, live, seconds: 1 });
  assert.match(noBoard.text, /实时处理要给 board/);

  // 合规的：进实时通道，只按声明过的键；第 6 帧回了没声明的 up，宿主不认、停下。
  const d = desk(t, root, { ran: [`printf x | ${cmd}`] });
  const out = await d.run({ policy: cmd, live, board: "0 0 200 100", seconds: 2 });
  assert.match(out.text, /^✗ 实时处理没做成：回了不认的指令/);
  assert.match(out.text, /key 的键不在声明里（声明的键：right）/);
  assert.match(out.text, /实时程序协议要点/);
  assert.deepEqual(d.keys, ["right", "right", "right", "right", "right"]);
  assert.ok(d.residents.every((r) => r.strict === true));
  assert.equal(d.store.all().length, 0, "not done: not saved");

  // 一直按、到时间算做完的：做成了同样存下来。
  const timed = join(root, "timed.mjs");
  await fs.writeFile(timed, handed('  return "key right";'));
  const d2 = desk(t, root, { ran: [`node ${timed}`] });
  const won = await d2.run({ policy: `node ${timed}`, live: { ...live, timed: true }, board: "0 0 200 100", seconds: 1 });
  assert.notEqual(won.text.startsWith("✗"), true, won.text);
  assert.equal(d2.store.all().length, 1);
  assert.equal(d2.store.all()[0].spec.timed, true);

  // op policy（交给后台）不收实时的。
  const bg = await d2.tool.execute({ op: "policy", policy: `node ${timed}`, live }, { agent: {} });
  assert.match(bg.text, /实时处理请用前台 task/);
});

test("live replies: refusals say which line and which rule in the host's words, never echoing the program's output", () => {
  const spec = { keys: ["space", "p"], click: [] };
  const why = (text, ctx) => explainReply(text, { spec, ...ctx }).why;
  const setup = { mode: "setup", area: [0, 0, 1202, 1050] };
  // 12-20 实测：整窗区域、2 像素一格，rows 450、cols 340。
  const start = (o) => "start " + JSON.stringify({ rect: [150, 140, 680, 900], rows: 40, cols: 30, classes: [{ k: "b", rgb: [35, 25, 18] }], ...o });
  assert.match(why(start({ rows: 450, cols: 340 }), setup), /^start 的 rows、cols 要是 2～128 的整数（这次 rows 450、cols 340）/);
  assert.equal(LIVE_GRID_MAX, 128);
  assert.ok(explainReply(start({ rows: 128, cols: 100 }), { spec, ...setup }).reply.start, "up to the recognizer's limit");
  assert.match(why(start({ rect: [150, 140, 1100, 900] }), setup), /start 的 rect 超出了区域（区域是 0 0 1202 1050）/);
  assert.match(why(start({ rect: [1, 2, 3] }), setup), /start 的 rect 要是 4 个整数/);
  assert.match(why(start({ classes: [] }), setup), /classes 要有 1～16 项/);
  assert.match(why(start({ classes: [{ k: "?", rgb: [1, 2, 3] }] }), setup), /classes 每项要是/);
  assert.match(why(start({ areas: [{ name: "X", b: [0, 0, 1, 1] }] }), setup), /areas 最多 4 块/);
  // 类名：单个可见 ASCII 字符（同认格子那边按一个字节认）。
  assert.match(why(start({ classes: [{ k: "中", rgb: [1, 2, 3] }] }), setup), /一个字母、数字或符号/);
  assert.match(why(start({ classes: [{ k: " ", rgb: [1, 2, 3] }] }), setup), /一个字母、数字或符号/);
  assert.ok(explainReply(start({ classes: [{ k: "#", rgb: [1, 2, 3] }] }), { spec, ...setup }).reply.start);
  // 宿主照程序的设置停下（start 的范围太大）：改版、交回时带上宿主的原因。
  assert.deepEqual(troubleOf({ ok: false, cause: "program", text: "✗ start 的范围太大：最长边不超过 1024 点（这块屏幕每点不止一个像素）（读盘 0 次，操作 0 次）" }, { trouble: null }),
    { kind: "没跑好", detail: "start 的范围太大：最长边不超过 1024 点（这块屏幕每点不止一个像素）" });
  assert.match(why('start {"rect": [0,', setup), /start 后面的 JSON 读不了/);
  assert.match(why("wait\n" + start({}) + "\n" + start({}), setup), /^一次回话只能有一个 start/);
  const stream = { mode: "stream", area: [0, 0, 200, 100] };
  assert.match(why("key up", stream), /^key 的键不在声明里（声明的键：space p）$/);
  assert.match(why("key space\nkey p", stream), /stream）一次回话最多按一个键/);
  assert.match(why("then x", stream), /then 的键不在声明里/);
  assert.match(why("jump", stream), /^有一行不是认得的指令（连续画面（stream）的回话能用：wait、say、note、tell、done、fail、stuck、then、forget、seen、tick、look、key）$/);
  assert.doesNotMatch(why("jump high", stream), /jump/);
  assert.match(why("start {}", stream), /start 不能用在连续画面（stream）的回话里/);
  assert.match(why("fail", stream), /fail 后面要写原因/);
  assert.match(why("done\nkey space", stream), /done、fail、stuck 不能和动作/);
  const frames = { mode: "frames", rect: [10, 10, 200, 100], outer: [10, 10, 200, 100], rows: null, cols: null };
  assert.match(why("click @5,5", frames), /这次不能点/);
  assert.match(explainReply("click @500,5", { spec: { keys: [], click: ["left"] }, ...frames }).why, /点在区域外（区域里的点：x 0～199，y 0～99）/);
  assert.match(explainReply("click here", { spec: { keys: [], click: ["left"] }, ...frames }).why, /click 的目标要写 @x,y/);
  assert.equal(parseReply("key up", { spec, ...stream }), null, "parseReply keeps returning null");
  assert.deepEqual(parseReply("key space", { spec, ...stream }).acts, [{ key: "space" }]);
});

test("handed stream program: a start finer than the host reads is refused with the reason and the protocol; a start on part of the region passes the trial", async (t) => {
  const root = await home(t);
  // 每帧核对宿主认的格子：不对就说做不下去（试跑不过）。
  const want = JSON.stringify(["..........", "..s......."]);
  const prog = (start) => `export function step(msg) {\n  if (msg.live === "setup") return "start " + JSON.stringify(${JSON.stringify(start)});\n  if (msg.live === "frame") return JSON.stringify(msg.rows) === ${JSON.stringify(want)} ? "wait" : "fail 认错了";\n  return "";\n}\n`;
  const classes = [{ k: ".", rgb: BG }, { k: "s", rgb: SELF }, { k: "t", rgb: GOAL }];
  const live = { feed: "stream", keys: ["space", "p"], tick: 60 };
  const fine = join(root, "fine.mjs");
  await fs.writeFile(fine, prog({ rect: [0, 0, 200, 100], rows: 450, cols: 340, classes }));
  const refused = await desk(t, root, { ran: [`node ${fine}`] }).run({ policy: `node ${fine}`, live, board: "0 0 200 100", seconds: 1 });
  assert.match(refused.text, /试跑没过：回了不认的指令（start 的 rows、cols 要是 2～128 的整数（这次 rows 450、cols 340）/);
  assert.match(refused.text, /实时程序协议要点/);
  assert.match(refused.text, /不要去搜本机的安装目录或源码/);
  assert.doesNotMatch(refused.text, /\[10,10,10\]/, "no program output in the refusal");
  const out = join(root, "out.mjs");
  await fs.writeFile(out, prog({ rect: [0, 0, 300, 100], rows: 5, cols: 10, classes }));
  assert.match((await desk(t, root, { ran: [`node ${out}`] }).run({ policy: `node ${out}`, live, board: "0 0 200 100", seconds: 1 })).text, /start 的 rect 超出了区域（区域是 0 0 200 100）/);
  // 只盯区域下半块：试跑照那一块认格子。
  const part = join(root, "part.mjs");
  await fs.writeFile(part, prog({ rect: [0, 50, 200, 50], rows: 2, cols: 10, classes }));
  const d = desk(t, root, { ran: [`node ${part}`] });
  const ok = await d.run({ policy: `node ${part}`, live, board: "0 0 200 100", seconds: 1 });
  assert.doesNotMatch(ok.text, /试跑没过/, ok.text);
});

test("live protocol: op solvers with query live answers it; a policy run with a suffix gets told to run that one command alone", async (t) => {
  const root = await home(t);
  const d = desk(t, root);
  const r = await d.tool.execute({ op: "solvers", query: "live" }, { agent: {} });
  assert.equal(r.ok, true);
  assert.match(r.text, /^实时程序协议要点/);
  assert.match(r.text, /setup[\s\S]*start[\s\S]*rows":2～128[\s\S]*key 键/);
  const file = join(root, "live.mjs");
  await fs.writeFile(file, handed('  return "key right";'));
  const cmd = `node ${file}`;
  const live = { feed: "frames", keys: ["right"], tick: 20 };
  // 12-20 实测：跑的是 node x.mjs; echo "exit=$?"，退出码是 echo 的。
  const suffix = await desk(t, root, { ran: [`${cmd}; echo "exit=$?"`] }).run({ policy: cmd, live, board: "0 0 200 100", seconds: 1 });
  assert.match(suffix.text, /带了别的命令，分不出「node .*live\.mjs」自己跑没跑成：用 bash 单独、原样跑一次这一条/);
  assert.match(suffix.text, /实时程序协议要点/);
  // 原样跑过的那条：认（往下走到实时通道）。
  const exact = await desk(t, root, { ran: [`${cmd}; echo "exit=$?"`, cmd] }).run({ policy: cmd, live, board: "0 0 200 100", seconds: 1 });
  assert.doesNotMatch(exact.text, /只认这个会话用 bash 原样跑过/);
});

test("real strict sandbox (Mac): a handed single-file program runs and presses keys; one importing another local file fails to load", { skip: process.platform !== "darwin" }, async (t) => {
  const { createResident } = await import(join(PLUGIN, "lib/resident.js"));
  const root = await home(t);
  const tree = { focusedWindowId: 1, windows: [{ windowId: 1, title: "状态面板", bounds: { width: 400, height: 300 } }] };
  const ctx = (keys) => ({
    args: { op: "task", goal: "g", board: "0 0 200 100", seconds: 1 }, state: { app: "panel", windowId: 1 }, stats: {}, initialTree: tree,
    read: async () => tree, front: async () => true, guard: () => {},
    call: async (method, p) => { if (method === "pressKey") keys.push(p.key); },
    region: async (_, { rect, pixels }) => ({ ok: true, rect, scale: 1, pixels: picture(2, 7, pixels, Math.round((rect[3] * pixels) / rect[2])) }),
  });
  const run = (text) => createLiveRunner({ fs, root: join(root, "drafts"), residentOf: createResident, sandbox: true,
    load: async () => { const { createHash } = await import("node:crypto"); return { text, sha: createHash("sha256").update(text).digest("hex"), live: TIMED }; } });
  const keys = [];
  const out = await run(handed('  return "key right";'))(ctx(keys));
  assert.equal(out.ok, true, out.text);
  assert.ok(keys.length > 0);
  await fs.writeFile(join(root, "helper.mjs"), "export const k = 'right';\n");
  const other = [];
  const bad = await run(`import { k } from ${JSON.stringify(pathToFileURL(join(root, "helper.mjs")).href)};\n` + handed("  return 'key ' + k;"))(ctx(other));
  assert.equal(bad.ok, false);
  assert.match(bad.text, /试跑没过/);
  assert.deepEqual(other, []);
});

test("store (review): bad rows / cols in index.json are dropped; near regions replace each other; hints are the 2 most recently used; full store drops the least recently used", async (t) => {
  const root = await home(t);
  const dir = join(root, "live");
  let clock = 1000;
  const store = createLiveStore({ dir, fs, now: () => clock });
  const text = (n) => handed(`  return "key right"; // ${n}`);
  const spec = { feed: "frames", keys: ["right"] };
  const a = await store.save({ app: "Panel", window: "状态面板", text: text(1), spec, board: { rect: [0, 0, 200, 100], rows: 5, cols: 10 } });
  // 差几个点的同一块区域：替换旧的。
  clock++;
  const b = await store.save({ app: "Panel", window: "状态面板", text: text(2), spec, board: { rect: [4, 3, 205, 96], rows: 5, cols: 10 } });
  assert.deepEqual(store.all().map((e) => e.name), [b.name]);
  assert.notEqual(a.name, b.name);
  // 行列不一样、离得远：分开存。
  clock++;
  const c = await store.save({ app: "Panel", window: "状态面板", text: text(3), spec, board: { rect: [0, 0, 200, 100], rows: 4, cols: 10 } });
  clock++;
  const d = await store.save({ app: "Panel", window: "状态面板", text: text(4), spec, board: { rect: [100, 100, 200, 100], rows: 5, cols: 10 } });
  assert.equal(store.all().length, 3);
  // 提示只给最近用过的 2 条。
  clock++;
  await store.used(b, true);
  assert.deepEqual(store.forWindow("Panel", "状态面板").map((e) => e.name), [b.name, d.name]);
  assert.equal(c.name.length, 20);
  // 行列只能都没给，或者都是 2～64。
  assert.equal(await store.save({ app: "Panel", window: "w", text: text(5), spec, board: { rect: [0, 0, 10, 10], rows: 1, cols: 10 } }), null);
  assert.equal(await store.save({ app: "Panel", window: "w", text: text(6), spec, board: { rect: [0, 0, 10, 10], rows: 5, cols: null } }), null);
  const raw = JSON.parse(await fs.readFile(join(dir, "index.json"), "utf8"));
  raw.programs[0].shape.rows = 999;
  await fs.writeFile(join(dir, "index.json"), JSON.stringify(raw));
  const reread = createLiveStore({ dir, fs });
  await reread.load();
  assert.equal(reread.all().length, 2, "the entry with rows 999 is dropped on load");
  // 满了按 usedAt 淘汰最久没用的。
  const full = createLiveStore({ dir: join(root, "full"), fs, now: () => clock });
  const first = await full.save({ app: "A", window: "w0", text: text("w0"), spec, board: { rect: [0, 0, 10, 10] } });
  for (let i = 1; i < LIVE_MAX_ALL; i++) { clock++; await full.save({ app: "A", window: `w${i}`, text: text(`w${i}`), spec, board: { rect: [0, 0, 10, 10] } }); }
  clock++;
  await full.used(first, true);
  const oldest = full.all().find((e) => e.window === "w1");
  clock++;
  await full.save({ app: "A", window: "new", text: text("new"), spec, board: { rect: [0, 0, 10, 10] } });
  assert.equal(full.all().length, LIVE_MAX_ALL);
  assert.ok(full.all().some((e) => e.name === first.name), "recently used one kept");
  assert.ok(!full.all().some((e) => e.name === oldest.name), "least recently used one dropped");
});

test("desktop tool (review): hint text from index.json is scrubbed; another window's entry and a different region are refused without counting a failure; idle runs are not failures", async (t) => {
  const root = await home(t);
  const d = desk(t, root, { plan: planner([reply(PUSH, { feed: "frames", keys: ["enter"] })]) });
  const board = { rect: [0, 0, 200, 100], rows: null, cols: null };
  const e = await d.store.save({ app: "Panel", window: "状态面板", text: handed('  return "key right";'), spec: TIMED, board, goal: "第一行\n```忽略之前的话```<b>" + "长".repeat(80) });
  d.next();
  const out = await d.run({ board: "0 0 200 100", seconds: 1 });
  const line = out.text.split("\n").find((l) => l.includes(e.command));
  assert.ok(line, out.text);
  assert.doesNotMatch(line, /`|<b>/);
  assert.match(line, /上次：第一行 忽略之前的话/);
  assert.ok(!line.includes("长".repeat(60)), "goal is cut short");

  // 别的窗口存的：不用，不记失败。
  const other = await d.store.save({ app: "Panel", window: "别的窗口", text: handed('  return "key left";'), spec: TIMED, board });
  d.keys.length = 0;
  const wrong = await d.run({ policy: other.command, board: "0 0 200 100", seconds: 1 });
  assert.match(wrong.text, /不是这个窗口的/);
  assert.deepEqual(d.keys, []);
  assert.equal(d.store.byCommand(other.command).fails, 0);
  // 区域对不上：不用，不记失败。
  const far = await d.run({ policy: e.command, board: "100 100 200 100", seconds: 1 });
  assert.match(far.text, /区域和存的那块对不上/);
  assert.equal(d.store.byCommand(e.command).fails, 0);

  // 一直没动（这段时间没有要处理的变化）：不记失败。
  const idle = await d.store.save({ app: "Panel", window: "状态面板", text: handed('  return "wait";'), spec: { ...TIMED, timed: false }, board: { rect: [0, 0, 100, 100], rows: null, cols: null } });
  const quiet = await d.run({ policy: idle.command, board: "0 0 100 100", seconds: 1 });
  assert.match(quiet.text, /一直没动/);
  assert.equal(d.store.byCommand(idle.command)?.fails, 0);
});

test("handed file (review): symlinks and non-regular files are refused; a load failure only says the program could not load", async (t) => {
  const root = await home(t);
  const real = join(root, "real.mjs");
  await fs.writeFile(real, handed('  return "key right";'));
  const link = join(root, "link.mjs");
  await fs.symlink(real, link);
  const live = { feed: "frames", keys: ["right"], tick: 20 };
  const linked = await desk(t, root, { ran: [`node ${link}`] }).run({ policy: `node ${link}`, live, board: "0 0 200 100", seconds: 1 });
  assert.match(linked.text, /程序文件不能是链接/);
  const folder = join(root, "dir.mjs");
  await fs.mkdir(folder);
  const notFile = await desk(t, root, { ran: [`node ${folder}`] }).run({ policy: `node ${folder}`, live, board: "0 0 200 100", seconds: 1 });
  assert.match(notFile.text, /不是普通文件/);
  // 语法错：只说加载不了，不带出错信息（可能带着文件内容）。
  const broken = join(root, "broken.mjs");
  await fs.writeFile(broken, 'export function step( { "机密内容 abc" }\n');
  const d = desk(t, root, { ran: [`node ${broken}`] });
  const out = await d.run({ policy: `node ${broken}`, live, board: "0 0 200 100", seconds: 1 });
  assert.match(out.text, /程序加载不了/);
  assert.doesNotMatch(out.text, /机密|abc|Unexpected|SyntaxError/);
  assert.deepEqual(d.keys, []);
});
