// dsh-qiao-desktop 看屏把关：密码框那一块不读、按读到的字判断控件露没露出来（lib/sight-guard.js）。
//   cd /Volumes/Work/qiao && node --test scripts/desktop/sight-guard.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { isSecretRow, secretRects, dropSecret, visibleCheck, visibleHit, obscuredClickPoint } = await import(join(PLUGIN, "lib/sight-guard.js"));
const { sightItems, findInSight } = await import(join(PLUGIN, "lib/see.js"));
const { parseTree } = await import(join(PLUGIN, "lib/tree.js"));

/** 一行字：从 x 开始，每个字宽 w、高 h、隔 1（空格字没有框），截图像素。同 see.test.mjs。 */
function line(text, { x = 0, y = 0, w = 20, h = 20 } = {}) {
  const ch = [];
  let at = x;
  for (const c of Array.from(text)) {
    if (/\s/.test(c)) {
      ch.push(null);
      at += w;
      continue;
    }
    ch.push([at, y, w, h]);
    at += w + 1;
  }
  return { t: text, c: 0.9, b: [x, y, at - x, h], ch };
}

const WIN = { x: 100, y: 200, width: 800, height: 600 };

// ── 密码框在哪 ──

test("isSecretRow: Mac secure field (role or subrole), Windows password flag; plain text fields are not", () => {
  assert.equal(isSecretRow({ role: "AXSecureTextField" }), true);
  assert.equal(isSecretRow({ role: "AXTextField", subrole: "AXSecureTextField" }), true);
  assert.equal(isSecretRow({ role: "Edit", isPassword: true }), true);
  assert.equal(isSecretRow({ role: "Edit", IsPassword: "true" }), true);
  assert.equal(isSecretRow({ role: "Edit", flags: new Set(["password"]) }), true);
  assert.equal(isSecretRow({ role: "PasswordBox" }), true);
  // 名字叫「密码」的普通输入框（「密码提示」）不算：只认控件类型。
  assert.equal(isSecretRow({ role: "AXTextField", name: "密码提示" }), false);
  assert.equal(isSecretRow({ role: "AXButton", name: "显示密码" }), false);
  assert.equal(isSecretRow(null), false);
});

test("secretRects: from a parsed tree, screen points → window points with a small pad; fields without a position skipped", () => {
  const tree = parseTree([
    "- [1] AXWindow \"登录\"",
    "  - [2] AXTextField \"账号\" = \"lily\" bounds=[300, 300, 200, 24]",
    "  - [3] AXTextField subrole=AXSecureTextField \"密码\" bounds=[300, 340, 200, 24]",
    "  - [4] AXSecureTextField \"确认密码\"",
    "  - [5] AXButton \"显示密码\" bounds=[502, 340, 24, 24]",
  ].join("\n"));
  assert.deepEqual(secretRects(tree.rows, WIN), [[198, 138, 204, 28]]);
  assert.deepEqual(secretRects([{ role: "Edit", isPassword: true, bounds: [10, 10, 100, 20] }]), [[8, 8, 104, 24]]);
  assert.deepEqual(secretRects([], WIN), []);
});

// ── 去掉密码框里的字 ──

test("dropSecret on an OCR reply: a line mostly inside goes; a line partly inside loses only those characters", () => {
  // 每点 2 像素。密码框窗口里 [200, 140, 200, 24] → 像素 [400, 280, 400, 48]。
  const rects = [[200, 140, 200, 24]];
  const ocr = {
    w: 1600, h: 1200, ms: 40,
    lines: [
      line("账号 lily", { x: 200, y: 200 }),
      line("hunter2", { x: 420, y: 290 }), // 整行在密码框里
      line("请输入您的登录密码 hunter2", { x: 191, y: 290 }), // 前半句在框外，后面的字在框里
    ],
  };
  const out = dropSecret(ocr, rects, 2);
  assert.equal(out.ms, 40);
  assert.equal(out.lines.length, 2);
  assert.equal(out.lines[0], ocr.lines[0]);
  const items = sightItems(out, 2);
  assert.deepEqual(items.map((it) => it.text), ["账号", "lily", "请输入您的登录密码"]);
  // 剩下的那行框只包住留下的字。
  assert.ok(out.lines[1].b[0] + out.lines[1].b[2] <= 400);
  // 原回包没被改。
  assert.equal(ocr.lines.length, 3);
  assert.equal(ocr.lines[2].t, "请输入您的登录密码 hunter2");
});

test("dropSecret on an OCR reply: a line without per-character boxes that touches the field goes whole", () => {
  const rects = [[200, 140, 200, 24]];
  const near = { t: "密码 hunter2", c: 0.9, b: [100, 290, 340, 40] };
  const away = { t: "忘记密码", c: 0.9, b: [400, 600, 80, 40] };
  assert.deepEqual(dropSecret({ w: 1600, h: 1200, lines: [near, away] }, rects, 2).lines, [away]);
});

test("dropSecret on read items: whole item inside goes; partly inside splits around the hidden characters", () => {
  const rects = [[100, 0, 60, 20]];
  // 每点 1 像素：「secret」整段在密码框里；一长串字挨得紧读成一段，中间 f～k 落在框里。
  const items = sightItems({ w: 800, h: 600, lines: [line("用户", { x: 0, y: 40 }), line("secret", { x: 105, y: 0, w: 8 }), line("abcdefghijklmnopqrst", { x: 40, y: 0, w: 10 })] }, 1);
  const out = dropSecret(items, rects);
  assert.ok(!out.some((it) => /secret/.test(it.text)));
  assert.deepEqual(out.filter((it) => it.box[1] === 0).map((it) => it.text), ["abcde", "lmnopqrst"]);
  assert.ok(!("cut" in out.find((it) => it.text === "lmnopqrst")));
  assert.ok(out.some((it) => it.text === "用户"));
  for (const it of out) for (const c of it.chars) if (c.box) assert.ok(!(c.box[0] + c.box[2] / 2 >= 100 && c.box[0] + c.box[2] / 2 <= 160), `${c.c} 在密码框里`);
  // 不在框里的没动。
  assert.equal(out.find((it) => it.text === "用户"), items.find((it) => it.text === "用户"));
});

test("dropSecret: no password field → the very same object back; bad input passes through", () => {
  const ocr = { w: 10, h: 10, lines: [line("保存")] };
  assert.equal(dropSecret(ocr, []), ocr);
  assert.equal(dropSecret(ocr, null), ocr);
  const items = sightItems(ocr, 1);
  assert.equal(dropSecret(items, []), items);
  assert.equal(dropSecret(null, [[0, 0, 1, 1]]), null);
});

test("dropSecret: the text a later name search can find no longer includes what was typed in the field", () => {
  const tree = parseTree([
    "- [1] AXWindow \"登录\"",
    "  - [3] AXSecureTextField \"密码\" bounds=[300, 340, 200, 24]",
  ].join("\n"));
  const rects = secretRects(tree.rows, WIN);
  // 用户点了「显示密码」：明文画在框里（窗口里 [205, 142]，每点 2 像素）。
  const ocr = { w: 1600, h: 1200, lines: [line("Tiger2026", { x: 410, y: 284, w: 16, h: 36 }), line("登录", { x: 400, y: 400 })] };
  const items = sightItems(dropSecret(ocr, rects, 2), 2);
  assert.deepEqual(findInSight(items, "Tiger2026"), []);
  assert.equal(findInSight(items, "登录").length, 1);
});

// ── 露没露出来 ──

/** 窗口里的点直接给读到的字（每点 1 像素）。 */
const read = (...lines) => sightItems({ w: 800, h: 600, lines }, 1);
const btn = (name, b, extra = {}) => ({ role: "AXButton", name, bounds: [b[0] + WIN.x, b[1] + WIN.y, b[2], b[3]], ...extra });

test("visibleCheck: its own label inside its box → shown", () => {
  const row = btn("保存", [100, 100, 80, 30]);
  assert.equal(visibleCheck(row, read(line("保存", { x: 120, y: 105 })), WIN), "shown");
  // 名字被拆成同一行挨着的两段也认（findInSight 的标准）。
  assert.equal(visibleCheck(btn("Give Feedback", [100, 100, 200, 30]), read(line("Give Feedback", { x: 110, y: 105, w: 10 })), WIN), "shown");
  // 输入框：画在框里的是值、占位字。
  assert.equal(visibleCheck({ role: "AXTextField", name: "搜索", placeholder: "搜索联系人", bounds: [WIN.x + 100, WIN.y + 100, 300, 30] }, read(line("搜索联系人", { x: 110, y: 105 })), WIN), "shown");
});

test("visibleCheck: unrelated text that sits inside and spills past its box → covered", () => {
  const row = btn("保存", [100, 100, 80, 30]);
  // 弹层上的一句话横压过按钮。
  assert.equal(visibleCheck(row, read(line("确定要退出吗当前的内容会丢失", { x: 0, y: 105 })), WIN), "covered");
});

test("visibleCheck: nothing read, no name, partial matches, text drawn only inside → unknown (never blocks)", () => {
  const row = btn("保存", [100, 100, 80, 30]);
  // 框里什么都没读到。
  assert.equal(visibleCheck(row, read(line("别处", { x: 400, y: 400 })), WIN), "unknown");
  assert.equal(visibleCheck(row, [], WIN), "unknown");
  // 控件没字（图标按钮）。
  assert.equal(visibleCheck(btn("", [100, 100, 30, 30]), read(line("角标", { x: 100, y: 100 })), WIN), "unknown");
  // 名字只露出一截（截断的长名字）、读错一个字。
  assert.equal(visibleCheck(btn("季度报价单汇总表格", [100, 100, 120, 30]), read(line("季度报价单", { x: 100, y: 105 })), WIN), "unknown");
  assert.equal(visibleCheck(btn("关于本机", [100, 100, 120, 30]), read(line("关王本机", { x: 105, y: 105 })), WIN), "unknown");
  // 树里的名字和画出来的字不一样（英文标识、画的是中文），字整个在框里：不算被盖住。
  assert.equal(visibleCheck(btn("submit-btn", [100, 100, 120, 30]), read(line("提交", { x: 130, y: 105 })), WIN), "unknown");
  // 一个字的角标伸出了框也不算。
  assert.equal(visibleCheck(btn("消息", [100, 100, 30, 30]), read(line("9", { x: 120, y: 95 })), WIN), "unknown");
  // 没有位置。
  assert.equal(visibleCheck({ role: "AXButton", name: "保存" }, read(line("保存")), WIN), "unknown");
});

test("visibleCheck: small swatches with no drawn label stay unknown when nearby text grazes their box (12-20 daily bench)", () => {
  // 缩小到 0.88 倍的画板页：一排 21.4 点的色块（名字在 title 里，块上不画字），块与块之间读出一段「OO」，
  // 擦到块的框、伸出框外，以前四个露着的色块全判成了被盖住。
  const at = (x) => btn("黑色", [x, 195.5, 21.4, 21.4]);
  const graze = [{ text: "OO", box: [60, 196, 8, 21], chars: [{ c: "O", box: [60, 196, 4, 21] }, { c: "O", box: [64, 196, 4, 21] }], conf: 0.5, line: 0 }];
  assert.equal(visibleCheck(at(40.7), graze, WIN), "unknown");
  assert.equal(visibleCheck({ ...at(40.7), name: "红色" }, graze, WIN), "unknown");
  // 字压住了中心也不算：块和一行字差不多高。
  assert.equal(visibleCheck(at(40.7), [{ ...graze[0], text: "确定退出", box: [30, 196, 60, 20] }], WIN), "unknown");
  // 名字只来自悬停提示（title）：块上不画字。
  assert.equal(visibleCheck({ role: "AXButton", name: "", help: "保存", bounds: [WIN.x + 100, WIN.y + 100, 80, 30] }, read(line("确定要退出吗当前的内容会丢失", { x: 0, y: 105 })), WIN), "unknown");
  assert.equal(visibleCheck({ role: "AXButton", name: "保存", help: "保存", bounds: [WIN.x + 100, WIN.y + 100, 80, 30] }, read(line("确定要退出吗当前的内容会丢失", { x: 0, y: 105 })), WIN), "unknown");
  // 只擦到按钮边、没盖住中心也没盖住一大半：不算。
  assert.equal(visibleCheck(btn("保存", [100, 100, 80, 40]), read(line("确定要退出吗当前的内容会丢失", { x: 0, y: 96, h: 14 })), WIN), "unknown");
});

test("visibleCheck: big containers and rows outside the window are not judged", () => {
  const spill = read(line("一句压在上面的很长的话", { x: 0, y: 150 }));
  // 整个列表、分组：名字不画在框里。
  assert.equal(visibleCheck({ role: "AXGroup", name: "侧边栏", bounds: [WIN.x + 10, WIN.y + 140, 60, 30] }, spill, WIN), "unknown");
  assert.equal(visibleCheck(btn("大按钮", [0, 0, 700, 500]), spill, WIN), "unknown");
  // 滚出了窗口：截图里没有它。
  assert.equal(visibleCheck(btn("保存", [100, 900, 80, 30]), read(line("保存", { x: 110, y: 905 })), WIN), "unknown");
});

test("obscuredClickPoint: only shown on what the screen actually shows; the point is the read label's centre in screen points", () => {
  const row = btn("保存", [100, 100, 80, 30]);
  const items = read(line("保存", { x: 120, y: 105 }));
  // 按窗口号截的图（默认）：别的窗口挡着也有它的字，不算证据。
  assert.equal(obscuredClickPoint(row, items, WIN), null);
  assert.deepEqual(obscuredClickPoint(row, items, WIN, { source: "screen" }), { x: WIN.x + 120 + 20.5, y: WIN.y + 105 + 10 });
  assert.equal(obscuredClickPoint(row, read(line("确定要退出吗当前的内容会丢失", { x: 0, y: 105 })), WIN, { source: "screen" }), null);
  assert.equal(obscuredClickPoint(row, [], WIN, { source: "screen" }), null);
  assert.equal(visibleHit(row, items, WIN).state, "shown");
});
