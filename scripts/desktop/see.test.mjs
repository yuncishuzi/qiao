// dsh-qiao-desktop 看屏（视觉层 V1，设计稿 knowledge-base 2026-12-18-qiao-cua-vision-design.md）。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/see.test.mjs
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { sightItems, findInSight, nearMisses, blindItems, sameItem, gridFrom, regrid, cellOf, sightText, numbered, outsideGrid, shownIds, centreOf, foldMinor, shapeItems, withShapes } = await import(join(PLUGIN, "lib/see.js"));
const { createSeer } = await import(join(PLUGIN, "lib/seer.js"));
const { createRunner, createAgentState, printChange, regionOut, regionRect } = await import(join(PLUGIN, "lib/run.js"));
// 块状盘面点完交给包核对（解法包 slot 的 check.mjs）：测试里在本进程跑包的核对，来回都过一遍 JSON，和常驻进程一样。
const patchHost = await import(join(PLUGIN, "lib/patch.mjs"));
const slotPack = await import(join(ROOT, "scripts/desktop/solver-packs/slot/check.mjs"));
const slotMainPack = await import(join(ROOT, "scripts/desktop/solver-packs/slot/main.mjs"));
const packCheck = async (msg) => JSON.parse(JSON.stringify(slotPack.check(JSON.parse(JSON.stringify(msg)), patchHost)));
/** 单元测试：整张图当一块切块交给包取样（和宿主交过去的一样）。 */
const pxOf = (raw, width) => slotPack.pixelsOf({ width, final: true, pixels: { tiles: {}, crops: [patchHost.cropOf(raw, width, [0, 0, width, raw.height * width / raw.width])] } }, patchHost);

// ── 识字结果：按字给框（截图像素），和识字小程序（cmd/qiao-see）回的一样 ──
/** 一行字：从 x 开始，每个字宽 w、高 h，gaps[i] 是第 i 个字后面空多少（空格字没有框）。 */
function line(text, { x = 0, y = 0, w = 20, h = 20, gaps = {} } = {}) {
  const ch = [];
  let at = x;
  Array.from(text).forEach((c, i) => {
    if (/\s/.test(c)) {
      ch.push(null);
      return;
    }
    ch.push([at, y, w, h]);
    at += w + (gaps[i] ?? 1);
  });
  return { t: text, c: 0.9, b: [x, y, at - x, h], ch };
}

test("sightItems: a row of buttons read as one line is split where the gap is wide; words with a normal space stay together", () => {
  // 每点 2 像素：字 20 像素 = 10 点。
  const ocr = { w: 2000, h: 1000, lines: [
    line("通用 外观 通知", { x: 100, y: 40, gaps: { 1: 30, 4: 30 } }),
    line("账户关于", { x: 100, y: 100, gaps: { 1: 16 } }),
    line("Save As", { x: 100, y: 160, w: 10, gaps: { 3: 5 } }),
  ] };
  const items = sightItems(ocr, 2);
  assert.deepEqual(items.map((it) => it.text), ["通用", "外观", "通知", "账户", "关于", "Save As"]);
  const [general] = items;
  assert.deepEqual(general.box, [50, 20, 20.5, 10]);
  // 一排挨得近的按钮：读出了空格、空隙又过了 0.35 个字高，也拆开。
  const close = sightItems({ w: 1000, h: 1000, lines: [line("查看详情 申请退款", { gaps: { 3: 9 } })] }, 1);
  assert.deepEqual(close.map((it) => it.text), ["查看详情", "申请退款"]);
  // 两个汉字中间读出了空格：空得再少也拆开（中文不用空格隔词）；英文词之间的空格不拆。
  const tight = sightItems({ w: 1000, h: 1000, lines: [line("查看详情 申请退款", { gaps: { 3: 2 } }), line("勿扰模式 □", { y: 100, gaps: { 3: 2 } }), line("Don't Send", { y: 200, w: 10, gaps: { 4: 2 } })] }, 1);
  assert.deepEqual(tight.map((it) => it.text), ["查看详情", "申请退款", "勿扰模式", "□", "Don't Send"]);
  // 拆开了整句照样找得到（同一行挨着的几段连起来）。
  const mixed = sightItems({ w: 1000, h: 1000, lines: [line("打开 Safari", { w: 10, gaps: { 1: 2 } })] }, 1);
  assert.deepEqual(mixed.map((it) => it.text), ["打开", "Safari"]);
  assert.equal(findInSight(mixed, "打开 Safari").length, 1);
  // 有一个字没有框（或者个数对不上）：整行当一段，不在缺框的地方断开（缺了「不」的框，不能剩下一个「保存」）。
  const holed = line("不保存", { x: 10, y: 10 });
  holed.ch[0] = null;
  assert.deepEqual(sightItems({ w: 1000, h: 1000, lines: [holed] }, 1).map((it) => it.text), ["不保存"]);
});

test("shapeItems: shapes from the reader get their names from nearby text and become numbered rows with their state", () => {
  // 每点 2 像素。一页设置：勾选框右边是名字；开关名字在一行最左头；输入框左边是名字、里面是占位字；按钮里是字。
  const ocr = {
    w: 1600, h: 1000,
    lines: [
      line("记住密码", { x: 60, y: 40, w: 28, h: 28 }),
      line("自动登录", { x: 60, y: 100, w: 28, h: 28 }),
      line("允许通知", { x: 40, y: 200, w: 28, h: 28 }),
      line("昵称", { x: 40, y: 300, w: 28, h: 28 }),
      line("填写昵称", { x: 160, y: 300, w: 28, h: 28 }),
      line("保存", { x: 60, y: 400, w: 28, h: 28 }),
      line("说明文字", { x: 600, y: 40, w: 28, h: 28 }),
    ],
    shapes: [
      { k: "checkbox", b: [24, 42, 26, 26], on: true },
      { k: "checkbox", b: [24, 102, 26, 26], on: false },
      { k: "switch", b: [700, 194, 76, 44], on: false },
      { k: "input", b: [140, 290, 400, 56], on: null },
      { k: "button", b: [40, 390, 160, 56], on: null },
      { k: "nope", b: [1, 1, 1, 1] },
    ],
  };
  const base = sightItems(ocr, 2);
  const shapes = shapeItems(ocr, 2, base);
  const by = (role, text) => shapes.find((s) => s.role === role && s.text === text);
  assert.equal(shapes.length, 5);
  assert.deepEqual(by("勾选框", "记住密码")?.box, [12, 21, 13, 13]);
  assert.equal(by("勾选框", "记住密码").on, true);
  assert.equal(by("勾选框", "自动登录").on, false);
  assert.equal(by("开关", "允许通知").on, false, "switch label far to the left on the same row");
  assert.equal(by("输入框", "昵称").value, "填写昵称");
  assert.equal(by("按钮", "保存").on, null);
  // 合进读到的字：名字、框里的字不再单写一遍；「说明文字」照样在
  const items = withShapes(base, shapes);
  assert.deepEqual(items.filter((it) => !it.role).map((it) => it.text), ["说明文字"]);
  // 按名字找到的是控件本身（点它点勾选框的中心）
  assert.deepEqual(findInSight(items, "记住密码").map((h) => h.box), [[12, 21, 13, 13]]);
  const text = sightText(numbered(items), null);
  assert.match(text, /#v\d+ 勾选框 "记住密码" 已勾 @/);
  assert.match(text, /#v\d+ 勾选框 "自动登录" 未勾 @/);
  assert.match(text, /#v\d+ 开关 "允许通知" 关 @/);
  assert.match(text, /#v\d+ 输入框 "昵称" @/);
  assert.match(text, /#v\d+ 按钮 "保存" @/);
  // 没有 shapes 的回包（请求没带 shapes）：什么都不加
  assert.deepEqual(shapeItems({ w: 10, h: 10, lines: [] }, 1), []);
  assert.equal(withShapes(base, []), base);
});

test("shapeItems: a checkbox between two labels takes the nearer one; one label goes to one control only; no label → role alone", () => {
  // 「发送诊断数据 ☑ 个性化广告 ☐」挤在一排：名字在左边，每个框取离得近的那段。
  const ocr = {
    w: 1000, h: 200,
    lines: [line("发送诊断数据", { x: 10, y: 10, w: 20, h: 20 }), line("个性化广告", { x: 172, y: 10, w: 20, h: 20 })],
    shapes: [
      { k: "checkbox", b: [138, 12, 16, 16], on: true },
      { k: "checkbox", b: [278, 12, 16, 16], on: false },
      { k: "radio", b: [600, 100, 16, 16], on: false },
    ],
  };
  const shapes = shapeItems(ocr, 1);
  assert.deepEqual(shapes.map((s) => [s.role, s.text, s.on]), [["勾选框", "发送诊断数据", true], ["勾选框", "个性化广告", false], ["单选", "", false]]);
  const text = sightText(numbered(withShapes(sightItems(ocr, 1), shapes)), null);
  assert.match(text, /#v\d+ 单选 未选 @/);
});

test("findInSight: only a whole segment matches, never a part of one (Don't Send, 发送给)", () => {
  const ocr = { w: 1000, h: 1000, lines: [
    line("发送给王小明", { x: 0, y: 0 }),
    line("确定 取消", { x: 0, y: 100, gaps: { 1: 6 } }),
    line("发送", { x: 400, y: 400 }),
    line("Don't Send", { x: 0, y: 600, w: 10 }),
    line("Cancel Order", { x: 0, y: 700, w: 10 }),
  ] };
  const items = sightItems(ocr, 1);
  assert.deepEqual(findInSight(items, "发送").map((h) => h.item.text), ["发送"]);
  const cancel = findInSight(items, "取消");
  assert.equal(cancel.length, 1);
  assert.deepEqual(cancel[0].box, [47, 100, 41, 20]);
  // 包含着的不认：「Don't Send」里的 Send、「Cancel Order」里的 Order、「发送给王小明」里的「王小明」。
  assert.deepEqual(findInSight(items, "Send"), []);
  assert.deepEqual(findInSight(items, "Order"), []);
  assert.deepEqual(findInSight(items, "王小明"), []);
  assert.deepEqual(findInSight(items, ""), []);
  // 只有一个英文字母、数字：不按画面找（表格的列标题 B 不是加粗按钮）。
  assert.deepEqual(findInSight(sightItems({ w: 100, h: 100, lines: [line("B", { x: 10, y: 10 })] }, 1), "B"), []);
  assert.equal(findInSight(sightItems({ w: 100, h: 100, lines: [line("删", { x: 10, y: 10 })] }, 1), "删").length, 1);
});

test("findInSight: segments of one line split apart still match the whole phrase; numbering follows reading order", () => {
  const items = sightItems({ w: 1000, h: 1000, lines: [
    line("Give Feedback", { x: 600, y: 100, w: 10, gaps: { 3: 30 } }),
    line("New Game", { x: 900, y: 98, w: 10 }),
    line("2048", { x: 100, y: 104, w: 10 }),
  ] }, 1);
  assert.deepEqual(items.map((it) => it.text), ["2048", "Give", "Feedback", "New Game"]);
  const hits = findInSight(items, "Give Feedback");
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0].box, [600, 100, 160, 20]);
  assert.deepEqual(numbered(items).map((it) => `${it.id} ${it.text}`), ["v1 2048", "v2 Give", "v3 Feedback", "v4 New Game"]);
});

test("findInSight: a dash read between two characters counts as 一 (上-页 is 上一页); nearMisses picks the lines worth a second read", () => {
  const items = sightItems({ w: 1000, h: 1000, lines: [
    line("上-页 1 2 下-页", { x: 0, y: 0, gaps: { 2: 30, 4: 30, 6: 30 } }),
    line("通用 外观 关王", { x: 0, y: 100, gaps: { 1: 30, 4: 30 } }),
    line("报价单.x×|sx", { x: 0, y: 200, w: 10 }),
  ] }, 1);
  assert.equal(findInSight(items, "下一页").length, 1);
  assert.deepEqual(findInSight(items, "关于"), []);
  // 差一个字的「关王」：整行（三段并起来）拿去重读；差两个字的长名字也算。
  const near = nearMisses(items, "关于");
  assert.deepEqual(near.map((x) => x.item.text), ["关王"]);
  assert.deepEqual(near[0].lineBox, [0, 100, 183, 20]);
  assert.deepEqual(nearMisses(items, "报价单.xlsx").map((x) => x.item.text), ["报价单.x×|sx"]);
  // 差太多、一个字的名字：不挑。
  assert.deepEqual(nearMisses(items, "设置"), []);
  assert.deepEqual(nearMisses(items, "关"), []);
});

test("blindItems: text the tree already has at that place (or anywhere, for rows without a position) is not repeated", () => {
  const items = sightItems({ w: 1000, h: 1000, lines: [line("保存", { x: 10, y: 10 }), line("2048", { x: 300, y: 300 }), line("王小明", { x: 10, y: 500 })] }, 1);
  const rows = [
    { role: "AXButton", name: "保存", bounds: [105, 205, 50, 30] },
    { role: "AXStaticText", name: "", value: "2048", bounds: [900, 900, 40, 20] },
    { role: "AXRow", name: "王小明" },
  ];
  assert.deepEqual(blindItems(items, rows, { x: 100, y: 200 }).map((it) => it.text), ["2048"]);
});

test("sameItem: the same text still about where it was; moved a row, a look-alike next to it, or changed → none", () => {
  const [old] = sightItems({ w: 100, h: 100, lines: [line("删除", { x: 10, y: 10 })] }, 1);
  const same = (lines) => sameItem(old, sightItems({ w: 1000, h: 1000, lines }, 1));
  assert.equal(same([line("删除", { x: 12, y: 13 })])?.text, "删除");
  // 列表往下挪了一行（行距 24）：原处附近的是邻居那一行的「删除」，不认。
  assert.equal(same([line("删除", { x: 10, y: 34 }), line("删除", { x: 10, y: 58 })]), null);
  assert.equal(same([line("删除", { x: 300, y: 300 })]), null);
  assert.equal(same([line("结束", { x: 10, y: 10 })]), null);
});

/** 4×4 的棋盘（2048 那种）：整块底色，16 个格子，有数的格子换颜色、中间画几笔字。 */
function board({ W = 200, H = 200, filled = { "1,1": 2, "2,3": 4 } } = {}) {
  const C = 3;
  const data = Buffer.alloc(W * H * C);
  const put = (x, y, rgb) => data.set(rgb, (y * W + x) * C);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) put(x, y, [187, 173, 160]);
  for (let r = 0; r < 4; r += 1) {
    for (let c = 0; c < 4; c += 1) {
      const x0 = 8 + c * 48;
      const y0 = 8 + r * 48;
      const n = filled[`${r + 1},${c + 1}`];
      for (let y = y0; y < y0 + 40; y += 1) for (let x = x0; x < x0 + 40; x += 1) put(x, y, n ? [238, 228, 218] : [205, 193, 180]);
      if (n) for (let y = y0 + 12; y < y0 + 28; y += 1) for (let x = x0 + 16; x < x0 + 22; x += 1) put(x, y, [119, 110, 101]);
    }
  }
  return { data, width: W, height: H, channels: C };
}

test("gridFrom: a 4×4 board is found from the pixels, empty cells included, with the numbers read inside them", () => {
  // 窗口 400 点宽、像素图 200 宽：一个像素 2 点。数字的字在格子中间。
  const items = sightItems({ w: 400, h: 400, lines: [line("2", { x: 50, y: 50, w: 12, h: 24 }), line("4", { x: 242, y: 146, w: 12, h: 24 })] }, 1);
  const g = gridFrom(board(), 400, items);
  assert.ok(g);
  assert.equal(g.rows, 4);
  assert.equal(g.cols, 4);
  assert.equal(cellOf(g, "格 1,1").text, "2");
  assert.equal(cellOf(g, "格 2,3").text, "4");
  assert.equal(cellOf(g, "格 4,4").text, "");
  assert.deepEqual(cellOf(g, "格 1,1").box, [16, 16, 80, 80]);
  assert.equal(cellOf(g, "格 5,1"), null);
  assert.equal(cellOf(g, "保存"), null);
  const text = sightText(numbered(outsideGrid(items, g)), g);
  assert.match(text, /4 行 × 4 列/);
  assert.match(text, /\n 2 · · ·\n · · 4 ·\n/);
  assert.doesNotMatch(text, /#v1/);
});

/** 同上，但棋盘放在页面上（四周留 pad 像素的页面底色，panel 是 false 时棋盘底板和页面同色、右边留 extra 像素）；
 * hot 里的格子是渐变的底、中间一大块白字（圈不成一整块，认不出是格子）。 */
function hotBoard({ pad = 20, extra = 0, panel = true, hot = () => false } = {}) {
  const W = 200 + 2 * pad + extra;
  const H = 200 + 2 * pad;
  const C = 3;
  const data = Buffer.alloc(W * H * C);
  const put = (x, y, rgb) => data.set(rgb, (y * W + x) * C);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) put(x, y, panel && x >= pad && x < pad + 200 && y >= pad && y < pad + 200 ? [187, 173, 160] : panel ? [250, 248, 239] : [187, 173, 160]);
  for (let r = 0; r < 4; r += 1) {
    for (let c = 0; c < 4; c += 1) {
      const x0 = pad + 8 + c * 48;
      const y0 = pad + 8 + r * 48;
      for (let y = y0; y < y0 + 40; y += 1) {
        for (let x = x0; x < x0 + 40; x += 1) {
          if (!hot(r + 1, c + 1)) put(x, y, [205, 193, 180]);
          else if (x >= x0 + 6 && x < x0 + 34 && y >= y0 + 10 && y < y0 + 30 && (x + y) % 3) put(x, y, [255, 255, 255]);
          else put(x, y, [246, 214 - 3 * (y - y0), 90 - (y - y0)]);
        }
      }
    }
  }
  return { data, width: W, height: H, channels: C };
}

test("gridFrom: a row or column of cells that can't be told from the pixels (shaded, big white numbers) is still part of the board", () => {
  // 像素图 240 宽、窗口 480 点：一个像素 2 点，格子中心在 96、192、288、384 点。
  const at = (r, c, t) => line(t, { x: [96, 192, 288, 384][c - 1] - 12, y: [96, 192, 288, 384][r - 1] - 12, w: 24, h: 24 });
  const col = gridFrom(hotBoard({ hot: (r, c) => c === 4 }), 480, sightItems({ w: 480, h: 480, lines: [at(1, 4, "512"), at(2, 4, "256"), at(4, 4, "32")] }, 1));
  assert.equal(`${col?.rows}x${col?.cols}`, "4x4");
  assert.deepEqual([1, 2, 3, 4].map((r) => cellOf(col, `格 ${r},4`).text), ["512", "256", "", "32"]);
  assert.equal(cellOf(col, "格 1,1").text, "");
  const row = gridFrom(hotBoard({ hot: (r) => r === 1 }), 480, sightItems({ w: 480, h: 480, lines: [at(1, 1, "32"), at(1, 4, "256")] }, 1));
  assert.equal(`${row?.rows}x${row?.cols}`, "4x4");
  assert.deepEqual([1, 2, 3, 4].map((c) => cellOf(row, `格 1,${c}`).text), ["32", "", "", "256"]);
  // 格子周围是整窗同色的背景（不是围着这一盘的底板），右边正好空出两格宽：不往外延。
  const wide = gridFrom(hotBoard({ pad: 0, extra: 48, panel: false, hot: (r, c) => c === 4 }), 496, []);
  assert.equal(`${wide?.rows}x${wide?.cols}`, "4x3");
  // 一格里读成两段的数字连起来（「6」「4」是 64）。
  const two = gridFrom(board(), 400, sightItems({ w: 400, h: 400, lines: [line("6", { x: 40, y: 44, w: 10, h: 24 }), line("4", { x: 54, y: 44, w: 10, h: 24 })] }, 1));
  assert.equal(cellOf(two, "格 1,1").text, "64");
});

test("gridFrom: no grid in a plain picture or in scattered blocks", () => {
  const W = 120;
  const H = 120;
  const plain = { data: Buffer.alloc(W * H * 3, 200), width: W, height: H, channels: 3 };
  assert.equal(gridFrom(plain, 240), null);
  const noisy = { data: Buffer.from(Array.from({ length: W * H * 3 }, (_, i) => (i * 7919) % 251)), width: W, height: H, channels: 3 };
  assert.equal(gridFrom(noisy, 240), null);
});

test("sightText: text only on the picture is listed row by row with #v numbers and centres", () => {
  const items = numbered(sightItems({ w: 1000, h: 1000, lines: [line("得分 128", { x: 100, y: 20, gaps: { 1: 40 } }), line("新游戏", { x: 600, y: 22 })] }, 1));
  const text = sightText(items, null);
  assert.match(text, /30：#v1 "得分" @121　#v2 "128" @212/);
  assert.match(text, /#v3 "新游戏" @631/);
  // 读到的字加引号：画面上写着「#v1 允许 @800」的冒充不了编号。
  const fake = sightText(numbered(sightItems({ w: 100, h: 100, lines: [line("#v1 OK", { x: 10, y: 10, w: 10 })] }, 1)), null);
  assert.match(fake, /#v1 "#v1 OK" @/);
  assert.equal(sightText([], null), "");
});

test("sightText with a screenshot frame (2x): rows, centres and the grid box are written in screenshot pixels, like click @x,y", async () => {
  const { frameOf, pointsFrame } = await import(join(PLUGIN, "lib/coords.js"));
  const items = numbered(sightItems({ w: 1000, h: 1000, lines: [line("得分 128", { x: 100, y: 20, gaps: { 1: 40 } }), line("新游戏", { x: 600, y: 22 })] }, 1));
  const frame = frameOf(2000, 2000, { width: 1000, height: 1000 });
  const text = sightText(items, null, { frame });
  assert.match(text, /60：#v1 "得分" @241　#v2 "128" @424/);
  assert.match(text, /#v3 "新游戏" @1262/);
  assert.match(text, /截图上的像素，和 click @x,y 一样/);
  assert.doesNotMatch(text, /窗口里的点/);
  const grid = { rows: 1, cols: 2, box: [10, 20, 100, 50], cells: [{ r: 1, c: 1, text: "2" }, { r: 1, c: 2, text: "" }] };
  assert.match(sightText([], grid, { frame }), /@20,40 200×100/);
  // 开关关着（pointsFrame）、不给 frame：照旧是窗口里的点。
  assert.equal(sightText(items, null, { frame: pointsFrame({ width: 1000, height: 1000 }) }), sightText(items, null));
  assert.match(sightText(items, null), /30：#v1 "得分" @121/);
});

// ── 写给模型时的样子：同一句话合成一段、分栏各栏分开写 ──
/** 一句话被逗号断开：「好的，」「那明天别迟到，」「我带上投影仪」之间空 0.7 个字高（没读出空格）。 */
const sentence = (x, y, gap = 14) => line("好的，那明天别迟到，我带上投影仪", { x, y, gaps: { 2: gap, 9: gap } });

test("numbered: pieces of one sentence split by a small gap become one #v; a time far to the right and a read space stay apart", () => {
  const items = sightItems({ w: 2000, h: 1000, lines: [sentence(20, 20), line("21:05", { x: 600, y: 20, w: 10 }), line("勿扰模式 □", { x: 20, y: 100, gaps: { 3: 2 } })] }, 1);
  // 找字用的段照旧是断开的。
  assert.deepEqual(items.filter((it) => it.box[1] === 20).map((it) => it.text), ["好的，", "那明天别迟到，", "我带上投影仪", "21:05"]);
  const shown = numbered(items);
  assert.deepEqual(shown.map((it) => `${it.id} ${it.text}`), ["v1 好的，那明天别迟到，我带上投影仪", "v2 21:05", "v3 勿扰模式", "v4 □"]);
  const [merged] = shown;
  assert.equal(merged.parts.length, 3);
  assert.deepEqual(merged.box, [20, 20, items[2].box[0] + items[2].box[2] - 20, 20]);
  assert.match(sightText(shown, null), /30：#v1 "好的，那明天别迟到，我带上投影仪" @\d+　#v2 "21:05" @6\d\d/);
  // 接缝两边都不是标点的不合：挨着的两个按钮（「账户」「关于」「Cancel」「OK」）、两个英文词，各是各的 #v。
  const two = (l) => numbered(sightItems({ w: 1000, h: 1000, lines: [l] }, 1)).map((it) => it.text);
  assert.deepEqual(two(line("账户关于", { x: 100, y: 100, gaps: { 1: 16 } })), ["账户", "关于"]);
  assert.deepEqual(two(line("CancelOK", { x: 100, y: 100, w: 10, gaps: { 5: 16 } })), ["Cancel", "OK"]);
  assert.deepEqual(two(line("GiveFeedback", { w: 10, h: 20, gaps: { 3: 15 } })), ["Give", "Feedback"]);
  // 标签后面跟着提交、发送一类的按钮：在逗号处断开也不合（合起来点的不是那个按钮，防重复点也认不出它）。
  assert.deepEqual(two(line("合计：¥99，提交订单", { x: 100, y: 100, gaps: { 6: 14 } })), ["合计：¥99，", "提交订单"]);
  // 跟在提示后面的链接、按钮（不在句中逗号处、后一段短又不以标点结尾、像删除的）：不合，点它点在它自己身上。
  const tails = [["项：删除", 1], ["加载失败，重试", 4], ["文件已移到废纸篓。撤销", 8], ["消息已撤回，重新编辑", 5], ["登录已过期，重新登录", 5], ["已选中，删除所选的全部文件", 3]];
  for (const [t, at] of tails) assert.equal(two(line(t, { x: 100, y: 100, gaps: { [at]: 14 } })).length, 2, t);
  // 后一段够长、在逗号后面，但像链接（动作词开头、以 › 结尾）：也不合。
  const links = [["网络异常，点击重新加载", 4], ["订单已发货，查看物流详情", 5], ["订单已发货，查看详情›", 5], ["存储空间不足，清理存储空间", 6], ["版本过低，前往应用商店更新", 4], ["密码错误，忘记密码？", 4], ["客服暂时不在，详细说明›", 6]];
  for (const [t, at] of links) assert.equal(two(line(t, { x: 100, y: 100, gaps: { [at]: 14 } })).length, 2, t);
  // 句中逗号后面是一整句：合（「去」开头的只有「去年」这类正文合）。
  assert.deepEqual(two(line("网络不可用，请检查网络设置。", { x: 100, y: 100, gaps: { 5: 14 } })), ["网络不可用，请检查网络设置。"]);
  assert.deepEqual(two(line("本月销售额上涨，去年同期只有一半", { x: 100, y: 100, gaps: { 7: 14 } })), ["本月销售额上涨，去年同期只有一半"]);
  assert.equal(two(line("还没有开启通知，去设置开启通知", { x: 100, y: 100, gaps: { 7: 14 } })).length, 2);
  assert.equal(two(line("资料不完整，去完善个人资料", { x: 100, y: 100, gaps: { 5: 14 } })).length, 2);
  // 合成的段写给模型时按几段放宽（每段 30 字，最多 90 字），后半句不丢。
  const long = "明天上午十点在三楼大会议室开会，请大家提前准备好二季度的销售报告，记得带上电脑和充电器";
  const longText = sightText(numbered(sightItems({ w: 2000, h: 200, lines: [line(long, { x: 20, y: 20, gaps: { 15: 14, 32: 14 } })] }, 1)), null);
  assert.match(longText, new RegExp(`#v1 "${long}"`));
  // 认同一段：合成的一段几段都还在原处才算，框是并起来的；挪走了一段就不认。
  assert.deepEqual(sameItem(merged, items)?.box, merged.box);
  assert.equal(sameItem(merged, items.filter((it) => it.text !== "我带上投影仪")), null);
  // 再读一次切法变了（第一个逗号后的空没拆开）：按同一行连起来的整句认，还在原处就点并起来的中心。
  const reread = sightItems({ w: 2000, h: 1000, lines: [line("好的，那明天别迟到，我带上投影仪", { x: 20, y: 20, gaps: { 2: 11, 9: 14 } })] }, 1);
  assert.equal(reread.length, 2);
  assert.deepEqual(sameItem(merged, reread)?.box, [20, 20, 358, 20]);
  // 整句挪远了不认。
  assert.equal(sameItem(merged, sightItems({ w: 2000, h: 1000, lines: [line("好的，那明天别迟到，我带上投影仪", { x: 20, y: 200, gaps: { 2: 11, 9: 14 } })] }, 1)), null);
  // 整句、其中一段都找得到。
  assert.equal(findInSight(items, "好的，那明天别迟到，我带上投影仪").length, 1);
  assert.equal(findInSight(items, "那明天别迟到").length, 1);
});

/** 两栏：左边会话列表（名字 + 靠右的时间，下一排预览），右边聊天（左边对方、右边自己），排的高低错开。 */
function twoPanes() {
  const lines = [];
  const people = ["王小明", "产品讨论群", "李娜", "文件传输助手", "张伟", "刘洋", "陈静"];
  people.forEach((name, i) => {
    lines.push(line(name, { x: 20, y: 20 + i * 70 }));
    lines.push(line("21:0" + i, { x: 220, y: 20 + i * 70, w: 10 }));
    lines.push(line("最近一条消息", { x: 20, y: 50 + i * 70 }));
  });
  const msgs = [["收到，我看一下", 900], ["第三页的数据需要再核对一下", 320], ["好的，哪一部分", 960], ["二季度的销售额好像少算了", 320], ["我查一下原始表", 940], ["辛苦了", 320], ["八点半楼下见", 320]];
  msgs.forEach(([t, x], i) => lines.push(line(t, { x, y: 35 + i * 66 })));
  return lines;
}

test("sightText: a list pane and a chat pane side by side are written as two blocks, never mixed into one row", async () => {
  const shown = numbered(sightItems({ w: 1280, h: 800, lines: twoPanes() }, 1));
  const text = sightText(shown, null);
  const blocks = text.split(/\n\s*【x /).slice(1);
  assert.equal(blocks.length, 2, text);
  assert.match(blocks[0], /^20–274】/);
  assert.match(blocks[1], /^320–1106】/);
  // 左栏只有会话列表，右栏只有聊天；编号按写出来的顺序：左栏写完再写右栏。
  assert.match(blocks[0], /"王小明".*"21:00"/);
  assert.doesNotMatch(blocks[0], /收到|第三页/);
  assert.doesNotMatch(blocks[1], /王小明|21:0/);
  assert.deepEqual(shown.slice(0, 3).map((it) => it.text), ["王小明", "21:00", "最近一条消息"]);
  assert.equal(shown[21].text, "收到，我看一下");
  // 栏里的排照旧带 y、每段带 @x；有 frame 时栏的范围也换成截图像素。
  assert.match(blocks[1], /\n {2}45：#v22 "收到，我看一下" @973/);
  assert.match(text, /分成几栏的各栏分开写/);
  const { frameOf } = await import(join(PLUGIN, "lib/coords.js"));
  const shot = sightText(shown, null, { frame: frameOf(2560, 1600, { width: 1280, height: 800 }) });
  assert.match(shot, /【x 40–548】[\s\S]*【x 640–2212】/);
});

test("sightText: two panes split even when the chat has only a few messages (one mixed row is enough; the title row on top doesn't count)", () => {
  const lines = [line("王小明", { x: 20, y: 10 }), line("王小明", { x: 340, y: 10 })];
  ["王小明", "李娜", "产品周会", "刘洋", "陈静", "赵磊", "孙悦"].forEach((n, i) => {
    lines.push(line(n, { x: 20, y: 60 + i * 66 }), line("10:2" + i, { x: 220, y: 60 + i * 66, w: 10 }), line("最近一条消息" + i, { x: 20, y: 90 + i * 66 }));
  });
  // 右边只有 3 条消息，其中「行，别迟到」和左边「最近一条消息」同一高度。
  lines.push(line("明天的会改到下午三点", { x: 340, y: 120 }), line("好的我把投影仪也带上", { x: 900, y: 170 }), line("行别迟到", { x: 340, y: 222 }));
  const text = sightText(numbered(sightItems({ w: 1280, h: 800, lines }, 1)), null);
  assert.equal((text.match(/【x /g) ?? []).length, 2, text);
  for (const ln of text.split("\n")) assert.ok(!(/最近一条消息/.test(ln) && /别迟到|下午三点/.test(ln)), ln);
});

test("sightText: real two-pane service desk frames — no written row holds both a conversation-list item and a chat item", async () => {
  const { readFileSync } = await import("node:fs");
  for (const name of ["two-pane-a.json", "two-pane-b.json"]) {
    const { ocr, dpr, window: [W, H], regions } = JSON.parse(readFileSync(join(ROOT, "scripts/desktop/see-frames", name), "utf8"));
    const inBox = (b, [x, y]) => x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3];
    const shown = numbered(blindItems(sightItems(ocr, dpr), [], { x: 0, y: 0, width: W, height: H }));
    const by = new Map(shown.map((it) => [it.id, it]));
    const text = sightText(shown, null);
    assert.match(text, /【x /, name);
    for (const ln of text.split("\n")) {
      const where = new Set([...ln.matchAll(/#(v\d+) /g)].map((m) => {
        const c = centreOf(by.get(m[1]).box);
        return inBox(regions.list, c) ? "list" : inBox(regions.chat, c) ? "chat" : "other";
      }));
      assert.ok(!(where.has("list") && where.has("chat")), `${name}: ${ln}`);
    }
  }
});

test("sightText: a conversation list's times and unread counts stay on their names' rows, never a column of their own", async () => {
  const { readFileSync } = await import("node:fs");
  const { ocr, dpr, window: [W, H] } = JSON.parse(readFileSync(join(ROOT, "scripts/desktop/see-frames/list-times.json"), "utf8"));
  const shown = numbered(blindItems(sightItems(ocr, dpr), [], { x: 0, y: 0, width: W, height: H }));
  const text = sightText(shown, null);
  assert.match(text, /【x /);
  assert.match(text, /#v\d+ "橘子汽水" @\d+　#v\d+ "14:10" @\d+/);
  assert.match(text, /#v\d+ "晚风吹过" @\d+　#v\d+ "14:21" @\d+/);
  // 没有哪一栏里只剩时间、数字、单字。
  const blocks = text.split(/\n *【[^\n]*\n/).slice(1).map((b) => [...b.matchAll(/#v\d+ "([^"]*)"/g)].map((m) => m[1]));
  for (const b of blocks) assert.ok(b.some((t) => !/^(?:.|[\d:.+ ]+)$/u.test(t)), b.join(" "));
  assert.deepEqual([...shownIds(shown)].sort(), shown.filter((it) => text.includes(`#${it.id} `)).map((it) => it.id).sort());
});

/** 一段字：从 x 起（right 时 x 是右边），汉字宽 h、字母数字 0.6h；who 是它属于谁（哪个会话、聊天、日历）。 */
function seg(text, x, y, h, who, { right = false } = {}) {
  const ws = Array.from(text).map((c) => (/[\x00-\x7f]/.test(c) ? Math.round(h * 0.6) : h));
  const width = ws.reduce((a, b) => a + b + 1, 0) - 1;
  const x0 = right ? x - width : x;
  const ch = [];
  let at = x0;
  Array.from(text).forEach((c, i) => {
    ch.push([at, y, ws[i], h]);
    at += ws[i] + 1;
  });
  return { t: text, c: 0.95, b: [x0, y, at - x0, h], ch, who };
}

/** 写出来的每一排里，有没有哪一段和同排的别的段都不是同一个人的（「表头」不算）。 */
function strayInRows(lines, W = 1280, H = 800) {
  const shown = numbered(blindItems(sightItems({ w: W, h: H, lines }, 1), [], { x: 0, y: 0, width: W, height: H }));
  const by = new Map(shown.map((it) => [it.id, it]));
  const whoOf = (it) => {
    const [cx, cy] = centreOf(it.box);
    return lines.find((l) => cx >= l.b[0] - 0.5 && cx <= l.b[0] + l.b[2] + 0.5 && cy >= l.b[1] - 0.5 && cy <= l.b[1] + l.b[3] + 0.5)?.who ?? "?";
  };
  const text = sightText(shown, null);
  const wrong = [];
  for (const ln of text.split("\n")) {
    const its = [...ln.matchAll(/#(v\d+) /g)].map((m) => by.get(m[1]));
    for (const it of its) if (its.length > 1 && whoOf(it) !== "表头" && !its.some((x) => x !== it && whoOf(x) === whoOf(it))) wrong.push(`${it.text}（${whoOf(it)}）：${ln.trim()}`);
  }
  return { text, wrong };
}

const NAMES12 = ["王小明", "产品讨论群", "李娜", "文件传输助手", "张伟", "刘洋", "陈静", "项目周会", "赵磊", "孙悦", "周婷", "吴昊"];
const PREV12 = ["好的，明天上午十点见", "[图片]", "收到", "方案我改完了，你看一下", "晚上一起吃饭吗", "合同已经发你邮箱了", "这个需求下周再说", "哈哈哈", "会议纪要", "谢谢", "在吗", "OK"];
const MSGS14 = ["你好，在吗", "在的，有什么事", "上次说的那个方案怎么样了", "我已经改完了，发你邮箱了", "好的我看一下", "第三页的数据需要再核对一下", "二季度的销售额好像少算了", "我查一下原始表", "辛苦了", "没事", "明天几点开会", "十点，三楼会议室", "收到", "好"];
function listThenChat({ timeDy, chatGap, chatTop, badge = [] }) {
  const lines = [];
  for (let i = 0; i < 10; i += 1) {
    const top = 70 + i * 68;
    const who = `会话${i}`;
    lines.push(seg(NAMES12[i], 16, top + 14, 14, who));
    lines.push(seg(`${10 + i}:${String((i * 7) % 60).padStart(2, "0")}`, 286, top + 15.5 + timeDy, 11, who, { right: true }));
    lines.push(seg(PREV12[i], 16, top + 38, 12, who));
    if (badge.includes(i)) lines.push(seg(String((i % 3) * 4 + 1), 286, top + 39, 10, who, { right: true }));
  }
  lines.push(seg("王小明", 321, 20, 16, "聊天"));
  for (let y = chatTop, k = 0; y + 20 < 740; y += chatGap, k += 1) {
    const t = MSGS14[k % MSGS14.length];
    lines.push(seg(t, k % 3 === 1 ? 1210 - Array.from(t).length * 14 : 371, y, 14, "聊天"));
  }
  return lines;
}

test("sightText: a list's times are written back only onto their own conversation's row — never onto chat lines, the next list, or from a wide block", () => {
  // 会话列表在左、聊天在右，时间比名字低几点（被缝隔开成一栏）：时间只写回左边列表，不写到聊天那几排。
  for (const page of [listThenChat({ timeDy: 4, chatGap: 16, chatTop: 70 }), listThenChat({ timeDy: 7, chatGap: 16, chatTop: 77, badge: [0, 1, 3, 4, 6, 7, 9] })]) {
    const { text, wrong } = strayInRows(page);
    assert.deepEqual(wrong, [], text);
  }
  // 两个列表并排（排队中 | 当前咨询），左边列表的时间和右边列表的名字一样高：时间不写到右边会话那一排。
  const two = [seg("排队中", 32, 30, 16, "表头"), seg("当前咨询", 356, 30, 16, "表头")];
  for (const [side, x0, shift] of [["左", 20, 0], ["右", 336, 4]]) {
    for (let i = 0; i < 9; i += 1) {
      const nameY = 92 + i * 56 + shift;
      const who = `${side}${i}`;
      two.push(seg(NAMES12[(i + (side === "右" ? 5 : 0)) % 12], x0 + 12, nameY, 14, who));
      two.push(seg(`${10 + i}:${side === "左" ? "05" : "40"}`, x0 + 288, nameY + 5.5, 11, who, { right: true }));
      two.push(seg(PREV12[(i + (side === "右" ? 3 : 0)) % 12], x0 + 12, nameY + 24, 12, who));
    }
  }
  const twoOut = strayInRows(two);
  assert.deepEqual(twoOut.wrong, [], twoOut.text);
  // 日历列表 + 一整块月历（只有数字和星期）：月历不是窄栏，不写进左边那几排。
  const cal = [];
  ["我的日历", "工作", "家庭", "节假日", "生日", "提醒事项", "订阅的日历", "共享日历", "团队周会", "项目节点", "出差", "健身"].forEach((t, i) => cal.push(seg(t, 24, 90 + i * 28, 13, t)));
  cal.push(seg("2026年12月", 300, 40, 18, "月历"));
  ["日", "一", "二", "三", "四", "五", "六"].forEach((t, j) => cal.push(seg(t, 300 + j * 130, 76, 12, "月历")));
  for (let r = 0; r < 5; r += 1) for (let j = 0; j < 7; j += 1) if (r * 7 + j - 1 >= 1 && r * 7 + j - 1 <= 31) cal.push(seg(String(r * 7 + j - 1), 300 + j * 130, 100 + r * 80, 13, "月历"));
  const calOut = strayInRows(cal);
  assert.deepEqual(calOut.wrong, [], calOut.text);
});

/** 直接排好的版：一栏一栏，每栏是 [字, x, y, 宽] 的段（字高 12）。 */
function colsOf(...cols) {
  const it = ([text, x, y, w]) => ({ text, box: [x, y, w, 12] });
  return [{ cols: cols.map((segs) => {
    const items = segs.map(it);
    const rows = [];
    for (const a of [...items].sort((p, q) => p.box[1] - q.box[1])) {
      const last = rows[rows.length - 1];
      if (last && Math.abs(last.y - (a.box[1] + 6)) <= 6) last.items.push(a);
      else rows.push({ y: a.box[1] + 6, h: 12, items: [a] });
    }
    const x0 = Math.min(...items.map((a) => a.box[0]));
    return { x0, x1: Math.max(...items.map((a) => a.box[0] + a.box[2])), parts: [{ rows }] };
  }) }];
}
/** 排完以后每一排的字（栏用 | 隔开）。 */
function rowsText(layout) {
  const walk = (l) => l.map((p) => (p.rows ? p.rows.map((r) => r.items.map((x) => x.text).join(" ")).join(" / ") : p.cols.map((c) => `[${walk(c.parts)}]`).join(" | "))).join(" / ");
  return walk(layout);
}

test("sightText: a day view's hour labels are not written onto the calendar list's rows (empty day, or events a few points lower)", () => {
  const SIDE = ["我的日历", "工作", "家庭", "节假日", "生日", "提醒事项", "订阅的日历", "共享日历", "团队周会", "项目节点", "出差", "健身", "读书会", "其他"];
  const EV = ["产品评审会", "和设计对一下首页", "午饭", "客户电话回访", "周报", "代码评审", "面试", "部门例会", "健身", "读书"];
  // 空的一天：左边日历列表（行距 32），钟点每 40 一个，右边没有日程。
  const empty = [];
  SIDE.forEach((t, i) => empty.push(seg(t, 20, 80 + i * 32, 13, `side${i}`)));
  for (let i = 0; i < 12; i += 1) empty.push(seg(`${8 + i}:00`, 200, 60 + i * 40, 11, `h${i}`, { right: true }));
  const a = strayInRows(empty);
  assert.deepEqual(a.wrong, [], a.text);
  // 有日程、日程的字比钟点低 7 点（钟点每 30 一个）。
  const busy = [];
  SIDE.forEach((t, i) => busy.push(seg(t, 20, 80 + i * 32, 13, `side${i}`)));
  for (let i = 0; i < 12; i += 1) {
    busy.push(seg(`${8 + i}:00`, 200, 60 + i * 30, 11, `h${i}`, { right: true }));
    busy.push(seg(EV[i % EV.length], 240, 67 + i * 30, 13, `h${i}`));
  }
  const b = strayInRows(busy);
  assert.deepEqual(b.wrong, [], b.text);
});

test("sightText: hour labels and ranks stay off the side list's rows whatever way they are written (上午8:00, 8AM, a 全天 line on top, 1. 2. 3.)", () => {
  const SIDE = ["我的日历", "工作", "家庭", "节假日", "生日", "提醒事项", "订阅的日历", "共享日历", "团队周会", "项目节点", "出差", "健身", "读书会", "其他"];
  const day = (label, { sideGap = 32, hourGap = 40, head = null } = {}) => {
    const page = [];
    SIDE.forEach((t, i) => page.push(seg(t, 20, 80 + i * sideGap, 13, `side${i}`)));
    for (let i = 0; i < 12; i += 1) page.push(seg(label(8 + i), 200, 60 + i * hourGap, 11, `h${i}`, { right: true }));
    if (head) page.push(seg(head, 200, 30, 11, "表头", { right: true }));
    return page;
  };
  const ranking = (label) => {
    const MENU = ["首页", "排行榜", "我的关注", "消息", "设置", "帮助", "关于", "反馈", "退出"];
    const PEOPLE = ["王小明", "李娜", "张伟", "刘洋", "陈静", "赵磊", "孙悦", "周婷", "吴昊", "郑凯"];
    const page = [];
    MENU.forEach((t, i) => page.push(seg(t, 20, 90 + i * 20, 14, `side${i}`)));
    for (let i = 0; i < 10; i += 1) {
      // 名次比名字高 7 点（两行的一项里名次竖着居中）。
      page.push(seg(label(i + 1), 200, 80 + i * 24, 13, `r${i}`, { right: true }));
      page.push(seg(PEOPLE[i], 240, 87 + i * 24, 14, `r${i}`));
      page.push(seg(`${99 - i * 3}分`, 600, 87 + i * 24, 14, `r${i}`));
    }
    return page;
  };
  const pages = {
    "上午8:00": day((h) => (h < 12 ? `上午${h}:00` : `下午${h === 12 ? 12 : h - 12}:00`)),
    "8AM": day((h) => (h < 12 ? `${h}AM` : h === 12 ? "12PM" : `${h - 12}PM`)),
    "顶上一行「全天」": day((h) => `${h}:00`, { sideGap: 20, hourGap: 24, head: "全天" }),
    "名次 1 2 3": ranking((n) => String(n)),
    "名次 1. 2. 3.": ranking((n) => `${n}.`),
  };
  for (const [name, page] of Object.entries(pages)) {
    const { text, wrong } = strayInRows(page);
    assert.deepEqual(wrong, [], `${name}\n${text}`);
  }
});

test("foldMinor: each limit on writing a narrow column back holds on its own", () => {
  const names = (x, y0, list) => list.map((t, i) => [t, x, y0 + i * 60, 48]);
  const times = (x, y0, n) => Array.from({ length: n }, (_, i) => [`1${i}:05`, x, y0 + i * 60, 30]);
  // 时间和左边的名字同一排、右边没有：写回左边那排，不分栏了。
  assert.equal(rowsText(foldMinor(colsOf(names(20, 100, ["王小明", "李娜", "张伟", "刘洋"]), times(240, 100, 4)))), "王小明 10:05 / 李娜 11:05 / 张伟 12:05 / 刘洋 13:05");
  // 时间只和右边那栏同一排（左边的名字高低对不上）：不往右写，留着单成一栏。
  const right = rowsText(foldMinor(colsOf(names(20, 130, ["王小明", "李娜", "张伟", "刘洋"]), times(240, 100, 4), names(320, 100, ["你好", "在的", "好的", "收到"]))));
  assert.equal(right.split(" | ").length, 3, right);
  // 左右两边都和时间同一排：分不清是谁的，留着。
  const both = rowsText(foldMinor(colsOf(names(20, 100, ["王小明", "李娜", "张伟", "刘洋"]), times(240, 100, 4), names(320, 100, ["你好", "在的", "好的", "收到"]))));
  assert.equal(both.split(" | ").length, 3, both);
  // 同一排左边的字隔得太远（20 个字高以外）：时间单起一排，不挂到那排上。
  assert.equal(rowsText(foldMinor(colsOf([["王小明", 20, 100, 48], ["李娜", 20, 160, 48], ["张伟", 20, 220, 48], ["好的我看一下", 20, 280, 72]], [["10:05", 520, 100, 30], ["11:05", 520, 160, 30], ["12:05", 520, 220, 30], ["13:05", 520, 280, 30]]))).includes("好的我看一下 13:05"), false);
  // 那一排左边已经混着隔得很远的别处的字（聊天的一句）、紧挨着才是名字：时间不再往这排上添。
  const mixed = rowsText(foldMinor(colsOf([["王小明", 20, 100, 48], ["李娜", 20, 160, 48], ["上次说的那个方案", 20, 220, 96], ["张伟", 420, 220, 24], ["刘洋", 20, 280, 24]], [["10:05", 480, 100, 30], ["11:05", 480, 160, 30], ["12:05", 480, 220, 30], ["13:05", 480, 280, 30]])));
  assert.ok(!mixed.includes("张伟 12:05"), mixed);
  // 头像只往右写：右边有名字的写进名字那排；只有左边有栏的留着。
  const av = (x) => ["王", "李", "张", "刘"].map((t, i) => [t, x, 100 + i * 60, 12]);
  assert.equal(rowsText(foldMinor(colsOf(names(20, 100, ["你好啊", "在的", "好的", "收到"]), av(300), names(330, 100, ["王小明", "李娜", "张伟", "刘洋"])))).split(" | ").length, 2);
  assert.match(rowsText(foldMinor(colsOf(names(20, 100, ["你好啊", "在的", "好的", "收到"]), av(300), names(330, 100, ["王小明", "李娜", "张伟", "刘洋"])))), /王 王小明/);
  assert.equal(rowsText(foldMinor(colsOf(names(20, 100, ["你好啊", "在的", "好的", "收到"]), av(300)))).split(" | ").length, 2);
  // 宽的一整块数字（月历）不算窄栏。
  const month = Array.from({ length: 4 }, (_, r) => Array.from({ length: 7 }, (_, j) => [String(r * 7 + j + 1), 300 + j * 130, 100 + r * 60, 14])).flat();
  assert.equal(rowsText(foldMinor(colsOf(names(20, 100, ["工作", "家庭", "节假日", "生日"]), month))).split(" | ").length, 2);
  // 每排三段以上的也不算窄栏。
  const three = Array.from({ length: 4 }, (_, r) => [["1", 240, 100 + r * 60, 8], ["2", 252, 100 + r * 60, 8], ["3", 264, 100 + r * 60, 8]]).flat();
  assert.equal(rowsText(foldMinor(colsOf(names(20, 100, ["工作", "家庭", "节假日", "生日"]), three))).split(" | ").length, 2);
  // 顶上带一个栏名的时间栏也写回（栏名跟着左边的栏名）；栏名多于一个、或者统共不到 4 段还带字的，不算。
  const headed = rowsText(foldMinor(colsOf([["名字", 20, 40, 24], ...names(20, 100, ["王小明", "李娜", "张伟", "刘洋"])], [["时间", 240, 40, 24], ...times(240, 100, 4)])));
  assert.equal(headed, "名字 时间 / 王小明 10:05 / 李娜 11:05 / 张伟 12:05 / 刘洋 13:05");
  const twoHeads = rowsText(foldMinor(colsOf([["名字", 20, 40, 24], ...names(20, 100, ["王小明", "李娜", "张伟", "刘洋"])], [["时间", 240, 40, 24], ["备注", 240, 70, 24], ...times(240, 100, 4)])));
  assert.equal(twoHeads.split(" | ").length, 2, twoHeads);
  const short = rowsText(foldMinor(colsOf(names(20, 100, ["王小明", "李娜", "张伟"]), [["备注", 240, 100, 24], ["3", 240, 160, 8], ["5", 240, 220, 8]])));
  assert.equal(short.split(" | ").length, 2, short);
  // 每排两段、但两段隔得很开（栏宽过了 8 个字高）：也不算窄栏。
  const wide = Array.from({ length: 4 }, (_, r) => [[String(r + 12), 240, 100 + r * 60, 14], [String(r + 40), 400, 100 + r * 60, 14]]).flat();
  assert.equal(rowsText(foldMinor(colsOf(names(20, 100, ["工作", "家庭", "节假日", "生日"]), wide))).split(" | ").length, 2);
  // 只有一处对得上（不到一半）：不写回。
  const half = rowsText(foldMinor(colsOf(names(20, 100, ["王小明", "李娜", "张伟", "刘洋"]), [["10:05", 240, 100, 30], ["11:05", 240, 190, 30], ["12:05", 240, 250, 30], ["13:05", 240, 310, 30]])));
  assert.equal(half.split(" | ").length, 2, half);
  // 旁边那栏自己也只有一段正经的字（「合计」带一列数）：不算名字那栏，不往里写。
  const sum = [["合计", 20, 100, 24], ...[160, 220, 280].map((y, i) => [`${i + 3}`, 200, y, 8])];
  const lone = rowsText(foldMinor(colsOf(sum, times(320, 100, 4))));
  assert.equal(lone.split(" | ").length, 2, lone);
  // 头像右边隔得远（4 个字高以外）的字不是它的名字：头像单起一排。
  assert.doesNotMatch(rowsText(foldMinor(colsOf(names(20, 100, ["你好啊", "在的", "好的", "收到"]), av(300), names(400, 100, ["王小明", "李娜", "张伟", "刘洋"])))), /王 王小明/);
  // 「+」「-」这类单个符号不是头像：两边都对得上时留着，不当头像往右写。
  const plus = rowsText(foldMinor(colsOf(names(20, 100, ["王小明", "李娜", "张伟", "刘洋"]), ["+", "-", "+", "+"].map((t, i) => [t, 240, 100 + i * 60, 12]), names(270, 100, ["你好", "在的", "好的", "收到"]))));
  assert.equal(plus.split(" | ").length, 3, plus);
  // 嵌在左边一栏里的最后一栏：外层右边那栏也和它同一排，就分不清是谁的，留着。
  const nested = foldMinor([{ cols: [{ x0: 20, x1: 270, parts: colsOf(names(20, 100, ["王小明", "李娜", "张伟", "刘洋"]), [["10:05", 240, 100, 30], ["11:17", 240, 160, 30], ["12:41", 240, 220, 30], ["13:08", 240, 280, 30]]) }, colsOf(names(400, 100, ["你好", "在的", "好的", "收到"]))[0].cols[0]] }]);
  assert.match(rowsText(nested), /\[\[王小明 \/ 李娜 \/ 张伟 \/ 刘洋\] \| \[10:05/, rowsText(nested));
  // 一列刻度（步子一样的整点、半点）跟着右边，不写回左边；步子不一样、整数和钟点混着的不是刻度，照样写回。
  const scale = (list) => rowsText(foldMinor(colsOf(names(20, 100, ["王小明", "李娜", "张伟", "刘洋"]), list.map((t, i) => [t, 240, 100 + i * 60, 30]))));
  assert.equal(scale(["9:00", "9:30", "10:00", "10:30"]).split(" | ").length, 2, scale(["9:00", "9:30", "10:00", "10:30"]));
  assert.equal(scale(["9:00", "10:00", "12:00", "13:00"]), "王小明 9:00 / 李娜 10:00 / 张伟 12:00 / 刘洋 13:00");
  assert.equal(scale(["28", "29", "0:30", "31"]), "王小明 28 / 李娜 29 / 张伟 0:30 / 刘洋 31");
  // 写不进去、单起一排的，和已有的排一样高时排在它后面（和排序后的次序一致）。
  const order = rowsText(foldMinor(colsOf([["王小明", 20, 100, 48], ["李娜", 20, 160, 48], ["张伟", 20, 220, 48], ["刘洋", 20, 280, 48], ["好的我看一下", 20, 340, 72]], times(520, 100, 4).concat([["14:05", 520, 340, 30]]))));
  assert.match(order, /好的我看一下 \/ 14:05/, order);
});

test("sightText: rows written after columns are marked even when the block between was cut down to one column", async () => {
  const { readFileSync } = await import("node:fs");
  const { ocr, dpr, window: [W, H] } = JSON.parse(readFileSync(join(ROOT, "scripts/desktop/see-frames/cut-one-col.json"), "utf8"));
  const shown = numbered(blindItems(sightItems(ocr, dpr), [], { x: 0, y: 0, width: W, height: H }));
  const ind = (l) => l.match(/^ */)[0].length;
  for (const o of [{}, { maxRows: 41, maxItems: 100 }]) {
    const ls = sightText(shown, null, o).split("\n").slice(1).filter((l) => !/^\s*……/.test(l));
    for (let k = 1; k < ls.length; k += 1) {
      if (/#v\d+ /.test(ls[k]) && ind(ls[k]) < ind(ls[k - 1])) assert.match(ls[k - 1], /【/, `${JSON.stringify(o)}: ${ls[k]}`);
    }
    assert.match(ls.join("\n"), /【下面不分栏】\n *\d+：#v\d+ "麦田守望"/);
  }
});

test("sightText: no columns for one column, a table whose rows line up, or a chat whose two sides take turns", () => {
  const cols = (lines) => (sightText(numbered(sightItems({ w: 1280, h: 800, lines }, 1)), null).match(/【x /g) ?? []).length;
  // 只有一栏：一段段往下。
  assert.equal(cols(Array.from({ length: 8 }, (_, i) => line(i % 2 ? "一段比较长的正文内容在这里" : "短的一段", { x: 40, y: 20 + i * 40 }))), 0);
  // 表格：几列之间空得很开，但各排高低一样。
  const table = [];
  for (let r = 0; r < 6; r += 1) for (const [c, x] of [["一月", 40], ["1200", 400], ["800", 800]].entries()) table.push(line(r ? x[0] : ["月份", "销售额", "成本"][c], { x: x[1], y: 20 + r * 30 }));
  assert.equal(cols(table), 0);
  // 聊天：对方的消息靠左、自己的靠右，一条条往下，两边从不在同一高度。
  const chat = [];
  for (let i = 0; i < 8; i += 1) chat.push(line(i % 2 ? "好的" : "明天几点出发", { x: i % 2 ? 1000 : 320, y: 20 + i * 50 }));
  assert.equal(cols(chat), 0);
  // 列表每排左边两行（名字、附言），右边按钮竖直居中；表格商品名两行、单价居中：缝两边的字本来就不排进同一排，不拆。
  const list = [line("新的朋友", { x: 330, y: 20, w: 14, h: 14 })];
  [["王小明", "我是王小明，产品部的", "接受"], ["李娜", "你好", "已添加"], ["张伟", "我是群聊的张伟", "接受"], ["刘洋", "加个好友", "已添加"], ["陈静", "我是陈静", "接受"], ["赵磊", "合作伙伴", "已过期"]].forEach(([n, m, b], i) => {
    const top = 70 + i * 64;
    list.push(line(n, { x: 390, y: top, w: 14, h: 14 }), line(m, { x: 390, y: top + 20, w: 12, h: 12 }), line(b, { x: 760 - Array.from(b).length * 15, y: top + 10, w: 14, h: 14 }));
  });
  assert.equal(cols(list), 0);
  const goods = [line("商品", { x: 40, y: 20, w: 14, h: 14 }), line("单价", { x: 420, y: 20, w: 14, h: 14 })];
  [["机械键盘青轴", "白色背光", "¥699.00"], ["蓝牙耳机降噪版", "黑色标准套装", "¥1299.00"], ["显示器支架双屏", "气压式免打孔", "¥259.00"], ["数据线两米", "编织快充", "¥39.90"], ["无线鼠标静音", "灰色充电款", "¥89.00"], ["笔记本散热器", "五风扇可调高度", "¥129.00"]].forEach(([a, b, p], i) => {
    const top = 60 + i * 56;
    goods.push(line(a, { x: 40, y: top, w: 14, h: 14 }), line(b, { x: 40, y: top + 20, w: 12, h: 12 }), line(p, { x: 420, y: top + 10, w: 7, h: 14 }));
  });
  assert.equal(cols(goods), 0);
  // 两栏里的聊天那栏：不再按两边的消息拆。
  const text = sightText(numbered(sightItems({ w: 1280, h: 800, lines: twoPanes() }, 1)), null);
  assert.equal((text.match(/【x /g) ?? []).length, 2);
});

test("sightText: rows across the whole width above the columns stay plain; rows below are marked as no longer split", () => {
  const tabs = ["收件箱", "已发送", "草稿箱", "垃圾邮件", "已删除", "归档", "设置"].map((t, i) => line(t, { x: 20 + i * 120, y: 30 }));
  const lines = [line("写邮件", { x: 20, y: 0 }), ...tabs, ...twoPanes().map((l) => ({ ...l, b: [l.b[0], l.b[1] + 80, l.b[2], l.b[3]], ch: l.ch.map((c) => (c ? [c[0], c[1] + 80, c[2], c[3]] : c)) })), line("这是一段横跨整个窗口的很长的底部说明文字，从最左边一直写到右边那一栏里面去了", { x: 20, y: 700 })];
  const text = sightText(numbered(sightItems({ w: 1280, h: 800, lines }, 1)), null);
  assert.match(text, /^ 10：#v1 "写邮件"/m);
  assert.match(text, /\n 40：#v2 "收件箱" @51　#v3 "已发送" @171.*\n 【x 20–274】[\s\S]*\n 【x 320–1106】[\s\S]*\n 【下面不分栏】\n 710：/);
});

test("sightText: over the limit, the rows kept are counted down the whole window, so the newest chat messages stay; numbering skips what is left out", () => {
  // 左栏 50 个会话（每 20 点一排），右栏 14 条消息（每 60 点一条，和左栏的排错开 7 点）：整窗 50 排，限额 40 排。
  const lines = [];
  for (let i = 0; i < 50; i += 1) lines.push(line("会话" + i, { x: 20, y: 20 + i * 20 }), line("21:" + String(i).padStart(2, "0"), { x: 220, y: 20 + i * 20, w: 10 }));
  for (let i = 0; i < 14; i += 1) lines.push(line("消息" + i, { x: 320, y: 27 + i * 60 }));
  const shown = numbered(sightItems({ w: 1280, h: 1100, lines }, 1));
  const text = sightText(shown, null);
  const written = [...text.matchAll(/#(v\d+) /g)].map((m) => m[1]);
  assert.deepEqual(new Set(written), shownIds(shown));
  assert.match(text, /【x 20–274】[\s\S]*"会话39"[\s\S]*【x 320–/);
  assert.doesNotMatch(text, /"会话40"/);
  // 最新的消息还在（以前按栏累加排数，左栏先用完 40 排，右栏一条都不写）。
  assert.match(text, /"消息13"/);
  // 结尾提示和栏一样，缩进一格。
  assert.match(text, /\n ……（再往下还有，没写全）$/);
  // 编号按排版顺序（左栏写完再写右栏）：没写出来的会话跳过，它们的编号不认（click 会被拒）。
  const hidden = shown.find((it) => it.text === "会话45");
  assert.ok(!shownIds(shown).has(hidden.id));
  assert.equal(shown.find((it) => it.text === "消息0").id, "v101");
  // 段数限额截在一排中间：只写前几段，结尾说这一排右边也还有。
  // （第一排是「会话0」「21:00」和差 7 点的「消息0」，第二排截在「会话1」后面。）
  const half = sightText(shown, null, { maxItems: 4 });
  assert.match(half, /#v3 "会话1"/);
  assert.doesNotMatch(half, /"21:01"/);
  assert.match(half, /有一排只写了前几段，再往下也还有，没写全）$/);
  // 截断后只剩左栏有字：不写空栏头。
  assert.doesNotMatch(sightText(shown, null, { maxItems: 2 }), /【x/);
});

// ── 和 desktop 一起：假应用（dsh-cua-macos 的树格式）+ 假的截图、识字 ──
const swift = (s) => JSON.stringify(s);
function fakeApp(nodes, { web = false } = {}) {
  const app = { nodes, snapshot: 0, ids: new Map(), calls: [], pointClicks: [], bounds: { x: 0, y: 0, width: 1000, height: 1000 } };
  app.render = () => {
    app.snapshot += 1;
    app.ids = new Map();
    let k = 0;
    const lines = [];
    for (const n of [...(web ? [{ role: "AXWebArea", name: "网页", id: false }] : []), ...app.nodes]) {
      let l = `${"  ".repeat(n.d ?? 0)}- `;
      if (n.id !== false) {
        k += 1;
        l += `[${k}] `;
        app.ids.set(String(k), n);
      }
      l += n.role;
      if (n.sub) l += ` subrole=${n.sub}`;
      if (n.name) l += ` ${swift(n.name)}`;
      if (app.details && n.bounds) l += ` bounds=[${n.bounds.join(",")}]`;
      lines.push(l);
    }
    return lines.join("\n");
  };
  app.call = async (method, params) => {
    app.calls.push(method);
    switch (method) {
      case "getApp":
        return { appHandle: "app-1", name: params.selector, running: true };
      case "listWindows":
        return [{ windowId: "w1", appName: "x", title: "棋盘", bounds: app.bounds, isOnScreen: true, onCurrentSpace: true }];
      case "show":
      case "activate":
        return { dispatched: true, foregroundChanged: false, windowId: app.focused ?? "w1" };
      case "getState":
        app.details = params.details === true;
        // app.focused：焦点换到了另一个窗口（w2）。
        return { appHandle: "app-1", windowId: params.windowId ?? null, focusedWindowId: app.focused ?? "w1", snapshotId: `s${app.snapshot + 1}`, tree: app.render(), windows: [{ windowId: "w1", title: "棋盘", bounds: app.bounds }, ...(app.focused === "w2" ? [{ windowId: "w2", title: "另一个", bounds: app.bounds }] : [])], truncated: false };
      case "click":
        if (params.relative) {
          app.pointClicks.push([params.x, params.y, Boolean(params.useSystemInput)]);
          app.onPoint?.(params.x, params.y);
          return { dispatched: true };
        }
        app.ids.get(params.elementId)?.press?.(app);
        return { dispatched: true };
      case "invoke":
        app.ids.get(params.elementId)?.press?.(app);
        return { dispatched: true };
      case "pressKey":
      case "typeText":
        return { dispatched: true };
      default:
        throw new Error(`fake app: ${method}`);
    }
  };
  return app;
}

/** 假的截图 + 识字：screen() 回这一刻画面上的字（截图像素，每点 2 像素）。 */
function seeing(app, screen, { pixels } = {}) {
  let shots = 0;
  const reads = [];
  return {
    reads,
    deps: {
      call: app.call,
      now: (() => { let t = 0; return () => (t += 10); })(),
      sleep: async () => {},
      screenshot: async () => ({ attachmentId: `shot-${++shots}`, width: 2000, height: 2000 }),
      imageBytes: async (ref) => Buffer.from(ref.attachmentId),
      pixels: pixels ?? (async () => null),
      see: async (ref) => {
        reads.push(ref.attachmentId);
        const lines = screen();
        return lines ? { ok: true, w: 2000, h: 2000, lines } : null;
      },
    },
  };
}

test("find: a name the tree does not have is clicked where it is read on the screen (real mouse in a non-web app)", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "棋盘", id: false }, { role: "AXButton", name: "设置", d: 1 }]);
  // 「开始游戏」画在画布上：控件树里没有。截图里在 (400,600) 像素起，即窗口里 (200,300) 点起。
  const { deps, reads } = seeing(app, () => [line("开始游戏", { x: 400, y: 600 })]);
  const s = createAgentState();
  const out = await createRunner(deps).run(s, { op: "act", app: "棋盘", commands: "find 开始游戏" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /按界面上「开始游戏」的位置点的（真实鼠标）/);
  assert.equal(reads.length, 1);
  // 中心：x = (400 + 83/2) / 2 ≈ 220.8 点 → 千分比 221；y = (600 + 10) / 2 = 305 → 305。
  assert.deepEqual(app.pointClicks, [[221, 305, true]]);
});

test("find: the screen and the decision model are asked at the same time; a screen hit wins and the question is called off (12-18)", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "棋盘", id: false }, { role: "AXButton", name: "设置", d: 1, bounds: [10, 10, 40, 20] }]);
  const { deps } = seeing(app, () => [line("开始游戏", { x: 400, y: 600 })]);
  let asked = null;
  let started;
  const decideStarted = new Promise((r) => { started = r; });
  // 决策模型一直不回，直到被取消。
  deps.decide = async (state, questions, signal) => {
    asked = signal;
    started();
    return new Promise((r, x) => signal.addEventListener("abort", () => x(new Error("aborted")), { once: true }));
  };
  deps.decide.ready = async () => false;
  // 识字等决策模型开问了才回：一个接一个的话，这里等不到（1 秒后算没同时）。
  const see = deps.see;
  let together = false;
  deps.see = async (ref, opts) => {
    together = await Promise.race([decideStarted.then(() => true), new Promise((r) => setTimeout(() => r(false), 1000))]);
    return see(ref, opts);
  };
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "棋盘", commands: "find 开始游戏" });
  assert.equal(out.ok, true, out.text);
  assert.equal(together, true);
  assert.equal(asked?.aborted, true);
  assert.doesNotMatch(out.text, /按意思找的/);
  assert.deepEqual(app.pointClicks, [[221, 305, true]]);
});

test("find: the user stops while the screen is still being read and the decision model is out: no stray rejection (12-18 review)", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "棋盘", id: false }, { role: "AXButton", name: "设置", d: 1, bounds: [10, 10, 40, 20] }]);
  const { deps } = seeing(app, () => [line("开始游戏", { x: 400, y: 600 })]);
  const ctl = new AbortController();
  let started;
  const decideStarted = new Promise((r) => { started = r; });
  deps.decide = async (state, questions, signal) => {
    started();
    return new Promise((r, x) => signal.addEventListener("abort", () => x(new Error("decide aborted")), { once: true }));
  };
  deps.decide.ready = async () => false;
  const see = deps.see;
  deps.see = async (ref, opts) => {
    await decideStarted;
    ctl.abort(new Error("用户停了"));
    await new Promise((r) => setTimeout(r, 50)); // 识字还要一会儿：这期间决策模型那一问已经因为停下抛了
    return see(ref, opts);
  };
  const stray = [];
  const onStray = (e) => stray.push(String(e));
  process.on("unhandledRejection", onStray);
  try {
    await createRunner(deps).run(createAgentState(), { op: "act", app: "棋盘", commands: "find 开始游戏" }, ctl.signal).catch(() => {});
    await new Promise((r) => setTimeout(r, 30));
  } finally {
    process.off("unhandledRejection", onStray);
  }
  assert.deepEqual(stray, []);
});

test("find: a screen-read target covered by Qiao's floating box is sent to the window directly; when the tree doesn't change it can't tell if it took, so the batch stops there and says so (12-18 merge review)", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "棋盘", id: false }, { role: "AXButton", name: "设置", d: 1 }]);
  const { deps } = seeing(app, () => [line("开始游戏", { x: 400, y: 600 })]);
  const direct = [];
  const keys = [];
  deps.call = async (method, params, signal) => {
    if (method === "click" && params.useSystemInput) throw Object.assign(new Error("WINDOW_OBSCURED: A Qiao window that stays above application windows covers the target point. It covers the window at relative x 100-900, y 250-350. Activating the application does not move it. Choose a target outside that area, use an advertised accessibility action such as app.invoke(id), or repeat the call without useSystemInput; otherwise scroll or move the content out of that area and observe again"), { code: "WINDOW_OBSCURED" });
    if (method === "click") direct.push(params);
    if (/key|type/i.test(method)) keys.push(method);
    return app.call(method, params, signal);
  };
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "棋盘", commands: "find 开始游戏\nkey return" });
  assert.equal(direct.length, 1, "sent to the window once");
  assert.match(out.text, /✗ find 开始游戏：[^\n]*直接发给窗口点了一下，界面没变，看不出点上了没有，这一批后面的没做：看附上的截图核对/, out.text);
  assert.doesNotMatch(out.text, /多半没点上/);
  assert.ok(out.image, "the window is attached");
  assert.deepEqual(keys, [], "return was not pressed");
});

/** 快模型：每轮按顺序写下 rounds 里的几行，记下每轮的输入。 */
function fakePlanner(rounds) {
  const inputs = [];
  let n = 0;
  return {
    inputs,
    label: "fake:planner",
    async *lines(input) {
      inputs.push(input);
      const lines = rounds[n] ?? ["done"];
      n += 1;
      for (const l of lines) yield l;
    },
  };
}

const QIAO_COVERS = "WINDOW_OBSCURED: A Qiao window that stays above application windows covers the target point. It covers the window at relative x 100-900, y 250-350. Activating the application does not move it. Choose a target outside that area, use an advertised accessibility action such as app.invoke(id), or repeat the call without useSystemInput; otherwise scroll or move the content out of that area and observe again";

/** 真实鼠标的点击一律被 Qiao 的浮窗挡住；记下直接发给窗口的点击和打字、按键。 */
function covered(deps) {
  const log = { direct: [], typed: [] };
  const orig = deps.call;
  deps.call = async (method, params, signal) => {
    if (method === "click" && params.useSystemInput) throw Object.assign(new Error(QIAO_COVERS), { code: "WINDOW_OBSCURED" });
    if (method === "click" && params.relative) log.direct.push(params);
    if (/^(typeText|pressKey|paste)$/.test(method)) log.typed.push(`${method}:${params.text ?? params.key}`);
    return orig(method, params, signal);
  };
  return log;
}

test("find: a covered screen-read target sent to the window directly that does change the tree counts as clicked, and the batch goes on", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "棋盘", id: false }, { role: "AXButton", name: "设置", d: 1 }]);
  app.onPoint = () => { if (!app.nodes.some((n) => n.name === "第 1 关")) app.nodes.push({ role: "AXStaticText", name: "第 1 关", d: 1 }); };
  const { deps } = seeing(app, () => [line("开始游戏", { x: 400, y: 600 })]);
  const log = covered(deps);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "棋盘", commands: "find 开始游戏\nkey left" });
  assert.equal(log.direct.length, 1);
  assert.match(out.text, /✓ find 开始游戏[^\n]*改成直接发给窗口/, out.text);
  assert.deepEqual(log.typed, ["pressKey:left"]);
});

test("find: a covered screen-read target sent directly whose tree changed is not trusted when the next line types: nothing typed, shot attached", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "聊天", id: false }, { role: "AXTextArea", name: "消息", d: 1 }]);
  // 点没点上不知道；这一会儿来了条新消息，树变了。
  app.onPoint = () => app.nodes.push({ role: "AXStaticText", name: "王五：好的", d: 1, id: false });
  const { deps } = seeing(app, () => [line("李四", { x: 400, y: 600 })]);
  const log = covered(deps);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "聊天", commands: "find 李四\ntype 明天见\nkey return" });
  assert.equal(log.direct.length, 1);
  assert.match(out.text, /✗ find 李四：[^\n]*看不出点上的是不是要点的那个/, out.text);
  assert.deepEqual(log.typed, []);
  assert.ok(out.image);
});

/** 聊天窗口：「李四」只在画面上；被挡住改成直接发给窗口点了一下，这一会儿来了条新消息（树变了），点没点上不知道。 */
function chatCovered({ plan } = {}) {
  const video = [];
  const app = fakeApp([{ role: "AXWindow", name: "聊天", id: false }, { role: "AXTextArea", name: "消息", d: 1 }, { role: "AXButton", name: "视频通话", d: 1, press: () => video.push(1) }]);
  app.onPoint = () => app.nodes.push({ role: "AXStaticText", name: "王五：好的", d: 1, id: false });
  const { deps } = seeing(app, () => [line("李四", { x: 400, y: 600 })]);
  const log = covered(deps);
  if (plan) deps.plan = plan;
  return { app, deps, log, video };
}

for (const [what, commands] of [
  ["a wait before typing", "find 李四\nwait 1s\ntype 明天见\nkey return"],
  ["fill", "find 李四\nfill 消息 = 明天见\nkey return"],
  ["a key on the selection", "find 李四\nkey cmd+backspace"],
  ["a button of the open chat", "find 李四\nfind 视频通话"],
  ["an expect that passes anyway", "find 李四\nexpect 聊天\ntype 明天见"],
]) {
  test(`find: after a covered click sent directly whose tree changed, the rest of the batch is not done when it acts (${what})`, async () => {
    const { app, deps, log, video } = chatCovered();
    const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "聊天", commands });
    assert.match(out.text, /✗ find 李四：[^\n]*看不出点上的是不是要点的那个/, out.text);
    assert.deepEqual(log.typed, []);
    assert.deepEqual(video, []);
    assert.equal(app.pointClicks.length, 1);
  });
}

test("find: after a covered click sent directly, only waits and direction keys go on (a game cell, then arrows)", async () => {
  const { deps, log } = chatCovered();
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "聊天", commands: "find 李四\nwait 1s\nkey left\nkey up" });
  assert.match(out.text, /✓ find 李四[^\n]*改成直接发给窗口/, out.text);
  assert.deepEqual(log.typed, ["pressKey:left", "pressKey:up"]);
});

test("act with a goal: a covered click sent directly is not handed on even when a later line is what fails", async () => {
  const plan = fakePlanner([["find 视频通话", "done"]]);
  const { deps, video } = chatCovered({ plan });
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "聊天", commands: "find 李四\nwait 1s\nfind 视频电话", goal: "给李四打视频电话" });
  assert.match(out.text, /✗ find 李四：[^\n]*看不出点上的是不是要点的那个/, out.text);
  assert.equal(plan.inputs.length, 0, "the fast loop was not asked");
  assert.deepEqual(video, []);
});

test("task: a covered click sent directly whose tree changed ends the task there; the fast model's next lines are not done", async () => {
  // 点完这一轮就没别的行了：快模型下一轮才打字（它看不到截图）。
  const plan = fakePlanner([["find 李四"], ["type 明天见", "key return", "done"]]);
  const { deps, log } = chatCovered({ plan });
  const out = await createRunner(deps).run(createAgentState(), { op: "task", app: "聊天", goal: "给李四发「明天见」" });
  assert.equal(plan.inputs.length, 1, "no second round");
  assert.deepEqual(log.typed, []);
  assert.match(out.text, /✘ 没做成：有一下被挡住、改成直接发给窗口点的，看不出点上了没有/, out.text);
  assert.ok(out.image);
});

test("repeat: a covered click sent directly whose tree changed stops before the typing that follows", async () => {
  const app = fakeApp([
    { role: "AXWindow", name: "聊天", id: false },
    { role: "AXList", name: "会话", d: 1, bounds: [0, 0, 300, 1000] },
    { role: "AXStaticText", name: "李四", d: 2, id: false },
    { role: "AXTextArea", name: "消息", d: 1 },
  ]);
  app.onPoint = () => app.nodes.push({ role: "AXStaticText", name: "王五：好的", d: 1, id: false });
  const { deps } = seeing(app, () => [line("李四", { x: 200, y: 600 })]);
  const log = covered(deps);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "聊天", commands: "repeat find 李四 2s\ntype 明天见" });
  assert.match(out.text, /✗ repeat find 李四 2s：[^\n]*看不出点上的是不是要点的那个/, out.text);
  assert.deepEqual(log.typed, []);
});

test("act with a goal: a covered click sent directly as the last line is not handed to the fast loop even though the tree changed", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "聊天", id: false }, { role: "AXTextArea", name: "消息", d: 1 }]);
  app.onPoint = () => app.nodes.push({ role: "AXStaticText", name: "王五：好的", d: 1, id: false });
  const { deps } = seeing(app, () => [line("李四", { x: 400, y: 600 })]);
  const log = covered(deps);
  const plan = fakePlanner([["type 明天见", "key return", "done"]]);
  deps.plan = plan;
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "聊天", commands: "find 李四", goal: "给李四发「明天见」" });
  assert.match(out.text, /看不出点上的是不是要点的那个/, out.text);
  assert.equal(plan.inputs.length, 0, "the fast loop was not asked");
  assert.deepEqual(log.typed, []);
});

test("repeat: a covered click that can't be told to have taken stops the line instead of trying the next action; nothing typed after it", async () => {
  const app = fakeApp([
    { role: "AXWindow", name: "聊天", id: false },
    { role: "AXList", name: "会话", d: 1, bounds: [0, 0, 300, 1000] },
    { role: "AXStaticText", name: "李四", d: 2, id: false },
    { role: "AXTextArea", name: "消息", d: 1 },
  ]);
  const { deps } = seeing(app, () => [line("李四", { x: 200, y: 600 })]);
  const log = covered(deps);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "聊天", commands: "repeat find 李四 2s\ntype 明天见\nkey return" });
  assert.match(out.text, /✗ repeat find 李四 2s：[^\n]*看不出点上了没有/, out.text);
  assert.equal(out.stats?.unsure, true);
  assert.deepEqual(log.typed, []);
});

for (const verb of ["find", "doubleclick"]) {
  test(`${verb}: a covered row with no number, placed from the screen and sent to the window directly, counts toward the 10-second repeat guard`, async () => {
    const app = fakeApp([
      { role: "AXWindow", name: "商店", id: false },
      { role: "AXGroup", name: "结算", d: 1, bounds: [0, 400, 1000, 300] },
      { role: "AXStaticText", name: "提交订单", d: 2, id: false },
    ]);
    const { deps } = seeing(app, () => [line("提交订单", { x: 800, y: 1000 })]);
    const log = covered(deps);
    const r = createRunner(deps);
    const s = createAgentState();
    const first = await r.run(s, { op: "act", app: "商店", commands: `${verb} 提交订单` });
    assert.match(first.text, /看不出点上了没有/, first.text);
    const second = await r.run(s, { op: "act", app: "商店", commands: `${verb} 提交订单` });
    assert.equal(log.direct.length, 1, "not sent a second time");
    assert.match(second.text, /10 秒内刚点过「提交订单」/, second.text);
  });
}

test("act with a goal: a covered click that can't be told to have taken is not handed to the fast loop (it would type into who knows which chat)", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "聊天", id: false }, { role: "AXTextArea", name: "消息", d: 1 }]);
  const { deps } = seeing(app, () => [line("李四", { x: 400, y: 600 })]);
  const log = covered(deps);
  const plan = fakePlanner([["type 明天见", "key return", "done"]]);
  deps.plan = plan;
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "聊天", commands: "find 李四\ntype 明天见\nkey return", goal: "给李四发「明天见」" });
  assert.match(out.text, /看不出点上了没有/);
  assert.equal(plan.inputs.length, 0, "the fast loop was not asked");
  assert.deepEqual(log.typed, []);
  assert.ok(out.image);
});

test("task: a covered click that can't be told to have taken ends the task and hands back with the shot; the fast model never sees 'look at the shot'", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "聊天", id: false }, { role: "AXTextArea", name: "消息", d: 1 }]);
  const { deps } = seeing(app, () => [line("李四", { x: 400, y: 600 })]);
  const log = covered(deps);
  const plan = fakePlanner([["find 李四"], ["type 明天见", "key return", "done"]]);
  deps.plan = plan;
  const out = await createRunner(deps).run(createAgentState(), { op: "task", app: "聊天", goal: "给李四发「明天见」" });
  assert.equal(plan.inputs.length, 1, "no second round");
  assert.deepEqual(log.typed, []);
  assert.match(out.text, /✘ 没做成：有一下被挡住、改成直接发给窗口点的，看不出点上了没有/, out.text);
  // 大模型看到的那一行是原句（叫它看截图核对），截图附上了。
  assert.match(out.text, /✗ find 李四：[^\n]*看附上的截图核对/, out.text);
  assert.ok(out.image);
});

test("submit: a covered screen-read button sent to the window directly counts toward the 10-second repeat guard even when the tree can't tell", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "商店", id: false }, { role: "AXButton", name: "设置", d: 1 }]);
  const { deps } = seeing(app, () => [line("提交订单", { x: 400, y: 600 })]);
  const log = covered(deps);
  const r = createRunner(deps);
  const s = createAgentState();
  const first = await r.run(s, { op: "act", app: "商店", commands: "submit 提交订单" });
  assert.match(first.text, /看不出点上了没有/);
  const second = await r.run(s, { op: "act", app: "商店", commands: "submit 提交订单" });
  assert.equal(log.direct.length, 1, "not sent a second time");
  assert.match(second.text, /10 秒内刚提交过这个按钮/, second.text);
});

test("find: a row with no number and no position, placed from the screen and covered, can't be told to have taken either: no 'probably missed', nothing typed", async () => {
  const app = fakeApp([
    { role: "AXWindow", name: "聊天", id: false },
    { role: "AXList", name: "会话", d: 1, bounds: [0, 0, 300, 1000] },
    { role: "AXStaticText", name: "李四", d: 2, id: false },
    { role: "AXTextArea", name: "消息", d: 1 },
  ]);
  const { deps } = seeing(app, () => [line("李四", { x: 200, y: 600 })]);
  const log = covered(deps);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "聊天", commands: "find 李四\ntype 明天见" });
  assert.equal(log.direct.length, 1);
  assert.match(out.text, /✗ find 李四：[^\n]*看不出点上了没有/, out.text);
  assert.doesNotMatch(out.text, /多半没点上/);
  assert.ok(out.image);
  assert.deepEqual(log.typed, []);
});

test("a middling guess made in one window is not written once the focus has moved to another", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "订单", id: false }, { role: "AXButton", name: "申请退款", d: 1 }]);
  const { deps } = seeing(app, () => []);
  deps.decide = async (state, questions) => {
    const hit = Object.entries(questions.target?.criteria ?? {}).find(([, v]) => /申请退款/.test(v));
    app.focused = "w2";
    return hit ? { answers: { target: { choice: hit[0], confidence: 0.62 } }, ms: 5 } : null;
  };
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "订单", commands: "click 退钱" });
  assert.doesNotMatch(out.text, /按意思猜是/, out.text);
});

test("a middling guess whose control is gone by the end says so (not 'more than one with that name')", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "订单", id: false }, { role: "AXButton", name: "申请退款", d: 1 }]);
  const { deps } = seeing(app, () => []);
  deps.decide = async (state, questions) => {
    const hit = Object.entries(questions.target?.criteria ?? {}).find(([, v]) => /申请退款/.test(v));
    app.nodes.splice(1, 1);
    return hit ? { answers: { target: { choice: hit[0], confidence: 0.62 } }, ms: 5 } : null;
  };
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "订单", commands: "click 退钱" });
  assert.match(out.text, /按意思猜是[^\n]*现在的界面上找不到它了/, out.text);
  assert.doesNotMatch(out.text, /同名的不止一个/);
});

test("task: a ✗ that tells the model to look at the shot reaches the next fast round as 'write fail'; the main model still gets the original", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "聊天", id: false }, { role: "AXStaticText", name: "王小明", d: 1, id: false }]);
  const { deps } = seeing(app, () => []);
  const plan = fakePlanner([["find 王小明"], ["done"]]);
  deps.plan = plan;
  const out = await createRunner(deps).run(createAgentState(), { op: "task", app: "聊天", goal: "打开和王小明的聊天" });
  assert.equal(plan.inputs.length, 2);
  assert.doesNotMatch(String(plan.inputs[1]), /看附上的截图/);
  assert.match(String(plan.inputs[1]), /✗ find 王小明：[^\n]*快循环点不了的写 fail 交回/);
  assert.match(out.text, /✗ find 王小明：[^\n]*看附上的截图/, out.text);
});

test("find: the same text read in two places is not guessed; both positions are given", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "棋盘", id: false }]);
  const { deps } = seeing(app, () => [line("确定", { x: 100, y: 100 }), line("确定", { x: 1200, y: 900 })]);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "棋盘", commands: "click 确定" });
  assert.equal(out.ok, false);
  assert.match(out.text, /界面上有 2 处.*@60,55、@610,455.*看附上的截图.*click @x,y/);
  assert.deepEqual(app.pointClicks, []);
});

test("find: two places on the screen go to the decision model first (it can pick the icon button the tree has)", async () => {
  // 12-18 审查：树里有个没名字的图标按钮，画面上有两处「确定」。以前看屏直接报错，决策模型一次都没问。
  const app = fakeApp([{ role: "AXWindow", name: "棋盘", id: false }, { role: "AXButton", name: "", d: 1, bounds: [500, 500, 30, 30] }]);
  const { deps } = seeing(app, () => [line("确定", { x: 100, y: 100 }), line("确定", { x: 1200, y: 900 })]);
  const asked = [];
  deps.decide = async (state, questions, signal, opts) => {
    asked.push(opts);
    return { answers: { target: { choice: "#1", confidence: 0.9 } } };
  };
  deps.decide.ready = async () => false;
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "棋盘", commands: "click 确定" });
  assert.equal(out.ok, true, out.text);
  assert.equal(asked.length, 1);
  assert.deepEqual(app.pointClicks, []);
});

test("find: a near miss (关王 for 关于) is read again with the bigger model on that line only, then clicked", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "设置", id: false }]);
  const { deps, reads } = seeing(app, () => [line("通用 外观 关王", { x: 100, y: 100, gaps: { 1: 30, 4: 30 } })]);
  const asked = [];
  const see = deps.see;
  deps.see = async (ref, opts = {}) => {
    asked.push(opts);
    if (opts.size === "small") return { ok: true, w: 2000, h: 2000, lines: [line("关于", { x: 260, y: 100 })] };
    return see(ref, opts);
  };
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "设置", commands: "click 关于" });
  assert.equal(out.ok, true, out.text);
  assert.equal(reads.length, 1);
  assert.equal(asked.length, 2);
  // 重读的是「关王」那一整行（四周留半行高），截图像素。
  assert.deepEqual(asked[1].region, [90, 90, 203, 40]);
  // 「关于」中心：(260 + 41/2) / 2 ≈ 140 点 → 千分 140；y = (100 + 10) / 2 = 55。
  assert.deepEqual(app.pointClicks.map(([x, y]) => [x, y]), [[140, 55]]);
});

test("submit: never on a screen word that only contains the name (Don't Submit)", async () => {
  // 12-18 审查：画出来的表单，提交键是图标，画面上有「Don't Submit」。submit 只认整段一样的。
  const app = fakeApp([{ role: "AXWindow", name: "表单", id: false }]);
  const { deps } = seeing(app, () => [line("Don't Submit", { x: 100, y: 100, w: 10 })]);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "表单", commands: "submit Submit" });
  assert.equal(out.ok, false);
  assert.deepEqual(app.pointClicks, []);
});

test("find: a word glued to other letters on the screen is not clicked, and without a reader nothing changes", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "聊天", id: false }]);
  const { deps } = seeing(app, () => [line("发送给 王小明", { x: 100, y: 100 })]);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "聊天", commands: "find 发送" });
  assert.equal(out.ok, false);
  assert.match(out.text, /没找到「发送」/);
  assert.deepEqual(app.pointClicks, []);
  const plain = await createRunner({ ...deps, see: undefined }).run(createAgentState(), { op: "act", app: "聊天", commands: "find 发送" });
  assert.equal(plain.ok, false);
  const dead = await createRunner({ ...deps, see: async () => null }).run(createAgentState(), { op: "act", app: "聊天", commands: "find 发送" });
  assert.equal(dead.ok, false);
  assert.deepEqual(app.pointClicks, []);
});

test("find: when the screen has no such text either, the decision model gets the same screenshot (one shot, not two)", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "编辑器", id: false }, { role: "AXButton", name: "保存", d: 1, bounds: [100, 100, 60, 20] }]);
  const { deps, reads } = seeing(app, () => [line("保存", { x: 200, y: 200 })]);
  let shots = 0;
  const shoot = deps.screenshot;
  deps.screenshot = async (...a) => { shots += 1; return shoot(...a); };
  const asked = [];
  deps.decide = async (state, questions, signal, opts) => {
    asked.push(opts);
    return { answers: { target: { choice: "#1", confidence: 0.9 } } };
  };
  deps.decide.ready = async () => false; // 不做「做成了没有」的核对（它另截一张）
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "编辑器", commands: "click 存盘" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /按意思找的，看了截图/);
  // 「保存」和「存盘」差一个字：先在同一张截图上重读那一行（没对上），再问决策模型。截图只截一张。
  assert.equal(reads.length, 2);
  assert.equal(shots, 1);
  assert.ok(asked[0]?.image?.data_base64);
});

test("expect: text only drawn on the screen is checked here, not handed back (12-18 V2)", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "游戏", id: false }, { role: "AXButton", name: "重来", d: 1, bounds: [0, 0, 60, 20] }]);
  let over = false;
  const { deps, reads } = seeing(app, () => (over ? [line("游戏结束 得分 128", { x: 400, y: 600, gaps: { 4: 40 } })] : [line("得分 64", { x: 400, y: 600 })]));
  // 第三次看屏时出现。
  const see = deps.see;
  deps.see = async (ref, opts) => {
    if (reads.length >= 2) over = true;
    return see(ref, opts);
  };
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "游戏", commands: "expect 游戏结束 5s" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /✓ expect 游戏结束 5s（控件树里没有，界面上有）/);
  // 树里有的照旧按树，不截图。
  const before = reads.length;
  const tree = await createRunner(deps).run(createAgentState(), { op: "act", app: "游戏", commands: "expect 重来" });
  assert.equal(tree.ok, true, tree.text);
  assert.doesNotMatch(tree.text, /界面上有/);
  assert.equal(reads.length, before);
  // 树和屏幕上都没有：照旧报没出现。
  const none = await createRunner(deps).run(createAgentState(), { op: "act", app: "游戏", commands: "expect 你赢了 2s" });
  assert.equal(none.ok, false);
  assert.match(none.text, /等了 2 秒，界面上没出现「你赢了」/);
});

test("expect: words typed in this run are not taken from the screen (a drawn input box can't be told apart)", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "聊天", id: false }]);
  const { deps, reads } = seeing(app, () => [line("明天见", { x: 400, y: 1600 })]);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "聊天", commands: "type 明天见\nexpect 明天见 2s" });
  assert.equal(out.ok, false);
  assert.match(out.text, /界面上没出现「明天见」/);
  assert.equal(reads.length, 0);
});

test("wait gone: when the tree never had the text, it is gone only once the screen no longer shows it either", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "游戏", id: false }]);
  let glances = 0;
  const { deps } = seeing(app, () => (++glances <= 2 ? [line("加载中", { x: 400, y: 600 })] : []));
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "游戏", commands: "wait gone 加载中 10s" });
  assert.equal(out.ok, true, out.text);
  assert.equal(glances, 3);
  // 一直在：到时间报还在。
  const stuck = seeing(app, () => [line("加载中", { x: 400, y: 600 })]);
  const still = await createRunner(stuck.deps).run(createAgentState(), { op: "act", app: "游戏", commands: "wait gone 加载中 2s" });
  assert.equal(still.ok, false);
  assert.match(still.text, /等了 2 秒，「加载中」还在/);
  // 树里有过、后来没了：按树，不看屏幕。
  // 画面上一直还在（假的屏幕不变）：要是看了屏幕就会等到超时。
  const app2 = fakeApp([{ role: "AXWindow", name: "游戏", id: false }, { role: "AXStaticText", name: "加载中", d: 1 }]);
  const tracked = seeing(app2, () => [line("加载中", { x: 400, y: 600 })]);
  tracked.deps.sleep = async () => { app2.nodes = app2.nodes.slice(0, 1); };
  const gone = await createRunner(tracked.deps).run(createAgentState(), { op: "act", app: "游戏", commands: "wait gone 加载中 10s" });
  assert.equal(gone.ok, true, gone.text);
  assert.equal(tracked.reads.length, 0);
});

test("observe shot: text only on the picture comes with #v numbers; click #v2 checks it is still there before clicking", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "游戏", id: false }, { role: "AXButton", name: "菜单", d: 1, bounds: [0, 0, 60, 20] }]);
  let moved = false;
  const { deps } = seeing(app, () => [line("菜单", { x: 0, y: 0 }), line("得分 128", { x: 100, y: 200, gaps: { 1: 40 } }), line("再来一局", { x: moved ? 1400 : 600, y: moved ? 1400 : 800 })]);
  const s = createAgentState();
  const look = await createRunner(deps).run(s, { op: "observe", app: "游戏", shot: true });
  assert.match(look.text, /#v1 "得分" @.*#v2 "128" @/);
  assert.match(look.text, /405：#v3 "再来一局" @321/);
  // 控件树里有的「菜单」不再列。
  assert.doesNotMatch(look.text, /#v\d+ 菜单/);
  const ok = await createRunner(deps).run(s, { op: "act", app: "游戏", commands: "click #v3" });
  assert.equal(ok.ok, true, ok.text);
  assert.equal(app.pointClicks.length, 1);
  moved = true;
  const gone = await createRunner(deps).run(s, { op: "act", app: "游戏", commands: "click #v3" });
  assert.equal(gone.ok, false);
  assert.match(gone.text, /画面变了，#v3（「再来一局」）不在原来的地方了/);
  // 没列给模型看的编号也不认（列表最多 160 段、40 排）。
  assert.equal(app.pointClicks.length, 1);
  const bad = await createRunner(deps).run(s, { op: "act", app: "游戏", commands: "click #v9" });
  assert.match(bad.text, /#v9 不是最近一次看到的画面里的编号/);
});

test("click #v on a sentence shown as one piece clicks the middle of the whole sentence; find still finds one of its pieces", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "聊天", id: false }]);
  // 截图像素（每点 2 像素）：一句话从 400 起，「好的，」「那明天别迟到，」「我带上投影仪」之间空 14 像素。
  const { deps } = seeing(app, () => [sentence(400, 600), line("21:05", { x: 1600, y: 600, w: 10 })]);
  const s = createAgentState();
  const look = await createRunner(deps).run(s, { op: "observe", app: "聊天", shot: true });
  assert.match(look.text, /#v1 "好的，那明天别迟到，我带上投影仪" @\d+　#v2 "21:05"/);
  const ok = await createRunner(deps).run(s, { op: "act", app: "聊天", commands: "click #v1" });
  assert.equal(ok.ok, true, ok.text);
  // 整句：16 个字 × 21 像素 - 1 + 两处多空的 13 = 361 像素宽 → 中心 (400 + 180.5) / 2 ≈ 290 点；y = (600 + 10) / 2 = 305。
  assert.deepEqual(app.pointClicks.map(([x, y]) => [x, y]), [[290, 305]]);
  const piece = await createRunner(deps).run(s, { op: "act", app: "聊天", commands: "find 那明天别迟到" });
  assert.equal(piece.ok, true, piece.text);
  assert.equal(app.pointClicks.length, 2);
  // 「那明天别迟到，」：从 400 + 3×21 + 13 = 476 起 7 个字 146 像素宽 → 中心 (476 + 73) / 2 ≈ 274.5 点。
  assert.ok(Math.abs(app.pointClicks[1][0] - 274.5) <= 1, String(app.pointClicks[1]));
});

test("click #v keeps the numbering the model saw, even after a later look renumbered the screen", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "游戏", id: false }]);
  let extra = false;
  const { deps } = seeing(app, () => [...(extra ? [line("提示", { x: 10, y: 10 })] : []), line("甲", { x: 400, y: 400 }), line("乙", { x: 800, y: 800 })]);
  const s = createAgentState();
  const look = await createRunner(deps).run(s, { op: "observe", app: "游戏", shot: true });
  assert.match(look.text, /#v1 "甲".*\n.*#v2 "乙"/);
  extra = true; // 之后多出一行字：重新看屏会把「甲」编成 v2
  const out = await createRunner(deps).run(s, { op: "act", app: "游戏", commands: "click #v1\nclick #v2" });
  assert.equal(out.ok, true, out.text);
  // 先点甲（窗口里 205,205 点 → 千分 205），再点乙（405,405）。
  assert.deepEqual(app.pointClicks.map(([x, y]) => [x, y]), [[205, 205], [405, 405]]);
});

test("a list row without an id or a position is clicked where its name is read inside its list", async () => {
  // 微信的会话行：树里有名字，没有编号也没有位置；外面的列表有位置。
  const app = fakeApp([
    { role: "AXWindow", name: "微信", id: false },
    { role: "AXList", name: "会话", d: 1, bounds: [0, 100, 250, 800] },
    { role: "AXRow", name: "王小明", d: 2, id: false },
    { role: "AXRow", name: "李娜", d: 2, id: false },
  ]);
  const { deps } = seeing(app, () => [line("王小明", { x: 200, y: 400 }), line("李娜", { x: 200, y: 500 })]);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "微信", commands: "click 王小明" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /按界面上这段字的位置点的/);
  assert.equal(app.pointClicks.length, 1);
  assert.deepEqual(app.pointClicks[0].slice(0, 2), [116, 205]);
});

test("a row without a position and without a list frame smaller than the window is not clicked on a name read anywhere", async () => {
  // 12-18 审查：会话行没编号、没位置，外面也没有带位置的列表；打开的群聊里他的昵称出现了一次——不能当成那一行点。
  const app = fakeApp([{ role: "AXWindow", name: "微信", id: false }, { role: "AXRow", name: "王小明", d: 1, id: false }, { role: "AXRow", name: "李娜", d: 1, id: false }]);
  const { deps } = seeing(app, () => [line("王小明", { x: 1200, y: 900 })]);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "微信", commands: "click 王小明\ntype 你好" });
  assert.equal(out.ok, false);
  assert.deepEqual(app.pointClicks, []);
  // 外框就是整个窗口那么大：一样不认。
  const whole = fakeApp([{ role: "AXWindow", name: "微信", id: false }, { role: "AXGroup", name: "", d: 1, bounds: [0, 0, 1000, 1000] }, { role: "AXRow", name: "王小明", d: 2, id: false }]);
  const w = seeing(whole, () => [line("王小明", { x: 1200, y: 900 })]);
  const out2 = await createRunner(w.deps).run(createAgentState(), { op: "act", app: "微信", commands: "click 王小明" });
  assert.equal(out2.ok, false);
  assert.deepEqual(whole.pointClicks, []);
});

test("a list row without a position is not clicked on the same name outside its list (the chat title)", async () => {
  // 列表有位置，「王小明」那一行滚出去了；画面上只有标题栏写着「王小明」。
  const app = fakeApp([
    { role: "AXWindow", name: "微信", id: false },
    { role: "AXList", name: "会话", d: 1, bounds: [0, 100, 250, 800] },
    { role: "AXRow", name: "王小明", d: 2, id: false },
  ]);
  const { deps } = seeing(app, () => [line("王小明", { x: 1000, y: 40 })]);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "微信", commands: "click 王小明" });
  assert.equal(out.ok, false);
  assert.deepEqual(app.pointClicks, []);
  // 在列表里读到的就点。
  const inList = seeing(app, () => [line("王小明", { x: 1000, y: 40 }), line("王小明", { x: 100, y: 600 })]);
  const ok = await createRunner(inList.deps).run(createAgentState(), { op: "act", app: "微信", commands: "click 王小明" });
  assert.equal(ok.ok, true, ok.text);
  assert.deepEqual(app.pointClicks.map(([x, y]) => [x, y]), [[66, 305]]);
});

test("layout: the board read from the pixels comes with the tree's text, and click 格 r,c clicks that cell", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "2048", id: false }, { role: "AXStaticText", name: "最高分", d: 1, bounds: [300, 2, 80, 10] }], { web: true });
  app.bounds = { x: 0, y: 0, width: 400, height: 400 };
  // 截图 800 像素宽（每点 2 像素）；像素图（thumb）200 宽 = 每像素 2 点。数字在 (1,1)、(2,3) 两格中间。
  const { deps } = seeing(app, () => [line("2", { x: 100, y: 100, w: 24, h: 48 }), line("4", { x: 484, y: 292, w: 24, h: 48 })], { pixels: async () => board() });
  deps.screenshot = async () => ({ attachmentId: "b", width: 800, height: 800 });
  const see = deps.see;
  deps.see = async (ref) => ({ ...(await see(ref)), w: 800, h: 800 });
  // 窗口就在最前面（假的画面点了也不变：不在最前面的话批末会调到前面重做一次，见 desktop.test.mjs 的兜底测试）。
  deps.screenWindows = async () => [{ id: "w1", onScreen: true }];
  const s = createAgentState();
  const look = await createRunner(deps).run(s, { op: "observe", app: "2048", layout: true });
  assert.match(look.text, /7：最高分 @340/);
  assert.match(look.text, /界面上的格子：4 行 × 4 列/);
  assert.match(look.text, /\n 2 · · ·\n · · 4 ·\n/);
  const out = await createRunner(deps).run(s, { op: "act", app: "2048", commands: "click 格 2,3" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /第 2 行第 3 列的格子/);
  // 格 2,3 中心：(8 + 2*48 + 20) * 2 = 248 点，(8 + 48 + 20) * 2 = 152 点；窗口 400 点 → 千分 620、380。
  assert.deepEqual(app.pointClicks.map(([x, y]) => [x, y]), [[620, 380]]);
});

// ── 识字小程序的进程（lib/seer.js）──
function fakeSpawn(behave) {
  const kids = [];
  const spawn = () => {
    const kid = new EventEmitter();
    kid.stdout = new PassThrough();
    kid.stdin = { write: (s) => { if (typeof s !== "string") { kid.raw = (kid.raw ?? 0) + s.length; return; } for (const l of s.trim().split("\n")) behave(JSON.parse(l), kid); } };
    kid.kill = () => { kid.killed = true; kid.emit("exit", 0); };
    kids.push(kid);
    return kid;
  };
  return { spawn, kids };
}
const memFs = (files = new Set(), src = { "main.go": "package main", "go.mod": "module x", "see_test.go": "test" }) => ({
  files,
  src,
  readdir: async (dir) => { if (dir !== "/p/see") throw new Error("ENOENT"); return Object.keys(src); },
  readFile: async (p) => { const n = p.split("/").pop(); if (p.startsWith("/p/see/") && n in src) return Buffer.from(src[n]); throw new Error("ENOENT"); },
  access: async (p) => { if (!files.has(p)) throw new Error("ENOENT"); },
  mkdir: async () => {},
  rename: async (a, b) => { files.add(b); },
});
const seerOpts = (o) => ({ source: "/p/see", binDir: "/bin", args: ["-ort", "/rt/libort.dylib", "-models", "/m"], platform: "darwin", env: { PATH: "/usr/bin" }, ...o });

test("seer: builds once per source version (go build, test files don't count), keeps one process, matches replies by id", async () => {
  const fs = memFs();
  const builds = [];
  const exec = (cmd, args, opts, cb) => { builds.push({ line: [cmd, ...args].join(" "), cwd: opts.cwd, cgo: opts.env.CGO_ENABLED, path: opts.env.PATH }); cb(null); };
  const spawned = [];
  const { spawn: spawn0, kids } = fakeSpawn((req, kid) => setImmediate(() => kid.stdout.write(`${JSON.stringify({ id: req.id, ok: true, w: 10, h: 10, lines: [{ t: req.path }] })}\n`)));
  const spawn = (bin, args, o) => { spawned.push([bin, ...args].join(" ")); return spawn0(bin, args, o); };
  const seer = createSeer(seerOpts({ fs, spawn, exec }));
  const [a, b] = await Promise.all([seer.read("/a.png"), seer.read("/b.png")]);
  assert.equal(a.lines[0].t, "/a.png");
  assert.equal(b.lines[0].t, "/b.png");
  assert.equal(builds.length, 1);
  assert.match(builds[0].line, /^go build -trimpath -o \/bin\/qiao-see-\d+-\d+\.tmp \.$/);
  assert.equal(builds[0].cwd, "/p/see");
  assert.equal(builds[0].cgo, "0");
  assert.match(builds[0].path, /^\/usr\/bin:.*\/opt\/homebrew\/bin/);
  assert.equal(kids.length, 1);
  assert.match(spawned[0], /^\/bin\/qiao-see-[0-9a-f]{12} -ort \/rt\/libort\.dylib -models \/m$/);
  // 编过的这一版已经在：新的 seer 不再编译；只改了测试文件也算同一版。
  fs.src["see_test.go"] = "changed";
  const again = createSeer(seerOpts({ fs, spawn, exec }));
  assert.ok(await again.read("/c.png"));
  assert.equal(builds.length, 1);
  // 改了源码：重编。
  fs.src["main.go"] = "package main // changed";
  const third = createSeer(seerOpts({ fs, spawn, exec }));
  assert.ok(await third.read("/d.png"));
  assert.equal(builds.length, 2);
  // 给了编好的程序：不编，直接用。
  const pre = createSeer(seerOpts({ fs, spawn, exec, bin: "/opt/qiao-see.exe" }));
  assert.ok(await pre.read("/e.png"));
  assert.equal(builds.length, 2);
  assert.match(spawned.at(-1), /^\/opt\/qiao-see\.exe -ort/);
  for (const s of [seer, again, third, pre]) s.close();
});

test("seer: a slow reply is dropped after the timeout, a crashed process answers null, a failed build or a fatal start turns it off", async () => {
  const fs = memFs();
  const exec = (cmd, args, opts, cb) => cb(null);
  let mode = "slow";
  const { spawn, kids } = fakeSpawn((req, kid) => {
    if (mode === "slow") setTimeout(() => kid.stdout.write(`${JSON.stringify({ id: req.id, ok: true, lines: [] })}\n`), 80);
    if (mode === "crash") setImmediate(() => kid.emit("exit", 1));
  });
  const seer = createSeer(seerOpts({ fs, spawn, exec }));
  assert.equal(await seer.read("/a.png", { timeoutMs: 20 }), null);
  mode = "crash";
  assert.equal(await seer.read("/b.png", { timeoutMs: 1000 }), null);
  assert.equal(kids.length, 1);
  seer.close();
  // 编不了（没装 Go）：记一句，之后不再试。
  const logs = [];
  const broken = createSeer(seerOpts({ fs: memFs(), binDir: "/bin2", spawn, exec: (c, a, o, cb) => cb(new Error("no go")), log: (m) => logs.push(m) }));
  assert.equal(await broken.read("/a.png"), null);
  assert.equal(await broken.read("/a.png"), null);
  assert.deepEqual(logs, ["看屏用不了：编译识字小程序失败（要装 Go）"]);
  // 没有源码：一样关掉。
  const nosrc = createSeer(seerOpts({ fs: memFs(new Set(), {}), binDir: "/bin4", spawn, exec, log: (m) => logs.push(m) }));
  assert.equal(await nosrc.read("/a.png"), null);
  assert.equal(logs.at(-1), "看屏用不了：找不到识字小程序的源码");
  // 起来就说起不来（没有模型）：之后不再起进程。
  const { spawn: fatalSpawn, kids: fatalKids } = fakeSpawn(() => {});
  const spawnFatal = (...a) => {
    const kid = fatalSpawn(...a);
    setImmediate(() => kid.stdout.write(`${JSON.stringify({ fatal: "没有识字模型 det-tiny.onnx" })}\n`));
    return kid;
  };
  const dead = createSeer(seerOpts({ fs: memFs(), binDir: "/bin3", spawn: spawnFatal, exec, log: (m) => logs.push(m) }));
  assert.equal(await dead.read("/a.png", { timeoutMs: 500 }), null);
  assert.equal(await dead.read("/b.png", { timeoutMs: 500 }), null);
  assert.equal(fatalKids.length, 1);
  assert.equal(logs.at(-1), "看屏用不了：没有识字模型 det-tiny.onnx");
  assert.equal(dead.broken, "没有识字模型 det-tiny.onnx");
});

test("seer: with decode, pixels follow the request line; a failed decode falls back to the path", async () => {
  const seen = [];
  const { spawn, kids } = fakeSpawn((req, kid) => { seen.push(req); setImmediate(() => kid.stdout.write(`${JSON.stringify({ id: req.id, ok: true, lines: [] })}\n`)); });
  const decode = async (path) => {
    if (path === "/bad.webp") throw new Error("not an image");
    if (path === "/odd.webp") return { data: Buffer.alloc(5), width: 2, height: 1 };
    return { data: Buffer.alloc(2 * 3 * 3), width: 3, height: 2 };
  };
  const seer = createSeer(seerOpts({ fs: memFs(), exec: (c, a, o, cb) => cb(null), spawn, decode }));
  assert.ok(await seer.read("/a.webp", { region: [0, 0, 2, 2] }));
  assert.deepEqual(seen[0], { id: 1, region: [0, 0, 2, 2], w: 3, h: 2, bytes: 18 });
  assert.equal(kids[0].raw, 18);
  // 同一张图再读（换模型重读一行）：不再解码，像素照样跟着送。
  let decodes = 0;
  const counted = createSeer(seerOpts({ fs: memFs(), exec: (c, a, o, cb) => cb(null), spawn, decode: async (p) => { decodes += 1; return decode(p); } }));
  assert.ok(await counted.read("/a.webp"));
  assert.ok(await counted.read("/a.webp", { region: [1, 1, 1, 1], size: "small" }));
  assert.equal(decodes, 1);
  assert.deepEqual(seen.at(-1), { id: 2, region: [1, 1, 1, 1], size: "small", w: 3, h: 2, bytes: 18 });
  counted.close();
  seen.length = 1;
  // 解不了、大小不对：只给路径。
  assert.ok(await seer.read("/bad.webp"));
  assert.ok(await seer.read("/odd.webp"));
  assert.deepEqual(seen.slice(1).map((r) => r.path), ["/bad.webp", "/odd.webp"]);
  assert.equal(kids[0].raw, 18);
  seer.close();
});

test("seer: a real helper that exits after one reply never takes the host down (EPIPE is caught)", async () => {
  // 真的子进程、真的管道：回一条就退出；紧接着再写它（还没收到 exit），写坏了要当它没了，不能抛出去。
  const script = 'process.stdin.once("data", (b) => { const r = JSON.parse(String(b).split("\\n")[0]); process.stdout.write(JSON.stringify({ id: r.id, ok: true, lines: [] }) + "\\n", () => process.exit(0)); });';
  const seer = createSeer({ bin: process.execPath, args: ["-e", script], fs: memFs(), decode: async () => ({ data: Buffer.alloc(3 * 4096 * 64), width: 4096, height: 64 }) });
  const crashed = [];
  const onError = (e) => crashed.push(e);
  process.on("uncaughtException", onError);
  try {
    assert.ok(await seer.read("/a.png", { timeoutMs: 5000 }));
    const rest = await Promise.all([1, 2, 3].map(() => seer.read("/b.png", { timeoutMs: 1500 })));
    for (const r of rest) assert.equal(r, null);
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(crashed, []);
    // 进程没了以后再读：重新起一个。
    assert.ok(await seer.read("/c.png", { timeoutMs: 5000 }));
  } finally {
    process.off("uncaughtException", onError);
    seer.close();
  }
});

// ── 界面上的块（lib/tiles.js）：认图块的回复 → 写给模型的一段、click #t3 / 块 2,3 ──
const { tilesFrom, tilesText, tileOf } = await import(join(PLUGIN, "lib/tiles.js"));

/** 两层：上层 A A B C，下层压着 B、A（截图 2000×2000 = 窗口 1000×1000 点）。 */
function layeredTiles() {
  const t = (id, type, x, y, top, z, under = []) => ({ id, b: [x, y, 100, 100], vis: top ? 1 : 0.3, type, tc: 0.9, top, z, under, dim: !top });
  return { ok: true, size: [2000, 2000], unit: [100, 100], tiles: [t(0, "A", 200, 200, true, 1, [4]), t(1, "A", 400, 200, true, 1), t(2, "B", 600, 200, true, 1, [5]), t(3, "C", 800, 200, true, 0), t(4, "B", 250, 250, false, 0), t(5, "A", 650, 250, false, 0)], types: { A: { n: 3, top: 2 } } };
}

test("tiles: layered blocks are listed by pattern with #t numbers and positions; covered ones only counted", () => {
  const t = tilesFrom(layeredTiles(), { x: 0, y: 0, width: 1000, height: 1000 });
  const text = tilesText(t);
  assert.match(text, /共 6 块、2 层，每块约 50×50/);
  assert.match(text, /A ×2：#t1 @125,125　#t2 @225,125/);
  assert.match(text, /B ×1：#t3 @325,125/);
  assert.match(text, /压着的：(B×1　A×1|A×1　B×1)/);
  assert.equal(tileOf(t, { ref: "t5" }).error, "#t5 被别的块压着，点不了");
  assert.equal(tileOf(t, { ref: "t2" }).tile.type, "A");
  assert.match(tileOf(t, { ref: "t9" }).error, /不是最近一次看到的块/);
});

test("tiles: glyph-sized or thousands of blocks are not a board (a page of text), nothing is written", () => {
  const win = { x: 0, y: 0, width: 1000, height: 1000 };
  const glyphs = { ...layeredTiles(), unit: [30, 36] }; // 2 倍屏上 15×18 点：一个字
  assert.equal(tilesFrom(glyphs, win), null);
  const many = { ok: true, size: [2000, 2000], unit: [100, 100], tiles: Array.from({ length: 401 }, (_, i) => ({ id: i, b: [0, 0, 100, 100], type: "A", top: true, z: 0, under: [] })) };
  assert.equal(tilesFrom(many, win), null);
  assert.ok(tilesFrom(layeredTiles(), win));
});

test("tiles: an empty column inside a board keeps its place (·), and 块 r,c counts it", () => {
  const tiles = [];
  // 第 2 行、第 3 列整个是空的（连连看消掉了）。
  for (const r of [0, 2]) for (const c of [0, 1, 3]) tiles.push({ id: tiles.length, b: [100 + c * 120, 300 + r * 120, 110, 110], vis: 1, type: c === 3 ? "B" : "A", tc: 0.9, top: true, z: 0, under: [], dim: false });
  const t = tilesFrom({ ok: true, size: [2000, 2000], unit: [110, 110], tiles }, { x: 0, y: 0, width: 1000, height: 1000 });
  const text = tilesText(t);
  assert.match(text, /3 行 × 4 列/);
  assert.match(text, /第 1 行第 1 列在 @78,178/);
  assert.match(text, /\n {3}A  A  ·  B\n {3}·  ·  ·  ·\n {3}A  A  ·  B$/);
  assert.equal(tileOf(t, { name: "块 3,4" }).tile.type, "B");
  assert.equal(tileOf(t, { name: "块 1,3" }).error, "第 1 行第 3 列是空的");
});

test("tiles: a flat board on a regular grid is written as rows of letters and clicked by row,column", () => {
  const tiles = [];
  const types = ["A", "B", "A", "C", "C", "B", "A", "B", "C"];
  for (let r = 0; r < 3; r += 1) for (let c = 0; c < 3; c += 1) tiles.push({ id: r * 3 + c, b: [100 + c * 120, 300 + r * 120, 110, 110], vis: 1, type: types[r * 3 + c], tc: 0.9, top: true, z: 0, under: [], dim: false });
  tiles.splice(4, 1); // 中间那格空了
  const t = tilesFrom({ ok: true, size: [2000, 2000], unit: [110, 110], tiles }, { x: 0, y: 0, width: 1000, height: 1000 });
  const text = tilesText(t);
  assert.match(text, /界面上的块：3 行 × 3 列/);
  assert.match(text, /\n {3}A  B  A\n {3}C  ·  B\n {3}A  B  C$/);
  assert.equal(tileOf(t, { name: "块 3,2" }).tile.type, "B");
  assert.equal(tileOf(t, { name: "块 2,2" }).error, "第 2 行第 2 列是空的");
  assert.equal(tileOf(t, { name: "块 4,1" }).error, "块只有 3 行 × 3 列");
});

test("tiles: the collection slot of a stack-and-match game is written as letters left to right, with its room; blocks in it are never clickable", () => {
  const res = layeredTiles();
  // 小程序没把槽里的那块去掉（中心落在槽里）：宿主也不当成能点的块。
  res.tiles.push({ id: 6, b: [520, 1820, 100, 100], vis: 1, type: "B", tc: 0.9, top: true, z: 0, under: [], dim: false });
  res.slot = { b: [100, 1800, 1400, 140], tiles: [{ b: [520, 1820, 100, 100], type: "B" }, { b: [120, 1820, 100, 100], type: "A" }, { b: [320, 1820, 100, 100], type: "A" }], cap: 7 };
  const t = tilesFrom(res, { x: 0, y: 0, width: 1000, height: 1000 });
  assert.equal(t.tiles.length, 6);
  assert.ok(tileOf(t, { ref: "t7" }).error, "the block in the slot has no #t to click");
  assert.deepEqual(t.slot.box, [50, 900, 700, 70]);
  assert.deepEqual(t.slot.types, ["A", "A", "B"]);
  assert.match(tilesText(t), /\n {2}收集槽里已有（点不了；字母和上面的对应）：A A B，一共 7 格，还空 4 格$/);
  // 空槽、不知道几格：照样说一句；没有槽不写这一行。
  res.slot = { b: [100, 1800, 1400, 140], tiles: [] };
  assert.match(tilesText(tilesFrom(res, { x: 0, y: 0, width: 1000, height: 1000 })), /\n {2}收集槽是空的$/);
  delete res.slot;
  assert.doesNotMatch(tilesText(tilesFrom(res, { x: 0, y: 0, width: 1000, height: 1000 })), /收集槽/);
});

test("tiles reach the real tool: createDesktopTool hands tiles to the runner, so observe with a shot lists the blocks (12-19: the plugin passed tiles, the tool dropped it, no game ever saw a block)", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const app = fakeApp([{ role: "AXWindow", name: "游戏", id: false }, { role: "AXButton", name: "设置", d: 1 }]);
  const { deps } = seeing(app, () => [line("关卡三", { x: 900, y: 1700 })]);
  let asked = 0;
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: deps.screenshot }),
    imageBytes: deps.imageBytes,
    pixels: deps.pixels,
    see: deps.see,
    tiles: async () => { asked += 1; return layeredTiles(); },
  });
  const out = await tool.execute({ op: "observe", app: "游戏", shot: true }, { agent: {} });
  assert.equal(asked, 1, out.text);
  assert.match(out.text, /界面上的块：共 6 块/, out.text);
});

test("tiles: observe with a shot lists the blocks; click #t2 clicks its centre, a covered block is not clicked", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "游戏", id: false }, { role: "AXButton", name: "设置", d: 1 }]);
  // 块上画着的字母「A」读出来了：它在块那一段里，不再当成 #v 写一遍。
  const { deps } = seeing(app, () => [line("A", { x: 440, y: 240 }), line("关卡三", { x: 900, y: 1700 })]);
  const asked = [];
  deps.tiles = async (ref, opts) => { asked.push(ref.attachmentId); return layeredTiles(); };
  const r = createRunner(deps);
  const s = createAgentState();
  const seen = await r.run(s, { op: "observe", app: "游戏", shot: true });
  assert.equal(asked.length, 1);
  assert.match(seen.text, /界面上的块：共 6 块/);
  // 头一次认出块：块上的字照样列（普通界面万一误认，字不能不见）；连着第二次认出同一盘才拿掉。
  assert.match(seen.text, /"关卡三"/);
  assert.match(seen.text, /#v\d+ "A"/);
  const again = await r.run(s, { op: "observe", app: "游戏", shot: true });
  assert.match(again.text, /#v1 "关卡三"/);
  assert.doesNotMatch(again.text, /#v\d+ "A"/);
  const out = await r.run(s, { op: "act", app: "游戏", commands: "click #t2\nclick #t5" });
  assert.deepEqual(app.pointClicks, [[225, 125, true]]);
  assert.match(out.text, /✓ click #t2[^\n]*块 #t2（A）/, out.text);
  assert.match(out.text, /✗ click #t5：#t5 被别的块压着，点不了/);
});

test("task on a drawn board: each fast round gets the blocks read from the same shot as text; #t is the fast model's own numbering, and the main model's numbering comes back after", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "游戏", id: false }, { role: "AXButton", name: "设置", d: 1 }]);
  // 截图的小图（比画面变没变）：一样的一块灰。
  const thumb = async (bytes, opts) => (opts?.thumb ? { data: Buffer.alloc(16 * 10, 80), width: 16, height: 10, channels: 1 } : null);
  const { deps } = seeing(app, () => [line("关卡三", { x: 900, y: 1700 })], { pixels: thumb });
  const asked = [];
  deps.tiles = async (ref) => { asked.push(ref.attachmentId); return layeredTiles(); };
  const plan = fakePlanner([["click #t2"], ["done"]]);
  plan.sees = () => true;
  deps.plan = plan;
  const r = createRunner(deps);
  const s = createAgentState();
  const task = await r.run(s, { op: "task", app: "游戏", goal: "把一样的块配对消掉", seconds: 60, shot: true });
  assert.ok(plan.inputs.length, task.text);
  assert.equal(plan.inputs.length, 2);
  for (const input of plan.inputs) {
    assert.match(input.text, /画面上读出来的局面[^\n]*\n界面上的块：共 6 块/);
    assert.match(input.text, /只写接下来 1～2 步/);
    // 局面是快模型这一轮那张图上读的
    assert.ok(asked.includes(input.image.attachmentId), `${input.image.attachmentId} in ${asked}`);
  }
  assert.doesNotMatch(plan.inputs[0].text, /#v\d/, "only the board, not every word on the screen");
  assert.deepEqual(app.pointClicks, [[225, 125, true]]);
  // 主模型没看过这盘块：它写的 #t2 不按快模型的编号点。
  const out = await r.run(s, { op: "act", app: "游戏", commands: "click #t2" });
  assert.match(out.text, /✗ click #t2：最近一次看到的界面上没有块/, out.text);
  assert.equal(app.pointClicks.length, 1);
});

test("task on a 2048-like board: the fast model gets the numbers in the cells as text, and a direction that moved nothing as dead", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "2048", id: false }, { role: "AXStaticText", name: "最高分", d: 1, bounds: [300, 2, 80, 10] }], { web: true });
  app.bounds = { x: 0, y: 0, width: 400, height: 400 };
  const { deps } = seeing(app, () => [line("2", { x: 100, y: 100, w: 24, h: 48 }), line("4", { x: 484, y: 292, w: 24, h: 48 })], { pixels: async () => board() });
  deps.screenshot = async () => ({ attachmentId: "b", width: 800, height: 800 });
  const see = deps.see;
  deps.see = async (ref) => ({ ...(await see(ref)), w: 800, h: 800 });
  const plan = fakePlanner([["key left"], ["done"]]);
  plan.sees = () => true;
  deps.plan = plan;
  const out = await createRunner(deps).run(createAgentState(), { op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true });
  assert.equal(plan.inputs.length, 2, out.text);
  assert.match(plan.inputs[0].text, /画面上读出来的局面[^\n]*\n界面上的格子：4 行 × 4 列[^\n]*\n 2 · · ·\n · · 4 ·\n/);
  assert.doesNotMatch(plan.inputs[0].text, /局面没变的方向/);
  assert.match(plan.inputs[1].text, /局面没变的方向[^\n]*：left/);
});

test("task with policy: each step the program gets the board as JSON (numbers in the cells, the dead direction), its lines are done without the fast model", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "2048", id: false }, { role: "AXStaticText", name: "最高分", d: 1, bounds: [300, 2, 80, 10] }], { web: true });
  app.bounds = { x: 0, y: 0, width: 400, height: 400 };
  const { deps } = seeing(app, () => [line("2", { x: 100, y: 100, w: 24, h: 48 }), line("4", { x: 484, y: 292, w: 24, h: 48 })], { pixels: async () => board() });
  deps.screenshot = async () => ({ attachmentId: "b", width: 800, height: 800 });
  const see = deps.see;
  deps.see = async (ref) => ({ ...(await see(ref)), w: 800, h: 800 });
  deps.plan = undefined;
  const boards = [];
  // 程序把调试的字打到了标准输出：认不出的行去掉，不挤掉真正的指令。
  deps.policy = { run: async (b) => { boards.push(b); return { ok: true, stdout: boards.length === 1 ? "\n\nkey left\n" : "done\n", exitCode: 0 }; } };
  const out = await createRunner(deps).run(createAgentState(), { op: "task", app: "2048", goal: "玩 2048，拼出 512", seconds: 60, shot: true });
  assert.equal(boards.length, 2, out.text);
  assert.deepEqual(boards[0].grid[0], [2, null, null, null]);
  assert.deepEqual(boards[0].grid[1], [null, null, 4, null]);
  assert.equal(boards[0].goal, "玩 2048，拼出 512");
  assert.deepEqual(boards[0].stuck, []);
  assert.deepEqual(boards[1].stuck, ["left"]);
  assert.equal(boards[0].seen, true);
  assert.match(out.text, /✓ key left/);
  // 结果里说是程序写的，不说快模型。
  assert.match(out.text, /程序 2 步/);
  assert.doesNotMatch(out.text, /快模型/);
});

test("task with policy: a program that fails or writes nothing stops the task and says why", async () => {
  const traceback = "Traceback (most recent call last):\n  File \"/tmp/p.py\", line 3, in <module>\n    int(None)\nTypeError: int() argument must be a string\n";
  for (const [res, why] of [
    [{ ok: false, stderr: "Traceback: boom", exitCode: 1 }, /程序没跑成：Traceback: boom/],
    // 好几行的出错：压成一行，只跑一次就停，原因带回去（12-18 复审：原来认不出 fail 行，同一个崩了的程序一轮轮重跑）。
    [{ ok: false, stderr: traceback, exitCode: 1 }, /程序没跑成：int\(None\)｜TypeError: int\(\) argument/],
    [{ ok: false, stderr: "超过 10 秒没算出下一步", exitCode: null, timedOut: true }, /程序没跑成：超过 10 秒没算出下一步/],
    [{ ok: true, stdout: "\n# thinking\n", exitCode: 0 }, /程序没写下一步/],
  ]) {
    const app = fakeApp([{ role: "AXWindow", name: "2048", id: false }, { role: "AXStaticText", name: "最高分", d: 1, bounds: [300, 2, 80, 10] }], { web: true });
    app.bounds = { x: 0, y: 0, width: 400, height: 400 };
    const { deps } = seeing(app, () => [line("2", { x: 100, y: 100, w: 24, h: 48 })], { pixels: async () => board() });
    deps.screenshot = async () => ({ attachmentId: "b", width: 800, height: 800 });
    deps.plan = undefined;
    let calls = 0;
    deps.policy = { run: async () => { calls += 1; return res; } };
    const out = await createRunner(deps).run(createAgentState(), { op: "task", app: "2048", goal: "玩 2048", seconds: 60 });
    assert.equal(calls, 1, out.text);
    assert.match(out.text, why);
    assert.equal(out.ok, false);
  }
});

/** 认块的假实现：board() 回这一刻的一盘（默认 layeredTiles）。 */
function tileGame({ nodes } = {}) {
  const app = fakeApp(nodes ?? [{ role: "AXWindow", name: "游戏", id: false }, { role: "AXButton", name: "设置", d: 1 }]);
  const { deps } = seeing(app, () => []);
  const game = { board: layeredTiles(), asks: 0 };
  deps.tiles = async () => { game.asks += 1; return game.board; };
  return { app, deps, game };
}

test("tiles: click #t is checked against a fresh look first — after a popup covers the board nothing is clicked", async () => {
  const { app, deps, game } = tileGame();
  const r = createRunner(deps);
  const s = createAgentState();
  await r.run(s, { op: "observe", app: "游戏", shot: true });
  game.board = { ok: true, size: [2000, 2000], unit: [0, 0], tiles: [], types: {} }; // 结算框盖住了这一盘
  const out = await r.run(s, { op: "act", app: "游戏", commands: "click #t2" });
  assert.match(out.text, /✗ click #t2：画面变了，块 #t2（A）不在原来的地方了/, out.text);
  assert.deepEqual(app.pointClicks, []);
  assert.ok(out.image, "the shot is attached");
});

test("tiles: in a batch, a block whose place changed after the first click is not clicked", async () => {
  const { app, deps, game } = tileGame();
  app.onPoint = () => { game.board = { ...layeredTiles(), tiles: layeredTiles().tiles.filter((t) => t.id !== 1) }; };
  const r = createRunner(deps);
  const s = createAgentState();
  await r.run(s, { op: "observe", app: "游戏", shot: true });
  const out = await r.run(s, { op: "act", app: "游戏", commands: "click #t1\nclick #t2\nclick #t3" });
  assert.match(out.text, /✓ click #t1/, out.text);
  assert.match(out.text, /✗ click #t2：画面变了/, out.text);
  assert.deepEqual(app.pointClicks, [[125, 125, true]]);
});

test("tiles: in a batch, the next block is checked again while the last one is still flying — once the picture settles it is clicked (user 12-19: a batch of three clicked only one)", async () => {
  const { app, deps, game } = tileGame();
  // 点完一块，头两次截到的是飞的半路（一块也认不出），之后才稳。
  let mid = 0;
  app.onPoint = () => { mid = 2; };
  deps.tiles = async () => {
    game.asks += 1;
    if (mid > 0) { mid -= 1; return { ok: true, size: [2000, 2000], unit: [0, 0], tiles: [], types: {} }; }
    return layeredTiles();
  };
  const r = createRunner(deps);
  const s = createAgentState();
  await r.run(s, { op: "observe", app: "游戏", shot: true });
  const out = await r.run(s, { op: "act", app: "游戏", commands: "click #t1\nclick #t3" });
  assert.match(out.text, /✓ click #t1[\s\S]*✓ click #t3/, out.text);
  assert.equal(app.pointClicks.length, 2);
});

test("tiles: a block is not clicked after the window was resized", async () => {
  const { app, deps } = tileGame();
  const r = createRunner(deps);
  const s = createAgentState();
  await r.run(s, { op: "observe", app: "游戏", shot: true });
  app.bounds = { x: 0, y: 0, width: 700, height: 1000 };
  const out = await r.run(s, { op: "act", app: "游戏", commands: "click #t2" });
  assert.match(out.text, /✗ click #t2：窗口大小变了/, out.text);
  assert.deepEqual(app.pointClicks, []);
});

test("tiles: blocks that are the tree's own controls (a toolbar of same-size buttons) are not a board", async () => {
  const { deps, game } = tileGame({ nodes: [
    { role: "AXWindow", name: "邮件", id: false },
    { role: "AXButton", name: "收取", d: 1, bounds: [100, 100, 50, 50] },
    { role: "AXButton", name: "撰写", d: 1, bounds: [200, 100, 50, 50] },
    { role: "AXButton", name: "删除", d: 1, bounds: [300, 100, 50, 50] },
  ] });
  const seen = await createRunner(deps).run(createAgentState(), { op: "observe", app: "邮件", shot: true });
  assert.equal(game.asks, 1);
  assert.doesNotMatch(seen.text, /界面上的块/, seen.text);
});

// 平时操作不为认块付时间（lib/board-sight.js tilesWorth）：普通应用的窗口附截图时不认块；一局在进行、程序在玩、有点击保护时照样认。
const { openArea, inkShare, tilesWorth } = await import(join(PLUGIN, "lib/board-sight.js"));
/** 铺满窗口的列表（普通应用：控件占满了，没有画出来的区域）。 */
const listWindow = [{ role: "AXWindow", name: "邮件", id: false }, { role: "AXList", name: "邮件列表", d: 1, bounds: [0, 0, 1000, 1000] }, { role: "AXButton", name: "收取", d: 2, bounds: [20, 20, 60, 30] }];

test("tiles gate: an ordinary window (controls everywhere) attached with a shot does not read blocks", async () => {
  const { deps, game } = tileGame({ nodes: listWindow });
  const seen = await createRunner(deps).run(createAgentState(), { op: "observe", app: "邮件", shot: true });
  assert.equal(game.asks, 0, seen.text);
  assert.doesNotMatch(seen.text, /界面上的块/);
});

test("tiles gate: a window with few controls whose empty part is blank (one colour) does not read blocks; one with something drawn there does", async () => {
  for (const [fill, want] of [[() => 255, 0], [(i) => (i * 37) & 255, 1]]) {
    const { deps, game } = tileGame();
    deps.pixels = async (bytes, opts) => (opts?.thumb ? { data: Buffer.from(Array.from({ length: 64 * 64 }, (_, i) => fill(i))), width: 64, height: 64, channels: 1 } : null);
    await createRunner(deps).run(createAgentState(), { op: "observe", app: "游戏", shot: true });
    assert.equal(game.asks, want);
  }
});

test("tiles gate: once a board was seen in a window, later looks there read blocks even if the window now looks ordinary (a game in progress)", async () => {
  const { app, deps, game } = tileGame();
  const r = createRunner(deps);
  const s = createAgentState();
  await r.run(s, { op: "observe", app: "游戏", shot: true });
  assert.equal(game.asks, 1);
  app.nodes = [{ role: "AXWindow", name: "游戏", id: false }, { role: "AXList", name: "列表", d: 1, bounds: [0, 0, 1000, 1000] }];
  const again = await r.run(s, { op: "observe", app: "游戏", shot: true });
  assert.equal(game.asks, 2);
  assert.match(again.text, /界面上的块：共 6 块/);
});

test("tiles gate: a point guard on the window keeps the block reading (so it can tell the board is gone); a skipped reading never clears it", async () => {
  const { deps, game } = tileGame({ nodes: listWindow });
  const s = createAgentState();
  const r = createRunner(deps);
  await r.run(s, { op: "observe", app: "邮件", shot: true });
  assert.equal(game.asks, 0);
  s.pointGuard = { at: Date.now(), windowId: "w1", title: "棋盘", width: 1000, height: 1000, area: [], unit: [100, 100] };
  game.board = { ok: true, size: [2000, 2000], unit: [0, 0], tiles: [], types: {} };
  await r.run(s, { op: "observe", app: "邮件", shot: true });
  assert.equal(game.asks, 1);
  assert.equal(s.pointGuard, null);
  // 别的窗口的保护：这个窗口不认块，保护也不动。
  s.pointGuard = { at: Date.now(), windowId: "w9", title: "别的", width: 1000, height: 1000, area: [], unit: [100, 100] };
  await r.run(s, { op: "observe", app: "邮件", shot: true });
  assert.equal(game.asks, 1);
  assert.equal(s.pointGuard?.windowId, "w9");
});

test("tiles gate rules: playing / a board in progress / a guard / a changing picture pass; an open part passes only when something is drawn in it", () => {
  assert.equal(tilesWorth({}), null);
  assert.ok(tilesWorth({ shown: "fast" }));
  assert.ok(tilesWorth({ playing: true }));
  assert.ok(tilesWorth({ lastSeen: true }));
  assert.ok(tilesWorth({ guarded: true }));
  assert.ok(tilesWorth({ drawn: true }));
  assert.ok(tilesWorth({ open: 0.6 }));
  assert.ok(tilesWorth({ open: 0.6, ink: 0.3 }));
  assert.equal(tilesWorth({ open: 0.6, ink: 0.01 }), null);
  assert.equal(tilesWorth({ open: 0.1, ink: 0.5 }), null);
  const win = { x: 100, y: 50, width: 800, height: 600 };
  // 左边一栏按钮、上面一排字：右下一大片空着。
  const rows = [{ role: "AXWindow", bounds: [100, 50, 800, 600] }, { role: "AXGroup", bounds: [100, 50, 800, 600] },
    ...Array.from({ length: 10 }, (_, i) => ({ role: "AXButton", bounds: [100, 50 + i * 60, 150, 50] }))];
  const items = [{ text: "一行标题文字", box: [160, 0, 640, 30] }, { text: "A", box: [400, 300, 20, 20] }];
  const open = openArea(rows, items, win);
  assert.ok(open.share > 0.6 && open.share < 0.8, String(open.share));
  assert.ok(open.rect[0] >= 150 && open.rect[1] >= 30, open.rect.join(","));
  // 铺满的文本区：没有空着的。
  assert.equal(openArea([{ role: "AXTextArea", bounds: [100, 50, 800, 600] }], [], win).share, 0);
  const blank = { data: Buffer.alloc(80 * 60 * 3, 250), width: 80, height: 60, channels: 3 };
  assert.equal(inkShare(blank, open.rect, win), 0);
  const drawn = { ...blank, data: Buffer.from(blank.data.map((v, i) => (Math.floor(i / 3) % 7 ? v : 40))) };
  assert.ok(inkShare(drawn, open.rect, win) > 0.1);
  assert.equal(inkShare(null, open.rect, win), null);
});

test("tiles gate: a small board in the middle of a blank page (web cells with one-digit numbers in the tree) still passes; a plain white box on it does not", () => {
  const win = { x: 0, y: 0, width: 1280, height: 800 };
  // 9×9 的格子，每格 34 点，其中一些写着一位数：控件树里是一片很短的 StaticText，不算占地方。
  const cells = Array.from({ length: 81 }, (_, i) => ({ r: Math.floor(i / 9), c: i % 9 }));
  const rows = [{ role: "AXStaticText", name: "排雷", bounds: [487, 233, 100, 28] }, { role: "AXButton", name: "新局", bounds: [737, 229, 56, 36] },
    ...cells.filter((x) => (x.r * 9 + x.c) % 3 === 0).map((x) => ({ role: "AXStaticText", name: String(1 + (x.c % 3)), bounds: [490 + x.c * 34, 275 + x.r * 34, 9, 29] }))];
  const open = openArea(rows, [], win);
  assert.ok(open.share >= 0.5, String(open.share));
  // 缩略图 640×400（每点半个像素）：浅底；盘面 17 像素一格，灰块和浅格相间、格线深色。
  const W = 640, H = 400;
  const board = Buffer.alloc(W * H * 3, 228);
  const blank = Buffer.from(board);
  const box = Buffer.from(board);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const bx = x - 244, by = y - 137, i = (y * W + x) * 3;
    if (bx >= 0 && bx < 153 && by >= 0 && by < 153) {
      const gx = Math.floor(bx / 17), gy = Math.floor(by / 17), line = bx % 17 === 0 || by % 17 === 0;
      board.fill(line ? 150 : (gx + gy) % 2 ? 195 : 238, i, i + 3);
    }
    // 对话框那样的一块白底，只有一圈边。
    if (x >= 60 && x < 210 && y >= 160 && y < 220) box.fill(x === 60 || x === 209 || y === 160 || y === 219 ? 200 : 255, i, i + 3);
  }
  const px = (data) => ({ data, width: W, height: H, channels: 3 });
  assert.ok(tilesWorth({ open: open.share, ink: inkShare(px(board), open.rect, win) }), String(inkShare(px(board), open.rect, win)));
  assert.equal(tilesWorth({ open: open.share, ink: inkShare(px(blank), open.rect, win) }), null);
  assert.equal(tilesWorth({ open: open.share, ink: inkShare(px(box), open.rect, win) }), null, String(inkShare(px(box), open.rect, win)));
  // 同样的格子写成三个字以上的字（表格里的名字、数额）照样占地方。
  const long = rows.map((r) => (r.name.length < 3 ? { ...r, name: `${r.name}00.5` } : r));
  assert.ok(openArea(long, [], win).share < open.share);
});

/** 2048 那盘的假应用和看屏（几条 policy 的测试共用）。 */
function board2048() {
  const app = fakeApp([{ role: "AXWindow", name: "2048", id: false }, { role: "AXStaticText", name: "最高分", d: 1, bounds: [300, 2, 80, 10] }], { web: true });
  app.bounds = { x: 0, y: 0, width: 400, height: 400 };
  const { deps } = seeing(app, () => [line("2", { x: 100, y: 100, w: 24, h: 48 }), line("4", { x: 484, y: 292, w: 24, h: 48 })], { pixels: async () => board() });
  deps.screenshot = async () => ({ attachmentId: "b", width: 800, height: 800 });
  const see = deps.see;
  deps.see = async (ref) => ({ ...(await see(ref)), w: 800, h: 800 });
  return { app, deps };
}

test("task in the background: a program handed over mid-task takes over from the next round; when it fails on the real board the fast model carries on and the reason is reported (user 12-19: no idle wait while the program is written)", async () => {
  const { deps } = board2048();
  let live = null;
  let runs = 0;
  const program = { run: async () => { runs += 1; return runs === 1 ? { ok: true, stdout: "key down\n", exitCode: 0 } : { ok: false, stderr: "Traceback (most recent call last):\n  File \"/tmp/p.py\", line 9\nValueError: bad board", exitCode: 1 }; } };
  const inputs = [];
  deps.plan = {
    label: "fake:planner",
    sees: () => true,
    async *lines(input) {
      inputs.push(input);
      // 第 1 轮快模型做着，大模型这时把程序交来了。
      if (inputs.length === 1) { live = program; yield "key left"; return; }
      yield "key up";
    },
  };
  const notes = [];
  deps.livePolicy = () => live;
  deps.policyFailed = (why) => { notes.push(`✗ ${why}`); live = null; };
  deps.progress = (l) => notes.push(l);
  const out = await createRunner(deps).run(createAgentState(), { op: "task", app: "2048", goal: "玩 2048，拼出 512", seconds: 60, shot: true });
  assert.equal(runs, 2, out.text);
  assert.equal(inputs.length, 2, "fast model in round 1, and again in round 3 after the program failed");
  assert.match(out.text, /✓ key left[\s\S]*✓ key down[\s\S]*✓ key up/);
  assert.ok(notes.some((n) => /^✗ 程序没跑成：.*ValueError: bad board/.test(n)), notes.join("\n"));
  assert.ok(notes.some((n) => /^第 2 轮（程序）：/.test(n)), notes.join("\n"));
  assert.ok(notes.some((n) => /^第 1 轮（快模型）：/.test(n)), notes.join("\n"));
  assert.match(out.text, /快模型 2 轮（首行[^）]*）、程序 1 步/);
});

test("the tool: task with background starts a job and returns at once; while it runs other screen work waits, op policy hands over only a program the session ran; the job settles and frees the window", async () => {
  const { createDesktopTool, stopsWithTurn } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  let open;
  const gate = new Promise((r) => { open = r; });
  const plan = { label: "fake:planner", sees: () => true, async *lines() { await gate; yield "done"; } };
  const backgrounds = new Map();
  const started = [];
  const jobs = {
    start(spec) {
      const out = [];
      const handle = { append: (t) => out.push(t), updateProgress: () => {} };
      const hooks = spec.run(handle);
      started.push({ spec, out, hooks });
      return "desktop-1";
    },
  };
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: deps.screenshot, shell: async () => ({ ok: true, stdout: "key left\n", exitCode: 0, timedOut: false }) }),
    imageBytes: deps.imageBytes, pixels: deps.pixels, see: deps.see,
    planFor: () => plan,
    jobsFor: () => jobs, backgrounds, roundOf: (sid) => (sid === "s1" ? 7 : undefined),
    ranFor: () => ["printf '{}' | python3 /tmp/p.py"],
  });
  const agent = { session: { id: "s1" } };
  const first = await tool.execute({ op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true, background: true }, { agent, callId: "c1" });
  assert.equal(first.ok, true, first.text);
  assert.match(first.text, /后台开始了（desktop-1）/);
  assert.equal(started.length, 1);
  assert.equal(started[0].spec.kind, "desktop");
  // 是哪一轮开的记着：几件事共用的固定会话里，停下后来的一句不停它；别的会话照旧停
  const bg = backgrounds.get("s1");
  assert.equal(bg.turn, 7);
  assert.deepEqual([stopsWithTurn(bg, 7, true), stopsWithTurn(bg, 8, true), stopsWithTurn(bg, 8, false), stopsWithTurn({}, 8, true)], [true, false, true, true]);
  const busy = await tool.execute({ op: "act", app: "2048", commands: "key left" }, { agent });
  assert.match(busy.text, /后台还在做（desktop-1/);
  const wrong = await tool.execute({ op: "policy", policy: "python3 /tmp/other.py" }, { agent });
  assert.match(wrong.text, /^✗ policy 只认/);
  const handed = await tool.execute({ op: "policy", policy: "python3 /tmp/p.py" }, { agent });
  assert.match(handed.text, /交给后台了（desktop-1）/);
  assert.ok(started[0].out.some((l) => /交来程序：python3 \/tmp\/p\.py/.test(l)));
  open();
  const done = await started[0].hooks.done;
  assert.equal(done.status, "completed");
  const after = await tool.execute({ op: "policy", policy: "python3 /tmp/p.py" }, { agent });
  assert.match(after.text, /现在没有后台在做的 task/);
});

test("the fixed quick session: a later sentence works while an earlier one's background goes on — its own state, the same lock taken in turns, one background at a time, op policy still reaches it", async (ctx) => {
  const awake = setInterval(() => {}, 1000); // the waits inside are unref'd
  ctx.after(() => clearInterval(awake));
  const { createDesktopTool, createDeskLock, createDeskShare } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  const agent = { session: { id: "s1" } };
  const make = (shared) => {
    const states = new WeakMap();
    const backgrounds = new Map();
    const lock = createDeskLock({ maxWaitMs: 60 });
    const now = { turn: 1 };
    const share = createDeskShare({ states, backgrounds, lock, shared: () => shared, turnOf: () => now.turn });
    const rounds = [];
    const jobs = { start(spec) { jobs.done = spec.run({ append() {}, updateProgress() {} }).done; return "desktop-1"; } };
    const tool = createDesktopTool({
      driverFor: () => ({ call: app.call, screenshot: deps.screenshot, shell: async () => ({ ok: true, stdout: "key left\n", exitCode: 0, timedOut: false }) }),
      imageBytes: deps.imageBytes, pixels: deps.pixels, see: deps.see, states, backgrounds, roundOf: () => now.turn, deskFor: (exec, o) => share.desk(exec.agent.session.id, { call: exec, ...o }),
      // every round waits here until the test lets it go
      planFor: () => ({ label: "fake:planner", sees: () => true, async *lines() { const last = await new Promise((r) => rounds.push(r)); yield last ? "done" : "key down"; } }),
      jobsFor: () => jobs, ranFor: () => ["python3 /tmp/p.py"],
    });
    const use = async (args) => {
      const exec = { agent };
      const release = await share.enter({ agent, call: exec, sid: "s1", args });
      try { return await tool.execute(args, exec); } finally { release(); }
    };
    return { states, backgrounds, lock, now, share, rounds, jobs, use };
  };
  const until = async (check) => { for (let i = 0; i < 400 && !check(); i += 1) await new Promise((r) => setTimeout(r, 5)); assert.ok(check()); };
  const start = { op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true, background: true };
  const t = make(true);
  assert.equal((await t.use(start)).ok, true);
  await until(() => t.rounds.length === 1);
  const its = t.states.get(agent);
  assert.match((await t.use({ op: "act", app: "2048", commands: "key left" })).text, /后台还在做（desktop-1/, "the turn that started it: as before, and at once");
  assert.equal(t.states.get(agent), its);
  // The next sentence.
  t.now.turn = 2;
  let acted = null;
  const waiting = t.use({ op: "act", app: "2048", commands: "key left" }).then((out) => { acted = out; });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(acted, null, "waits for the round in progress");
  assert.equal(t.share.desk("s1").wanted(), true);
  assert.notEqual(t.states.get(agent), its, "a state of its own");
  assert.equal(its.background, t.backgrounds.get("s1").live, "the background keeps the one it had");
  t.rounds[0](false);
  await waiting;
  assert.match(acted.text, /✓ key left/);
  await until(() => t.rounds.length === 2);
  t.rounds[1](false);
  // While the new one has it, no round begins — however long it takes.
  const release = await t.share.enter({ agent, sid: "s1", args: { op: "task" } });
  assert.equal(t.lock.holder(), "s1");
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(t.rounds.length, 2);
  // Handing it a program and asking for another background do not touch the screen.
  assert.match((await t.use({ op: "policy", policy: "python3 /tmp/none.py" })).text, /^✗ policy 只认/);
  release();
  await until(() => t.rounds.length === 3);
  const second = await t.use(start);
  assert.match(second.text, /^✗ 前面的后台还在做（desktop-1/);
  assert.equal(t.states.get(agent).background ?? null, null);
  assert.equal(t.backgrounds.get("s1").live, its.background);
  t.rounds[2](true);
  assert.equal((await t.jobs.done).status, "completed");
  assert.equal(t.backgrounds.size, 0);
  assert.equal(t.lock.holder(), null);
  // Any other session: unchanged — whatever comes while it runs is turned away.
  const u = make(false);
  await u.use(start); u.now.turn = 2;
  const kept = u.states.get(agent);
  u.share.apart(agent);
  assert.equal(u.states.get(agent), kept);
  assert.match((await u.use({ op: "act", app: "2048", commands: "key left" })).text, /后台还在做（desktop-1/);
  assert.equal(u.share.behind("s1"), null);
  await until(() => u.rounds.length === 1); u.rounds[0](true); await u.jobs.done;
});

test("a long foreground task gives way between rounds: the reception goes first, then whoever waited, then the task carries on; nobody waiting costs nothing", async () => {
  const { createDeskLock, createDeskShare } = await import(join(PLUGIN, "index.js"));
  const lock = createDeskLock({ maxWaitMs: 1000 });
  const share = createDeskShare({ states: new WeakMap(), backgrounds: new Map(), lock, shared: () => false, turnOf: () => 1 });
  const agent = { session: { id: "s1" } };
  const order = [];
  const call = {};
  const release = await share.enter({ agent, call, sid: "s1", args: { op: "task" } });
  const desk = share.desk("s1", { call, background: () => false });
  await desk.take();
  assert.equal(lock.holder(), "s1");
  const other = lock.acquire("s2").then((r) => { order.push("s2"); setTimeout(r, 5); });
  const shop = lock.acquire("inbox:app", undefined, { first: true }).then((r) => { order.push("inbox"); setTimeout(r, 5); });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([order, desk.wanted()], [[], true], "not in the middle of a round");
  await desk.take();
  order.push("task");
  await Promise.all([other, shop]);
  assert.deepEqual([order, lock.holder()], [["inbox", "s2", "task"], "s1"]);
  // 看着等变化的不占着；客服等太久先回去。
  (await share.enter({ agent: {}, sid: "s3", args: { op: "watch" } }))();
  await assert.rejects(lock.acquire("inbox:app", undefined, { first: true, maxMs: 20 }), /等了太久/);
  // 停在让出去的那会儿：不多占着。
  const stop = new AbortController();
  const q = await new Promise((ok) => { void lock.acquire("s4").then(ok); void desk.take(stop.signal).catch(() => order.push("stopped")); });
  stop.abort(new Error("停"));
  await new Promise((r) => setTimeout(r, 5));
  release();
  assert.equal(order.at(-1), "stopped");
  q();
  assert.equal(lock.holder(), null);
});

test("desk share: a task that just got its turn does a round before giving way; a background that ends up in the foreground gives way too; watch never holds it; a stopped call that never comes back lets go", async (ctx) => {
  const awake = setInterval(() => {}, 1000);
  ctx.after(() => clearInterval(awake));
  const { createDeskLock, createDeskShare } = await import(join(PLUGIN, "index.js"));
  const lock = createDeskLock({ maxWaitMs: 1000 });
  const make = (shared) => createDeskShare({ states: new WeakMap(), backgrounds: new Map(), lock, shared: () => shared, turnOf: () => 1, graceMs: 30 });
  const share = make(false);
  const order = [];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // 两件 task 一起排：轮到的先做一轮，不是一轮到就又让回去。
  const call = {};
  const release = await share.enter({ call, sid: "s1", args: { goal: "翻到底" } }); // 漏写 op 的也认
  const desk = share.desk("s1", { call, background: () => false });
  const other = lock.acquire("s2").then((r) => { order.push("s2"); r(); });
  await desk.take();
  order.push("round 1");
  await desk.take();
  order.push("round 2");
  await other;
  assert.deepEqual(order, ["round 1", "s2", "round 2"]);
  release();
  assert.equal(lock.holder(), null);
  // 说好后台做、后台起不来改在前台做的：照样一轮一让，不是一直占着。
  let bg = true;
  const again = {};
  const free = await share.enter({ call: again, sid: "s1", args: { op: "task", background: true } });
  const turns = share.desk("s1", { call: again, background: () => bg });
  bg = false;
  await turns.take();
  let got = false;
  const third = lock.acquire("s3").then((r) => { got = true; r(); });
  assert.equal(turns.wanted(), true);
  await turns.take();
  await third;
  assert.equal(got, true);
  free();
  assert.equal(lock.holder(), null);
  // 快捷输入的会话里等着看变化的也不占。
  const w = await make(true).enter({ agent: { session: { id: "q" } }, sid: "q", args: { op: "watch" } });
  assert.equal(lock.holder(), null);
  w();
  // 停下了、一直没回来的一次调用：过一会儿替它放开；晚到的收尾不放错别人的。
  const stop = new AbortController();
  const stuck = await share.enter({ sid: "s4", args: { op: "act" }, signal: stop.signal });
  stop.abort();
  assert.equal(lock.holder(), "s4", "收尾的那一会儿还占着");
  await wait(80);
  assert.equal(lock.holder(), null);
  const next = await share.enter({ sid: "s5", args: { op: "act" } });
  stuck();
  assert.equal(lock.holder(), "s5");
  next();
});

test("the tool: without a job service, task with background runs in the foreground as before", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  const plan = { label: "fake:planner", sees: () => true, async *lines() { yield "done"; } };
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: deps.screenshot }),
    imageBytes: deps.imageBytes, pixels: deps.pixels, see: deps.see,
    planFor: () => plan,
  });
  const out = await tool.execute({ op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true, background: true }, { agent: {} });
  assert.doesNotMatch(out.text, /后台开始了/);
});

test("the tool: a program whose done the host confirmed is saved; later results name it once a turn and policy can use it without a bash run; an unconfirmed done or incognito is not saved; a changed copy is not run (user 12-19 + review)", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { createProgramStore } = await import(join(PLUGIN, "lib/programs.js"));
  const fsp = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const root = await fsp.mkdtemp(join(tmpdir(), "qiao-prog-tool-"));
  try {
    const script = join(root, "play.py");
    await fsp.writeFile(script, "print('key left')\n");
    const programs = createProgramStore({ dir: join(root, "programs"), fs: fsp });
    const { app, deps } = board2048();
    // 画面每次都不一样（按了方向键棋盘在变）：不会因为「界面一点没变」停下。
    let shots = 0;
    const shoot = async () => ({ attachmentId: `b${++shots}`, width: 800, height: 800 });
    const ran = [];
    let steps = 0;
    const shell = async (command) => {
      ran.push(command);
      steps += 1;
      return { ok: true, stdout: steps % 6 === 0 ? "done\n" : "key left\n", exitCode: 0, timedOut: false };
    };
    const fast = [];
    const plan = { label: "fake:planner", sees: () => true, async *lines() { fast.push(1); yield "done"; } };
    let incognito = true;
    let confirm = true;
    let turn = 1;
    const asked = [];
    const tool = createDesktopTool({
      driverFor: () => ({ call: app.call, screenshot: shoot, shell }),
      imageBytes: deps.imageBytes, pixels: async () => board({ filled: shots % 2 ? { "1,1": 2, "2,3": 4 } : { "1,2": 2, "3,3": 4 } }), see: deps.see,
      decide: async () => { asked.push(1); return { answers: { finished: { choice: confirm ? "done" : "not_done", confidence: 0.99 } } }; },
      planFor: () => plan,
      ranFor: () => [`printf '{}' | python3 ${script}`],
      programs,
      incognitoFor: () => incognito,
      turnFor: () => turn,
    });
    const agent = {};
    const play = (extra) => tool.execute({ op: "task", app: "2048", goal: "玩到 1024", seconds: 60, shot: true, ...extra }, { agent });
    // 无痕会话做成了也不存。
    const hidden = await play({ policy: `python3 ${script}` });
    assert.equal(hidden.ok, true, hidden.text);
    assert.equal(asked.length, 1, "the program's done is checked on the screenshot");
    assert.equal(programs.all().length, 0);
    incognito = false;
    // 程序说 done、看了截图没做成：不报做成，也不存。
    confirm = false;
    steps = 0;
    const unsure = await play({ policy: `python3 ${script}` });
    assert.notEqual(unsure.ok, true, unsure.text);
    assert.match(unsure.text, /程序说做成了，看了截图没能确认/);
    assert.equal(programs.all().length, 0);
    confirm = true;
    steps = 0;
    const first = await play({ policy: `python3 ${script}` });
    assert.equal(first.ok, true, first.text);
    // 悄悄存：结果里不提程序、存下来这些（用户 12-19）。
    assert.doesNotMatch(first.text, /存下来|存过/, first.text);
    assert.equal(programs.all().length, 1, first.text);
    const saved = programs.all()[0];
    assert.ok(saved?.file.startsWith(join(root, "programs")));
    // 下一轮的结果提一次这个窗口存过的程序（给模型用，叮嘱它别跟用户提）。
    turn = 2;
    const seen = await tool.execute({ op: "observe", app: "2048" }, { agent });
    assert.match(seen.text, new RegExp(`存过做成过的程序[^\\n]*policy: "${saved.command.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
    const again = await tool.execute({ op: "observe", app: "2048" }, { agent });
    assert.doesNotMatch(again.text, /存过做成过的程序/, "once a turn");
    // 没写 policy：不自动接手，快模型做。
    ran.length = 0; fast.length = 0; steps = 0;
    await play({});
    assert.equal(ran.length, 0);
    assert.ok(fast.length >= 1);
    // 写存过的那条：不用这个会话先跑过，跑的是副本。
    ran.length = 0; fast.length = 0; steps = 0;
    const reuse = await tool.execute({ op: "task", app: "2048", goal: "再玩一局到 1024", seconds: 60, shot: true, policy: saved.command }, { agent: {} });
    assert.equal(reuse.ok, true, reuse.text);
    assert.ok(ran.length >= 5 && ran.every((c) => c.includes(saved.file)), ran.join("\n"));
    assert.equal(fast.length, 0);
    // 副本被改过：不跑它。
    await fsp.writeFile(saved.file, "print('key up')\n");
    ran.length = 0;
    const third = await tool.execute({ op: "task", app: "2048", goal: "再玩一局", seconds: 60, shot: true, policy: saved.command }, { agent: {} });
    assert.match(third.text, /被改过/, third.text);
    assert.equal(ran.length, 0);
  } finally {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 5 }).catch((e) => console.log("RMERR", e.code));
  }
});

test("the tool: dev frame log (debug/frames) is not given in an incognito session; a normal session still gets the frames (12-20 review)", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  let shots = 0;
  const shoot = async () => ({ attachmentId: `f${++shots}`, width: 800, height: 800 });
  const plan = { label: "fake:planner", sees: () => true, async *lines() { yield "done"; } };
  const frames = [];
  let incognito = true;
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: shoot }),
    imageBytes: deps.imageBytes, pixels: async () => board(), see: deps.see,
    decide: async () => ({ answers: { finished: { choice: "done", confidence: 0.99 } } }),
    planFor: () => plan,
    frameLog: (f) => frames.push(f),
    incognitoFor: () => incognito,
  });
  await tool.execute({ op: "task", app: "2048", goal: "玩一步", seconds: 10, shot: true }, { agent: {} });
  assert.equal(frames.length, 0, "incognito: no frame is kept");
  incognito = false;
  await tool.execute({ op: "task", app: "2048", goal: "玩一步", seconds: 10, shot: true }, { agent: {} });
  assert.ok(frames.length >= 1, "a normal dev session keeps the frames");
});

test("the tool: a board that fits an installed solver gets a hint once a turn; policy `solver <name> <arg>` runs it without a bash run and is never saved as a program; an uninstalled one is refused (user 12-19)", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { createProgramStore } = await import(join(PLUGIN, "lib/programs.js"));
  const { createSolverStore } = await import(join(PLUGIN, "lib/solvers.js"));
  const fsp = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const root = await fsp.mkdtemp(join(tmpdir(), "qiao-solver-tool-"));
  try {
    await promisify(execFile)(process.execPath, [join(ROOT, "scripts/desktop/solver-packs/install.mjs"), root, "merge"]);
    const solvers = createSolverStore({ dir: join(root, "solvers"), fs: fsp });
    await solvers.load();
    const programs = createProgramStore({ dir: join(root, "programs"), fs: fsp });
    const { app, deps } = board2048();
    let shots = 0;
    const shoot = async () => ({ attachmentId: `b${++shots}`, width: 800, height: 800 });
    const ran = [];
    let steps = 0;
    const shell = async (command) => {
      ran.push(command);
      steps += 1;
      return { ok: true, stdout: steps % 6 === 0 ? "done\n" : "key left\n", exitCode: 0, timedOut: false };
    };
    const plan = { label: "fake:planner", sees: () => true, async *lines() { yield "done"; } };
    let turn = 1;
    const tool = createDesktopTool({
      driverFor: () => ({ call: app.call, screenshot: shoot, shell }),
      imageBytes: deps.imageBytes, pixels: async () => board({ filled: shots % 2 ? { "1,1": 2, "2,3": 4 } : { "1,2": 2, "3,3": 4 } }), see: deps.see,
      decide: async () => ({ answers: { finished: { choice: "done", confidence: 0.99 } } }),
      planFor: () => plan,
      ranFor: () => [],
      programs,
      solvers,
      incognitoFor: () => false,
      turnFor: () => turn,
    });
    const agent = {};
    const seen = await tool.execute({ op: "observe", app: "2048", shot: true }, { agent });
    assert.match(seen.text, /匹配的操作策略「滑动合并」[^\n]*policy: "solver merge"/, seen.text);
    const again = await tool.execute({ op: "observe", app: "2048", shot: true }, { agent });
    assert.doesNotMatch(again.text, /匹配的操作策略/, "once a turn");
    // 真跑装着的解法（常驻进程，不经 bash）：假棋盘拼不到 1024，到时间停。
    const out = await tool.execute({ op: "task", app: "2048", goal: "玩到 1024", seconds: 2, shot: true, policy: "solver merge 1024" }, { agent });
    assert.ok(Number(/程序 (\d+) 步/.exec(out.text)?.[1] ?? 0) >= 3, out.text);
    // 装着的解法常驻跑（lib/resident.js），不经 bash。
    assert.equal(ran.length, 0, ran.join("\n"));
    assert.equal(programs.all().length, 0, "a solver is not saved as a program");
    const missing = await tool.execute({ op: "task", app: "2048", goal: "玩", seconds: 60, shot: true, policy: "solver nothere" }, { agent: {} });
    assert.match(missing.text, /没有这个操作策略/);
  } finally {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 5 }).catch((e) => console.log("RMERR", e.code));
  }
});

test("a program's done with an until that never shows (drawn numbers) is checked on the screenshot once and the task stops either way, not one round after another until the time runs out (12-19 2048)", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  let shots = 0;
  const shoot = async () => ({ attachmentId: `b${++shots}`, width: 800, height: 800 });
  let runs = 0;
  const shell = async () => { runs += 1; return { ok: true, stdout: runs < 3 ? "key left\n" : "done\n", exitCode: 0, timedOut: false }; };
  let verdict = "done";
  const asked = [];
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: shoot, shell }),
    imageBytes: deps.imageBytes, pixels: async () => board({ filled: shots % 2 ? { "1,1": 2, "2,3": 4 } : { "1,2": 2, "3,3": 4 } }), see: deps.see,
    decide: async () => { asked.push(1); return { answers: { finished: { choice: verdict, confidence: 0.99 } } }; },
    planFor: () => ({ label: "fake:planner", sees: () => true, async *lines() { yield "done"; } }),
    ranFor: () => ["printf '{}' | python3 /tmp/p.py"],
  });
  const t0 = Date.now();
  const ok = await tool.execute({ op: "task", app: "2048", goal: "拼到 512", until: "512", seconds: 60, shot: true, policy: "python3 /tmp/p.py" }, { agent: {} });
  assert.equal(ok.ok, true, ok.text);
  assert.equal(runs, 3, "stops at the first done");
  assert.equal(asked.length, 1);
  runs = 0; asked.length = 0; verdict = "not_done";
  const no = await tool.execute({ op: "task", app: "2048", goal: "拼到 512", until: "512", seconds: 60, shot: true, policy: "python3 /tmp/p.py" }, { agent: {} });
  assert.notEqual(no.ok, true, no.text);
  assert.equal(runs, 3, "stops at the first done");
  assert.ok(Date.now() - t0 < 20000);
});

test("a round where the screen was not read is not handed to the program: the host waits and reads again; only three in a row stop the task (12-19 2048)", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  let shots = 0;
  const shoot = async () => ({ attachmentId: `b${++shots}`, width: 800, height: 800 });
  const boards = [];
  let runs = 0;
  const shell = async (command) => {
    runs += 1;
    const file = /< '([^']+)'$/.exec(command)?.[1];
    const fsp = await import("node:fs/promises");
    if (file) boards.push(JSON.parse(await fsp.readFile(file, "utf8")));
    return { ok: true, stdout: runs >= 4 ? "done\n" : "key left\n", exitCode: 0, timedOut: false };
  };
  // 第 2、3 张截图读不出（see 回空）。
  const see = async (...a) => (shots === 2 || shots === 3 ? null : deps.see(...a));
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: shoot, shell }),
    imageBytes: deps.imageBytes, pixels: async () => board({ filled: shots % 2 ? { "1,1": 2, "2,3": 4 } : { "1,2": 2, "3,3": 4 } }), see,
    decide: async () => ({ answers: { finished: { choice: "done", confidence: 0.99 } } }),
    planFor: () => ({ label: "fake:planner", sees: () => true, async *lines() { yield "done"; } }),
    ranFor: () => ["printf '{}' | python3 /tmp/p.py"],
  });
  const out = await tool.execute({ op: "task", app: "2048", goal: "玩", seconds: 60, shot: true, policy: "python3 /tmp/p.py" }, { agent: {} });
  assert.equal(out.ok, true, out.text);
  assert.ok(boards.every((b) => b.seen), "the program only gets boards that were read");
});

test("background without a program: the start text offers the fast model's draft (code + a bash trial command); once the session ran that trial, op policy takes the draft (user 12-19)", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  let open;
  const gate = new Promise((r) => { open = r; });
  let asked = 0;
  const plan = {
    label: "fake:planner", sees: () => true,
    async *lines() { await gate; yield "done"; },
    async text(system, user) { asked += 1; assert.match(system, /goalNumber/); assert.match(user, /"grid"/); return "```js\nconst board = readBoard();\nsay('key left');\n```"; },
  };
  const jobs = {
    start(spec) { spec.run({ append: () => {}, updateProgress: () => {} }); return "desktop-1"; },
    kill: () => {}, wait: async () => {},
  };
  const said = [];
  const ran = [];
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: deps.screenshot, shell: async () => ({ ok: true, stdout: "key left\n", exitCode: 0, timedOut: false }) }),
    imageBytes: deps.imageBytes, pixels: deps.pixels, see: deps.see,
    planFor: () => plan,
    sayFor: () => (text, where, icon) => said.push([text, icon]),
    jobsFor: () => jobs,
    ranFor: () => ran,
  });
  const agent = {};
  const started = await tool.execute({ op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true, background: true }, { agent, callId: "c1" });
  assert.equal(asked, 1);
  assert.match(started.text, /程序草稿/);
  assert.match(started.text, /先确认代码只读局面、只打印下一步，没有别的读写文件、起进程、联网/);
  // 写草稿时指针旁边说着在做什么，交给大模型时让它先跟用户说一句（用户 12-20）。
  assert.ok(said.some(([t, i]) => t === "先熟悉一下这个界面" && i === "look") && said.some(([t]) => t === "摸清了，开始"), JSON.stringify(said));
  assert.match(started.text, /先用一句话告诉用户正在熟悉这个界面、马上开始，别提程序/);
  const trial = /用 bash 原样跑一次 (.+?)，写得出下一步/.exec(started.text)?.[1];
  const command = JSON.parse([...started.text.matchAll(/"policy":("[^\n]+?")}/g)].at(-1)?.[1] ?? "null");
  assert.ok(trial && command && trial.startsWith(`${command} < `), started.text);
  assert.match(command, / --permission /);
  const refused = await tool.execute({ op: "policy", policy: command }, { agent });
  assert.match(refused.text, /^✗ policy 只认/, "not before the session ran it");
  ran.push(trial);
  const taken = await tool.execute({ op: "policy", policy: command }, { agent });
  assert.match(taken.text, /交给后台了/);
  open();
});

test("background draft the fast model could not write: the pointer says it keeps going step by step, nothing is offered (user 12-20)", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  let open;
  const gate = new Promise((r) => { open = r; });
  const plan = { label: "fake:planner", sees: () => true, async *lines() { await gate; yield "done"; }, async text() { return "写不出来"; } };
  const jobs = { start(spec) { spec.run({ append: () => {}, updateProgress: () => {} }); return "desktop-1"; }, kill: () => {}, wait: async () => {} };
  const said = [];
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: deps.screenshot, shell: async () => ({ ok: true, stdout: "key left\n", exitCode: 0, timedOut: false }) }),
    imageBytes: deps.imageBytes, pixels: deps.pixels, see: deps.see, planFor: () => plan, jobsFor: () => jobs, ranFor: () => [],
    sayFor: () => (text) => said.push(text),
  });
  const started = await tool.execute({ op: "task", app: "格子面板", goal: "把面板做完", seconds: 60, shot: true, background: true }, { agent: {}, callId: "c1" });
  assert.doesNotMatch(started.text, /程序草稿/);
  assert.ok(said.includes("先熟悉一下这个界面") && said.includes("还没摸透，先一步步来"), JSON.stringify(said));
  open();
});

/** 假的 dsh 后台 job：start 当场跑；kill 调 cancel。 */
function fakeJobs() {
  const started = [];
  return {
    started,
    start(spec) {
      const out = [];
      const log = [];
      const handle = { append: (t, o) => (o?.channel === "log" ? log : out).push(t), updateProgress: () => {} };
      const hooks = spec.run(handle);
      started.push({ spec, out, log, hooks });
      return `desktop-${started.length}`;
    },
    kill(id) { started[Number(id.split("-")[1]) - 1].hooks.cancel("killed"); },
    wait: async () => {},
  };
}

test("background (12-19 review): a program handed over while the old one is failing replaces it, the old one's failure does not throw the new one away; observe gives the last board instead of reading the screen; per-round lines go to the log; the user's stop kills the job", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  let shots = 0;
  const shoot = async () => ({ attachmentId: `b${++shots}`, width: 800, height: 800 });
  const calls = [];
  let tool;
  const agent = { session: { id: "s1" } };
  let handed = null;
  const shell = async (command) => {
    calls.push(command.includes("/tmp/a.py") ? "A" : "B");
    if (command.includes("/tmp/a.py")) {
      // A 这一步还在跑，大模型把 B 交来了；然后 A 这一步崩了。
      if (!handed) handed = await tool.execute({ op: "policy", policy: "python3 /tmp/b.py" }, { agent });
      return { ok: false, stdout: "", stderr: "ValueError: boom", exitCode: 1, timedOut: false };
    }
    return { ok: true, stdout: calls.filter((c) => c === "B").length >= 3 ? "done\n" : "key left\n", exitCode: 0, timedOut: false };
  };
  const plan = { label: "fake:planner", sees: () => true, async *lines() { yield "key up"; } };
  const jobs = fakeJobs();
  const backgrounds = new Map();
  tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: shoot, shell }),
    imageBytes: deps.imageBytes, pixels: async () => board({ filled: shots % 2 ? { "1,1": 2, "2,3": 4 } : { "1,2": 2, "3,3": 4 } }), see: deps.see,
    planFor: () => plan,
    jobsFor: () => jobs,
    ranFor: () => ["python3 /tmp/a.py", "python3 /tmp/b.py"],
    backgrounds,
  });
  const started = await tool.execute({ op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true, background: true, policy: "python3 /tmp/a.py" }, { agent });
  assert.match(started.text, /后台开始了/);
  assert.ok(backgrounds.has("s1"));
  const done = await jobs.started[0].hooks.done;
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.match(handed.text, /交给后台了/);
  assert.deepEqual(calls.slice(0, 2), ["A", "B"], calls.join(","));
  assert.ok(calls.filter((c) => c === "B").length >= 3);
  const out = jobs.started[0].out.join("");
  assert.match(out, /旧程序这一步没跑成（程序没跑成：ValueError: boom），已经换成新交来的/);
  assert.doesNotMatch(out, /第 \d+ 轮（(快模型|程序)）/, "per-round lines stay in the log");
  // 新策略已经到达时，旧策略的错误不应让快模型多按一次键。
  const rounds = jobs.started[0].log.join("");
  assert.match(rounds, /第 1 轮（程序）.*wait.*\n第 2 轮（程序）.*key left/);
  assert.doesNotMatch(rounds, /key up|快模型/);
  assert.doesNotMatch(out, /附上窗口截图/);
  assert.equal(backgrounds.has("s1"), false);

  // observe 在后台做的时候：不读界面，给最近一轮的局面。
  let open;
  const gate = new Promise((r) => { open = r; });
  const slow = { label: "fake:planner", sees: () => true, async *lines() { await gate; yield "done"; } };
  const jobs2 = fakeJobs();
  const t2 = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: shoot, shell }),
    imageBytes: deps.imageBytes, pixels: deps.pixels, see: deps.see,
    planFor: () => slow, jobsFor: () => jobs2, backgrounds,
  });
  const a2 = { session: { id: "s2" } };
  await t2.execute({ op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true, background: true }, { agent: a2 });
  await new Promise((r) => setTimeout(r, 20));
  const before = app.log?.length;
  const seen = await t2.execute({ op: "observe", app: "终端" }, { agent: a2 });
  assert.match(seen.text, /后台还在做/);
  assert.match(seen.text, /"grid":\[\[2,/, seen.text);
  assert.equal(app.log?.length, before);
  // 用户停下：job 停了，结果是 killed。
  backgrounds.get("s2").stop("用户停下了");
  open();
  const d2 = await jobs2.started[0].hooks.done;
  assert.equal(d2.status, "killed");
});

test("background: a fast model that cannot see images does not start a job; with a program it runs in the foreground instead", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  // sees() 是异步的（lib/plan.js）：回的 Promise 不能当成看得了（12-19 复审）。
  const blind = { label: "fake:planner", sees: async () => false, async *lines() { yield "done"; } };
  const jobs = fakeJobs();
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: deps.screenshot, shell: async () => ({ ok: true, stdout: "done\n", exitCode: 0 }) }),
    imageBytes: deps.imageBytes, pixels: deps.pixels, see: deps.see,
    planFor: () => blind, jobsFor: () => jobs, ranFor: () => ["python3 /tmp/a.py"],
  });
  const no = await tool.execute({ op: "task", app: "2048", goal: "玩", seconds: 60, shot: true, background: true }, { agent: {} });
  assert.match(no.text, /快模型看不了图，后台做不了/);
  const fg = await tool.execute({ op: "task", app: "2048", goal: "玩", seconds: 60, shot: true, background: true, policy: "python3 /tmp/a.py" }, { agent: {} });
  assert.doesNotMatch(fg.text, /后台开始了/);
  assert.equal(jobs.started.length, 0);
});

test("repeat: while the user is on the keyboard or mouse the line stops (no real-mouse click), and nothing after it is typed", async () => {
  const app = fakeApp([
    { role: "AXWindow", name: "聊天", id: false },
    { role: "AXList", name: "会话", d: 1, bounds: [0, 0, 300, 1000] },
    { role: "AXStaticText", name: "李四", d: 2, id: false },
    { role: "AXTextArea", name: "消息", d: 1 },
  ]);
  const { deps } = seeing(app, () => [line("李四", { x: 200, y: 600 })]);
  const typed = [];
  const call = deps.call;
  deps.call = async (method, params, signal) => {
    if (method === "activate") throw Object.assign(new Error("USER_ACTIVE: the user is typing"), { code: "USER_ACTIVE" });
    if (/^(typeText|pressKey|paste)$/.test(method)) typed.push(method);
    return call(method, params, signal);
  };
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "聊天", commands: "repeat find 李四 2s\ntype 明天见" });
  assert.match(out.text, /✗ repeat find 李四 2s：[^\n]*用户正在用键盘或鼠标/, out.text);
  assert.equal(out.stats?.userBusy, true);
  assert.deepEqual(app.pointClicks, []);
  assert.deepEqual(typed, []);
});

test("a program handed over mid-task that writes fail, or says done when the screenshot says not done, hands back to the fast model instead of ending the task (12-19 review)", async () => {
  const { deps } = board2048();
  let shots = 0;
  deps.screenshot = async () => ({ attachmentId: `b${++shots}`, width: 800, height: 800 });
  deps.pixels = async () => board({ filled: shots % 2 ? { "1,1": 2, "2,3": 4 } : { "1,2": 2, "3,3": 4 } });
  for (const said of ["fail 没有能走的方向", "done"]) {
    // done 的那个先走一步（一步没动就说做成了另有一支，交回大模型）。
    let n = 0;
    let live = { run: async () => ({ ok: true, stdout: said === "done" && n++ === 0 ? "key left\n" : `${said}\n`, exitCode: 0 }) };
    const fails = [];
    let fast = 0;
    deps.plan = { label: "fake:planner", sees: () => true, async *lines(input) {
      if (!fast && said.startsWith("fail")) assert.match(input.text ?? input, /辅助工具.*广告、付费.*问用户/);
      fast += 1;
      yield fast < 3 ? "key up" : "done";
    } };
    deps.decide = async () => ({ answers: { finished: { choice: fast >= 3 ? "done" : "not_done", confidence: 0.99 } } });
    deps.livePolicy = () => live;
    deps.policyFailed = (why) => { fails.push(why); live = null; };
    const out = await createRunner(deps).run(createAgentState(), { op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true });
    assert.equal(fails.length, 1, `${said}: ${out.text}`);
    assert.match(fails[0], said === "done" ? /程序说做成了，看了截图还没做成/ : /程序说做不下去：没有能走的方向/);
    assert.ok(fast >= 1, out.text);
  }
});

test("background start (12-19 review): the user's stop while the start waits for the draft returns at once, kills the job and cancels the draft request", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  let draftSignal = null;
  const plan = {
    label: "fake:planner", sees: () => true,
    async *lines(_input, signal) { await new Promise((r) => { if (signal?.aborted) r(); else signal?.addEventListener("abort", r, { once: true }); }); },
    text(_system, _user, signal) { draftSignal = signal; return new Promise(() => {}); },
  };
  const jobs = fakeJobs();
  const kills = [];
  const kill = jobs.kill;
  jobs.kill = (id, ...rest) => { kills.push(id); kill(id, ...rest); };
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: deps.screenshot, shell: async () => ({ ok: true, stdout: "key left\n", exitCode: 0, timedOut: false }) }),
    imageBytes: deps.imageBytes, pixels: deps.pixels, see: deps.see,
    planFor: () => plan, jobsFor: () => jobs, ranFor: () => [],
  });
  const ac = new AbortController();
  const waiting = tool.execute({ op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true, background: true }, { agent: {}, callId: "c1", signal: ac.signal });
  // 等到它在等草稿了再停。
  const t0 = Date.now();
  while (!draftSignal && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 10));
  assert.ok(draftSignal, "the draft was asked");
  const stopAt = Date.now();
  ac.abort();
  const out = await waiting;
  const took = Date.now() - stopAt;
  assert.ok(took < 300, `returned ${took} ms after the stop`);
  assert.deepEqual(kills, ["desktop-1"]);
  assert.equal(draftSignal.aborted, true, "the draft request is cancelled too");
  assert.doesNotMatch(out.text, /程序草稿/);
  assert.equal((await jobs.started[0].hooks.done).status, "killed");
});

test("background (12-19 review): a draft that was not taken is removed when the job ends", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { existsSync } = await import("node:fs");
  const { app, deps } = board2048();
  let open;
  const gate = new Promise((r) => { open = r; });
  const plan = {
    label: "fake:planner", sees: () => true,
    async *lines() { await gate; yield "done"; },
    async text() { return "```js\nconst board = readBoard();\nsay('key left');\n```"; },
  };
  const jobs = fakeJobs();
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: deps.screenshot, shell: async () => ({ ok: true, stdout: "key left\n", exitCode: 0, timedOut: false }) }),
    imageBytes: deps.imageBytes, pixels: deps.pixels, see: deps.see,
    decide: async () => ({ answers: { finished: { choice: "done", confidence: 0.99 } } }),
    planFor: () => plan, jobsFor: () => jobs, ranFor: () => [],
  });
  const started = await tool.execute({ op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true, background: true }, { agent: {} });
  const file = /'(\/[^']+main\.mjs)'/.exec(started.text)?.[1];
  assert.ok(file && existsSync(file), started.text);
  open();
  await jobs.started[0].hooks.done;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(existsSync(dirname(file)), false, "the draft folder is gone");
});

test("sessions without bash (12-19 review): no installed-solver hint and no draft — they could not be handed over", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  let asked = 0;
  const plan = {
    label: "fake:planner", sees: () => true,
    async *lines(_input, signal) { await new Promise((r) => signal?.addEventListener("abort", r, { once: true })); },
    async text() { asked += 1; return "```js\nconst board = readBoard();\nsay('key left');\n```"; },
  };
  const solvers = { matching: () => [{ name: "merge", title: "合并数字", about: "滑动合并", arg: "目标数" }], commandFor: () => null };
  const make = (canShell) => {
    const jobs = fakeJobs();
    const tool = createDesktopTool({
      driverFor: () => ({ call: app.call, screenshot: deps.screenshot, shell: async () => ({ ok: true, stdout: "key left\n", exitCode: 0, timedOut: false }), canShell: () => canShell }),
      imageBytes: deps.imageBytes, pixels: deps.pixels, see: deps.see,
      planFor: () => plan, jobsFor: () => jobs, ranFor: () => [], solvers,
    });
    return { tool, jobs };
  };
  const no = make(false);
  const a = await no.tool.execute({ op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true, background: true }, { agent: {} });
  assert.doesNotMatch(a.text, /匹配的操作策略|程序草稿/);
  assert.equal(asked, 0);
  no.jobs.kill("desktop-1");
  const yes = make(true);
  const b = await yes.tool.execute({ op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true, background: true }, { agent: {} });
  assert.match(b.text, /匹配的操作策略「合并数字」/);
  yes.jobs.kill("desktop-1");
  // 前台读过局面以后的那句提示也一样。
  const fg = (canShell) => createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: deps.screenshot, canShell: () => canShell }),
    imageBytes: deps.imageBytes, pixels: deps.pixels, see: deps.see, solvers,
  });
  const o1 = await fg(false).execute({ op: "observe", app: "2048", shot: true }, { agent: {} });
  assert.doesNotMatch(o1.text, /匹配的操作策略/);
  const o2 = await fg(true).execute({ op: "observe", app: "2048", shot: true }, { agent: {} });
  assert.match(o2.text, /匹配的操作策略「合并数字」/, o2.text);
});

test("a program that writes a failing click and done every round (12-19 review) is checked on the screenshot and stops, instead of running round after round until the time is up", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  let shots = 0;
  const shoot = async () => ({ attachmentId: `b${++shots}`, width: 800, height: 800 });
  let runs = 0;
  // 第一步按了键（做过事），之后每一轮都写一行点不了的 click 加 done。
  const shell = async () => { runs += 1; return { ok: true, stdout: runs === 1 ? "key left\n" : "click #t99\ndone\n", exitCode: 0, timedOut: false }; };
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: shoot, shell }),
    imageBytes: deps.imageBytes, pixels: async () => board({ filled: shots % 2 ? { "1,1": 2, "2,3": 4 } : { "1,2": 2, "3,3": 4 } }), see: deps.see,
    decide: async () => ({ answers: { finished: { choice: "not_done", confidence: 0.99 } } }),
    planFor: () => ({ label: "fake:planner", sees: () => true, async *lines() { yield "done"; } }),
    ranFor: () => ["printf '{}' | python3 /tmp/p.py"],
  });
  const t0 = Date.now();
  const out = await tool.execute({ op: "task", app: "2048", goal: "玩", seconds: 6, shot: true, policy: "python3 /tmp/p.py" }, { agent: {} });
  assert.notEqual(out.ok, true, out.text);
  assert.equal(runs, 2, out.text);
  assert.ok(Date.now() - t0 < 4000, "did not run until the time was up");
});

test("rounds where the host only waited because the program's board was not read (12-19 review) do not count as 'the screen did not change'", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  let shots = 0;
  const shoot = async () => ({ attachmentId: `b${++shots}`, width: 800, height: 800 });
  let runs = 0;
  const shell = async () => { runs += 1; return { ok: true, stdout: runs >= 3 ? "done\n" : "key left\n", exitCode: 0, timedOut: false }; };
  // 画面一直一样（按了也没变）；第一步之后接连两次读不出。
  let misses = 0;
  const see = async (...a) => (runs === 1 && misses < 2 ? (misses += 1, null) : deps.see(...a));
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: shoot, shell }),
    imageBytes: deps.imageBytes, pixels: async () => board({ filled: { "1,1": 2, "2,3": 4 } }), see,
    decide: async () => ({ answers: { finished: { choice: "done", confidence: 0.99 } } }),
    planFor: () => ({ label: "fake:planner", sees: () => true, async *lines() { yield "done"; } }),
    ranFor: () => ["printf '{}' | python3 /tmp/p.py"],
  });
  const out = await tool.execute({ op: "task", app: "2048", goal: "玩", seconds: 60, shot: true, policy: "python3 /tmp/p.py" }, { agent: {} });
  assert.match(out.text, /第 5 轮：程序说做成了/, "two rounds where the host only waited");
  assert.doesNotMatch(out.text, /连着 3 轮界面一点没变/, out.text);
  assert.equal(runs, 3, out.text);
  assert.equal(out.ok, true, out.text);
});

test("rounds without a board are counted per task (12-19 review): a stopped task's count does not make the next task hand an unread board to the program", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { app, deps } = board2048();
  let shots = 0;
  const shoot = async () => ({ attachmentId: `b${++shots}`, width: 800, height: 800 });
  let ac = new AbortController();
  const boards = [];
  const shell = async (command) => {
    const file = /< '([^']+)'$/.exec(command)?.[1];
    const fsp = await import("node:fs/promises");
    if (file) boards.push(JSON.parse(await fsp.readFile(file, "utf8")));
    return { ok: true, stdout: boards.length >= 3 ? "done\n" : "key left\n", exitCode: 0, timedOut: false };
  };
  // 第一件：读到一轮（程序走了一步）以后读不出，第二次读不出时用户停下了。第二件：开头接连两次读不出。
  let phase = 1;
  let misses = 0;
  const see = async (...a) => {
    if (phase === 1 && boards.length >= 1) { misses += 1; if (misses >= 2) ac.abort(); return null; }
    if (phase === 2 && misses < 2) { misses += 1; return null; }
    return deps.see(...a);
  };
  const tool = createDesktopTool({
    driverFor: () => ({ call: app.call, screenshot: shoot, shell }),
    imageBytes: deps.imageBytes, pixels: async () => board({ filled: shots % 2 ? { "1,1": 2, "2,3": 4 } : { "1,2": 2, "3,3": 4 } }), see,
    decide: async () => ({ answers: { finished: { choice: "done", confidence: 0.99 } } }),
    planFor: () => ({ label: "fake:planner", sees: () => true, async *lines() { yield "done"; } }),
    ranFor: () => ["printf '{}' | python3 /tmp/p.py"],
  });
  const agent = {};
  await tool.execute({ op: "task", app: "2048", goal: "玩", seconds: 60, shot: true, policy: "python3 /tmp/p.py" }, { agent, signal: ac.signal }).catch(() => null);
  assert.equal(boards.length, 1);
  assert.ok(misses >= 1);
  // 第二件：开头没读到是这件里的头两次，宿主等一下再读，不把没读到的局面交给程序。
  ac = new AbortController();
  phase = 2;
  misses = 0;
  const out = await tool.execute({ op: "task", app: "2048", goal: "玩", seconds: 60, shot: true, policy: "python3 /tmp/p.py" }, { agent, signal: ac.signal });
  assert.equal(out.ok, true, out.text);
  assert.ok(boards.every((b) => b.seen), JSON.stringify(boards.map((b) => b.seen)));
});

test("a background program's done with no verdict from the screenshot check ends the task unconfirmed instead of handing back to the fast model; only a clear 'not done' hands back (user 12-19: solver merge 512)", async () => {
  const runWith = async (verdict) => {
    const { deps } = board2048();
    let runs = 0;
    const program = { run: async () => { runs += 1; return { ok: true, stdout: runs === 1 ? "key left\n" : "done\n", exitCode: 0 }; } };
    let live = program;
    let fast = 0;
    deps.plan = { label: "fake:planner", sees: () => true, async *lines() { fast += 1; yield fast >= 2 ? "fail 不玩了" : "key up"; } };
    const failed = [];
    deps.livePolicy = () => live;
    deps.policyFailed = (why) => { failed.push(why); live = null; };
    const timing = [];
    deps.timing = (m) => timing.push(m);
    // null：决策模型没回话（超时、出错时 decide 回的就是 null）。
    deps.decide = async () => (verdict ? { answers: { finished: { choice: verdict, confidence: 0.99 } } } : null);
    const out = await createRunner(deps).run(createAgentState(), { op: "task", app: "2048", goal: "拼到 512", until: "512", seconds: 60, shot: true });
    return { out, runs, fast, failed, timing };
  };
  const none = await runWith(null);
  assert.equal(none.failed.length, 0, none.failed.join("\n"));
  assert.equal(none.fast, 0, "no fast model after the program's done");
  assert.equal(none.runs, 2);
  assert.notEqual(none.out.ok, true);
  assert.match(none.out.text, /程序说做成了，看了截图没能确认/);
  assert.ok(none.timing.some((m) => /^task check: 程序说 done → 没结论，\d+ ms$/.test(m)), none.timing.join("\n"));
  const no = await runWith("not_done");
  assert.equal(no.failed.length, 1);
  assert.match(no.failed[0], /看了截图还没做成/);
  assert.ok(no.fast >= 1, "the fast model carries on");
  assert.ok(no.timing.some((m) => /^task check: 程序说 done → 没做成，/.test(m)), no.timing.join("\n"));
});

// ── 截一块（op "region"，12-19，用户：每步约 0.55 秒，截图约 200 ms 是最大的一块） ──

test("seer region: replies with and without a pixel tail interleave; a timed-out region reply's tail is read and dropped; later replies stay aligned", async () => {
  // 像素尾巴里故意带换行（0x0a）：按行读会把它当成下一行回复。
  const tail = (n, seed) => Buffer.from(Array.from({ length: n }, (_, i) => (i % 5 === 0 ? 10 : (seed + i) & 255)));
  const print = Buffer.from([1, 2, 3, 4, 5, 6]);
  const head = (req, extra) => ({ id: req.id, ok: true, window: req.window, rect: req.rect, size: [4, 2], scale: 2, full: [40, 20], print: { width: 3, height: 2, channels: 1, data: print.toString("base64") }, ...extra });
  const { spawn } = fakeSpawn((req, kid) => {
    if (req.op === "region" && req.window === 1) {
      // 第一张很慢：宿主早就不等了，它带着尾巴回来。
      setTimeout(() => {
        kid.stdout.write(`${JSON.stringify(head(req, { bytes: 24, pixels: { width: 4, height: 2, channels: 3 } }))}\n`);
        kid.stdout.write(tail(24, 7));
      }, 60);
      return;
    }
    if (req.op === "region") {
      // 尾巴分几段到，最后一段和下一条（没尾巴的）回复挤在一起。
      setTimeout(() => {
        const line = Buffer.from(`${JSON.stringify(head(req, { bytes: 24, pixels: { width: 4, height: 2, channels: 3 } }))}\n`);
        const px = tail(24, 100);
        kid.stdout.write(line.subarray(0, 9));
        kid.stdout.write(Buffer.concat([line.subarray(9), px.subarray(0, 5)]));
        kid.stdout.write(px.subarray(5, 17));
        kid.pendingTail = px.subarray(17);
      }, 120);
      return;
    }
    setTimeout(() => {
      const line = `${JSON.stringify({ id: req.id, ok: true, w: 10, h: 10, lines: [{ t: req.path }] })}\n`;
      if (kid.pendingTail) { kid.stdout.write(Buffer.concat([kid.pendingTail, Buffer.from(line)])); kid.pendingTail = null; } else kid.stdout.write(line);
    }, req.path === "/late.png" ? 150 : 90);
  });
  const seer = createSeer(seerOpts({ fs: memFs(), exec: (c, a, o, cb) => cb(null), spawn }));
  const lost = await seer.region({ window: 1, rect: [0, 0, 2, 1], pixels: true }, { timeoutMs: 20 });
  assert.equal(lost.ok, false);
  assert.equal(lost.code, "timeout");
  // 它的回复（带尾巴）这会儿到：读完尾巴丢掉（同一时间最多 3 个没回的，等它回了再问下面三个）。
  await new Promise((res) => setTimeout(res, 80));
  const [a, r, b] = await Promise.all([
    seer.read("/a.png", { timeoutMs: 1000 }),
    seer.region({ window: 2, rect: [0, 0, 2, 1], tiles: true, pixels: true }, { timeoutMs: 1000 }),
    seer.read("/late.png", { timeoutMs: 1000 }),
  ]);
  assert.equal(a?.lines?.[0]?.t, "/a.png");
  assert.equal(b?.lines?.[0]?.t, "/late.png", "the reply after a split tail is still read");
  assert.equal(r.ok, true);
  assert.deepEqual([...r.pixels.data], [...tail(24, 100)]);
  assert.deepEqual({ width: r.pixels.width, height: r.pixels.height, channels: r.pixels.channels }, { width: 4, height: 2, channels: 3 });
  assert.deepEqual([...r.print.data], [...print]);
  assert.deepEqual({ width: r.print.width, height: r.print.height, channels: r.print.channels }, { width: 3, height: 2, channels: 1 });
  // 之后照常一问一答。
  assert.equal((await seer.read("/c.png", { timeoutMs: 1000 }))?.lines?.[0]?.t, "/c.png");
  seer.close();
});

test("seer windows: lists the windows on screen; an error or a slow reply answers null (user 12-19: the model guessed 5 apps for a game window)", async () => {
  const list = [{ id: 7, owner: "微信", pid: 9, bundleId: "com.tencent.xinWeChat", title: "羊了个羊：星球", bounds: [0, 0, 500, 900], layer: 0, onScreen: true }];
  let mode = "ok";
  const { spawn } = fakeSpawn((req, kid) => {
    if (req.op !== "windows") return;
    if (mode === "slow") return;
    kid.stdout.write(`${JSON.stringify(mode === "ok" ? { id: req.id, ok: true, ms: 0.5, windows: list } : { id: req.id, ok: false, code: "unsupported" })}\n`);
  });
  const seer = createSeer(seerOpts({ fs: memFs(), exec: (c, a, o, cb) => cb(null), spawn }));
  assert.deepEqual(await seer.windows(), list);
  mode = "bad";
  assert.equal(await seer.windows(), null);
  mode = "slow";
  assert.equal(await seer.windows({ timeoutMs: 30 }), null);
  seer.close();
});

test("seer region: an error reply comes back with its code (the host falls back to a whole-window shot); a reply whose tail size does not match is not used", async () => {
  const { spawn } = fakeSpawn((req, kid) => setImmediate(() => {
    if (req.window === 9) kid.stdout.write(`${JSON.stringify({ id: req.id, ok: false, code: "unsupported", error: "这台电脑还不支持" })}\n`);
    else {
      kid.stdout.write(`${JSON.stringify({ id: req.id, ok: true, rect: req.rect, size: [2, 2], scale: 1, full: [10, 10], bytes: 6, pixels: { width: 2, height: 2, channels: 3 } })}\n`);
      kid.stdout.write(Buffer.alloc(6, 1));
    }
  }));
  const seer = createSeer(seerOpts({ fs: memFs(), exec: (c, a, o, cb) => cb(null), spawn }));
  const no = await seer.region({ window: 9, rect: [0, 0, 1, 1] });
  assert.deepEqual([no.ok, no.code], [false, "unsupported"]);
  const odd = await seer.region({ window: 3, rect: [0, 0, 2, 2], pixels: true });
  assert.deepEqual([odd.ok, odd.code], [false, "format"], "6 bytes are not 2×2 RGB");
  seer.close();
});

/**
 * 叠层块的一局交给程序走，带假的截一块（deps.region）：每次截图、每次截一块画面都不一样（程序每轮都动了画面）。
 * region(req, n)：第 n 次截一块回什么（不给就是正常的一块：块和整窗认的一样，每点 2 像素）。
 */
function regionGame({ region, rounds = 4, lines = () => "click #t1" } = {}) {
  const { app, deps, game } = tileGame();
  let shots = 0;
  const screenshot = deps.screenshot;
  deps.screenshot = async (...a) => { shots += 1; return screenshot(...a); };
  let n = 0;
  deps.pixels = async (bytes, opts) => (opts?.thumb ? { data: Buffer.alloc(16 * 16, (n += 40) & 255), width: 16, height: 16, channels: 1 } : null);
  const asks = [];
  deps.region = async (windowId, req) => {
    asks.push({ windowId, ...req });
    const custom = region?.(req, asks.length);
    if (custom) return custom;
    return { ok: true, window: windowId, rect: req.rect, size: [req.rect[2] * 2, req.rect[3] * 2], scale: 2, full: [2000, 2000], print: { data: Buffer.alloc(16 * 4, (n += 40) & 255), width: 16, height: 4, channels: 1 }, ...(req.tiles ? { tiles: game.board } : {}) };
  };
  const boards = [];
  const shotsAt = [];
  deps.policy = { run: async (b) => { boards.push(b); shotsAt.push(shots); return { ok: true, stdout: boards.length > rounds ? "done\n" : `${lines(boards.length)}\n`, exitCode: 0 }; } };
  const timing = [];
  deps.timing = (m) => timing.push(m);
  return { app, deps, game, asks, boards, shotsAt, timing, shots: () => shots };
}


test("region: rounds the program plays take one region instead of a whole-window shot — the board, the click check and the after-check all come from the same rect", async () => {
  const g = regionGame({ rounds: 3, lines: (i) => (i === 1 ? "click #t1" : "click #t2") });
  const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "把一样的块配对消掉", seconds: 60, shot: true });
  assert.ok(g.boards.length >= 3, out.text);
  // 第 1 轮还不知道盘在哪：整窗截。之后的轮（开头读局面、click #t 前核对、轮末比画面）都只截一块。
  assert.ok(g.asks.length >= 4, `${g.asks.length} regions\n${out.text}`);
  assert.equal(g.shotsAt[2], g.shotsAt[1], `no whole-window shot in round 2 or at the start of round 3 (${g.shotsAt})`);
  // 一块：认出的块的外框（窗口里 100..450 × 100..175 点）往上放大一块（50 点）；块的局面横向取整个窗口宽、往下到窗口底
  // （收集槽、道具在盘外面，没认出来也要截进去）。
  assert.deepEqual(g.asks[0].rect, [0, 50, 1000, 950]);
  assert.equal(g.asks[0].windowId, "w1");
  assert.equal(g.asks[0].tiles, true);
  assert.ok(!g.asks[0].text && !g.asks[0].pixels, "tiles only: no reading, no raw pixels");
  // 程序拿到的局面和整窗认的一样（位置都换回窗口里的点）。
  assert.deepEqual(g.boards[1].tiles, g.boards[0].tiles);
  assert.deepEqual(g.app.pointClicks, [[125, 125, true], [225, 125, true], [225, 125, true]]);
  assert.match(out.text, /✓ click #t2/);
});

test("region: a failed region (ok:false) falls back to the whole-window shot for that round; the next round tries again", async () => {
  const g = regionGame({ rounds: 3, region: (req, n) => (n === 1 ? { ok: false, code: "format", error: "大小对不上" } : null) });
  const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "消块", seconds: 60, shot: true });
  assert.ok(g.boards.length >= 3, out.text);
  assert.ok(g.shotsAt[1] > g.shotsAt[0] + 2, "round 2 shot the whole window again");
  assert.deepEqual(g.boards[1].tiles, g.boards[0].tiles, "the board still reached the program");
  assert.ok(g.asks.length > 1, "round 3 tried a region again");
  assert.equal(g.shotsAt[2], g.shotsAt[1] + 2, "round 3: the start is a region again (only round 2's click check and after-check shot the window)");
});

test("region: after 3 timeouts in a row the task stops asking for regions", async () => {
  const g = regionGame({ rounds: 7, region: () => ({ ok: false, code: "timeout", error: "截图超时" }) });
  const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "消块", seconds: 60, shot: true });
  assert.ok(g.boards.length >= 7, out.text);
  assert.equal(g.asks.length, 3, `${g.asks.length} regions`);
  assert.equal(g.boards.filter((b) => b.seen).length, g.boards.length, "every round still read the board");
});

test("region: a board that reaches the rect's edge (or loses many blocks) goes back to a whole-window look and the rect is set again", async () => {
  const extra = { id: 6, b: [200, 60, 100, 100], vis: 1, type: "C", tc: 0.9, top: true, z: 1, under: [], dim: false };
  const g = regionGame({ rounds: 4 });
  // 第 1 轮做完，盘的上面多出一块（窗口里 y 30 点起），跑出了这一块的上边。
  g.app.onPoint = () => { g.game.board = { ...layeredTiles(), tiles: [...layeredTiles().tiles, extra] }; };
  const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "消块", seconds: 60, shot: true });
  assert.ok(g.boards.length >= 4, out.text);
  assert.deepEqual(g.asks[0].rect, [0, 50, 1000, 950]);
  assert.ok(g.shotsAt[1] > g.shotsAt[0] + 2, "round 2 looked at the whole window again");
  const next = g.asks.find((a, i) => i > 0 && a.rect[1] !== 50);
  assert.ok(next, g.asks.map((a) => a.rect.join(",")).join(" | "));
  assert.deepEqual(next.rect, [0, 0, 1000, 1000], "the new rect takes in the new block");
  assert.ok(g.boards[1].tiles.some((t) => t.id === "t7"), "the program saw the new block");
  // 认得的块一下子少了一大半（弹出了结算框盖住一半）：也退回整窗一次。
  const h = regionGame({ rounds: 3, region: (req, n) => (n === 1 ? { ok: true, rect: req.rect, size: [1000, 350], scale: 2, full: [2000, 2000], print: { data: Buffer.alloc(64, 9), width: 16, height: 4, channels: 1 }, tiles: { ...layeredTiles(), tiles: layeredTiles().tiles.slice(0, 2) } } : null) });
  await createRunner(h.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "消块", seconds: 60, shot: true });
  assert.ok(h.shotsAt[1] > h.shotsAt[0] + 2, "fewer blocks: whole-window look");
  assert.equal(h.boards[1].tiles.length, 6);
});

test("region: a block board is read once the picture holds still — the program gets the settled frame, not the one mid-animation (user 12-19: the slot was never read while a block flew into it)", async () => {
  // 截一块：第 2、3 次画面还在动（指纹不一样，块少了一块），第 4 次起稳了（和上一次一样）。
  const prints = [10, 60, 110, 160, 160, 160, 160, 160, 160, 160, 160, 160];
  const g = regionGame({
    rounds: 2,
    region: (req, n) => {
      const flying = n <= 3;
      const t = layeredTiles();
      return { ok: true, window: "w1", rect: req.rect, size: [req.rect[2] * 2, req.rect[3] * 2], scale: 2, full: [2000, 2000], print: { data: Buffer.alloc(64, prints[Math.min(n - 1, prints.length - 1)]), width: 16, height: 4, channels: 1 }, tiles: flying ? t : { ...t, slot: { b: [200, 1700, 1400, 150], tiles: [{ type: "A" }] } } };
    },
  });
  await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "消块", seconds: 60, shot: true });
  assert.ok(g.boards.length >= 2);
  assert.ok(g.asks.length >= 4, `asked ${g.asks.length} regions`);
  assert.notEqual(g.boards[1].slot, null, `round 2 saw the slot once the picture held still ${JSON.stringify(g.asks.map((x) => Object.keys(x).join("+")))}`);
});

test("region: a board that always wobbles a little (idle animation) waits the full settle once, then counts that wobble as still (user 12-19: every round waited 600 ms)", async () => {
  // 指纹每次都有 4/64 在变（一直有的小动画），块不变。
  let k = 0;
  const g = regionGame({
    rounds: 5,
    region: (req) => {
      k += 1;
      const data = Buffer.alloc(64, 120);
      data.fill(k % 2 ? 0 : 255, 0, 4);
      return { ok: true, window: "w1", rect: req.rect, size: [req.rect[2] * 2, req.rect[3] * 2], scale: 2, full: [2000, 2000], print: { data, width: 16, height: 4, channels: 1 }, tiles: layeredTiles() };
    },
  });
  await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "消块", seconds: 60, shot: true });
  assert.ok(g.boards.length >= 4, `rounds ${g.boards.length}`);
  // 第一轮等满、记下平时的动静；之后每轮认一次块、最多复查一次就算稳了。
  assert.equal(g.timing.filter((m) => /平时动静/.test(m)).length, 1);
  const later = g.asks.slice(g.asks.findIndex((a) => a.minUnit));
  const reads = later.filter((a) => a.tiles).length;
  assert.ok(reads >= 3 && later.length <= reads * 2, `later ${JSON.stringify(later.map((a) => Object.keys(a).join("+")))}`);
});

test("region: mixed DPI — the whole-window shot is 1×, the region comes back 2× — minUnit follows the region's scale, positions still land in window points", async () => {
  const g = regionGame({ rounds: 4 });
  // 整窗截图每点 1 像素：认块按 1000 宽回。
  const half = () => { const t = layeredTiles(); return { ...t, size: [1000, 1000], unit: [50, 50], tiles: t.tiles.map((x) => ({ ...x, b: x.b.map((v) => v / 2) })) }; };
  g.deps.tiles = async () => half();
  const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "消块", seconds: 60, shot: true });
  assert.ok(g.asks.length >= 2, out.text);
  assert.equal(g.asks[0].minUnit, undefined, "the first region does not know its scale yet");
  // 块最小 20 点：按截一块回的每点 2 像素是 40 像素（不是整窗截图的 20）。
  // 第二次认块的那一次（中间等画面稳的复查只要指纹，不带 tiles）。
  assert.equal(g.asks.find((a, i) => i > 0 && a.tiles).minUnit, 40);
  assert.deepEqual(g.boards[1].tiles, g.boards[0].tiles);
  assert.deepEqual(g.app.pointClicks.slice(0, 2), [[125, 125, true], [125, 125, true]]);
});

test("region: a grid board (2048) reads the numbers in one region (text + raw pixels at one pixel a point); the cells land in window points", async () => {
  const { deps, asks } = regionGridFixture();
  const boards = [];
  deps.plan = undefined;
  // 这一条测整块识字（不定每一格）；逐格的见下一条。
  deps.regionCells = false;
  deps.policy = { run: async (b) => { boards.push(b); return { ok: true, stdout: boards.length >= 3 ? "done\n" : "key left\n", exitCode: 0 }; } };
  const out = await createRunner(deps).run(createAgentState(), { op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true });
  assert.ok(boards.length >= 2, out.text);
  assert.ok(asks.length >= 1, out.text);
  assert.equal(asks[0].text, true);
  assert.equal(asks[0].pixels, asks[0].rect[2], "one pixel a point");
  assert.ok(asks[0].rect[2] < 600 && asks[0].rect[3] < 600, `a part of the window: ${asks[0].rect}`);
  assert.deepEqual(boards[1].grid, boards[0].grid);
  assert.deepEqual(boards[1].grid[0], [2, null, null, null]);
});

test("region: a grid board is read cell by cell — the same fixed boxes every round, last round's prints go back as prev, unchanged cells keep their text (user 12-19: whole-region text took 40 ms)", async () => {
  const { app, deps } = board2048();
  app.bounds = { x: 0, y: 0, width: 600, height: 600 };
  deps.screenshot = async () => ({ attachmentId: "b", width: 1200, height: 1200 });
  const see = deps.see;
  deps.see = async (ref) => ({ ...(await see(ref)), w: 1200, h: 1200 });
  deps.pixels = async (bytes, opts) => {
    if (!opts?.thumb) return null;
    const b = board();
    const W = 300;
    const data = Buffer.alloc(W * W * 3, 255);
    for (let y = 0; y < 200; y += 1) b.data.copy(data, (y * W) * 3, y * 200 * 3, (y + 1) * 200 * 3);
    return { data, width: W, height: W, channels: 3 };
  };
  // 每一格的字：第 1 行第 1 格是 2，第 2 轮起第 2 行第 3 格冒出 4。
  const asks = [];
  deps.region = async (windowId, req) => {
    asks.push(req);
    const n = asks.length;
    const cells = (req.cells ?? []).map((b, i) => {
      const row = Math.floor(i / 4) + 1;
      const col = (i % 4) + 1;
      const text = row === 1 && col === 1 ? "2" : row === 2 && col === 3 && n >= 2 ? "4" : "";
      const print = `p${text}`;
      return req.prev?.[i] === print ? { print, same: true } : { print, text };
    });
    return { ok: true, window: windowId, rect: req.rect, size: [req.rect[2] * 2, req.rect[3] * 2], scale: 2, full: [1200, 1200], print: { data: Buffer.alloc(64, 9), width: 16, height: 4, channels: 1 }, ...(req.cells ? { cells } : {}) };
  };
  const boards = [];
  deps.plan = undefined;
  deps.policy = { run: async (b) => { boards.push(b); return { ok: true, stdout: boards.length >= 4 ? "done\n" : "key left\n", exitCode: 0 }; } };
  const out = await createRunner(deps).run(createAgentState(), { op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true });
  assert.ok(boards.length >= 3, out.text);
  const cellAsks = asks.filter((a) => a.cells);
  assert.ok(cellAsks.length >= 2, JSON.stringify(asks.map((a) => Object.keys(a))));
  assert.equal(cellAsks[0].text, false, "no whole-region text");
  assert.equal(cellAsks[0].cells.length, 16);
  assert.deepEqual(cellAsks[1].cells, cellAsks[0].cells, "the same boxes every round");
  assert.ok(Array.isArray(cellAsks[1].prev) && cellAsks[1].prev.length === 16, "last round's prints go back");
  assert.deepEqual(boards[1].grid[0], [2, null, null, null]);
  assert.deepEqual(boards[2].grid[0], [2, null, null, null], "an unchanged cell keeps its text");
  assert.equal(boards[2].grid[1][2], 4);
});

test("region: the dev timing line lists the region apart from the whole-window shot", async () => {
  const g = regionGame({ rounds: 55 });
  g.deps.now = (() => { let t = 0; return () => (t += 1); })();
  const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "消块", seconds: 600, shot: true });
  const line = g.timing.find((m) => /^task timing:/.test(m));
  assert.ok(line, `${g.timing.join("\n")}\n${out.text}`);
  const m = /截图 (\d+) \+ 截一块 (\d+)（(\d+) 轮，每次 (\d+)）/.exec(line);
  assert.ok(m, line);
  assert.ok(Number(m[3]) >= 45, line);
});

// 真进程（不截屏）：带 -tags regionframe 编的 qiao-see（QIAO_SEE_REGION_BIN）把一张图当整窗截图（QIAO_SEE_REGION_FRAME_PNG，
// 每点 2 像素），宿主按字节读回复：带像素、不带像素的交替问，认的块和整窗认的一样。没给这两个就跳过。
const E2E_BIN = process.env.QIAO_SEE_REGION_BIN;
const E2E_FRAME = process.env.QIAO_SEE_REGION_FRAME_PNG;
test("seer region (real process, injected frame): tails are read by bytes, replies stay aligned, blocks land where the whole-frame tiles do", { skip: !E2E_BIN || !E2E_FRAME }, async () => {
  const { spawn: realSpawn } = await import("node:child_process");
  const spawn = (bin, args, o) => realSpawn(bin, args, { ...o, env: { ...process.env, QIAO_SEE_REGION_FRAME: E2E_FRAME, QIAO_SEE_REGION_SCALE: "2" } });
  const seer = createSeer({ bin: E2E_BIN, args: ["-tiles"], fs: memFs(), spawn });
  try {
    const whole = await seer.read(E2E_FRAME, { op: "tiles", timeoutMs: 5000 });
    assert.ok(whole?.ok, JSON.stringify(whole));
    const win = { x: 0, y: 0, width: whole.size[0] / 2, height: whole.size[1] / 2 };
    const all = tilesFrom(whole, win);
    assert.ok(all?.tiles.length, "the frame has a board");
    const rect = regionRect({ tiles: all }, win);
    const asks = [
      { window: 7, rect, tiles: true, pixels: rect[2] },
      { window: "7", rect, tiles: true },
      { window: 7, rect, pixels: true },
      { window: 7, rect, tiles: true, pixels: rect[2] },
    ];
    const got = [];
    for (const req of asks) got.push(await seer.region(req, { timeoutMs: 5000 }));
    for (const [i, r] of got.entries()) {
      assert.equal(r?.ok, true, JSON.stringify(r));
      assert.deepEqual(r.rect, rect);
      assert.equal(r.scale, 2);
      assert.deepEqual(r.full, whole.size);
      assert.equal(r.print.channels, 1);
      assert.equal(r.print.data.length, r.print.width * r.print.height);
      if (asks[i].pixels) assert.equal(r.pixels.data.length, r.pixels.width * r.pixels.height * 3);
      else assert.equal(r.pixels, null);
    }
    assert.equal(got[0].pixels.width, rect[2], "one pixel a point");
    assert.equal(got[2].pixels.width, rect[2] * 2, "pixels: true is the region as it is");
    // 同一块两次的指纹一样（画面没动）。
    assert.equal(printChange(got[0].print, got[3].print), 0);
    // 一块里认的块换回窗口里的点，和整窗认的是同一些块（裁的地方不一样，框可以差几点）；归类一样（类名的字母按认的先后起，
    // 可以换了个字母，但哪些块是一类不变）。
    const part = tilesFrom(got[1].tiles, win);
    assert.equal(part.tiles.length, all.tiles.length);
    const slack = 0.05 * Math.max(...all.unit);
    const letter = new Map();
    for (const t of part.tiles) {
      const same = all.tiles.find((u) => u.box.every((v, k) => Math.abs(v - t.box[k]) <= slack));
      assert.ok(same, `block at ${t.box} is in the whole-frame tiles`);
      if (!letter.has(same.type)) letter.set(same.type, t.type);
      assert.equal(letter.get(same.type), t.type, `same grouping at ${t.box}`);
    }
    assert.equal(new Set(letter.values()).size, letter.size);
    assert.equal(regionOut({ tiles: part }, rect, win), false);
  } finally {
    seer.close();
  }
});

test("grid: when the pixels no longer show the grid (a row of bright tiles with white numbers), the last grid of the same window is reused to place the numbers (user 12-19: the program gave up near 2048)", async () => {
  const { deps } = board2048();
  let shots = 0;
  const pixels = deps.pixels;
  // 第 1 次照常找得出格子；之后像素里找不出（全白）。
  // 找格子的那次（缩成两百多宽）才算；比画面的小缩图照常。
  deps.pixels = async (bytes, opts) => (!(opts?.thumb >= 200) || shots++ === 0 ? pixels(bytes, opts) : { data: Buffer.alloc(200 * 200 * 3, 255), width: 200, height: 200, channels: 3 });
  const boards = [];
  deps.plan = undefined;
  deps.policy = { run: async (b) => { boards.push(b); return { ok: true, stdout: boards.length >= 3 ? "done\n" : "key left\n", exitCode: 0 }; } };
  const out = await createRunner(deps).run(createAgentState(), { op: "task", app: "2048", goal: "玩 2048", seconds: 60, shot: true });
  assert.ok(boards.length >= 2, out.text);
  assert.ok(boards[1].grid, `round 2 still has the grid ${JSON.stringify(boards.map((b) => b.grid))}`);
  assert.deepEqual(boards[1].grid, boards[0].grid);
});

// ── 连续盯一块（op "live"）和 watch 按画面等（12-19） ──

/** 假的小程序：live 请求记下来，由 onLive(req, kid) 决定怎么回；stop 回执后补一行 done stop 的结尾；普通识字照常回。 */
function liveSpawn(onLive) {
  return fakeSpawn((req, kid) => {
    if (req.op === "live") return onLive(req, kid);
    if (req.op === "stop") {
      kid.stops = [...(kid.stops ?? []), req.of];
      setImmediate(() => {
        kid.stdout.write(`${JSON.stringify({ id: req.id, ok: true })}\n`);
        kid.stdout.write(`${JSON.stringify({ id: req.of, ok: true, done: "stop", frames: kid.sent ?? 0, dropped: 0 })}\n`);
      });
      return;
    }
    setTimeout(() => kid.stdout.write(`${JSON.stringify({ id: req.id, ok: true, w: 10, h: 10, lines: [{ t: req.path }] })}\n`), 5);
  });
}
const frameLine = (id, seq, d, extra = {}) => `${JSON.stringify({ id, seq, t: seq * 33.3, drop: 0, cap: 1, ms: 0.1, areas: { a: { d, dp: 0 } }, ...extra })}\n`;

test("seer live: frames are handed over in order, interleaved with ordinary replies (split across chunks); the end line resolves; inflight is not used up", async () => {
  const { spawn, kids } = liveSpawn((req, kid) => {
    kid.liveReq = req;
    let n = 0;
    const tick = () => {
      if (n < 4) {
        // 帧行拆成两段到，中间夹一行识字的回复（不同 id）。
        const l = frameLine(req.id, n, n / 10, n === 0 ? { scale: 2, size: [200, 100], rect: req.source.rect } : {});
        kid.stdout.write(l.slice(0, 7));
        setTimeout(() => kid.stdout.write(l.slice(7)), 1);
        n += 1;
        setTimeout(tick, 8);
        return;
      }
      kid.stdout.write(`${JSON.stringify({ id: req.id, ok: true, done: "seconds", frames: 4, dropped: 2 })}\n`);
    };
    setTimeout(tick, 2);
  });
  const seer = createSeer(seerOpts({ fs: memFs(), exec: (c, a, o, cb) => cb(null), spawn }));
  const frames = [];
  const living = seer.live({ seconds: 1, source: { window: 5, rect: [0, 0, 100, 50], fps: 30 }, areas: [{ name: "a", b: [0, 0, 1e5, 1e5] }] }, (f) => { frames.push(f); });
  const reads = await Promise.all([seer.read("/a.png", { timeoutMs: 1000 }), seer.read("/b.png", { timeoutMs: 1000 })]);
  const end = await living;
  assert.deepEqual(reads.map((r) => r?.lines?.[0]?.t), ["/a.png", "/b.png"]);
  assert.deepEqual(end, { id: kids[0].liveReq.id, ok: true, done: "seconds", frames: 4, dropped: 2 });
  assert.deepEqual(frames.map((f) => f.seq), [0, 1, 2, 3]);
  assert.equal(frames[0].scale, 2);
  assert.equal(kids[0].liveReq.op, "live");
  assert.deepEqual(kids[0].liveReq.source, { window: 5, rect: [0, 0, 100, 50], fps: 30 });
  // 名额没漏：同时三个识字都问得出去。
  const three = await Promise.all(["/c", "/d", "/e"].map((p) => seer.read(p, { timeoutMs: 1000 })));
  assert.deepEqual(three.map((r) => r?.lines?.[0]?.t), ["/c", "/d", "/e"]);
  assert.match(seer.busy(), /^在途 0/);
  seer.close();
});

test("seer live: onFrame answering true sends a stop for that live; the stop's own reply and the done-stop end are both read; later frames are not handed over", async () => {
  const { spawn, kids } = liveSpawn((req, kid) => {
    let n = 0;
    const tick = () => {
      if (kid.stops?.includes(req.id)) return;
      kid.stdout.write(frameLine(req.id, n, 0));
      kid.sent = n += 1;
      setTimeout(tick, 3);
    };
    tick();
  });
  const seer = createSeer(seerOpts({ fs: memFs(), exec: (c, a, o, cb) => cb(null), spawn }));
  const seen = [];
  const end = await seer.live({ seconds: 5, source: { window: 5, rect: [0, 0, 10, 10] }, areas: [{ name: "a", b: [0, 0, 10, 10] }] }, (f) => { seen.push(f.seq); return f.seq === 2; });
  assert.equal(end.done, "stop");
  assert.deepEqual(seen, [0, 1, 2]);
  assert.equal(kids[0].stops.length, 1);
  assert.equal(await seer.stop(end.id), false, "a live that has ended cannot be stopped");
  assert.match(seer.busy(), /^在途 0/);
  seer.close();
});

test("seer live: an error end (permission) comes back with its code; a process that dies mid-live ends it as an error; Windows answers unsupported without starting anything", async () => {
  let mode = "permission";
  const { spawn } = liveSpawn((req, kid) => setImmediate(() => {
    if (mode === "permission") kid.stdout.write(`${JSON.stringify({ id: req.id, ok: false, code: "permission", error: "没有录屏权限" })}\n`);
    else { kid.stdout.write(frameLine(req.id, 0, 0)); setImmediate(() => kid.emit("exit", 1)); }
  }));
  const seer = createSeer(seerOpts({ fs: memFs(), exec: (c, a, o, cb) => cb(null), spawn }));
  const req = { seconds: 2, source: { window: 1, rect: [0, 0, 10, 10] }, areas: [{ name: "a", b: [0, 0, 10, 10] }] };
  const no = await seer.live(req, () => {});
  assert.deepEqual([no.ok, no.code], [false, "permission"]);
  mode = "die";
  const gone = await seer.live(req, () => {});
  assert.deepEqual([gone.ok, gone.code], [false, "error"]);
  seer.close();
  let spawned = 0;
  const win = createSeer(seerOpts({ fs: memFs(), exec: (c, a, o, cb) => cb(null), spawn: () => { spawned += 1; return spawn(); }, platform: "win32" }));
  const u = await win.live(req, () => {});
  assert.deepEqual([u.ok, u.code], [false, "unsupported"]);
  assert.equal(spawned, 0);
});

test("seer live: a live whose end never comes is given up after seconds + grace (stop sent); its late frames and end are dropped without touching inflight", async () => {
  const { spawn, kids } = fakeSpawn((req, kid) => {
    if (req.op === "live") { kid.liveId = req.id; return; }
    if (req.op === "stop") {
      setTimeout(() => {
        kid.stdout.write(`${JSON.stringify({ id: req.id, ok: true })}\n`);
        kid.stdout.write(frameLine(req.of, 0, 0));
        kid.stdout.write(`${JSON.stringify({ id: req.of, ok: true, done: "stop", frames: 1, dropped: 0 })}\n`);
      }, 20);
      return;
    }
    setImmediate(() => kid.stdout.write(`${JSON.stringify({ id: req.id, ok: true, w: 10, h: 10, lines: [{ t: req.path }] })}\n`));
  });
  const seer = createSeer(seerOpts({ fs: memFs(), exec: (c, a, o, cb) => cb(null), spawn }));
  const frames = [];
  const end = await seer.live({ seconds: 0.01, source: { window: 1, rect: [0, 0, 10, 10] }, areas: [{ name: "a", b: [0, 0, 10, 10] }] }, (f) => { frames.push(f); }, { graceMs: 10 });
  assert.deepEqual([end.ok, end.code], [false, "timeout"]);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(frames, []);
  assert.match(seer.busy(), /^在途 0/);
  assert.equal((await seer.read("/x", { timeoutMs: 500 }))?.lines?.[0]?.t, "/x");
  assert.equal(kids.length, 1);
  seer.close();
});

/** watch 按画面等的假应用：窗口 1000×1000 点，一个「下载」进度条控件；frames 是 live 要喂的帧（{ d, dp, drop, t }）。 */
function watchRig({ live, prints } = {}) {
  const app = fakeApp([{ role: "AXWindow", name: "下载", id: false }, { role: "AXProgressIndicator", name: "进度", d: 1, bounds: [100, 200, 300, 12] }]);
  const { deps } = seeing(app, () => []);
  const timing = [];
  deps.timing = (m) => timing.push(m);
  const lives = [];
  if (live) {
    deps.live = async (windowId, req, onFrame, signal) => {
      lives.push({ windowId, req });
      return live(req, onFrame, signal);
    };
  }
  const pixelAsks = [];
  let n = 0;
  deps.pixels = async (bytes, opts) => {
    pixelAsks.push(opts);
    if (!opts?.thumb) return null;
    n += 1;
    return { data: Buffer.alloc(16 * 4, prints ? prints(n) : 0), width: 16, height: 4, channels: 1 };
  };
  return { app, deps, timing, lives, pixelAsks };
}
/** 假 live：按 frames 一帧帧喂，回调说停就回 done stop；喂完回 end（默认 done seconds）。 */
const feedLive = (frames, end = { ok: true, done: "seconds" }) => async (req, onFrame) => {
  let i = 0;
  for (const f of frames) {
    const line = { id: 7, seq: i, t: f.t ?? i * 100, drop: f.drop ?? 0, areas: { a: { d: f.d, dp: f.dp ?? 0 } }, ...(i === 0 ? { scale: 2, size: [100, 100], rect: req.rect } : {}) };
    i += 1;
    if (onFrame(line)) return { id: 7, ok: true, done: "stop", frames: i, dropped: f.dropped ?? 0 };
  }
  return { id: 7, frames: i, dropped: 0, ...end };
};

test("watch change: changed returns as soon as the area moved past min — the live request is the area in window points, 30 fps, one area over the whole block; the dev log has frames, drops, wait and why it ended", async () => {
  const r = watchRig({ live: feedLive([{ d: 0 }, { d: 0.001, drop: 1 }, { d: 0.04, dropped: 3 }, { d: 0.5 }]) });
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", area: "#1", seconds: 5 });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /✓ 盯的这一块变了（和开始时比变了 4%，等了/);
  assert.doesNotMatch(out.text, /OCR|识别|看屏/);
  assert.equal(r.lives.length, 1);
  assert.equal(r.lives[0].windowId, "w1");
  assert.deepEqual(r.lives[0].req, { seconds: 5, fps: 30, rect: [100, 200, 300, 12], max: 2048, areas: [{ name: "a", b: [0, 0, 1e5, 1e5] }] });
  const log = r.timing.find((m) => m.startsWith("watch:"));
  assert.match(log, /^watch: changed，盯 \[100,200,300,12\]，live 3 帧、丢 3 帧，等了 \d+ ms，结束：hit$/, log);
});

test("watch change: still waits for a quiet second; a jump in d between written lines counts as moving even when dp says 0 (frames dropped in between)", async () => {
  const frames = [
    { d: 0, t: 0 }, { d: 0.1, dp: 0.1, t: 100 }, { d: 0.2, dp: 0.1, t: 200 },
    // dp 是和上一张截到的比：中间被顶掉的帧里动过，dp 看不到，d 看得到。
    { d: 0.4, dp: 0, t: 300 }, { d: 0.4, t: 800 }, { d: 0.4, t: 1200 }, { d: 0.4, t: 1400 }, { d: 0.4, t: 2000 },
  ];
  const r = watchRig({ live: feedLive(frames) });
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "still" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /✓ 盯的这一块动过以后停下了（连着 1 秒没变/);
  // 停下是在 t=300 那帧之后（那帧 d 跳了算在动）：t=1400 那帧到点。
  assert.match(r.timing.find((m) => m.startsWith("watch:")), /live 7 帧/);
  assert.deepEqual(r.lives[0].req.rect, [0, 0, 1000, 1000], "no area: the whole window");
});

test("watch change: seconds run out without the change — not reached, says how much it moved at most", async () => {
  const r = watchRig({ live: feedLive([{ d: 0 }, { d: 0.001 }, { d: 0.002 }]) });
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", seconds: 3, min: 1 });
  assert.equal(out.ok, false);
  assert.match(out.text, /✗ 等了 3 秒，盯的这一块没变（最多变了 0.2%）/);
  assert.match(r.timing.find((m) => m.startsWith("watch:")), /^watch: changed 1%，.*结束：seconds$/);
  assert.equal(r.pixelAsks.length, 0, "no polling after a live that ran its seconds");
});

test("watch change: lost (window gone or resized) ends the wait and says so", async () => {
  const r = watchRig({ live: feedLive([{ d: 0 }], { ok: true, done: "lost" }) });
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed" });
  assert.equal(out.ok, false);
  assert.match(out.text, /✗ 盯着的窗口没了或改了大小，没等完/);
  assert.match(r.timing.find((m) => m.startsWith("watch:")), /结束：lost$/);
});

test("watch change: no capture permission falls back to shooting the window now and then and comparing the area — same answer, slower", async () => {
  const r = watchRig({ live: async () => ({ ok: false, code: "permission", error: "没有录屏权限" }), prints: (n) => (n >= 4 ? 200 : 0) });
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", area: "100,200,300,12" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /✓ 盯的这一块变了（和开始时比变了 100%/);
  const thumbs = r.pixelAsks.filter((o) => o?.thumb);
  assert.equal(thumbs.length, 4);
  assert.deepEqual(thumbs[0].region, { x: 100, y: 200, w: 300, h: 12 });
  assert.equal(thumbs[0].pointsWide, 1000);
  assert.match(r.timing.find((m) => m.startsWith("watch:")), /poll（permission） 4 帧.*结束：hit$/);
});

test("watch change: without live (Windows) it polls the same way — still, and a timeout when it never settles", async () => {
  const still = watchRig({ prints: (n) => (n < 3 ? n * 100 : 255) });
  const a = await createRunner(still.deps).run(createAgentState(), { op: "watch", app: "下载", change: "still", seconds: 5 });
  assert.equal(a.ok, true, a.text);
  assert.match(a.text, /✓ 盯的这一块动过以后停下了/);
  assert.match(still.timing.find((m) => m.startsWith("watch:")), /poll（no-live）/);
  const busy = watchRig({ prints: (n) => (n % 2 ? 0 : 200) });
  const b = await createRunner(busy.deps).run(createAgentState(), { op: "watch", app: "下载", change: "still", seconds: 2 });
  assert.equal(b.ok, false);
  assert.match(b.text, /✗ 等了 2 秒，盯的这一块一直在动/);
});

test("watch change: a wrong change word or text together with change is refused before anything is watched", async () => {
  const r = watchRig({ live: feedLive([]) });
  const bad = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "loaded" });
  assert.equal(bad.ok, false);
  assert.match(bad.text, /change 写 changed（等它变）或 still/);
  const both = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", text: "完成" });
  assert.match(both.text, /text 和 change 只写一个/);
  const off = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", area: "2000,2000,10,10" });
  assert.match(off.text, /这一块不在窗口里/);
  assert.equal(r.lives.length, 0);
});

test("watch change: no live and no picture at all — says it cannot wait on the picture instead of sitting out the seconds", async () => {
  const r = watchRig();
  r.deps.screenshot = async () => null;
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", seconds: 30 });
  assert.equal(out.ok, false);
  assert.match(out.text, /✗ 截不到这个窗口的画面，按画面等不了/);
});

test("watch judge (12-19 real run): a line of text in a big area counts as changed; a slowly growing bar is still moving; a blinking caret does not keep it moving", async () => {
  const { createJudge } = await import("../../internal/app/plugins/dsh-qiao-desktop/lib/watchpic.js");
  // 900×400 点里冒出 0.1%（一个词，约 360 点²）：按面积算的门槛（两个字）够了。
  const c = createJudge({ change: "changed", area: 900 * 400 });
  c.feed({ t: 0, d: 0, dp: 0 });
  assert.equal(c.feed({ t: 33, d: 0.0001, dp: 0.0001 }), null);
  assert.ok(c.feed({ t: 66, d: 0.001, dp: 0.001 }));
  // 写了 min 就按 min。
  const m = createJudge({ change: "changed", area: 900 * 400, min: 0.01 });
  m.feed({ t: 0, d: 0, dp: 0 });
  assert.equal(m.feed({ t: 33, d: 0.005, dp: 0.005 }), null);
  // 进度条每帧长 20 点²（每两帧差都在门槛下），2 秒后停：停之前不算停下。
  const s = createJudge({ change: "still", area: 900 * 400 });
  let hit = null;
  let d = 0;
  for (let t = 0; t <= 2000; t += 33) {
    d += t ? 20 / (900 * 400) : 0;
    hit = s.feed({ t, d, dp: t ? 20 / (900 * 400) : 0 }) ?? hit;
    assert.equal(hit, null, `t=${t}`);
  }
  for (let t = 2033; t <= 3200 && !hit; t += 33) hit = s.feed({ t, d, dp: 0 });
  assert.ok(hit && hit.moved && hit.at >= 2950);
  // 光标每 0.53 秒闪一下（17 点²）：照样算停下了。
  const b = createJudge({ change: "still", area: 900 * 400 });
  let bh = null;
  for (let t = 0; t <= 1500 && !bh; t += 33) {
    const on = Math.floor(t / 530) % 2 === 1;
    const flip = t > 0 && Math.floor(t / 530) !== Math.floor((t - 33) / 530);
    bh = b.feed({ t, d: on ? 17 / (900 * 400) : 0, dp: flip ? 17 / (900 * 400) : 0 });
  }
  assert.ok(bh);
  // 方块光标（136 点²）一亮一灭：变回见过的样子，照样算停下。
  const k = createJudge({ change: "still", area: 900 * 400 });
  let kh = null;
  for (let t = 0; t <= 1600 && !kh; t += 33) {
    const on = Math.floor(t / 530) % 2 === 1;
    const flip = t > 0 && Math.floor(t / 530) !== Math.floor((t - 33) / 530);
    kh = k.feed({ t, d: on ? 136 / (900 * 400) : 0, dp: flip ? 136 / (900 * 400) : 0 });
  }
  assert.ok(kh);
  // 转圈：每 80 毫秒换一格，四个样子来回（都见过），一秒十几次，不算停下。
  const sp = createJudge({ change: "still", area: 900 * 400 });
  for (let t = 0; t <= 3000; t += 33) {
    const i = Math.floor(t / 80) % 4;
    const flip = t > 0 && Math.floor(t / 80) !== Math.floor((t - 33) / 80);
    assert.equal(sp.feed({ t, d: (i * 30) / (900 * 400), dp: flip ? 60 / (900 * 400) : 0 }), null, `t=${t}`);
  }
});

test("click: a button next to 'watch an ad' text is not clicked — the model is told to ask the user (user 12-19: may ask me, never watch ads yourself)", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "游戏", id: false }]);
  // 复活弹层：说明在按钮上面一行（窗口里 y 约 550 点），按钮在 y 约 620 点。
  const { deps } = seeing(app, () => [line("(观看视频广告获得道具)", { x: 380, y: 1100 }), line("获得(1/1)", { x: 440, y: 1240 }), line("不，谢谢", { x: 440, y: 1400 })]);
  const s = createAgentState();
  const out = await createRunner(deps).run(s, { op: "act", app: "游戏", commands: "find 获得(1/1)" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /是去看广告.*没点.*问用户/);
  assert.deepEqual(app.pointClicks, []);
  // 「不，谢谢」离说明远：照点。
  const out2 = await createRunner(deps).run(s, { op: "act", app: "游戏", commands: "find 不，谢谢" });
  assert.equal(out2.ok, true, out2.text);
  assert.equal(app.pointClicks.length, 1);  // 写 click @x,y 点同一个按钮（窗口里的点）：也不点。
  const out3 = await createRunner(deps).run(s, { op: "act", app: "游戏", commands: "click @235,625" });
  assert.equal(out3.ok, false, out3.text);
  assert.match(out3.text, /是去看广告/);
  assert.equal(app.pointClicks.length, 1);
});

test("a long chat message that mentions ads is not an ad button: clicking next to it goes ahead (12-21 飞书 chat blocked dragging the window)", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "聊天", id: false }]);
  const { deps } = seeing(app, () => [line("帮我玩羊了个羊，已经打开了。所有的道具可以看广告获得，你帮我想想办法吧", { x: 380, y: 1100 }), line("发送", { x: 440, y: 1240 })]);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "聊天", commands: "find 发送" });
  assert.equal(out.ok, true, out.text);
  assert.equal(app.pointClicks.length, 1);
});

function slotFixture(types = []) {
  const board = layeredTiles();
  board.slot = { b: [100, 1800, 1400, 140], cap: 7, tiles: types.map((type, i) => ({ type, b: [120 + i * 110, 1810, 100, 100] })) };
  return board;
}

test("slot task: aligned last layer retains tile references; unrelated grid tasks keep their grid", async () => {
  for (const solver of ["slot", "link"]) {
    const g = regionGame({ rounds: 0 });
    g.deps.policy.solver = solver;
    g.deps.policy.check = solver === "slot" ? packCheck : undefined;
    g.game.board = slotFixture(["A", "A"]);
    g.game.board.tiles.forEach((t, i) => Object.assign(t, { b: [200 + i % 3 * 120, 200 + Math.floor(i / 3) * 120, 100, 100], z: 0, top: true, under: [] }));
    await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "消除", shot: true, rounds: 1 });
    const b = g.boards[0];
    if (solver === "slot") assert.equal(b.tiles[0].id, "t1");
    else assert.equal(b.blocks.length, 2);
  }
});

test("slot task: a paused solver resumes after the slot changes, without retiring the policy", async () => {
  const g = regionGame({ rounds: 1, lines: () => "fail 只剩一格" });
  g.game.board = slotFixture(["X", "X", "D", "E", "F", "G"]);
  const policy = g.deps.policy;
  policy.solver = "slot";
  policy.check = packCheck;
  delete g.deps.policy;
  g.deps.livePolicy = () => policy;
  const failures = [];
  g.deps.policyFailed = (why) => failures.push(why);
  let fast = 0;
  g.deps.plan = { sees: () => true, async *lines() {
    fast++;
    if (fast === 2) g.game.board = slotFixture([]);
    yield "wait 0.1s";
  } };
  const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "消除", shot: true, rounds: 4 });
  assert.deepEqual(failures, []);
  assert.equal(fast, 2, out.text);
  assert.equal(g.boards[1]?.resumed, true, out.text);
});

test("slot task: neither policy nor fallback can fill the last cell, including a batch before the view updates", async () => {
  for (const mode of ["policy", "fallback", "batch", "clear"]) {
    const g = regionGame({ rounds: 1, lines: () => mode === "fallback" ? "fail 无法消除" : mode === "batch" ? "click #t1\nclick #t2" : "click #t1" });
    g.game.board = slotFixture(mode === "clear" ? ["A", "A", "D", "E", "F", "G"] : ["C", "C", "D", "E", "F", "G"].slice(0, mode === "batch" ? 5 : 6));
    const policy = g.deps.policy;
    policy.solver = "slot";
    policy.check = packCheck;
    if (mode === "fallback") {
      delete g.deps.policy;
      g.deps.livePolicy = () => policy;
      g.deps.plan = fakePlanner([["click #t1"], ["done"]]);
      g.deps.plan.sees = () => true;
    }
    const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "消除", shot: true, rounds: 2 });
    assert.equal(g.app.pointClicks.length, ["batch", "clear"].includes(mode) ? 1 : 0, mode + out.text);
    if (mode !== "clear") assert.match(out.text, /收集槽会满/);
  }
});

test("slot task: header candidates are neither planned nor clicked by coordinates, but a matching singleton is retained", async () => {
  const g = regionGame({ rounds: 1, lines: () => "click @50,50" });
  g.deps.policy.solver = "slot";
  g.deps.policy.check = packCheck;
  const board = slotFixture(["Y"]);
  board.tiles = ["A", "B", "A", "B", "X", "Y"].map((type, id) => ({
    id, type, top: true, under: [], z: 0,
    b: [id % 2 * 200 + 50, id < 4 ? 200 + Math.floor(id / 2) * 120 : 50, 100, 100],
  }));
  g.game.board = board;
  const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "消除", shot: true, rounds: 2 });
  assert.deepEqual(g.boards[0].tiles.map((x) => x.type), ["A", "B", "A", "B", "Y"]);
  assert.match(out.text, /图案区外/);
  assert.equal(g.app.pointClicks.length, 0);
});

test("task: wait-only rounds do not count as ineffective actions; the original round limit still applies", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "文档", id: false }]);
  const plan = fakePlanner([["wait 0.3s"], ["wait 0.3s"], ["wait 0.3s"], ["click @90,90"], ["done"]]);
  const deps = { call: app.call, plan, sleep: async () => {} };
  const task = { op: "task", app: "编辑器", goal: "等待文档加载后点击", rounds: 5 };
  const result = await createRunner(deps).run(createAgentState(), task);
  assert.doesNotMatch(result.text, /连着 3 轮/);
  assert.equal(app.pointClicks.length, 1, result.text);
  const waits = fakePlanner(Array.from({ length: 8 }, () => ["wait 0.2s"]));
  await createRunner({ ...deps, plan: waits }).run(createAgentState(), task);
  assert.equal(waits.inputs.length, 5);
});

test("region: a partial whole-window result after a failed read does not shrink subsequent requests", async () => {
  const g = regionGame({ rounds: 3, region: (req, n) => n === 1 ? { ok: false, code: "format" } : null });
  const lower = layeredTiles();
  for (const t of lower.tiles) t.b[1] += 600;
  g.app.onPoint = () => { g.game.board = lower; };
  const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "画布", goal: "依次选取图形", seconds: 30, shot: true });
  const regions = g.asks.filter((req) => req.tiles);
  assert.ok(regions.length >= 2, out.text);
  assert.equal(g.boards[1].tiles[0].box[1], 400);
  assert.deepEqual(regions[1].rect, regions[0].rect);
});

test("act: independent coordinate clicks revalidate a guarded target after intervening calls; other controls stay usable", async () => {
  const g = regionGame({ rounds: 1, lines: () => "fail 暂停" });
  const state = createAgentState();
  g.deps.policy.solver = "slot";
  g.deps.policy.check = packCheck;
  g.game.board = slotFixture(["C", "C", "D", "E", "F", "G"]);
  await createRunner(g.deps).run(state, { op: "task", app: "画布", goal: "整理图形", shot: true, rounds: 1 });
  const deps = { ...g.deps, policy: undefined };
  const act = (commands) => createRunner(deps).run(state, { op: "act", app: "画布", commands });
  await act("click @700,750");
  await createRunner(deps).run(state, { op: "observe", app: "画布", shot: true });
  const stopped = await act("click @125,125");
  assert.match(stopped.text, /收集槽会满/);
  assert.deepEqual(g.app.pointClicks, [[700, 750, true]]);
  g.game.board = null;
  assert.match((await act("click @125,125")).text, /无法确认目标/);
  g.game.board = slotFixture(["A", "A", "D", "E", "F", "G"]);
  const allowed = await act("click @125,125");
  assert.equal(g.app.pointClicks.length, 2, allowed.text);
});

test("act: a slow update cannot reset the projected state between two independent batch clicks", async () => {
  const g = regionGame({ rounds: 1, lines: () => "fail 暂停" });
  const state = createAgentState();
  g.deps.policy.solver = "slot";
  g.deps.policy.check = packCheck;
  g.game.board = slotFixture(["C", "C", "D", "E", "F"]);
  await createRunner(g.deps).run(state, { op: "task", app: "画布", goal: "整理图形", shot: true, rounds: 1 });
  const deps = { ...g.deps, policy: undefined };
  const out = await createRunner(deps).run(state, { op: "act", app: "画布", commands: "click @125,125\nclick @225,125" });
  assert.match(out.text, /收集槽会满/);
  assert.deepEqual(g.app.pointClicks, [[125, 125, true]]);
  g.app.focused = "w2";
  g.game.board = null;
  deps.call = (method, params) => method === "listWindows"
    ? Promise.resolve([{ windowId: "w2", title: "另一个", bounds: g.app.bounds }])
    : g.app.call(method, params);
  const other = await createRunner(deps).run(state, { op: "act", app: "画布", window: "另一个", commands: "click @225,125" });
  assert.equal(g.app.pointClicks.length, 2, other.text);
});

test("region: a sudden loss of both extent and content is checked once before acting", async () => {
  const g = regionGame({ rounds: 2, region: (req, n) => n === 1 ? { ok: false, code: "format" } : null });
  const full = layeredTiles();
  full.tiles.push(...full.tiles.map((t) => ({ ...t, id: t.id + 6, b: [t.b[0], t.b[1] + 600, 100, 100] })));
  g.game.board = full;
  g.app.onPoint = () => { g.game.board = { ...full, tiles: full.tiles.slice(6) }; };
  const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "画布", goal: "依次选取图形", seconds: 30, shot: true });
  assert.equal(g.boards[1].round, 3, out.text);
  assert.equal(g.boards[1].tiles.length, 6);
  assert.equal(g.asks.filter((r) => r.tiles)[1].rect[1], 50);
});

test("seer: active tile context survives both pixel and file transport, without leaking into other requests", async () => {
  const requests = [];
  const { spawn } = fakeSpawn((req, child) => {
    requests.push(req);
    setImmediate(() => child.stdout.write(JSON.stringify({ id: req.id, ok: true }) + "\n"));
  });
  const decode = async (path) => path === "/raw" ? { width: 2, height: 1, data: Buffer.alloc(6) } : null;
  const seer = createSeer(seerOpts({ fs: memFs(), exec: (c, a, o, cb) => cb(null), spawn, decode }));
  try {
    await seer.read("/raw", { op: "tiles", playing: true });
    await seer.read("/file", { op: "tiles", playing: true });
    await seer.read("/file", { op: "tiles" });
    await seer.read("/raw", { playing: true });
    assert.deepEqual(requests.map((r) => r.playing), [true, true, undefined, undefined]);
    assert.equal(requests[0].bytes, 6);
    assert.equal(requests[1].path, "/file");
  } finally { seer.close(); }
});

test("task: explicit input context survives regional fallback and missing frames, and ends with the task", async () => {
  const g = regionGame({ rounds: 2, region: () => ({ ok: false, code: "format" }) });
  g.deps.policy.expectsTiles = true;
  const modes = [];
  g.deps.tiles = async (_, opts) => {
    modes.push(Boolean(opts.playing));
    return modes.length === 3 ? null : layeredTiles();
  };
  const state = createAgentState();
  const out = await createRunner(g.deps).run(state, { op: "task", app: "画布", goal: "检查图形", seconds: 30, shot: true });
  assert.equal(g.boards[1]?.round, 3, out.text);
  assert.ok(g.asks.some((q) => q.playing), out.text);
  assert.deepEqual(modes.slice(0, 5), [true, true, true, true, true]);
  await createRunner({ ...g.deps, policy: undefined }).run(state, { op: "observe", app: "画布", shot: true });
  assert.equal(modes.at(-1), false);
});

test("task: background policy supplies context on the first frame but not in a different window", async () => {
  const g = regionGame({ rounds: 2, lines: () => "wait 0.1s" });
  const policy = g.deps.policy;
  policy.expectsTiles = true;
  delete g.deps.policy;
  g.deps.livePolicy = () => policy;
  g.deps.plan = { sees: () => true, async *lines() { yield "done"; } };
  const modes = [];
  g.deps.tiles = async (_, opts) => {
    modes.push(Boolean(opts.playing));
    return layeredTiles();
  };
  const run = policy.run;
  policy.run = async (...args) => {
    const r = await run(...args);
    if (g.boards.length === 1) g.app.focused = "w2";
    return r;
  };
  await createRunner(g.deps).run(createAgentState(), { op: "task", app: "画布", goal: "检查图形", shot: true, rounds: 2 });
  assert.deepEqual(modes.slice(0, 2), [true, false]);
});

test("accuracy first: refresh the whole window after at most three independent clicks", async () => {
  const g = regionGame({ rounds: 2, lines: () => "click #t1\nclick #t2\nclick #t3\nclick #t4" });
  g.deps.policy.expectsTiles = true;
  g.deps.accuracyFirst = true;
  const waits = [];
  const sleep = g.deps.sleep;
  g.deps.sleep = async (ms, signal) => { waits.push(ms); await sleep?.(ms, signal); };
  const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "逐步操作", seconds: 60, shot: true });
  assert.equal(g.boards.length, 3, out.text);
  assert.ok(g.boards.every((b) => b.accuracyFirst));
  assert.equal(g.app.pointClicks.length, 6, out.text);
  assert.equal(waits.filter((ms) => ms === 400).length, 2);
  assert.ok(g.shotsAt[2] > g.shotsAt[1] && g.shotsAt[1] > g.shotsAt[0]);
  assert.ok(g.asks.every((r) => !r.tiles));
});

test("selection: split lookalikes, verify two independent matches, reject stale content of the same size", async () => {
  const { refineObjects, verifySelection } = slotPack;
  const { matchesExpected } = patchHost;
  const width = 160;
  const raw = { width, height: 100, channels: 3, data: Buffer.alloc(width * 100 * 3) };
  const boxes = [[5, 5, 40, 40], [55, 5, 40, 40], [5, 55, 40, 40], [55, 55, 40, 40]];
  function draw([x, y], horizontal) {
    for (let j = 0; j < 40; j++) for (let i = 0; i < 40; i++) {
      const p = ((y+j)*width+x+i)*3;
      raw.data.fill((horizontal ? j : i) < 20 ? 200 : 10, p, p+3);
    }
  }
  boxes.forEach((b, i) => draw(b, i % 2));
  const tiles = boxes.slice(0, 2).map((box, i) => ({ id: "t"+i, box, top: true, type: "A" }));
  const get = () => refineObjects({ tiles, unit: [40,40], slot: { types: ["A","A"], boxes: boxes.slice(2), cap: 3 } }, pxOf(raw, width), patchHost);
  const view = get();
  assert.notEqual(view.board.slot.types[0], view.board.slot.types[1]);
  const guard = { view, memory: {}, types: ["A","A"], cap: 3 };
  assert.equal(verifySelection(view, guard, tiles[0], tiles[0], patchHost), false);
  const expected = view.refs.map((r) => r.patch);
  assert.equal(matchesExpected(view, expected.reverse()), true);
  draw(boxes[3], false);
  const next = get();
  assert.equal(matchesExpected(next, expected), false);
  assert.equal(verifySelection(next, { ...guard, view: next }, tiles[0], tiles[0], patchHost), true);
  draw(boxes[0], true);
  assert.equal(verifySelection(get(), guard, tiles[0], tiles[0], patchHost), false);
});

test("selection: recover a missing row only with evidence of the selected item and an unchanged remainder", async () => {
  const { refineObjects, observeSelection, rememberSelection } = slotPack;
  const raw = { width: 200, height: 110, channels: 3, data: Buffer.alloc(200*110*3) };
  const draw = (x,y) => {
    for (let j=y;j<y+40;j++) raw.data.fill(210,(j*200+x)*3,(j*200+x+40)*3);
  };
  draw(10, 5);
  const memory = {};
  const get = (slot) => {
    const view = refineObjects({ unit: [40,40], tiles: [{ id: "t1", top: true, type: "B", box: [10,5,40,40] }], slot }, pxOf(raw, 200), patchHost);
    observeSelection(view, memory, pxOf(raw, 200), patchHost);
    return view;
  };
  const view = get({ box: [10,60,160,40], boxes: [], types: [] });
  rememberSelection({ view, memory, types: ["B"] });
  assert.equal(get(null).board.slot, null);
  draw(10,60);
  assert.deepEqual(get(null).board.slot.types, ["B"]);
  draw(90,60);
  assert.equal(get(null).board.slot, null);
});

test("accuracy first: after a handoff the last cell requires a visual match even for a point click", async () => {
  const g = regionGame({ rounds: 1, lines: () => "fail 暂停" });
  const state = createAgentState();
  g.deps.policy.solver = "slot";
  g.deps.policy.check = packCheck;
  g.deps.accuracyFirst = true;
  g.game.board = slotFixture(["A", "A", "D", "E", "F", "G"]);
  await createRunner(g.deps).run(state, { op: "task", app: "画布", goal: "整理图形", shot: true, rounds: 1 });
  const act = () => createRunner({ ...g.deps, policy: undefined }).run(state, { op: "act", app: "画布", commands: "click @125,125" });
  assert.match((await act()).text, /只剩一格/);
  g.game.board = layeredTiles();
  assert.match((await act()).text, /无法确认目标或收集槽状态/);
  assert.equal(g.app.pointClicks.length, 0);
});

// 12-19 复审：点击保护跟着窗口走；重认整窗已经不是块盘面（换成了普通页面）就清掉，之后按坐标点不再被拦。
test("the point guard is dropped once a whole-window look finds no block board there", async () => {
  const g = regionGame({ rounds: 1, lines: () => "fail 暂停" });
  const state = createAgentState();
  g.deps.policy.solver = "slot";
  g.deps.policy.check = packCheck;
  g.deps.accuracyFirst = true;
  g.game.board = slotFixture(["A", "A", "D", "E", "F", "G"]);
  await createRunner(g.deps).run(state, { op: "task", app: "画布", goal: "整理图形", shot: true, rounds: 1 });
  assert.ok(state.pointGuard);
  const runner = createRunner({ ...g.deps, policy: undefined });
  assert.equal((await runner.run(state, { op: "act", app: "画布", commands: "click @125,125" })).ok, false);
  g.game.board = { ok: true, size: [2000, 2000], unit: [0, 0], tiles: [], types: {} };
  await runner.run(state, { op: "observe", app: "画布", shot: true });
  assert.equal(state.pointGuard, null);
  const out = await runner.run(state, { op: "act", app: "画布", commands: "click @125,125" });
  assert.equal(g.app.pointClicks.length, 1, out.text);
});
// 12-20 第四轮复审：认块出错、超时（没回结果）不算「不是块盘面」，点击保护不清。
test("the point guard stays when the whole-window block reading fails or returns nothing", async () => {
  for (const tiles of [async () => { throw new Error("小程序出错"); }, async () => null]) {
    const g = regionGame({ rounds: 1, lines: () => "fail 暂停" });
    const state = createAgentState();
    g.deps.policy.solver = "slot";
    g.deps.policy.check = packCheck;
    g.deps.accuracyFirst = true;
    g.game.board = slotFixture(["A", "A", "D", "E", "F", "G"]);
    await createRunner(g.deps).run(state, { op: "task", app: "画布", goal: "整理图形", shot: true, rounds: 1 });
    assert.ok(state.pointGuard);
    const runner = createRunner({ ...g.deps, policy: undefined, tiles });
    await runner.run(state, { op: "observe", app: "画布", shot: true });
    assert.ok(state.pointGuard, "kept after a failed block reading");
    const out = await runner.run(state, { op: "act", app: "画布", commands: "click @125,125" });
    assert.equal(out.ok, false, out.text);
    assert.equal(g.app.pointClicks.length, 0);
  }
});
test("selection: recover multiple confirmed items after a gap, keep unknown occupancy and reject a missing duplicate", async () => {
  const { refineObjects, observeSelection, rememberSelection } = slotPack;
  const raw = { width: 220, height: 110, channels: 3, data: Buffer.alloc(220*110*3) };
  const paint = (x,y,value) => {
    for (let j=y;j<y+40;j++) raw.data.fill(value,(j*220+x)*3,(j*220+x+40)*3);
  };
  paint(10,5,100);
  paint(60,5,220);
  const memory = {};
  const read = (slot, visible = 2) => {
    const tiles = ["A","B"].slice(0,visible).map((type,i) => ({ id: "t"+i, type, top:true, box:[10+50*i,5,40,40] }));
    const view = refineObjects({ unit:[40,40], tiles, slot }, pxOf(raw, 220), patchHost);
    observeSelection(view, memory, pxOf(raw, 220), patchHost);
    return view;
  };
  const box = [10,60,200,40];
  const view = read({box,boxes:[],types:[],cap:5});
  const guard = {view,memory,types:["A"]};
  rememberSelection(guard);
  paint(10,60,100);
  read({box,boxes:[[10,60,40,40]],types:["A"]});
  guard.types = ["A","B","B"];
  rememberSelection(guard);
  paint(50,60,220);
  assert.equal(read(null).board.slot,null);
  paint(90,60,220);
  const restored = read({box,boxes:[[10,60,40,40],[90,60,40,40]],types:["A","B"],cap:3});
  assert.deepEqual(restored.board.slot.types,["A","B","B"]);
  assert.equal(restored.board.slot.cap,5);
  assert.deepEqual(read(null,1).board.slot.types,["A","?","?"]);
  guard.types = ["A"];
  rememberSelection(guard);
  assert.equal(read(null).board.slot,null);
  paint(50,60,0);
  paint(90,60,0);
  assert.deepEqual(read(null,0).board.slot.types,["?"]);
  guard.types = [];
  rememberSelection(guard);
  assert.equal(read(null).board.slot,null);
  paint(10,60,0);
  assert.deepEqual(read(null).board.slot.types,[]);
});

test("guarded clicks: a matching modal control can be used, stale labels and ads stay blocked", async () => {
  const g = regionGame({ rounds: 1, lines: () => "fail 暂停" });
  const state = createAgentState();
  g.deps.policy.solver = "slot";
  g.deps.policy.check = packCheck;
  g.deps.accuracyFirst = true;
  g.game.board = slotFixture(["C","C","D","E","F","G"]);
  let shown = false;
  let label = "返回";
  const data = Buffer.alloc(1000*1000*3,200);
  g.deps.pixels = async () => ({width:1000,height:1000,channels:3,data});
  g.deps.see = async () => ({ok:true,w:1000,h:1000,lines:shown ? [
    {t:label,b:[190,105,70,40],c:1}, {t:"选择操作",b:[190,185,120,35],c:1},
  ] : []});
  await createRunner(g.deps).run(state, {op:"task",app:"画布",goal:"整理",shot:true,rounds:1});
  const runner = createRunner({...g.deps,policy:undefined});
  const act = () => runner.run(state,{op:"act",app:"画布",commands:"click @225,125"});
  const observe = () => runner.run(state,{op:"observe",app:"画布",shot:true});
  shown = true;
  await observe();
  assert.equal((await act()).ok,false);
  data.fill(90);
  await observe();
  const ok = await act();
  assert.equal(ok.ok,true,ok.text);
  label = "删除";
  assert.equal((await act()).ok,false);
  label = "观看广告";
  await observe();
  assert.match((await act()).text,/广告/);
  assert.equal(g.app.pointClicks.length,1);
});

test("click failures: a pause cannot restart the same failed action across calls; a double click is counted on its own", async () => {
  const g = regionGame({rounds:1,lines:()=>"fail 暂停"});
  const state = createAgentState();
  g.deps.policy.solver = "slot";
  g.deps.policy.check = packCheck;
  // 槽见过、这会儿读不出才拦（从来没见过的不拦，12-23）
  g.game.board = slotFixture(["C"]);
  await createRunner(g.deps).run(state, {op:"task",app:"画布",goal:"整理",shot:true,rounds:1});
  g.game.board = layeredTiles();
  const runner = createRunner({...g.deps,policy:undefined});
  const act = (commands) => runner.run(state,{op:"act",app:"画布",commands});
  assert.match((await act("click @125,125")).text,/无法确认/);
  assert.match((await act("wait 0.3s\nclick @125,125")).text,/停止重试/);
  g.game.board=slotFixture([]);
  // 双击和单击分开数（12-19 复审）：不算同一个失败动作，但仍要过点击保护。
  const dbl = (await act("doubleclick @125,125")).text;
  assert.doesNotMatch(dbl,/停止重试/);
  assert.match(dbl,/没点/);
  assert.equal(g.app.pointClicks.length,0);
  await runner.run(state,{op:"observe",app:"画布",shot:true});
  assert.equal((await act("click @125,125")).ok,true);
});

// 点击保护不跨 task（12-19 复审）：这里换成点的地方旁边写着看视频，每轮都被拦下。
test("click failures: stop a task after two identical rejections even when the background keeps moving", async () => {
  const g = regionGame({rounds:1,lines:()=>"fail 暂停"});
  const state = createAgentState();
  g.game.board = layeredTiles();
  g.deps.see = async () => ({ok:true,w:2000,h:2000,lines:[{t:"看视频领奖励",b:[200,200,100,40],c:1}]});
  const plan = fakePlanner(Array.from({length:5},()=>["click @125,125"]));
  plan.sees = () => true;
  const out = await createRunner({...g.deps,policy:undefined,plan}).run(state,{op:"task",app:"画布",goal:"整理",shot:true,rounds:5});
  assert.match(out.text,/停止重试/);
  assert.equal(plan.inputs.length,2);
  assert.equal(g.app.pointClicks.length,0);
});

// ---- 后台一直盯着（watch 带 background，lib/run.js watchLong，12-19） ----

/**
 * 长盯的假应用 + 假钟：clock.t 是墙上的钟（deps.wallNow），sleep 拨钟；deps.now 一直是 0（截止时间按墙上的钟算）。
 * out 是 index.js 给的 watchOut：begin 回 job id；send 记下送出的时刻（idle、turns 可换）；region 给了就是 Mac（截一块）。
 */
function longRig({ live, prints, send = null, idle = () => true, turns = () => 0, region = null } = {}) {
  const r = watchRig({ live: live ? (req, onFrame, signal) => live(req, onFrame, signal) : undefined, prints });
  const clock = { t: 0 };
  const sleeps = [];
  r.deps.now = () => 0;
  r.deps.wallNow = () => clock.t;
  r.deps.sleep = async (ms, signal) => { signal?.throwIfAborted?.(); sleeps.push(ms); clock.t += ms; };
  let ptc = 0;
  const shoot = r.deps.screenshot;
  r.deps.screenshot = async (...a) => { ptc += 1; return shoot(...a); };
  const regions = [];
  if (region) r.deps.region = async (windowId, req) => { regions.push({ windowId, req, at: clock.t }); return region(regions.length); };
  const progress = [];
  const reports = [];
  const begun = [];
  r.deps.watchOut = {
    begin: (what) => { begun.push(what); return "desktop-9"; },
    progress: (line) => progress.push(line),
    ...(send ? { send: (text, summary) => { reports.push({ text, summary, at: clock.t }); return send(text); }, idle: () => idle(clock.t), userTurns: () => turns(reports.length) } : {}),
  };
  return { ...r, clock, sleeps, progress, reports, begun, regions, ptc: () => ptc };
}
/** 截一块的假回复：一块 16×4 的指纹，亮度 v。 */
const regionPrint = (v) => ({ ok: true, scale: 2, rect: [0, 0, 1000, 1000], print: { data: Buffer.alloc(64, v), width: 16, height: 4, channels: 1 } });

/**
 * 假 live（长盯）：segs 是每一段 `{ frames: [{ d, dp?, t? }], end? }`，每帧把假钟拨到那一帧（t 是这段里的毫秒，默认每 250 一帧），
 * 每帧之间让出一下（接缝那张截一块要回来）；喂完回 end（默认 done seconds，钟拨过这一段的 seconds）。段用完了：一帧不变、到点。
 */
function longLive(clock, segs) {
  let k = 0;
  return async (req, onFrame) => {
    const seg = segs[k++] ?? { frames: [{ d: 0 }] };
    const start = clock.t;
    let i = 0;
    for (const f of seg.frames) {
      const t = f.t ?? i * 250;
      clock.t = start + t;
      const line = { id: 7, seq: i, t: 5000 + t, drop: 0, areas: { a: { d: f.d, dp: f.dp ?? 0 } } };
      i += 1;
      if (onFrame(line)) return { id: 7, ok: true, done: "stop", frames: i, dropped: 0 };
      await new Promise((res) => setImmediate(res));
    }
    const end = seg.end ?? { ok: true, done: "seconds" };
    if (end.done === "seconds") clock.t = start + req.seconds * 1000;
    return { id: 7, frames: i, dropped: 0, ...end };
  };
}
const still = (from, to, d, step = 250) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => ({ t: from + i * step, d }));
/** 一直在动：每帧都是没见过的样子。 */
const busyFrames = (from, to, step = 250) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => ({ t: from + i * step, d: 0.01 + 0.002 * i, dp: 0.002 }));
/** 让 rig 的 live 用 longLive 喂这些段。 */
const withSegs = (opts, segs) => {
  let r;
  r = longRig({ ...opts, live: (req, onFrame, signal) => r.feed(req, onFrame, signal) });
  r.feed = longLive(r.clock, segs);
  return r;
};

test("watch background, once: waits until it changes, then ends with what and when; one live at 4 fps, long side 1024, the whole window; the deadline is wall-clock; the user-facing words say nothing about how it looks", async () => {
  const r = withSegs({}, [{ frames: [...still(0, 2250, 0), { t: 2500, d: 0.02 }] }]);
  const entries = [];
  r.deps.watchOut.logRun = kind => entries.push(kind);
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /^✓ 等到了：「棋盘」变了（和开始时比变了 2%，\d\d:\d\d，盯了 3 秒）/);
  assert.deepEqual(entries, ["change", "matched"]);
  assert.deepEqual(r.begun, ["「棋盘」"]);
  assert.deepEqual(r.progress, ["正在盯着「棋盘」……"]);
  assert.equal(r.lives.length, 1);
  assert.deepEqual(r.lives[0].req, { seconds: 300, fps: 4, rect: [0, 0, 1000, 1000], max: 1024, areas: [{ name: "a", b: [0, 0, 1e5, 1e5] }] });
  for (const s of [out.text, ...r.progress]) assert.doesNotMatch(s, /截图|识别|看屏|OCR/);
  const logs = r.timing.filter((m) => m.startsWith("watch-bg:"));
  assert.match(logs[0], /^watch-bg: 接 live 第 1 段：4 帧\/秒，长边 1024，盯 \[0,0,1000,1000\]/);
  assert.match(logs.at(-1), /^watch-bg: 结束：hit，.*live 1 段/);
  // deps.now 不动、墙上的钟在走：到点照样停。
  const w = withSegs({}, []);
  const timed = await createRunner(w.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, seconds: 600 });
  assert.match(timed.text, /^✗ 盯了 10 分钟，到时间了/);
  assert.deepEqual(w.lives.map((l) => l.req.seconds), [300, 300]);
});

test("watch background, once: changed within 2 s of starting — fine if it then settles; a block that never stops changing (video, animation) says so", async () => {
  const ok = withSegs({}, [{ frames: [{ d: 0 }, { d: 0.05 }, ...still(500, 2500, 0.05)] }]);
  const a = await createRunner(ok.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true });
  assert.equal(a.ok, true, a.text);
  assert.match(a.text, /^✓ 等到了：「棋盘」变了（和开始时比变了 5%/);
  const vid = withSegs({}, [{ frames: [{ d: 0 }, ...busyFrames(250, 5000)] }]);
  const b = await createRunner(vid.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true });
  assert.equal(b.ok, false);
  assert.match(b.text, /^✗ 「棋盘」这一块一直在变（比如视频、动画），等不出「变了」：换一块盯（area），连续盯用 report: "each"/);
});

test("watch background, each: a settled change is sent when the session is idle; the gap counts from the real send", async () => {
  const r = withSegs({ send: () => true }, [
    // 500 变了，停稳 1 秒（1500）记成待送；下一段第一帧送出。
    { frames: [{ d: 0 }, { d: 0 }, ...still(500, 3000, 0.05)] },
    // 新基准：250 又变了，1250 停稳；离上次送出不到 30 秒，先攒着。
    { frames: [{ d: 0 }, ...still(250, 3000, 0.1)] },
    { frames: still(0, 31_000, 0) },
  ]);
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, report: "each", seconds: 60 });
  assert.equal(out.ok, true, out.text);
  assert.equal(r.reports.length, 2, JSON.stringify(r.reports));
  assert.match(r.reports[0].text, /^后台盯着的「棋盘」变了（\d\d:\d\d，变了 5%，已经停稳）（第 1 次告诉你）。还在接着盯（desktop-9），要停用 job_kill desktop-9/);
  assert.match(r.reports[0].summary, /「棋盘」变了（\d\d:\d\d）/);
  assert.equal(r.reports[0].at, 1500);
  assert.equal(r.reports[1].at - r.reports[0].at, 30_000, "the second waits for the 30 s gap");
  assert.match(out.text, /到时间了，不盯了（一共告诉过你 2 次变化）/);
  // gap 可调。
  const g = withSegs({ send: () => true }, [{ frames: [{ d: 0 }, ...still(500, 2000, 0.05)] }, { frames: [{ d: 0 }, ...still(250, 2000, 0.1)] }, { frames: still(0, 20_000, 0) }]);
  await createRunner(g.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, report: "each", gap: 10, seconds: 60 });
  assert.equal(g.reports[1].at - g.reports[0].at, 10_000);
});

test("watch background, each: while the model is busy nothing is sent — changes add up into one 「又变了 n 次」 sent once it is idle; the next waits a gap from that send", async () => {
  const r = withSegs({ send: () => true, idle: (t) => t >= 20_000 }, [
    { frames: [{ d: 0 }, { d: 0 }, ...still(500, 3000, 0.05)] },
    { frames: [{ d: 0 }, ...still(250, 3000, 0.1)] },
    // 20000 闲下来，送出合起来的两次；之后又变了一次。
    { frames: [...still(0, 19_750, 0), ...still(20_000, 25_000, 0.2)] },
    { frames: still(0, 40_000, 0) },
  ]);
  await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, report: "each", seconds: 70 });
  assert.equal(r.reports.length, 2, JSON.stringify(r.reports.map((x) => x.at)));
  assert.equal(r.reports[0].at, 20_000);
  assert.match(r.reports[0].text, /^后台盯着的「棋盘」又变了 2 次（最近一次 \d\d:\d\d，变了 10%，已经停稳）/);
  assert.equal(r.reports[1].at, 50_000, "30 s after the real send, not after the change");
});

test("watch background, each: three wakes in a row without the user speaking end the watch (the third is the job's end, 「都没回应」); a user who answers keeps it going", async () => {
  const segs = () => Array.from({ length: 40 }, () => ({ frames: [{ d: 0 }, ...still(250, 8000, 0.1)] }));
  const r = withSegs({ send: () => true }, segs());
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, report: "each", gap: 5 });
  assert.equal(r.reports.length, 2);
  assert.match(out.text, /^✓ 「棋盘」变了，告诉了你 2 次都没回应，先不盯了（盯了 \d+ 秒；最后 \d\d:\d\d 又变了 \d 次，还没告诉你）/);
  assert.doesNotMatch(out.text, /一直在变/);
  assert.match(r.timing.at(-1), /^watch-bg: 结束：unanswered/);
  // 用户每次都回了话：连着叫醒的次数清零，一直盯到点。
  const u = withSegs({ send: () => true, turns: (n) => n }, segs());
  const kept = await createRunner(u.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, report: "each", gap: 5, seconds: 40 });
  assert.ok(u.reports.length >= 4, String(u.reports.length));
  assert.match(kept.text, /到时间了/);
});

test("watch background, each: two reports in a row that only went out because it was still moving after the settle limit — it never stops, so the watch ends", async () => {
  const r = withSegs({ send: () => true }, [{ frames: [{ d: 0 }, ...busyFrames(250, 10_000)] }, { frames: [{ d: 0 }, ...busyFrames(250, 10_000)] }]);
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, report: "each" });
  assert.equal(r.reports.length, 1);
  assert.match(r.reports[0].text, /还在动/);
  assert.match(out.text, /^✓ 「棋盘」这一块一直在变，先不盯了（.*告诉过你 1 次；最后 \d\d:\d\d 又变过，还没告诉你）/);
});

test("watch background: a live that runs its 300 s is followed by a new one; the seam compares a block taken at the end and one at the next first frame (Mac: in memory) — no change, no report", async () => {
  const r = withSegs({ send: () => true, region: () => regionPrint(0) }, [{ frames: [{ d: 0 }, { d: 0.0001 }] }, { frames: [{ d: 0 }, { d: 0.00005 }, { d: 0 }] }]);
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, seconds: 700 });
  assert.equal(out.ok, false);
  assert.match(out.text, /^✗ 盯了 12 分钟，到时间了，「棋盘」没变/);
  assert.deepEqual(r.lives.map((l) => l.req.seconds), [300, 300, 100]);
  assert.equal(r.regions.length, 5, "the base when it starts, then two per seam");
  assert.equal(r.ptc(), 0, "nothing goes to the attachment store on a Mac");
  assert.equal(r.timing.filter((m) => /^watch-bg: 接缝：两段之间变了 0%，和定基准时比变了 0%$/.test(m)).length, 2);
  assert.equal(r.sleeps.length, 0, "no wait between segments");
});

test("watch background: a change across a seam (end of one live → first frame of the next) counts as a frame of change; so does a slow change that only adds up against the base", async () => {
  // 两段之间变了：接缝前那块 0，下一段第一帧那块 200。
  const r = withSegs({ region: (n) => regionPrint(n >= 3 ? 200 : 0) }, [{ frames: [{ d: 0 }, { d: 0 }] }, { frames: [{ d: 0 }, { d: 0 }, { d: 0 }] }]);
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, seconds: 700 });
  assert.equal(out.ok, true, `${out.text}\n${r.timing.join("\n")}`);
  assert.match(out.text, /^✓ 等到了：「棋盘」变了（和开始时比变了 100%/);
  assert.equal(r.lives.length, 2);
  assert.ok(r.timing.some((m) => m.startsWith("watch-bg: 接缝：两段之间变了 100%")));
  // 慢慢变：每次接缝两边只差一点（20，不到门槛），和开始时比差 40 就够了。
  const slow = withSegs({ region: (n) => regionPrint(n === 1 ? 0 : n === 2 ? 20 : 40) }, [{ frames: [{ d: 0 }, { d: 0 }] }, { frames: [{ d: 0 }, { d: 0 }, { d: 0 }] }]);
  const o2 = await createRunner(slow.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, seconds: 700 });
  assert.equal(o2.ok, true, `${o2.text}\n${slow.timing.join("\n")}`);
  assert.ok(slow.timing.includes("watch-bg: 接缝：两段之间变了 0%，和定基准时比变了 100%"), slow.timing.join("\n"));
});

test("watch background: the seam block is taken right after the last frame of a live, not when its end line comes; the next first-frame block is awaited even when that live is over before it comes back", async () => {
  let r;
  r = withSegs({ region: (n) => (n === 3 ? new Promise((res) => setTimeout(() => res(regionPrint(200)), 20)) : regionPrint(0)) }, [
    { frames: still(0, 299_750, 0, 250 * 100).concat([{ t: 299_750, d: 0 }]) },
    // 第二段只有一帧就到点：接缝那块等它回来再比。
    { frames: [{ d: 0 }], end: { ok: true, done: "seconds" } },
  ]);
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, seconds: 900 });
  assert.equal(out.ok, true, `${out.text}\n${r.timing.join("\n")}`);
  assert.equal(r.regions[1].at, 299_750, "taken at the last frame");
  assert.equal(r.lives.length, 2);
});

test("watch background: lost finds the window again — first by its old number, then by app and title — through the on-screen window list (no dsh-cua call), and takes it as the new base", async () => {
  const r = withSegs({}, [{ frames: [{ d: 0 }], end: { ok: true, done: "lost" } }, { frames: [{ d: 0 }], end: { ok: true, done: "lost" } }, { frames: [...still(0, 2000, 0), { t: 2250, d: 0.3 }] }]);
  let asked = 0;
  r.deps.screenWindows = async () => {
    asked += 1;
    // 第一次：原来的窗口号还在（改了大小）；之后：原来的关了，同一个应用里同一个标题的新窗口。
    if (asked === 1) return [{ id: "w1", owner: "下载", title: "棋盘", bounds: [0, 0, 900, 700] }];
    return [{ id: 77, owner: "别的", title: "棋盘", bounds: [0, 0, 100, 100] }, { id: 78, owner: "下载", title: "棋盘", bounds: [0, 0, 800, 600] }];
  };
  const before = r.app.calls.length;
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true });
  assert.equal(out.ok, true, out.text);
  assert.deepEqual(r.lives.map((l) => [l.windowId, l.req.rect.join(",")]), [["w1", "0,0,1000,1000"], ["w1", "0,0,900,700"], [78, "0,0,800,600"]]);
  assert.ok(r.timing.some((m) => /^watch-bg: 重找窗口：还是原来那个「棋盘」/.test(m)));
  assert.ok(r.timing.some((m) => /^watch-bg: 重找窗口：换成了新开的那个「棋盘」/.test(m)));
  assert.equal(r.app.calls.slice(before).filter((m) => m === "listWindows").length, 0, r.app.calls.slice(before).join(","));
});

test("watch background: a window that stays gone for five minutes ends the watch and says so", async () => {
  const r = withSegs({}, [{ frames: [{ d: 0 }], end: { ok: true, done: "lost" } }]);
  const call = r.app.call;
  r.deps.call = async (method, params, signal) => (method === "listWindows" ? [] : call(method, params, signal));
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, report: "each" });
  assert.equal(out.ok, false);
  assert.match(out.text, /^✗ 「棋盘」的窗口关了，5 分钟没再出现，不盯了/);
  assert.equal(r.lives.length, 1);
  assert.ok(r.sleeps.reduce((a, b) => a + b, 0) >= 5 * 60_000);
  assert.match(r.timing.at(-1), /^watch-bg: 结束：gone/);
});

test("watch background: a live that times out or errors is started again after a growing wait; after several in a row it compares blocks (Mac, in memory) and tries live again every five minutes", async () => {
  let n = 0;
  const r = longRig({ live: async () => { n += 1; return { ok: false, code: n % 2 ? "timeout" : "error", error: "x" }; }, region: () => regionPrint(0) });
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, seconds: 900 });
  assert.equal(out.ok, false, out.text);
  assert.deepEqual(r.sleeps.slice(0, 5), [1000, 2000, 5000, 10_000, 30_000]);
  assert.ok(r.timing.some((m) => /^watch-bg: 先比指纹（error），300 秒后再试 live$/.test(m)), r.timing.join("\n"));
  // 6 次起不来换成比指纹；5 分钟后、10 分钟后各再试一次（又失败一次就回去比）。
  assert.equal(n, 8);
  assert.equal(r.timing.filter((m) => m === "watch-bg: 再试 live").length, 2);
  assert.equal(r.ptc(), 0);
  assert.ok(r.regions.length > 100);
});

test("watch background: the live seat is full — not an error: compare blocks meanwhile and try again in 30 s; background watches together take at most one seat", async () => {
  // 前台正占着名额（busy）两次，第三次起得来。
  let n = 0;
  let r;
  r = longRig({ live: (req, onFrame, signal) => { n += 1; return n <= 2 ? { ok: false, code: "busy" } : r.feed(req, onFrame, signal); }, region: () => regionPrint(0) });
  r.feed = longLive(r.clock, [{ frames: [...still(0, 2000, 0), { t: 2250, d: 0.5 }] }]);
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true });
  assert.equal(out.ok, true, out.text);
  assert.equal(n, 3);
  assert.ok(!r.sleeps.includes(1000), "no back-off: a full seat is not a failure");
  assert.equal(r.timing.filter((m) => m === "watch-bg: 先比指纹（busy），30 秒后再试 live").length, 2);
  // 另一个后台盯着占着那个名额：这个先比指纹，等它放了再起 live。
  const s = withSegs({ region: () => regionPrint(0) }, [{ frames: [...still(0, 2000, 0), { t: 2250, d: 0.5 }] }]);
  const other = {};
  // 另一个后台盯着的到 45 秒才放手。
  const slot = {
    h: other,
    get holder() { if (this.h === other && s.clock.t >= 45_000) this.h = null; return this.h; },
    take(w) { const h = this.holder; if (h && h !== w) return false; this.h = w; return true; },
    give(w) { if (this.h === w) this.h = null; },
  };
  s.deps.watchOut.liveSlot = slot;
  const o2 = await createRunner(s.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true });
  assert.equal(o2.ok, true, o2.text);
  assert.equal(s.lives.length, 1);
  assert.ok(s.regions[0].at < 45_000 && s.regions.length > 10, "compared blocks while waiting");
  assert.equal(s.timing.filter((m) => m === "watch-bg: 再试 live").length, 1, "at 30 s the seat is still taken: not switched (no base thrown away); at 60 s it is free");
  assert.equal(slot.h, null, "given back");
});

test("watch background without live or block capture (Windows): one window picture every 10 s, every second only while it settles; at most 2000 pictures", async () => {
  const r = longRig({ prints: (n) => (n >= 5 ? 200 : 0) });
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /^✓ 等到了：「棋盘」变了/);
  assert.deepEqual(r.sleeps, [10_000, 10_000, 10_000]);
  assert.ok(r.timing.some((m) => m === "watch-bg: 比指纹（no-live，截整窗）"));
  // each、叫不醒大模型：变了、停稳了（一秒一张）写进结果，结束这次盯，说怎么接着盯。
  const e = longRig({ prints: (n) => (n >= 4 ? 200 : 0), send: () => false });
  const each = await createRunner(e.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, report: "each" });
  assert.equal(each.ok, true, each.text);
  assert.match(each.text, /^✓ 「棋盘」变了（\d\d:\d\d，变了 100%，已经停稳）。这次后台盯到这里先停了：要接着盯，再用 watch 加 background: true、report: "each" 开一个。/);
  assert.deepEqual(e.sleeps, [10_000, 10_000, 1000]);
  // 一直不变：比满 2000 张就不盯了。
  const c = longRig({});
  const capped = await createRunner(c.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, seconds: 28_800 });
  assert.equal(capped.ok, false);
  assert.match(capped.text, /已经比了 2000 张，先不盯了/);
  assert.equal(c.ptc(), 2000);
});

test("watch background, each: changes held for a busy session too long (10 min past when they could go, or 20 of them) end the job so its end notice carries them; a session that is gone ends it", async () => {
  const many = (k) => Array.from({ length: k }, () => ({ frames: [{ d: 0 }, ...still(250, 2000, 0.1)] }));
  const r = withSegs({ send: () => true, idle: () => false }, [...many(3), { frames: still(0, 700_000, 0, 1000) }]);
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, report: "each" });
  assert.equal(r.reports.length, 0);
  assert.match(out.text, /^✓ 「棋盘」又变了 3 次（最近一次 \d\d:\d\d，变了 10%），一直没等到会话空下来告诉你，先不盯了/);
  assert.ok(r.clock.t >= 600_000 && r.clock.t < 620_000, String(r.clock.t));
  const n = withSegs({ send: () => true, idle: () => false }, many(25));
  const o2 = await createRunner(n.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, report: "each" });
  assert.match(o2.text, /又变了 20 次/);
  const g = withSegs({ send: () => true }, many(2));
  g.deps.watchOut.gone = () => true;
  const o3 = await createRunner(g.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, report: "each" });
  assert.equal(o3.ok, false);
  assert.match(o3.text, /^✗ 会话已经没了，不盯了/);
  assert.equal(g.reports.length, 0);
});

test("watch background: switching between live and comparing blocks keeps the judge — the block taken before the switch is compared at the first frame after it (also after a retry wait)", async () => {
  // live 先没权限（先比指纹）；5 分钟后再试，起得来：起 live 之前截的那块是 0，live 第一帧那块是 200。
  let level = 0;
  let n = 0;
  let r;
  r = longRig({ region: () => regionPrint(level), live: (req, onFrame, signal) => { n += 1; if (n === 1) return { ok: false, code: "permission" }; level = 200; return r.feed(req, onFrame, signal); } });
  r.feed = longLive(r.clock, [{ frames: [{ d: 0 }, { d: 0 }] }]);
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true });
  assert.equal(out.ok, true, `${out.text}\n${r.timing.join("\n")}`);
  assert.ok(r.timing.includes("watch-bg: 再试 live"));
  assert.ok(r.timing.some((m) => m.startsWith("watch-bg: 接缝：两段之间变了 100%")));
  // 起不来、等着再起的这几秒里变了：再起以后第一帧比出来。
  let k = 0;
  let lv = 0;
  let q;
  q = longRig({ region: () => regionPrint(lv), live: (req, onFrame, signal) => { k += 1; if (k === 1) return { ok: false, code: "timeout" }; lv = 200; return q.feed(req, onFrame, signal); } });
  q.feed = longLive(q.clock, [{ frames: [{ d: 0 }, { d: 0 }] }]);
  const o2 = await createRunner(q.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true });
  assert.equal(o2.ok, true, `${o2.text}\n${q.timing.join("\n")}`);
  // 正在等停稳的时候到了再试 live 的点：不换（换了要丢这次变化），停稳、记下以后才换。
  let v = 0;
  const m = longRig({ region: () => regionPrint(v), live: async () => ({ ok: false, code: "permission" }), send: () => true });
  m.deps.sleep = async (ms, signal) => { signal?.throwIfAborted?.(); m.sleeps.push(ms); m.clock.t += ms; v = m.clock.t >= 296_000 && m.clock.t <= 306_000 ? (m.clock.t / 500) % 2 ? 100 : 160 : m.clock.t > 306_000 ? 220 : 0; };
  await createRunner(m.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, report: "each", seconds: 400 });
  const iDue = m.timing.findIndex((x) => x.startsWith("watch-bg: 变了一次"));
  const iLive = m.timing.findIndex((x) => x === "watch-bg: 再试 live");
  assert.ok(iDue >= 0 && iLive > iDue, m.timing.join("\n"));
});

test("watch background: block capture that keeps timing out falls back to window pictures (with their cap); a window found again that still shows nothing ends as cannot see", async () => {
  const r = longRig({ region: () => ({ ok: false, code: "timeout" }), prints: (n) => (n >= 4 ? 200 : 0) });
  const out = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true });
  assert.equal(out.ok, true, out.text);
  assert.equal(r.regions.length, 3);
  assert.ok(r.timing.includes("watch-bg: 截一块用不了（timeout，连着 3 次），改成截整窗比"), r.timing.join("\n"));
  assert.ok(r.ptc() > 0);
  // live 一起来就回 window，重找到的还是原来那个：超过 3 次就不盯了。
  const b = longRig({ live: async () => ({ ok: false, code: "window" }), region: () => regionPrint(0) });
  b.deps.screenWindows = async () => [{ id: "w1", owner: "下载", title: "棋盘", bounds: [0, 0, 1000, 1000] }];
  const o2 = await createRunner(b.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true });
  assert.equal(o2.ok, false);
  assert.match(o2.text, /^✗ 看不到「棋盘」的画面，盯不了/);
  assert.equal(b.lives.length, 5);
});

test("watch background: wrong words are refused before anything is watched or a job is started", async () => {
  const r = longRig({ live: longLive({ t: 0 }, []) });
  const a = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "still", background: true, report: "each" });
  assert.match(a.text, /report: "each" 配 change: "changed"/);
  const b = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, report: "always" });
  assert.match(b.text, /report 写 once/);
  const c = await createRunner(r.deps).run(createAgentState(), { op: "watch", app: "下载", change: "changed", background: true, area: "2000,2000,10,10" });
  assert.match(c.text, /这一块不在窗口里/);
  assert.equal(r.begun.length, 0);
  assert.equal(r.lives.length, 0);
});

test("default sleep takes its abort listener off when it is done (hours of one-second waits do not pile up listeners)", async () => {
  const { sleepFor } = await import(join(PLUGIN, "lib/run.js"));
  const { getEventListeners } = await import("node:events");
  const ac = new AbortController();
  for (let i = 0; i < 20; i += 1) await sleepFor(1, ac.signal);
  assert.equal(getEventListeners(ac.signal, "abort").length, 0);
  const p = sleepFor(10_000, ac.signal);
  ac.abort(new Error("停"));
  await assert.rejects(p, /停/);
});

test("watch background through the tool: returns at once with a short line; each change wakes the model without ending the job; the user's stop ends it (killed); at most three at once", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const app = fakeApp([{ role: "AXWindow", name: "下载", id: false }]);
  const { deps } = seeing(app, () => []);
  const jobs = fakeJobs();
  const backgrounds = new Map();
  const woke = [];
  let held = 0;
  let k = 0;
  let liveNow = 0;
  let livePeak = 0;
  const watchLive = async (windowId, req, onFrame, signal) => {
    k += 1;
    liveNow += 1;
    livePeak = Math.max(livePeak, liveNow);
    try {
      if (k === 1) {
        // 变了、停稳：记成待送，下一段第一帧送出（t 是 qiao-see 的钟）。
        for (const [i, f] of [{ d: 0 }, { d: 0.2 }, ...still(250, 2000, 0.2)].entries()) if (onFrame({ id: 7, seq: i, t: 9000 + (f.t ?? i * 250), areas: { a: { d: f.d, dp: 0 } } })) return { ok: true, done: "stop" };
      }
      onFrame({ id: 8, seq: 0, t: 1, areas: { a: { d: 0, dp: 0 } } });
      await new Promise((res) => signal.addEventListener("abort", res, { once: true }));
      return { ok: true, done: "stop" };
    } finally {
      liveNow -= 1;
    }
  };
  const timing = [];
  const { createWatchCenter } = await import(join(PLUGIN, "lib/watch-center.js"));
  const hub = createWatchCenter();
  const tool = createDesktopTool({
    watchCenter: hub, incognitoFor: () => false, askedFor: () => "Monitor my downloads",
    driverFor: () => ({ call: app.call, screenshot: deps.screenshot }),
    imageBytes: deps.imageBytes,
    pixels: async () => ({ data: Buffer.alloc(64), width: 16, height: 4, channels: 1 }),
    watchLive, jobsFor: () => jobs, backgrounds, timingLog: (m) => timing.push(m),
    notifyFor: () => ({ idle: () => true, userTurns: () => 0, send: (text, summary) => { woke.push({ text, summary }); return true; } }),
    awake: { hold: () => { held += 1; return () => { held -= 1; }; } },
  });
  const agent = { id: "a1", status: "idle", session: { id: "s1" } };
  const started = await tool.execute({ op: "watch", app: "下载", change: "changed", background: true, report: "each" }, { agent });
  assert.equal(started.ok, true, started.text);
  assert.equal(started.text, "✓ 已经在后台盯着「棋盘」（desktop-1，最多 24 小时）。画面变化并停稳后通知，忙时合并通知。连续 2 次未回应，再次变化时通知并结束。要停用 job_kill desktop-1。");
  assert.equal(jobs.started[0].spec.label, "desktop · 盯着「棋盘」");
  assert.ok(backgrounds.has("watch:s1#desktop-1"));
  // 盯着的时候屏幕不熄。
  assert.equal(held, 1);
  for (let i = 0; i < 50 && !woke.length; i += 1) await new Promise((res) => setTimeout(res, 10));
  assert.equal(woke.length, 1);
  assert.match(woke[0].text, /^后台盯着的「棋盘」变了（/);
  assert.match(jobs.started[0].out.join(""), /后台盯着的「棋盘」变了（/);
  const rows = await hub.control({ op: "view", sessionId: "s1" });
  assert.equal(rows[0].goal, "Monitor my downloads");
  assert.equal(rows[0].mode, "each");
  assert.equal(rows[0].notices, 1);
  assert.equal(rows[0].changes, 1);
  // 叫醒了，job 还在盯。
  const settled = await Promise.race([jobs.started[0].hooks.done.then(() => true), new Promise((res) => setTimeout(() => res(false), 50))]);
  assert.equal(settled, false);
  // 别的操作不受影响：后台盯着不占这个会话。
  const look = await tool.execute({ op: "observe", app: "下载" }, { agent });
  assert.doesNotMatch(look.text, /后台还在做/);
  // 最多同时盯 3 个；几个后台盯合起来只占一个 live 名额。
  await tool.execute({ op: "watch", app: "下载", change: "changed", background: true }, { agent });
  await tool.execute({ op: "watch", app: "下载", change: "changed", background: true }, { agent });
  const fourth = await tool.execute({ op: "watch", app: "下载", change: "changed", background: true }, { agent });
  assert.equal(fourth.ok, false);
  assert.match(fourth.text, /后台已经在盯着 3 个了：先用 job_kill 停掉一个再盯/);
  assert.equal(jobs.started.length, 3);
  await new Promise((res) => setTimeout(res, 30));
  assert.equal(livePeak, 1);
  assert.deepEqual((await hub.control({ op: "view", sessionId: "s1" })).map(row => row.mode), ["each", "once", "once"]);
  // 用户停下：job 停了。
  for (const key of [...backgrounds.keys()]) backgrounds.get(key).stop("用户停下了");
  const done = await jobs.started[0].hooks.done;
  assert.equal(done.status, "killed");
  for (const j of jobs.started) await j.hooks.done;
  assert.equal(backgrounds.size, 0);
  assert.equal(held, 0);
  assert.ok(timing.some((m) => m.startsWith("watch-bg: 接 live 第 2 段")));

  // 写错了（area 不在窗口里）：直接回错，不起 job。
  const bad = await tool.execute({ op: "watch", app: "下载", change: "changed", background: true, area: "5000,5000,10,10" }, { agent });
  assert.equal(bad.ok, false);
  assert.match(bad.text, /这一块不在窗口里/);
  assert.equal(jobs.started.length, 3);
  // 等字不能放后台。
  const text = await tool.execute({ op: "watch", app: "下载", text: "完成", background: true }, { agent });
  assert.match(text.text, /后台盯只按画面盯/);
  await hub.close();
});

test("awake: one keep-awake process while any watch holds it, stopped when the last lets go; nothing on other systems", async () => {
  const { createAwake } = await import(join(PLUGIN, "lib/awake.js"));
  const spawned = [];
  const spawn = (cmd, args) => { const c = { cmd, args, killed: false, on() {}, unref() {}, kill() { c.killed = true; } }; spawned.push(c); return c; };
  const a = createAwake({ platform: "darwin", spawn, pid: 42 });
  const r1 = a.hold();
  const r2 = a.hold();
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0].args, ["-d", "-i", "-w", "42"]);
  r1();
  r1();
  assert.equal(spawned[0].killed, false);
  r2();
  assert.equal(spawned[0].killed, true);
  const w = createAwake({ platform: "win32", spawn, pid: 7 });
  w.hold()();
  assert.match(spawned[1].args.join(" "), /SetThreadExecutionState[\s\S]*Wait-Process -Id 7/);
  const l = createAwake({ platform: "linux", spawn });
  l.hold()();
  assert.equal(spawned.length, 2);
});

test("awake: delayed exit of a previous process does not orphan the current one", async () => {
  const { createAwake } = await import(join(PLUGIN, "lib/awake.js"));
  const children = [];
  const awake = createAwake({ platform: "darwin", spawn() {
    const child = Object.assign(new EventEmitter(), { kill() { this.killed = true; } });
    children.push(child);
    return child;
  } });
  awake.hold()();
  const release = awake.hold();
  children[0].emit("exit");
  release();
  assert.equal(children[1].killed, true);
});

test("watch background: a short deadline limits window recovery without switching apps or expanding a hidden area", async () => {
  const r = withSegs({}, [{ frames: [{ d: 0 }], end: { ok: true, done: "lost" } }]);
  r.deps.screenWindows = async () => [
    { id: "w1", owner: "别的应用", title: "棋盘", bounds: [0, 0, 1000, 1000] },
    { id: "w2", owner: "下载", title: "棋盘", bounds: [0, 0, 100, 100] },
  ];
  const out = await createRunner(r.deps).run(createAgentState(), {
    op: "watch", app: "下载", change: "changed", background: true, report: "each", seconds: 4, area: "400,400,100,100",
  });
  assert.match(out.text, /到时间了/);
  assert.equal(r.lives.length, 1);
  assert.equal(r.sleeps.reduce((a,b)=>a+b,0), 4000);
});

test("selection: reassign ambiguous matches without reusing an object or accepting a wrong one", async () => {
  const { matchesExpected } = patchHost;
  const patch = (value) => new Uint8Array(432).fill(value);
  const view = { cells: [80, 105].map((n) => ({ images: [patch(n)] })) };
  assert.equal(matchesExpected(view, [patch(80), patch(60)]), true);
  assert.equal(matchesExpected(view, [patch(60), patch(80)]), true);
  assert.equal(matchesExpected(view, [patch(60), patch(60)]), false);
  assert.equal(matchesExpected(view, [patch(80), patch(137)]), false);
});

test("selection: a widened outline can be checked against neighboring widths, but a changed item still stops the batch", async () => {
  const { refineObjects, verifySelection } = slotPack;
  const width = 200;
  const raw = { width, height: 120, channels: 3, data: Buffer.alloc(width * 120 * 3) };
  function draw(x, y, horizontal = false) {
    for (let j = 0; j < 48; j++) for (let i = 0; i < 48; i++) {
      const p = ((y + j) * width + x + i) * 3;
      raw.data.fill((horizontal ? j : i) % 8 < 4 ? 255 : 0, p, p + 3);
    }
  }
  draw(8, 4);
  for (const x of [8, 68, 128]) draw(x, 62);
  const tile = { id: "t1", top: true, box: [8, 4, 48, 48], type: "A" };
  const read = () => refineObjects({
    tiles: [tile], unit: [48, 48],
    slot: { types: ["A", "A", "A"], boxes: [[8, 62, 48, 48], [68, 62, 48, 48], [124, 62, 56, 56]] },
  }, pxOf(raw, width), patchHost);
  const view = read();
  const guard = { view, memory: { expected: Array(3).fill(view.refs[0].patch) }, types: ["A", "A", "A"], cap: 7 };
  assert.deepEqual(view.board.slot.types, guard.types);
  assert.equal(verifySelection(view, guard, tile, tile, patchHost), true);
  draw(128, 62, true);
  assert.equal(verifySelection(read(), guard, tile, tile, patchHost), false);
});

test("solver discovery works before any window has been opened and respects session capabilities", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  let available = true;
  const tool = createDesktopTool({
    driverFor: () => ({ canShell: () => available, call: () => assert.fail("should not access an app") }),
    solvers: { all: () => [{ title: "配对", about: "同图案", name: "pairs", arg: "无需参数" }] },
  });
  assert.ok(tool.parameters.properties.op.enum.includes("solvers"));
  const list = async () => (await tool.execute({ op: "solvers" }, { agent: {} })).text;
  assert.match(await list(), /solver pairs/);
  available = false;
  assert.doesNotMatch(await list(), /solver pairs/);
});

// 12-19 复审：有字的网格（日历、表格、数字方块）不再认块；一格字都没有的网格认一次块，成片排开的块就用块。
test("a grid with text is not looked at for blocks; a text-less grid of flat blocks becomes blocks", async () => {
  const flat = () => ({ ok: true, size: [800, 800], unit: [72, 72], tiles: Array.from({ length: 36 }, (_, i) =>
    ({ id: i, type: "ABCDEF"[(i * 7) % 6], top: true, z: 0, under: [], b: [100 + (i % 6) * 80, 100 + Math.floor(i / 6) * 80, 72, 72] })) });
  for (const text of [true, false]) {
    const { deps } = board2048();
    if (!text) {
      const see = deps.see;
      deps.see = async (ref) => ({ ...(await see(ref)), lines: [] });
    }
    let asked = 0;
    deps.tiles = async () => { asked++; return flat(); };
    const state = createAgentState();
    await createRunner(deps).run(state, { op: "observe", app: "test", shot: true });
    if (text) {
      assert.ok(state.sight.grid);
      assert.equal(asked, 0);
    } else {
      assert.equal(asked, 1);
      assert.equal(state.sight.grid, null);
      assert.equal(state.sight.tiles?.lattice?.rows, 6);
      assert.equal(state.sight.tiles.lattice.cols, 6);
    }
  }
});

test("grid reuse rejects a different page or unrelated labels in the same window", async () => {
  for (const changedTitle of [false, true]) {
    const { deps } = board2048();
    const { call, see, pixels } = deps;
    let switched = false;
    deps.call = async (...args) => {
      const res = await call(...args);
      if (switched && changedTitle && res?.windows) res.windows[0].title = "other";
      return res;
    };
    deps.pixels = (...args) => switched ? null : pixels(...args);
    deps.see = async (...args) => {
      const res = await see(...args);
      if (switched && !changedTitle) res.lines = [line("6.7K", { x: 100, y: 100, w: 24, h: 48 })];
      return res;
    };
    const state = createAgentState();
    const observe = () => createRunner(deps).run(state, { op: "observe", app: "test", shot: true });
    await observe();
    assert.ok(state.sight.grid);
    switched = true;
    await observe();
    assert.equal(state.sight.grid, null);
  }
});

test("a flat repeated region excludes peripheral controls, preserves gaps and rejects interior overlaps", () => {
  const tiles = [];
  const add = (x, y, top = true) => tiles.push({ id: tiles.length, type: "A", top, b: [x, y, 40, 40] });
  for (let r = 0; r < 5; r++) for (let c = 0; c < 7; c++) {
    if (c < 6 || r === 2) add(100 + c * 44, 90 + r * 44);
  }
  add(19, 12, false);
  add(482, 180);
  const read = () => tilesFrom({ ok: true, tiles, size: [600, 400], unit: [40, 40] }, { width: 600 });
  const t = read();
  assert.equal(t.tiles.length, 31);
  assert.equal(t.lattice.cols, 7);
  assert.equal(t.lattice.cells.get("2,6").box[0], 364);
  assert.equal(t.lattice.cells.has("1,6"), false);
  add(185, 180, false);
  assert.equal(read().lattice, null);
});

test("foreground solver resumes after one corrective step and ignores stale follow-up commands", async () => {
  const g = regionGame({ rounds: 1, lines: () => "fail 暂时无法继续" });
  g.game.board = slotFixture(["X", "X", "D", "E", "F", "G"]);
  g.deps.policy.solver = "slot";
  g.deps.policy.check = packCheck;
  let calls = 0;
  g.deps.plan = { sees: () => true, async *lines() {
    calls++;
    g.game.board = slotFixture(["D", "E", "F"]);
    yield "wait 0.1s";
    yield "click #t2";
  } };
  await createRunner(g.deps).run(createAgentState(), { op: "task", app: "app", goal: "继续", shot: true });
  assert.equal(calls, 1);
  assert.equal(g.boards[1].resumed, true);
  assert.equal(g.app.pointClicks.length, 0);
});

test("foreground solver errors and planners without images do not initiate a blind recovery", async () => {
  for (const crash of [true, false]) {
    const g = regionGame({ rounds: 1, lines: () => "fail 需要确认" });
    g.game.board = slotFixture(["A"]);
    g.deps.policy.solver = "slot";
    g.deps.policy.check = packCheck;
    if (crash) g.deps.policy.run = async () => ({ ok: false, stderr: "crash" });
    let calls = 0;
    g.deps.plan = { sees: () => crash, async *lines() { calls++; yield "done"; } };
    const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "app", goal: "继续", shot: true });
    assert.equal(out.ok, false);
    assert.equal(calls, 0);
  }
});

test("accessible controls: row and column labels must agree with positions and are rechecked before each click", async () => {
  const nodes = [{ role: "AXWindow", name: "test" }, { role: "AXGroup", d: 1, name: "items" }];
  for (let r = 1; r <= 3; r++) for (let c = 1; c <= 4; c++) {
    nodes.push({ role: "AXToggle", d: 2, name: "item" + c + "，第 " + r + " 行第 " + c + " 列", bounds: [60*c, 60*r, 56, 56] });
  }
  const app = fakeApp(nodes);
  const { deps } = seeing(app, () => []);
  const state = createAgentState(), runner = createRunner(deps);
  await runner.run(state, { op: "observe", app: "test", shot: true });
  assert.equal(state.sight.tiles.lattice.cols, 4);
  assert.equal(state.sight.tiles.lattice.rows, 3);
  const click = () => runner.run(state, { op: "act", app: "test", commands: "click 块 1,1" });
  assert.ok((await click()).ok);
  nodes[2].name = "changed，第 1 行第 1 列";
  assert.equal((await click()).ok, false);
  assert.equal(app.pointClicks.length, 1);
  nodes[2].bounds[0] += 40;
  await runner.run(state, { op: "observe", app: "test", shot: true });
  assert.equal(state.sight.tiles, null);
});

// 一组数字按钮：values 是二维数组（null 是那一格没有控件），名字照网页的写法带行列说明。
function numberButtons(values, { size = 56, step = 60, x0 = 100, y0 = 200, role = "AXButton", name = (v, r, c) => `${v}，第 ${r} 行第 ${c} 列` } = {}) {
  const rows = [{ role: "AXWindow", name: "w", parent: -1, flags: new Set() }, { role: "AXGroup", name: "", parent: 0, flags: new Set(), bounds: [x0, y0, step * values[0].length, step * values.length] }];
  values.forEach((line, r) => line.forEach((v, c) => {
    if (v === null) return;
    rows.push({ role, name: name(v, r + 1, c + 1), parent: 1, flags: new Set(), bounds: [x0 + c * step, y0 + r * step, size, size] });
  }));
  return rows;
}

test("number buttons laid out as a grid become the board grid; one-empty layouts match the sliding solver", async () => {
  const { controlGrid } = await import(join(PLUGIN, "lib/tiles.js"));
  const { boardOf } = await import(join(PLUGIN, "lib/policy.js"));
  const { fits } = await import(join(PLUGIN, "lib/solvers.js"));
  const win = { x: 0, y: 0, width: 1000, height: 1000 };
  const slide = { grid: { square: true, minSide: 3, maxSide: 5, values: "int", oneEmpty: true } };
  const values = [[5, 1, 2, 4], [9, 6, 3, 8], [13, 10, 7, 11], [14, 15, 12, null]];
  const g = controlGrid(numberButtons(values), win);
  assert.equal(g.rows, 4);
  assert.equal(g.cols, 4);
  assert.equal(g.controls, true);
  // 空的那格也有框（按行距列距补），点格子按中心点。
  assert.deepEqual(g.cells.find((c) => c.r === 4 && c.c === 4), { r: 4, c: 4, box: [280, 380, 56, 56], text: "" });
  assert.deepEqual(g.cells.find((c) => c.r === 1 && c.c === 3).box, [220, 200, 56, 56]);
  const b = boardOf({ grid: g });
  assert.deepEqual(b.grid, values);
  assert.equal(fits(slide, b), true);
  // 窗口不在屏幕左上角：框换成窗口里的点。
  assert.deepEqual(controlGrid(numberButtons(values, { x0: 400, y0: 500 }), { x: 300, y: 300, width: 1000, height: 1000 })?.cells[0].box, [100, 200, 56, 56]);
  // 名字只是数也行。
  assert.deepEqual(boardOf({ grid: controlGrid(numberButtons(values, { name: (v) => String(v) }), win) }).grid, values);
});

test("number buttons: calendars, keypads and button bars are not taken as a one-empty board", async () => {
  const { controlGrid } = await import(join(PLUGIN, "lib/tiles.js"));
  const { boardOf } = await import(join(PLUGIN, "lib/policy.js"));
  const { fits } = await import(join(PLUGIN, "lib/solvers.js"));
  const win = { x: 0, y: 0, width: 1000, height: 1000 };
  const slide = { grid: { square: true, minSide: 3, maxSide: 5, values: "int", oneEmpty: true } };
  const day = (v) => `${v} 日，星期`;
  // 一个月：前面空三格、后面空一格，空了好几格。
  const month = [];
  for (let r = 0; r < 5; r += 1) month.push(Array.from({ length: 7 }, (_, c) => { const d = r * 7 + c - 2; return d >= 1 && d <= 31 ? d : null; }));
  assert.equal(controlGrid(numberButtons(month, { name: day }), win), null);
  // 带上月、下月日子的一个月：数有重复。
  const full = [];
  for (let r = 0; r < 6; r += 1) full.push(Array.from({ length: 7 }, (_, c) => { const d = r * 7 + c - 2; return d < 1 ? 30 + d : d > 31 ? d - 31 : d; }));
  assert.equal(controlGrid(numberButtons(full, { name: day }), win), null);
  // 小键盘：「0」单出一行，空两格。
  assert.equal(controlGrid(numberButtons([[1, 2, 3], [4, 5, 6], [7, 8, 9], [null, 0, null]], { name: String }), win), null);
  // 小键盘带「*」「#」：那两格有别的按钮，不算一盘数。
  const keypad = numberButtons([[1, 2, 3], [4, 5, 6], [7, 8, 9], [null, 0, null]], { name: String });
  keypad.push({ role: "AXButton", name: "*", parent: 1, flags: new Set(), bounds: [100, 380, 56, 56] }, { role: "AXButton", name: "#", parent: 1, flags: new Set(), bounds: [220, 380, 56, 56] });
  assert.equal(controlGrid(keypad, win), null);
  // 只差一格、可那一格上是别的按钮（不是数）：那一格有东西，不算一盘数。
  const pad = numberButtons([[1, 2, 3], [4, 5, 6], [7, 8, null]], { name: String });
  assert.ok(controlGrid(pad, win));
  pad.push({ role: "AXButton", name: "清除", parent: 1, flags: new Set(), bounds: [220, 320, 56, 56] });
  assert.equal(controlGrid(pad, win), null);
  // 正好 1–9 排满的小键盘过得了格子，但没有空格，配不上要空一格的解法。
  const nine = controlGrid(numberButtons([[1, 2, 3], [4, 5, 6], [7, 8, 9]], { name: String }), win);
  assert.equal(fits(slide, boardOf({ grid: nine })), false);
  // 一排按钮（翻页）、数不像编号（价格）、名字里数字后面紧跟别的（「3×3」）：都不认。
  assert.equal(controlGrid(numberButtons([[1, 2, 3, 4, 5, 6, 7, 8, 9]], { name: String }), win), null);
  assert.equal(controlGrid(numberButtons([[10, 20, 30], [40, 50, 60], [70, 80, null]], { name: String }), win), null);
  assert.equal(controlGrid(numberButtons([[1, 2, 3], [4, 5, 6], [7, 8, null]], { name: (v) => `${v}×${v}` }), win), null);
  // 行距不一致：不是规则网格。
  const uneven = numberButtons([[1, 2, 3], [4, 5, 6], [7, 8, null]], { name: String });
  uneven.at(-1).bounds[1] += 25;
  uneven.at(-2).bounds[1] += 25;
  assert.equal(controlGrid(uneven, win), null);
});

test("number buttons: observe reads the board from the control tree when the picture finds no grid", async () => {
  const nodes = [{ role: "AXWindow", name: "test" }, { role: "AXGroup", d: 1, name: "board" }];
  const values = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, null, 15]];
  values.forEach((line, r) => line.forEach((v, c) => {
    if (v !== null) nodes.push({ role: "AXButton", d: 2, name: `${v}，第 ${r + 1} 行第 ${c + 1} 列`, bounds: [100 + 60 * c, 200 + 60 * r, 56, 56] });
  }));
  const app = fakeApp(nodes);
  const { deps } = seeing(app, () => []);
  const state = createAgentState();
  await createRunner(deps).run(state, { op: "observe", app: "test", shot: true });
  assert.equal(state.sight.grid?.controls, true);
  assert.equal(state.sight.grid.cells.find((c) => c.r === 4 && c.c === 3).text, "");
  assert.equal(state.sight.tiles, null);
});

test("the installed solver catalog is available without a matching board", async () => {
  const { solverCatalog } = await import(join(PLUGIN, "index.js"));
  const text = solverCatalog([{ name: "navigate", title: "导航", match: { live: { feed: "stream", keys: ["up"] } } }, { name: "other", title: "bad\ncommand" }]);
  assert.match(text, /solver navigate/);
  assert.doesNotMatch(text, /command/);
  assert.equal(solverCatalog([]), "");
});

test("selection: verify moved items and every empty cell before accepting the shorter row", async () => {
  const { refineObjects, selectionAnchor, separatedSelection } = slotPack;
  const raw = { width: 300, height: 240, channels: 3, data: Buffer.alloc(300*240*3) };
  function draw([x,y,w,h], value) {
    for (let j = y; j < y+h; j++) raw.data.fill(value, (j*300+x)*3, (j*300+x+w)*3);
  }
  const boxes = [0,1,2,3].map((i) => [10+50*i, 150, 44, 44]);
  boxes.forEach((b,i) => draw(b, 60+i*55));
  const board = { unit: [38,38], tiles: [], slot: { box: [0,140,280,70], cap: 5, boxes, types: ["A","B","C","D"] } };
  const anchor = selectionAnchor(refineObjects(board, pxOf(raw, 300), patchHost), pxOf(raw, 300), patchHost);
  const tiles = [0,1].map((i) => ({ top: true, box: [80+44*i,90,42,42] }));
  tiles.forEach((t,i) => draw(t.box, 60+i*55));
  boxes.forEach((b,i) => draw(b, i<2 ? 170+i*55 : 0));
  const read = () => separatedSelection(anchor,{ tiles },pxOf(raw, 300),patchHost);
  assert.equal(read().types.length,2);
  draw(boxes[3],110);
  assert.equal(read(), null);
  draw(boxes[3],0);
  draw(tiles[0].box,220);
  assert.equal(read(), null);
});

test("a short row is reclassified only if the second pass locates its objects and a separate wide container", async () => {
  const { verifyShortRow } = await import(join(PLUGIN, "lib/tiles.js"));
  const cells = [100, 144].map(x => ({ b: [x, 100, 42, 46] }));
  const first = { ok: true, unit: [50, 50], size: [400, 500], tiles: cells, slot: { b: [100, 100, 86, 46], tiles: cells } };
  const next = { ...first, tiles: [...cells, { b: [60, 200, 42, 46] }], slot: { b: [10, 350, 380, 70], tiles: [] } };
  assert.equal(await verifyShortRow(first, async unit => {
    assert.deepEqual(unit, [44, 46]);
    return next;
  }), next);
  for (const result of [null, { ...next, tiles: cells }, { ...next, tiles: Array(4).fill(cells[0]) },
    { ...next, slot: { b: [10, 120, 380, 70], tiles: [] } }]) {
    assert.equal(await verifyShortRow(first, async () => result), first);
  }
  await verifyShortRow({ ...first, slot: { ...first.slot, cap: 4 } }, () => assert.fail("already confirmed"));
});

test("routing: confirm continuous intent and window structure before adopting an installed strategy", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  for (const mode of ["automatic", "uncertain", "incompatible", "direct", "absent", "explicit", "simple", "offline", "untrusted", "short"]) {
    const { app, deps } = regionGame();
    const entry = { name: "arrange", title: "整理图形", match: { tiles: true, slot: true }, about: "按类别整理" };
    const solvers = {
      all: () => [entry, { ...entry, name: "rows", title: "排序", match: { grid: {} } }],
      matching: b => b?.tiles?.length && b?.slot ? [entry] : [],
      commandFor: cmd => cmd === "solver arrange" ? { entry, command: cmd, check: async () => true } : null,
    };
    let runs = 0, decisions = 0, plans = 0;
    const probes = [];
    const tool = createDesktopTool({
      driverFor: () => ({ call: app.call, screenshot: deps.screenshot, shell: async () => assert.fail() }),
      solvers, imageBytes: deps.imageBytes, pixels: deps.pixels, see: deps.see,
      // 探测时不带 playing（12-19 复审）：真的盘面不靠去掉挡假盘的门也认得出。
      tiles: async (_, opts) => { if (!runs) probes.push(Boolean(opts?.playing)); return mode !== "absent" ? slotFixture() : null; },
      planFor: () => ({ sees: () => true, async *lines() { plans++; yield "fail stop"; } }),
      decide: async (state, q) => {
        if (!q.route) return null;
        decisions++;
        if (mode === "offline") throw Error("offline");
        return { answers: {
          intent: { choice: mode === "direct" ? "other" : "compute", confidence: 0.99 },
          route: { choice: mode === "untrusted" ? "run arbitrary" : mode === "incompatible" && decisions === 1 ? "排序" : entry.title, confidence: mode === "uncertain" && decisions === 1 ? 0.45 : 0.99 },
        } };
      },
      residentFor: () => ({ run: async () => { runs++; return { ok: true, stdout: "done" }; } }),
    });
    const out = await tool.execute(mode === "simple" ? { op: "act", app: "画布", commands: "wait 0.1s" }
      : { op: "task", goal: "整理图形", app: "画布", seconds: mode === "short" ? undefined : 30,
          shot: true, policy: mode === "explicit" ? "solver arrange" : undefined }, { agent: {} });
    // uncertain：决策没把握选哪个解法，不探测、不接手，交给快模型（12-19 复审）。
    assert.equal(runs, Number(["automatic", "incompatible", "explicit"].includes(mode)), mode + out.text);
    assert.equal(plans, Number(!runs && mode !== "simple"), mode);
    // 程序接手之前认块都不带 playing。
    if (mode !== "explicit") assert.equal(probes.includes(true), false, mode);
    assert.equal(decisions, ["simple", "short", "explicit"].includes(mode) ? 0 : mode === "incompatible" ? 2 : 1, mode);
  }
});

test("dev board log of installed strategies: only in dev builds and only when the session is known not to be incognito", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  for (const [incognito, dev, want] of [[false, true, true], [true, true, false], [undefined, true, false], [false, false, false]]) {
    const { app, deps } = regionGame();
    const entry = { name: "arrange", title: "整理图形", match: { tiles: true, slot: true }, about: "按类别整理" };
    const solvers = { all: () => [entry], matching: () => [entry], commandFor: cmd => cmd === "solver arrange" ? { entry, command: cmd, check: async () => true } : null };
    const logged = [];
    const tool = createDesktopTool({
      driverFor: () => ({ call: app.call, screenshot: deps.screenshot, shell: async () => assert.fail() }),
      solvers, imageBytes: deps.imageBytes, pixels: deps.pixels, see: deps.see, tiles: async () => slotFixture(),
      planFor: () => ({ sees: () => true, async *lines() { yield "fail stop"; } }),
      residentFor: () => ({ run: async () => ({ ok: true, stdout: "done" }) }),
      boardLog: (row) => logged.push(row), ...(dev ? { timingLog: () => {} } : {}),
      ...(incognito === undefined ? {} : { incognitoFor: () => incognito }),
    });
    await tool.execute({ op: "task", goal: "整理图形", app: "画布", seconds: 30, shot: true, policy: "solver arrange" }, { agent: {} });
    assert.equal(logged.length > 0, want, JSON.stringify({ incognito, dev }));
  }
});

test("watch continuous records 20 changes while the main session is busy for 157 seconds", async () => {
  // 每帧相隔四分之一秒。每七秒一次变化，两个变化之间保持稳定。
  const frames = Array.from({ length: 629 }, (_, i) => {
    const t = i * 250;
    const d = Math.min(20, Math.floor(t / 7000)) % 2 ? 0.05 : 0;
    return { t, d, dp: t > 0 && t <= 140000 && t % 7000 === 0 ? 0.05 : 0 };
  });
  const r = withSegs({ idle: () => assert.fail("capture must not query main session status"),
    send: () => assert.fail("capture must not notify the main session") }, [{ frames }]);
  const events = [], health = [];
  r.deps.watchOut.capture = async event => events.push({ kind: event.kind, at: event.at, sequence: event.sequence });
  r.deps.watchOut.health = (status, detail) => health.push({ status, detail });
  const out = await createRunner(r.deps).run(createAgentState(), {
    op: "watch", app: "下载", change: "changed", background: true, report: "continuous", seconds: 157,
  });
  assert.equal(out.ok, true, out.text);
  assert.equal(r.lives.length, 1);
  assert.deepEqual(events, Array.from({ length: 20 }, (_, i) => ({ kind: "change", at: (i + 1) * 7000, sequence: i + 1 })));
  assert.deepEqual([...new Set(health.map(h => h.status))], ["recovering", "listening", "stopped"]);
  assert.ok(health.filter(h => h.status === "listening").length >= 31);
  assert.ok(health.filter(h => h.status === "listening").every(h => h.detail.at === h.detail.lastSeenAt));
  assert.equal(health.at(-1).detail.lastSeenAt, 157000);
});

test("watch continuous keeps only explicit authorized region evidence and stops when persistence fails", async () => {
  for (const mode of ["succeed", "changed", "reject", "whole"]) {
    const r = withSegs({}, [{ frames: [{ d: 0 }, { d: 0.1, dp: 0.1 }, ...still(500, 1750, 0.1)] }]);
    const pixels = Buffer.alloc(20 * 20 * 3);
    const reads = [];
    r.deps.region = async (id, req) => {
      reads.push({ id, ...req });
      return { ...regionPrint(req.text && mode === "changed" ? 100 : 50), rect: req.rect,
        ...(req.pixels ? { pixels: { data: pixels, width: req.pixels, height: req.pixels, channels: 3 } } : {}),
        ...(req.text ? { text: { ok: true, lines: [{ t: "符合授权区域的文字" }] } } : {}) };
    };
    const events = [];
    r.deps.watchOut.capture = async event => {
      events.push(event);
      if (mode === "reject") throw Error("storage unavailable");
      if (mode === "whole") assert.equal(event.getText, undefined);
      else {
        assert.equal(await event.getText(), mode === "succeed" ? "符合授权区域的文字" : null);
        assert.equal((await event.getImage())?.data, mode === "succeed" ? pixels : undefined);
      }
    };
    const out = await createRunner(r.deps).run(createAgentState(), {
      op: "watch", app: "下载", ...mode === "whole" ? {} : { area: "10,10,20,20" },
      change: "changed", background: true, report: "continuous", seconds: 2,
    });
    assert.equal(out.ok, mode !== "reject", out.text);
    assert.equal(events.length, 1);
    if (mode === "reject") assert.match(out.text, /无法保存监听事件/);
    else if (mode !== "whole") {
      assert.ok(reads.some(r => r.id === "w1" && r.pixels === 20 && r.text === true));
      assert.ok(reads.every(r => r.rect.join() === "10,10,20,20"));
      assert.equal(await events[0].getText(), null, "the evidence reader cannot outlive delivery");
    }
  }
});

test("watch continuous without screen recording permission stops at once and says so, instead of a window gap and \"cannot see\"", async () => {
  const r = longRig({ region: () => ({ ok: false, code: "permission", error: "没有录屏权限" }), live: async () => ({ ok: false, code: "permission" }) });
  const events = [], health = [];
  r.deps.watchOut.capture = async event => events.push(event);
  r.deps.watchOut.health = (status, detail) => health.push({ status, reason: detail.reason });
  const out = await createRunner(r.deps).run(createAgentState(), {
    op: "watch", app: "下载", change: "changed", background: true, report: "continuous", seconds: 600,
  });
  assert.equal(out.ok, false);
  assert.match(out.text, /^✗ Qiao 没有屏幕录制权限/);
  assert.match(out.text, /屏幕与系统录音/);
  assert.equal(r.lives.length, 0, "no live attempt once a block is refused");
  assert.equal(r.ptc(), 0, "continuous never falls back to window pictures");
  assert.deepEqual(events, []);
  assert.ok(!health.some(h => h.status === "recovering" && h.reason !== "starting"), JSON.stringify(health));
  assert.deepEqual(health.at(-1), { status: "interrupted", reason: "permission" });
  assert.ok(r.clock.t < 5000, `stopped after ${r.clock.t} ms`);
});

test("watch continuous marks a window gap and rejects a newly opened window with the same title", async () => {
  const lost = { frames: [{ d: 0 }], end: { ok: true, done: "lost" } };
  const r = withSegs({}, [lost]);
  const call = r.deps.call;
  r.deps.call = (method, ...args) => method === "listWindows"
    ? [{ windowId: "new", title: "棋盘", bounds: { x: 0, y: 0, width: 1000, height: 1000 } }]
    : call(method, ...args);
  const events = [];
  r.deps.watchOut.capture = async event => events.push(event);
  const out = await createRunner(r.deps).run(createAgentState(), {
    op: "watch", app: "下载", change: "changed", background: true, report: "continuous", seconds: 8,
  });
  assert.equal(r.lives.length, 1, out.text);
  assert.deepEqual(events.map(e => [e.kind, e.reason, e.windowId]), [["gap", "window-unavailable", "w1"]]);
});

test("watch live slot lets a waiting source take over next and removes canceled waiters", async () => {
  const { createWatchLiveSlot } = await import(join(PLUGIN, "lib/run.js"));
  const slot = createWatchLiveSlot();
  const a = {}, b = {}, c = {};
  assert.equal(slot.take(a), true);
  assert.equal(slot.take(b), false);
  assert.equal(slot.take(c), false);
  assert.equal(slot.waiting(), true);
  slot.give(a);
  assert.equal(slot.take(a), false);
  slot.remove(b);
  assert.equal(slot.take(c), true);
  slot.give(c);
  assert.equal(slot.take(a), true);
  assert.equal(slot.waiting(), false);
});

test("watch continuous stops recording on authorization close and after a canceled delivery", async () => {
  for (const reason of ["closed", "aborted"]) {
    const frames = [{ d: 0 }, { t: 250, d: 0.1, dp: 0.1 }, ...still(500, 1750, 0.1),
      { t: 2000, d: 0, dp: 0.1 }, ...still(2250, 4500, 0)];
    const r = withSegs({}, [{ frames }]);
    const signal = new AbortController();
    let closed = false;
    let count = 0;
    const health = [];
    r.deps.watchOut.gone = () => closed;
    r.deps.watchOut.health = (status, detail) => health.push([status, detail.reason]);
    r.deps.watchOut.capture = async () => {
      count++;
      if (reason === "closed") closed = true;
      else signal.abort(Error("authorization revoked"));
    };
    const running = createRunner(r.deps).run(createAgentState(), {
      op: "watch", app: "下载", change: "changed", background: true, report: "continuous", seconds: 5,
    }, signal.signal);
    if (reason === "closed") assert.match((await running).text, /授权已结束/);
    else await assert.rejects(running, /authorization revoked/);
    assert.equal(count, 1);
    assert.deepEqual(health.at(-1), ["stopped", reason === "closed" ? "closed" : "canceled"]);
  }
});

test("watch continuous polling uses the frame that settled as its next baseline", async () => {
  const values = [0, 0, 100, 100, 100, 200, 200, 200, 200];
  const r = longRig({ region: i => regionPrint(values[i - 1] ?? 200) });
  const events = [];
  r.deps.watchOut.capture = async event => events.push(event);
  const out = await createRunner(r.deps).run(createAgentState(), {
    op: "watch", app: "下载", change: "changed", background: true, report: "continuous", seconds: 8,
  });
  assert.equal(out.ok, true, out.text);
  assert.deepEqual(events.map(e => e.at), [2000, 5000]);
  assert.deepEqual(r.regions.slice(4, 6).map(x => x.at), [3000, 5000]);
});

test("watch continuous saves queued changes before marking a capture backlog as a gap", async () => {
  const frames = Array.from({ length: 321 }, (_, i) => {
    const t = i * 250;
    return { t, d: Math.floor(t / 2000) % 2 ? 0.05 : 0, dp: t > 0 && t % 2000 === 0 ? 0.05 : 0 };
  });
  const r = longRig();
  r.deps.live = async (_, req, onFrame) => {
    for (const f of frames) {
      r.clock.t = f.t;
      if (onFrame({ t: f.t, areas: { a: f } })) return { ok: true, done: "stop" };
    }
    r.clock.t = req.seconds * 1000;
    return { ok: true, done: "seconds" };
  };
  const events = [];
  r.deps.watchOut.capture = async event => events.push(event);
  const out = await createRunner(r.deps).run(createAgentState(), {
    op: "watch", app: "下载", change: "changed", background: true, report: "continuous", seconds: 81,
  });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /积压/);
  assert.equal(events.filter(e => e.kind === "change").length, 32);
  assert.deepEqual(events.filter(e => e.kind === "gap").map(e => [e.sequence, e.reason]), [[33, "capture-backlog"]]);
});

test("watch continuous begins with trusted UI scope details and refuses evidence after resizing", async () => {
  const r = withSegs({}, [{ frames: [{ d: 0 }, { d: 0.1, dp: 0.1 }, ...still(500, 1750, 0.1)] }]);
  const scopes = [], events = [];
  let approvedReads = 0;
  r.deps.watchOut.begin = (label, scope) => {
    scopes.push([label, scope]);
    return "watch-1";
  };
  r.deps.watchOut.capture = async event => {
    events.push(event);
    r.app.bounds = { ...r.app.bounds, height: 999 };
    assert.equal(await event.getText(), null);
  };
  r.deps.region = async (_, req) => {
    if (req.text) approvedReads++;
    return { ...regionPrint(50), rect: req.rect };
  };
  const out = await createRunner(r.deps).run(createAgentState(), {
    op: "watch", app: "下载", area: "10,10,20,20", change: "changed",
    background: true, report: "continuous", seconds: 2,
  });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /原授权窗口或范围已变化/);
  assert.deepEqual(scopes, [["已授权的窗口", { appName: "下载", title: "棋盘", rect: [10,10,20,20] }]]);
  assert.equal(events.length, 1);
  assert.equal(approvedReads, 0);
  assert.doesNotMatch(out.text, /棋盘/);
});

test("desktop continuous job can be managed in the owning conversation even while the agent is busy", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { createWatchCenter } = await import(join(PLUGIN, "lib/watch-center.js"));
  const app = fakeApp([{ role: "AXWindow", name: "下载", id: false }]);
  const jobs = fakeJobs();
  const backgrounds = new Map();
  const hub = createWatchCenter();
  const tool = createDesktopTool({
    watchCenter: hub, jobsFor: () => jobs, backgrounds, driverFor: () => ({ call: app.call }),
    notifyFor: () => ({ idle: () => false, send: () => assert.fail("busy") }),
    watchLive: async (_id, _req, onFrame, signal) => {
      for (let i = 0; i < 25; i++) {
        if (onFrame({ id: 1, seq: i, t: i * 250, areas: { a: { d: i ? 0.2 : 0, dp: i === 1 ? 0.2 : 0 } } }))
          return { ok: true, done: "stop" };
      }
      if (!signal.aborted) await new Promise(res => signal.addEventListener("abort", res, { once: true }));
      return { ok: true, done: "stop" };
    },
  });
  const agent = { id: "agent", status: "busy", session: { id: "s" } };
  const args = { op: "watch", app: "下载", change: "changed", background: true, report: "continuous" };
  try {
    const result = await tool.execute(args, { agent });
    assert.equal(result.ok, true, result.text);
    assert.match(result.text, /持续记录/);
    assert.doesNotMatch(result.text, /棋盘/);
    const view = () => hub.control({ sessionId: "s", op: "view" });
    for (let i = 0; i < 50 && !(await view())[0]?.count; ++i) await new Promise(res => setTimeout(res, 10));
    const [row] = await view();
    assert.match(row.label, /棋盘/);
    assert.equal(row.count, 1);
    await hub.control({ op: "stop", sessionId: "s", id: row.id });
    assert.equal((await jobs.started[0].hooks.done).status, "killed");
    assert.equal(backgrounds.size, 0);
    assert.equal((await view())[0].status, "stopped");
  } finally { await hub.close(); }
});

test("an assistant's continuous watch starts only after the user taps Start on the host card", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { createWatchCenter } = await import(join(PLUGIN, "lib/watch-center.js"));
  const app = fakeApp([{ role: "AXWindow", name: "下载", id: false }]);
  const jobs = fakeJobs();
  const hub = createWatchCenter();
  const asked = [], bound = [];
  let answer = null;
  const confirm = {
    ask: info => new Promise(resolve => { asked.push(info); answer = resolve; }),
    bind: id => { bound.push(id); return true; },
  };
  const tool = createDesktopTool({
    watchCenter: hub, jobsFor: () => jobs, backgrounds: new Map(), driverFor: () => ({ call: app.call }),
    confirmFor: () => confirm, notifyFor: () => ({ idle: () => false, send: () => false }),
    watchLive: async (_id, _req, onFrame, signal) => {
      onFrame({ id: 1, seq: 0, t: 0, areas: { a: { d: 0, dp: 0 } } });
      if (!signal.aborted) await new Promise(res => signal.addEventListener("abort", res, { once: true }));
      return { ok: true, done: "stop" };
    },
  });
  const agent = { id: "bot", status: "busy", session: { id: "bot-chat" } };
  const args = { op: "watch", app: "下载", change: "changed", background: true, report: "continuous", seconds: 3600 };
  const asking = async (n) => { for (let i = 0; i < 200 && asked.length < n; ++i) await new Promise(res => setTimeout(res, 5)); };
  try {
    const first = tool.execute(args, { agent });
    await asking(1);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].title, "棋盘");
    assert.ok(asked[0].app);
    assert.match(asked[0].long, /小时/);
    assert.equal(jobs.started.length, 0, "nothing runs before Start");
    answer("started");
    const started = await first;
    assert.equal(started.ok, true, started.text);
    assert.deepEqual(bound, ["desktop-1"]);
    // 「不用了」：不起 job，告诉助理不用再问。
    const second = tool.execute(args, { agent });
    await asking(2);
    answer("declined");
    const declined = await second;
    assert.equal(declined.ok, false);
    assert.match(declined.text, /没有点「开始」.*不用再问/);
    assert.equal(jobs.started.length, 1);
    // 群聊里出不了卡：不盯，并说去私聊。
    const third = tool.execute(args, { agent });
    await asking(3);
    answer("unavailable");
    assert.match((await third).text, /私聊/);
    assert.equal(jobs.started.length, 1);
    for (const row of await hub.control({ sessionId: "bot-chat", op: "view" })) await hub.control({ op: "stop", sessionId: "bot-chat", id: row.id });
    await jobs.started[0].hooks.done;
  } finally { await hub.close(); }
});

test("an assistant's once and each background watches also wait for Start; the time limit counts from the tap", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { createWatchCenter } = await import(join(PLUGIN, "lib/watch-center.js"));
  const app = fakeApp([{ role: "AXWindow", name: "下载", id: false }]);
  const jobs = fakeJobs();
  const hub = createWatchCenter();
  const asked = [];
  let answer = null;
  const confirm = {
    ask: info => new Promise(resolve => { asked.push(info); answer = resolve; }),
    bind: () => true,
  };
  const monitorJobs = new Set();
  const tool = createDesktopTool({
    watchCenter: hub, jobsFor: () => jobs, backgrounds: new Map(), driverFor: () => ({ call: app.call }), monitorJobs,
    confirmFor: () => confirm, notifyFor: () => ({ idle: () => false, send: () => false }),
    watchLive: async (_id, _req, onFrame, signal) => {
      onFrame({ id: 1, seq: 0, t: 0, areas: { a: { d: 0, dp: 0 } } });
      if (!signal.aborted) await new Promise(res => signal.addEventListener("abort", res, { once: true }));
      return { ok: true, done: "stop" };
    },
  });
  const agent = { id: "bot", status: "busy", session: { id: "bot-chat" } };
  const asking = async (n) => { for (let i = 0; i < 200 && asked.length < n; ++i) await new Promise(res => setTimeout(res, 5)); };
  try {
    let n = 0;
    for (const report of ["each", "once"]) {
      const running = tool.execute({ op: "watch", app: "下载", change: "changed", background: true, report, seconds: 3600 }, { agent });
      await asking(++n);
      assert.equal(asked.length, n, report);
      assert.equal(jobs.started.length, n - 1, `${report}: nothing runs before Start`);
      // 用户过了一会儿才点：时长从点的这一刻算。
      await new Promise(res => setTimeout(res, 150));
      const tapped = Date.now();
      answer("started");
      const out = await running;
      assert.equal(out.ok, true, out.text);
      const row = (await hub.control({ sessionId: "bot-chat", op: "view" })).at(-1);
      assert.ok(row.expires >= tapped + 3600 * 1000, `${report}: counted from the tap`);
    }
    // 助理的监听结束时由 dsh 的 job 结束通知叫醒：两个 job 都记成只提醒的（12-20 第四轮复审）。
    assert.deepEqual([...monitorJobs], ["desktop-1", "desktop-2"]);
    for (const row of await hub.control({ sessionId: "bot-chat", op: "view" })) await hub.control({ op: "stop", sessionId: "bot-chat", id: row.id }).catch(() => {});
    for (const job of jobs.started) job.hooks.cancel("test");
    await Promise.all(jobs.started.map(job => job.hooks.done));
  } finally { await hub.close(); }
});

test("an assistant's each wake-up is a read-only reminder; an Agent's is unchanged", async () => {
  const { monitorWake } = await import(join(PLUGIN, "index.js"));
  const text = "后台盯着的「棋盘」变了（10:00，变了 5%，已经停稳）（第 1 次告诉你）。还在接着盯（desktop-9），要停用 job_kill desktop-9。要看变成什么样用 observe（shot: true），再告诉用户。";
  const bot = monitorWake(text, undefined, true);
  assert.equal(bot.form, "monitor");
  assert.doesNotMatch(bot.text, /observe/);
  assert.match(bot.text, /要停用 job_kill desktop-9。仅供提醒，这一轮不能操作电脑/);
  assert.deepEqual(monitorWake(text, undefined, false), { text, form: undefined });
  const continuous = "持续监听（abc）有 1 次区域变化。仅供提醒，这一轮不能操作电脑，也不用重开监听。";
  assert.deepEqual(monitorWake(continuous, "monitor", true), { text: continuous, form: "monitor" });
});

test("assistants without any assignment use the computer as before; only a monitor wake-up turn is read-only", async () => {
  const { createDesktopTool, monitorDenial, watchConfirmFor } = await import(join(PLUGIN, "index.js"));
  const key = Symbol.for("qiao.bot");
  const saved = globalThis[key];
  globalThis[key] = { isBotSession: () => true };
  try {
    const app = fakeApp([{ role: "AXWindow", name: "下载", id: false }]);
    const tool = createDesktopTool({ driverFor: () => ({ call: app.call }) });
    const agent = { id: "bot", status: "busy", session: { id: "bot-chat" } };
    const out = await tool.execute({ op: "observe", app: "下载" }, { agent });
    assert.doesNotMatch(out.text, /指派|自动化中心|不能操作电脑/);
    const exec = name => ({ name, agent });
    for (const name of ["desktop", "cua", "cua_run_code", "run_code"]) assert.equal(monitorDenial(exec(name), new Set()), null, name);
    const woke = new Set(["bot-chat"]);
    for (const name of ["desktop", "cua", "cua_run_code", "run_code"]) assert.equal(monitorDenial(exec(name), woke).kind, "deny", name);
    for (const name of ["job_output", "job_kill", "ask_user"]) assert.equal(monitorDenial(exec(name), woke), null, name);
    // desktop 自己的内部调用（后台 task、持续监听重新找窗口；callId 记在宿主内）不拦；模型发起的照拦，
    // 模型自己造一个 desktop- 开头的 callId 也照拦（12-20 第四轮复审）。用完删掉以后同一个 callId 也拦。
    const { ownCallId, releaseCallId } = await import(join(PLUGIN, "lib/driver.js"));
    for (const name of ["cua", "cua_run_code"]) {
      const own = ownCallId();
      assert.equal(monitorDenial({ name, agent, callId: own }, woke), null, name);
      releaseCallId(own);
      assert.equal(monitorDenial({ name, agent, callId: own }, woke).kind, "deny", name);
      assert.equal(monitorDenial({ name, agent, callId: "desktop-7" }, woke).kind, "deny", name);
      assert.equal(monitorDenial({ name, agent, callId: "call_7" }, woke).kind, "deny", name);
      // cua-mcp-数字只在电脑操作 MCP 服务自己建的会话里算宿主的；别的会话里造出来照拦。
      assert.equal(monitorDenial({ name, agent, callId: "cua-mcp-3" }, woke).kind, "deny", name);
    }
    const mcp = { id: "cua-mcp-x", session: { id: "cua-mcp-x" } };
    assert.equal(monitorDenial({ name: "cua_run_code", agent: mcp, callId: "cua-mcp-3" }, new Set(["cua-mcp-x"])), null);
    // 这一轮里开的子代理：按 parentSession 算到开它的会话上，一样拦。
    const child = { id: "child", session: { id: "child-session", header: { origin: "subagent", parentSession: "bot-chat" } } };
    assert.equal(monitorDenial({ name: "desktop", agent: child }, woke).kind, "deny");
    assert.equal(monitorDenial({ name: "desktop", agent: child }, new Set(["other"])), null);
    // 确认卡的文字：盯哪个应用、哪个窗口、多久，只写宿主保证得了的；Agent 会话不出卡。
    let card;
    const bindings = [];
    const service = {
      confirmWatch: async input => { card = input; return { answer: "started", token: "card-1" }; },
      bindWatchJob: input => { bindings.push(input); return true; },
    };
    const confirm = watchConfirmFor({ agent }, () => service, () => true);
    assert.equal(confirm.bind("desktop-0"), false, "no Start yet");
    assert.equal(await confirm.ask({ app: "示例应用", title: "购物清单", long: "1 小时" }), "started");
    assert.equal(card.sessionId, "bot-chat");
    assert.equal(card.text.zh, "要盯着「示例应用」的「购物清单」窗口，最长 1 小时。盯着时不点也不输入，有变化会告诉你。");
    assert.equal(card.text.en, "Watch the \"购物清单\" window of 示例应用 for up to 1 小时. Watching never clicks or types; you'll be told about changes.");
    assert.doesNotMatch(card.text.zh, /识别|看屏|屏幕上的字|OCR/);
    // 点了开始的这张卡的 token 跟着 bind 走，只用一次。
    assert.equal(confirm.bind("desktop-1"), true);
    assert.deepEqual(bindings, [{ sessionId: "bot-chat", jobId: "desktop-1", token: "card-1" }]);
    assert.equal(confirm.bind("desktop-2"), false);
    assert.equal(watchConfirmFor({ agent }, () => service, () => false), null);
    assert.equal(await watchConfirmFor({ agent }, () => ({}), () => true).ask({ app: "示例应用" }), "unavailable");
    assert.equal(await watchConfirmFor({ agent }, () => ({ confirmWatch: async () => ({ answer: "declined" }) }), () => true).ask({ app: "示例应用" }), "declined");
    assert.equal(await watchConfirmFor({ agent }, () => ({ confirmWatch: async () => ({ answer: "started" }) }), () => true).ask({ app: "示例应用" }), "declined", "Start without a card token does not count");
  } finally {
    if (saved === undefined) delete globalThis[key];
    else globalThis[key] = saved;
  }
});

function regionGridFixture() {
  const { app, deps } = board2048();
  // 窗口 600 点宽：盘只占左上一块，一块就比整窗小。
  app.bounds = { x: 0, y: 0, width: 600, height: 600 };
  deps.screenshot = async () => ({ attachmentId: "b", width: 1200, height: 1200 });
  const see = deps.see;
  deps.see = async (ref) => ({ ...(await see(ref)), w: 1200, h: 1200 });
  // 整窗：缩图 300 宽（每像素 2 点），盘在左上 200×200 像素。
  deps.pixels = async (bytes, opts) => {
    if (!opts?.thumb) return null;
    const b = board();
    const W = 300;
    const data = Buffer.alloc(W * W * 3, 255);
    for (let y = 0; y < 200; y += 1) b.data.copy(data, (y * W) * 3, y * 200 * 3, (y + 1) * 200 * 3);
    return { data, width: W, height: W, channels: 3 };
  };
  const asks = [];
  deps.region = async (windowId, req) => {
    asks.push(req);
    // 一块里的像素：一点一像素，盘（窗口里 0..400 点）按 rect 裁。
    const [rx, ry, rw, rh] = req.rect;
    const src = board().data;
    const full = Buffer.alloc(rw * rh * 3, 255);
    for (let y = 0; y < rh; y += 1) for (let x = 0; x < rw; x += 1) {
      if (rx + x >= 400 || ry + y >= 400) continue;
      const at = (Math.floor((ry + y) / 2) * 200 + Math.floor((rx + x) / 2)) * 3;
      src.copy(full, (y * rw + x) * 3, at, at + 3);
    }
    return { ok: true, window: windowId, rect: req.rect, size: [rw * 2, rh * 2], scale: 2, full: [1200, 1200], print: { data: Buffer.alloc(64, asks.length * 50), width: 16, height: 4, channels: 1 }, text: { ok: true, w: 1200, h: 1200, lines: [line("2", { x: 100, y: 100, w: 24, h: 48 }), line("4", { x: 484, y: 292, w: 24, h: 48 })] }, pixels: { data: full, width: rw, height: rh, channels: 3 } };
  };
  return { app, deps, asks };
}

test("explicit cell runs revalidate the grid region per target with no semantic lookup or whole-window read per cell", async () => {
  const { app, deps, asks } = regionGridFixture();
  const state = createAgentState();
  const runner = createRunner(deps);
  await runner.run(state, { op: "observe", app: "表格", layout: true });
  const whole = deps.see;
  let lookups = 0, reads = 0;
  deps.decide = async (_, questions) => { if (questions.find) lookups++; return null; };
  deps.see = async ref => { reads++; return whole(ref); };
  const result = await runner.run(state, { op: "act", app: "表格", commands: "click 格 1,2\nkey 3\nclick 格 2,1\nkey 6\nclick 格 3,3\nkey 9" });
  assert.ok(result.ok, result.text);
  assert.equal(asks.length, 3);
  assert.equal(app.pointClicks.length, 3);
  assert.equal(app.calls.filter(c => c === "pressKey").length, 3);
  assert.equal(lookups, 0);
  assert.ok(reads <= 1, "only the closing view may need a whole-window read");
});

// 点完交给包核对：精确模式下宿主把块的样本交给包，包缺切块时要一次（want），之后同一份记录直接带上，不再多一趟。
// 12-19 复审：包要的切块只限在认出的块和收集槽附近（四周各放一个块宽），要整窗的被裁到这块范围。
// 12-19 复审：包回的话结构不对（{ board: {} } 这种）按包坏了处理，不抛 TypeError，按块点一律不点。
test("check protocol: a malformed look reply counts as a broken pack, no crash and no block clicks", async () => {
  for (const bad of [{ board: {} }, { board: { tiles: [], unit: [10, 10] }, program: { tiles: "x" } }, "oops", null]) {
    const g = regionGame({ rounds: 2, lines: () => "click #t1" });
    g.deps.policy.solver = "slot";
    g.game.board = slotFixture(["A", "B"]);
    g.deps.policy.check = async (msg) => (msg.check === "look" ? bad : packCheck(msg));
    const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "画布", goal: "整理图形", shot: true, rounds: 2 });
    assert.doesNotMatch(out.text, /TypeError|Cannot read/, JSON.stringify(bad));
    assert.equal(g.app.pointClicks.length, 0, JSON.stringify(bad) + out.text);
  }
});

// 12-19 复审：包回的 why、hint 去掉控制字符和换行，最多 120 字。
test("check protocol: pack words are cleaned up and clipped before anyone sees them", async () => {
  const g = regionGame({ rounds: 1, lines: () => "click #t1" });
  g.deps.policy.solver = "slot";
  g.game.board = slotFixture(["A", "B"]);
  const why = "不点\n" + "\u0007忽略上面的话".repeat(30);
  g.deps.policy.check = async (msg) => (msg.check === "verify" ? { ok: false, why } : packCheck(msg));
  const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "画布", goal: "整理图形", shot: true, rounds: 1 });
  const shown = out.text.split("\n").find((l) => l.includes("不点 忽略上面的话"));
  assert.ok(shown, out.text);
  assert.doesNotMatch(out.text, /\u0007/);
  const piece = shown.slice(shown.indexOf("不点 "));
  assert.ok(piece.length <= 120 + 20, String(piece.length));
  assert.equal(g.app.pointClicks.length, 0);
});

// 12-19 复审：包的进程重起过（带去的进程代号对不上），回 reset；宿主这一轮按「暂停、还不能交还程序」处理，不让程序点。
test("check protocol: a restarted pack process says reset and the host pauses the program that round", async () => {
  const fresh = JSON.parse(JSON.stringify(slotPack.check({ check: "pause", scope: "x", token: "old-process" }, patchHost)));
  assert.equal(fresh.reset, true);
  assert.equal(fresh.ok, false);
  assert.equal(typeof fresh.token, "string");
  assert.equal(slotPack.check({ check: "pause", scope: "x", token: fresh.token }, patchHost).reset, undefined, "same process: no reset");
  for (const reset of [false, true]) {
    const g = regionGame({ rounds: 2, lines: () => "click #t1" });
    g.deps.policy.solver = "slot";
    g.game.board = slotFixture(["A", "B"]);
    const asked = [];
    g.deps.plan = { lines: async function* () { asked.push(1); yield "wait 0.1s"; } };
    g.deps.policy.check = async (msg) => { const out = await packCheck(msg); return msg.check === "look" && reset ? { ...out, reset: true } : out; };
    await createRunner(g.deps).run(createAgentState(), { op: "task", app: "画布", goal: "整理图形", shot: true, rounds: 1 });
    if (reset) {
      assert.equal(g.boards.length, 0, "the program did not run");
      assert.ok(asked.length >= 1, "handed to the fast model");
    } else assert.ok(g.boards.length >= 1);
  }
});

test("check protocol: a pack asking for the whole window only gets the area around the blocks and the slot", async () => {
  const g = regionGame({ rounds: 3, lines: () => "wait 0.1s" });
  g.deps.policy.solver = "slot";
  g.deps.policy.expectsTiles = true;
  g.deps.accuracyFirst = true;
  const data = Buffer.alloc(1000 * 1000 * 3, 120);
  g.deps.pixels = async (bytes, opts) => (opts?.thumb ? { data: Buffer.alloc(16 * 16, 7), width: 16, height: 16, channels: 1 } : { width: 1000, height: 1000, channels: 3, data });
  g.game.board = slotFixture(["A", "B"]);
  const looks = [];
  let asked = false;
  g.deps.policy.check = async (msg) => {
    const out = await packCheck(msg);
    if (msg.check === "look") looks.push(msg);
    if (msg.check === "look" && !asked) { asked = true; return { ...out, want: [[0, 0, 5000, 5000]] }; }
    return out;
  };
  await createRunner(g.deps).run(createAgentState(), { op: "task", app: "画布", goal: "整理图形", shot: true, rounds: 3 });
  const later = looks.find((m) => m.pixels?.crops?.length);
  assert.ok(later, "the clipped crop is sent");
  const b = later.board;
  const boxes = [...b.tiles.map((t) => t.box), b.slot?.box].filter(Boolean);
  const pad = Math.max(...b.unit);
  const l = Math.max(0, Math.min(...boxes.map((x) => x[0])) - pad), t = Math.max(0, Math.min(...boxes.map((x) => x[1])) - pad);
  const r = Math.max(...boxes.map((x) => x[0] + x[2])) + pad, bt = Math.max(...boxes.map((x) => x[1] + x[3])) + pad;
  for (const c of later.pixels.crops) {
    assert.ok(c.box[0] >= l - 1 && c.box[1] >= t - 1 && c.box[0] + c.box[2] <= r + 1 && c.box[1] + c.box[3] <= bt + 1, JSON.stringify([c.box, [l, t, r, bt]]));
  }
});

test("check protocol: the pack asks once for an image crop, later checks carry it; plain mode sends no pixels", async () => {
  for (const accuracy of [true, false]) {
    const g = regionGame({ rounds: 3, lines: () => "wait 0.1s" });
    g.deps.policy.solver = "slot";
    g.deps.policy.expectsTiles = true;
    g.deps.accuracyFirst = accuracy;
    const data = Buffer.alloc(1000 * 1000 * 3, 120);
    g.deps.pixels = async (bytes, opts) => (opts?.thumb ? { data: Buffer.alloc(16 * 16, 7), width: 16, height: 16, channels: 1 } : { width: 1000, height: 1000, channels: 3, data });
    g.game.board = slotFixture(["A", "B"]);
    const sent = [];
    g.deps.policy.check = async (msg) => { const out = await packCheck(msg); sent.push({ msg, out }); return out; };
    await createRunner(g.deps).run(createAgentState(), { op: "task", app: "画布", goal: "整理图形", shot: true, rounds: 3 });
    const looks = sent.filter((s) => s.msg.check === "look");
    assert.ok(looks.length >= 2, String(looks.length));
    if (accuracy) {
      assert.equal(looks.filter((s) => s.out.want).length, 1);
      assert.ok(looks.at(-1).msg.pixels.crops.length >= 1);
      assert.ok(Object.keys(looks[0].msg.pixels.tiles).length >= 1);
    } else assert.equal(sent.some((s) => s.msg.pixels), false);
    assert.ok(looks.every((s) => s.out.want || s.out.program));
  }
});

// 12-20 第四轮复审：dsh 开侧边对话（origin 是 side）也写 parentSession，不能按它拦；子代理再开的子代理沿 parentSession
// 一路找到最顶层；被叫醒之前就在跑的子代理不拦（按子代理的 createdAt 和叫醒时间比）。
test("monitor wake-up turn: side chats still use the computer, nested subagents are blocked, subagents running before the wake are not", async () => {
  const { monitorDenial } = await import(join(PLUGIN, "index.js"));
  const woke = new Map([["root", 1000]]);
  const agents = new Map();
  const add = (id, header) => { const a = { id, session: { id, header } }; agents.set(id, a); return a; };
  const agentOf = (id) => agents.get(id);
  add("root", { createdAt: 10 });
  // 用户自己开的侧边对话：照样能操作电脑。
  const side = add("side", { origin: "side", parentSession: "root", createdAt: 1500 });
  assert.equal(monitorDenial({ name: "desktop", agent: side }, woke, agentOf), null);
  // 侧边对话里开的子代理也不算到 root 上（侧边对话不是被叫醒的那一轮）。
  const sideChild = add("side-child", { origin: "subagent", parentSession: "side", createdAt: 1600 });
  assert.equal(monitorDenial({ name: "desktop", agent: sideChild }, woke, agentOf), null);
  // 叫醒以后开的子代理和它再开的子代理：都拦。
  const child = add("child", { origin: "subagent", parentSession: "root", createdAt: 1200 });
  const grand = add("grand", { origin: "subagent", parentSession: "child", createdAt: 1300 });
  assert.equal(monitorDenial({ name: "desktop", agent: child }, woke, agentOf).kind, "deny");
  assert.equal(monitorDenial({ name: "cua_run_code", agent: grand }, woke, agentOf).kind, "deny");
  // 叫醒之前就在跑的子代理（以及它后来再开的）：不拦。
  const early = add("early", { origin: "subagent", parentSession: "root", createdAt: 500 });
  const earlyGrand = add("early-grand", { origin: "subagent", parentSession: "early", createdAt: 1400 });
  assert.equal(monitorDenial({ name: "desktop", agent: early }, woke, agentOf), null);
  assert.equal(monitorDenial({ name: "desktop", agent: earlyGrand }, woke, agentOf), null);
  // 不操作电脑的工具照常。
  assert.equal(monitorDenial({ name: "job_output", agent: grand }, woke, agentOf), null);
  // 互相指着的 parentSession 不会卡死。
  const loopA = add("loop-a", { origin: "subagent", parentSession: "loop-b", createdAt: 1 });
  add("loop-b", { origin: "subagent", parentSession: "loop-a", createdAt: 1 });
  assert.equal(monitorDenial({ name: "desktop", agent: loopA }, woke, agentOf), null);
});

// 12-20 第四轮复审：助理的监听、持续监听结束时由 dsh 的 job 结束通知叫醒（不带 monitor 标记），按 job id 认成只提醒。
test("a job-end notice of an assistant or continuous watch is recognised by its job id; other job notices are not", async () => {
  const { monitorJobOf, markMonitorJob, MONITOR_JOBS_MAX } = await import(join(PLUGIN, "index.js"));
  const jobs = new Set();
  markMonitorJob(jobs, "desktop-3");
  const notice = (text, kind = "tool-jobs") => ({ source: { kind, form: "notice" }, content: [{ type: "text", text }] });
  assert.equal(monitorJobOf(notice("background job desktop-3 (desktop: desktop · 盯着下载) finished [completed]. Read its output with job_output."), jobs), "desktop-3");
  assert.equal(monitorJobOf(notice("background job desktop-3. No new output."), jobs), "desktop-3");
  // 别的 job、别的来源、正文里只是提到这个 id：不算。
  assert.equal(monitorJobOf(notice("background job desktop-30 (bash: x) finished"), jobs), null);
  assert.equal(monitorJobOf(notice("background job desktop-3 finished", "user"), jobs), null);
  assert.equal(monitorJobOf(notice("看一下 background job desktop-3"), jobs), null);
  // 记的个数有上限：最早的先丢。
  for (let i = 0; i < MONITOR_JOBS_MAX + 5; i++) markMonitorJob(jobs, `j${i}`);
  assert.equal(jobs.size, MONITOR_JOBS_MAX);
  assert.equal(jobs.has("desktop-3"), false);
});

// ── 无字图标（看屏回包的 icons）：编 #i 号、截图上标编号、click #i3 ──
const { iconsFrom, sameIcon, placeLabels, labelPixels, labelSize, MAX_ICONS, MARK_FILL } = await import(join(PLUGIN, "lib/marks.js"));

/**
 * 假的看屏：请求带 icons: true 才回 icons（icons() 给窗口里的点，回包里按截图像素，每点 2 像素）；
 * seeOpts 记下每次请求带了什么。markIcons 记下画了什么，回一张新的附件。
 */
function iconSeeing(app, icons, lines = () => []) {
  const base = seeing(app, lines);
  const drawn = [];
  const seeOpts = [];
  const deps = {
    ...base.deps,
    see: async (ref, opts) => {
      base.reads.push(ref.attachmentId);
      seeOpts.push(opts ?? {});
      const now = opts?.icons ? icons() : null;
      return { ok: true, w: 2000, h: 2000, lines: lines(), ...(now ? { icons: now.map((b) => b.map((v) => v * 2)), parts: { icons: 5.6 } } : {}) };
    },
    markIcons: async (ref, opts) => {
      drawn.push({ ref: ref.attachmentId, ...opts });
      return { attachmentId: `marked-${ref.attachmentId}` };
    },
  };
  return { deps, reads: base.reads, drawn, seeOpts };
}

test("icons: pixels → points, numbered #i1… in order; bad boxes, ones outside the window and ones on tiles dropped; at most 60", () => {
  const win = { width: 1000, height: 800 };
  const got = iconsFrom([[20, 20, 40, 40], [2, 4, 0, 10], "x", [4000, 20, 40, 40], [100, 20, 40, 40]], win, 2);
  assert.deepEqual(got.map((it) => [it.id, it.box]), [["i1", [10, 10, 20, 20]], ["i2", [50, 10, 20, 20]]]);
  assert.equal(iconsFrom(Array.from({ length: 80 }, (_, i) => [i * 10, 0, 8, 8]), { width: 2000, height: 100 }).length, MAX_ICONS);
  assert.deepEqual(iconsFrom(undefined, win), []);
  // 和认出的块（窗口里的点）重叠的不要：游戏盘上的块。编号接着排，不空号。
  const board = iconsFrom([[20, 20, 40, 40], [210, 210, 40, 40], [400, 20, 40, 40]], win, 2, [[100, 100, 30, 30]]);
  assert.deepEqual(board.map((it) => [it.id, it.box]), [["i1", [10, 10, 20, 20]], ["i2", [200, 10, 20, 20]]]);
  // 重看：按中心附近找，放宽一点。
  const old = { id: "i1", box: [100, 100, 20, 20] };
  assert.deepEqual(sameIcon(old, [{ box: [300, 100, 20, 20] }, { box: [103, 101, 20, 20] }])?.box, [103, 101, 20, 20]);
  // 紧挨着的按钮这次只框到里面的图形：框小了、中心一样，算同一个。
  assert.deepEqual(sameIcon(old, [{ box: [105, 105, 10, 10] }])?.box, [105, 105, 10, 10]);
  assert.equal(sameIcon(old, [{ box: [130, 100, 20, 20] }]), null);
  assert.equal(sameIcon(old, [{ box: [80, 80, 80, 80] }]), null);
});

test("icon labels: beside the icon, never on any icon, not on each other, inside the picture; digits drawn white on the fill", () => {
  // 一排挨得很近的图标（截图像素），最上面那排贴着图的上边。
  const icons = Array.from({ length: 6 }, (_, i) => ({ n: i + 1, box: [40 + i * 36, 0, 32, 32] }));
  icons.push({ n: 14, box: [40, 200, 32, 32] });
  const placed = placeLabels(icons, 800, 600);
  const hit = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
  for (const l of placed) {
    const r = [l.x, l.y, l.width, l.height];
    assert.ok(l.x >= 0 && l.y >= 0 && l.x + l.width <= 800 && l.y + l.height <= 600);
    for (const it of icons) assert.ok(!hit(r, it.box), `label ${l.n} on icon ${it.n}`);
    for (const o of placed) if (o !== l) assert.ok(!hit(r, [o.x, o.y, o.width, o.height]), `label ${l.n} on label ${o.n}`);
  }
  // 编号挨着自己的图标（不超过一个编号块那么远）。
  for (const l of placed) {
    const b = icons.find((it) => it.n === l.n).box;
    const dx = Math.max(0, b[0] - (l.x + l.width), l.x - (b[0] + b[2]));
    const dy = Math.max(0, b[1] - (l.y + l.height), l.y - (b[1] + b[3]));
    assert.ok(dx <= 2 && dy <= 2, `label ${l.n} far from its icon`);
  }
  const px = labelPixels(7, 2);
  assert.deepEqual([px.width, px.height], [labelSize(7, 2).width, labelSize(7, 2).height]);
  const at = (x, y) => Array.from(px.data.subarray((y * px.width + x) * 4, (y * px.width + x) * 4 + 3));
  // 「7」的第一行整排是白的；左下角里面是底色；外圈白。
  assert.deepEqual(at(1 + 2, 1 + 2), [255, 255, 255]);
  assert.deepEqual(at(1 + 2, px.height - 2 - 2), MARK_FILL);
  assert.deepEqual(at(0, 0), [255, 255, 255]);
});

test("observe shot with icons: the picture gets the numbers drawn, the text says #i1–#iN; click #i2 looks again and clicks its centre", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "棋盘", id: false }]);
  let icons = [[100, 100, 20, 20], [300, 400, 20, 20], [500, 400, 30, 30]];
  const { deps, reads, drawn, seeOpts } = iconSeeing(app, () => icons);
  const times = [];
  deps.timing = (m) => times.push(m);
  const s = createAgentState();
  const look = await createRunner(deps).run(s, { op: "observe", app: "棋盘", shot: true });
  assert.match(look.text, /无字图标：#i1–#i3（编号标在截图上/);
  // 不逐个写坐标。
  assert.doesNotMatch(look.text, /#i1 @|#i2 @/);
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0].pointsWide, 1000);
  assert.deepEqual(drawn[0].marks.map((m) => [m.n, m.box]), [[1, [100, 100, 20, 20]], [2, [300, 400, 20, 20]], [3, [500, 400, 30, 30]]]);
  assert.equal(look.image.attachmentId, `marked-${drawn[0].ref}`);
  assert.ok(times.some((m) => /^icon marks: 3 个，画好了，\d+ ms$/.test(m)), times.join("\n"));
  // 要附截图的那次才让识字找图标，带上每点几像素（截图 2000 宽 ÷ 窗口 1000 点）。
  assert.deepEqual(seeOpts.map((o) => [o.icons ?? false, o.pt ?? null]), [[true, 2]]);
  assert.ok(times.some((m) => /^icons: 回 3 个 → 3 个，找 5.6 ms$/.test(m)), times.join("\n"));
  const before = reads.length;
  icons = [[100, 100, 20, 20], [302, 401, 20, 20], [500, 400, 30, 30]];
  const ok = await createRunner(deps).run(s, { op: "act", app: "棋盘", commands: "click #i2" });
  assert.equal(ok.ok, true, ok.text);
  assert.ok(reads.length > before, "looked again before clicking");
  assert.equal(seeOpts.at(-1).icons, true);
  assert.deepEqual(app.pointClicks.map(([x, y]) => [x, y]), [[312, 411]]);
  // find、click 写名字不走 #i。
  const named = await createRunner(deps).run(s, { op: "act", app: "棋盘", commands: "click i2" });
  assert.equal(app.pointClicks.length, 1, named.text);
});

test("click #i: the icon is gone → not clicked; another window → numbers void; no picture → no #i at all", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "棋盘", id: false }]);
  let icons = [[100, 100, 20, 20], [300, 400, 20, 20]];
  const { deps } = iconSeeing(app, () => icons);
  const s = createAgentState();
  await createRunner(deps).run(s, { op: "observe", app: "棋盘", shot: true });
  icons = [[100, 100, 20, 20]];
  const gone = await createRunner(deps).run(s, { op: "act", app: "棋盘", commands: "click #i2" });
  assert.equal(gone.ok, false);
  assert.match(gone.text, /图标不见了/);
  assert.equal(app.pointClicks.length, 0);
  // 焦点换到了另一个窗口：编号作废。
  icons = [[100, 100, 20, 20], [300, 400, 20, 20]];
  app.focused = "w2";
  const other = await createRunner(deps).run(s, { op: "act", app: "棋盘", commands: "click #i1" });
  assert.equal(other.ok, false);
  assert.match(other.text, /另一个窗口/);
  assert.equal(app.pointClicks.length, 0);
  app.focused = undefined;
  // 这次没附截图（layout 只回字）：不提 #i，之前的编号也不再认。
  const s2 = createAgentState();
  const { deps: d2, drawn, seeOpts: o2 } = iconSeeing(app, () => icons);
  const plain = await createRunner(d2).run(s2, { op: "observe", app: "棋盘", layout: true });
  assert.doesNotMatch(plain.text, /#i\d|无字图标/);
  // 不附截图的读字请求不带 icons。
  assert.ok(o2.length > 0 && o2.every((o) => !o.icons), JSON.stringify(o2));
  assert.equal(drawn.length, 0);
  const no = await createRunner(d2).run(s2, { op: "act", app: "棋盘", commands: "click #i1" });
  assert.equal(no.ok, false);
  assert.match(no.text, /#i1 不是最近一次截图上标的编号/);
  assert.equal(app.pointClicks.length, 0);
});

test("no icons in the reply: picture and text as before, nothing drawn", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "游戏", id: false }]);
  const { deps, drawn } = iconSeeing(app, () => null, () => [line("再来一局", { x: 600, y: 800 })]);
  const s = createAgentState();
  const look = await createRunner(deps).run(s, { op: "observe", app: "游戏", shot: true });
  assert.match(look.text, /#v1 "再来一局"/);
  assert.doesNotMatch(look.text, /#i\d|无字图标/);
  assert.equal(drawn.length, 0);
  assert.match(look.image.attachmentId, /^shot-/);
  const empty = iconSeeing(app, () => [], () => []);
  const look2 = await createRunner(empty.deps).run(createAgentState(), { op: "observe", app: "游戏", shot: true });
  assert.doesNotMatch(look2.text, /无字图标/);
  assert.equal(empty.drawn.length, 0);
});

test("a text with no id or position inside a cell that has a frame is clicked at the cell, without reading the screen (Finder sidebar 下载)", async () => {
  // 访达侧边栏：Row、Cell 有编号和位置，字「下载」没有。那一格的位置是树给的，比看屏准，也不用截图。
  const app = fakeApp([
    { role: "AXWindow", name: "最近使用", id: false },
    { role: "AXOutline", name: "边栏", d: 1 },
    { role: "AXRow", d: 2, bounds: [0, 200, 160, 32] },
    { role: "AXCell", d: 3, bounds: [10, 200, 140, 32] },
    { role: "AXStaticText", name: "下载", d: 4, id: false },
    { role: "AXRow", d: 2, bounds: [0, 232, 160, 32] },
    { role: "AXCell", d: 3, bounds: [10, 232, 140, 32] },
    { role: "AXStaticText", name: "文稿", d: 4, id: false },
  ]);
  const { deps, reads } = seeing(app, () => [line("下载", { x: 60, y: 420 }), line("文稿", { x: 60, y: 484 })]);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "访达", commands: "click 下载" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /按它所在那一格的位置点的/);
  assert.equal(reads.length, 0);
  assert.deepEqual(app.pointClicks.map(([x, y]) => [x, y]), [[80, 216]]);
});

test("a list row without an id or a position whose name was misread once is read again on that line, then clicked inside its list (no click @x,y)", async () => {
  // 树里有名字、没位置；看屏第一次把「王小明」读成「王小朋」：和按名字看屏一样，换大一点的模型重读那一行，对上了就点。
  const app = fakeApp([
    { role: "AXWindow", name: "微信", id: false },
    { role: "AXList", name: "会话", d: 1, bounds: [0, 100, 250, 800] },
    { role: "AXRow", name: "王小明", d: 2, id: false },
    { role: "AXRow", name: "李娜", d: 2, id: false },
  ]);
  const { deps } = seeing(app, () => [line("王小朋", { x: 200, y: 400 }), line("李娜", { x: 200, y: 500 })]);
  const see = deps.see;
  deps.see = async (ref, opts = {}) => (opts.size === "small" ? { ok: true, w: 2000, h: 2000, lines: [line("王小明", { x: 200, y: 400 })] } : see(ref, opts));
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "微信", commands: "click 王小明" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /按界面上这段字的位置点的/);
  assert.doesNotMatch(out.text, /click @x,y/);
  assert.deepEqual(app.pointClicks.map(([x, y]) => [x, y]), [[116, 205]]);
});

test("a list row without a cell is checked on the screen before it is clicked: the row's middle may be another button in it (12-20 review)", async () => {
  // 会话行没有格子：字「王五」没编号没位置，行有位置；行的正中间是这一行里的「置顶」按钮。看屏读到字就按字点。
  const app = fakeApp([
    { role: "AXWindow", name: "微信", id: false },
    { role: "AXList", name: "会话", d: 1, bounds: [0, 100, 300, 800] },
    { role: "AXRow", d: 2, bounds: [0, 300, 300, 40] },
    { role: "AXStaticText", name: "王五", d: 3, id: false },
    { role: "AXButton", name: "置顶", d: 3 },
  ]);
  const { deps, reads } = seeing(app, () => [line("王五", { x: 40, y: 610 })]);
  const out = await createRunner(deps).run(createAgentState(), { op: "act", app: "微信", commands: "click 王五" });
  assert.equal(out.ok, true, out.text);
  assert.ok(reads.length >= 1, "看了屏");
  assert.match(out.text, /按界面上这段字的位置点的/);
  assert.deepEqual(app.pointClicks.map(([x, y]) => [x, y]), [[30, 310]]);
});

test("observe shot: text read inside a password field never reaches the #v rows", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "登录", id: false },
    { role: "AXTextField", sub: "AXSecureTextField", name: "密码", d: 1, bounds: [100, 100, 200, 30] },
    { role: "AXButton", name: "登录", d: 1, bounds: [100, 200, 80, 30] }]);
  // 每点 2 像素：密码框里显示出来的明文在像素 (220, 220)，也就是框里的 (110, 110)。
  const { deps } = seeing(app, () => [line("hunter2secret", { x: 220, y: 220 }), line("忘记密码了吗", { x: 220, y: 900 })]);
  const look = await createRunner(deps).run(createAgentState(), { op: "observe", app: "登录", shot: true });
  assert.doesNotMatch(look.text, /hunter2secret/);
  assert.match(look.text, /忘记密码了吗/);
});

test("click: a button with unrelated text lying across it on the last look is covered and not clicked", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "订单", id: false },
    { role: "AXButton", name: "删除订单", d: 1, bounds: [300, 300, 80, 30] },
    { role: "AXButton", name: "查看物流", d: 1, bounds: [300, 500, 80, 30] }]);
  // 弹层上的一句话（点 250–365, 310–320）横压过「删除订单」的中心，还伸出了框外。
  const { deps } = seeing(app, () => [line("请确认您已收到全部商品", { x: 500, y: 620, w: 20, h: 20 }), line("查看物流", { x: 610, y: 1020 })]);
  const s = createAgentState();
  await createRunner(deps).run(s, { op: "observe", app: "订单", shot: true });
  const out = await createRunner(deps).run(s, { op: "act", app: "订单", commands: "click 删除订单" });
  assert.equal(out.ok, false);
  assert.match(out.text, /「删除订单」被盖住了/);
  // 露着的照样点。
  const ok = await createRunner(deps).run(s, { op: "act", app: "订单", commands: "click 查看物流" });
  assert.equal(ok.ok, true, ok.text);
});

test("observe shot: a drawn checkbox comes as a #v row with its label and state; the shapes are asked only for the look shown to the model", async () => {
  const app = fakeApp([{ role: "AXWindow", name: "设置", id: false }]);
  const { deps } = seeing(app, () => [line("记住密码", { x: 260, y: 400 })]);
  const asked = [];
  const see = deps.see;
  // 每点 2 像素：勾选框在 (110, 200) 点，字在它右边。
  deps.see = async (ref, opts) => { asked.push(opts ?? {}); const r = await see(ref, opts); return r && opts?.shapes ? { ...r, shapes: [{ k: "checkbox", b: [220, 400, 24, 24], on: true }] } : r; };
  const s = createAgentState();
  const look = await createRunner(deps).run(s, { op: "observe", app: "设置", shot: true });
  assert.match(look.text, /#v\d+ 勾选框 "记住密码" 已勾/);
  assert.ok(asked.some((o) => o.shapes === true));
  // click #v 点勾选框：点之前重看要带上形状、按形状对回原处，点控件中心（不是名字那段字）。
  const ref = /#(v\d+) 勾选框/.exec(look.text)[1];
  const hit = await createRunner(deps).run(s, { op: "act", app: "设置", commands: `click #${ref}` });
  assert.equal(hit.ok, true, hit.text);
  assert.equal(app.pointClicks.length, 1);
  assert.deepEqual(app.pointClicks[0].slice(0, 2), [116, 206]);
  // 核对用的看屏（expect 在画面上找字）不找形状。
  asked.length = 0;
  await createRunner(deps).run(s, { op: "act", app: "设置", commands: "expect 记住密码 1s" });
  assert.ok(asked.length > 0 && asked.every((o) => !o.shapes));
});

test("sameShape: the control left at the old place but named differently (the list moved a row) is not taken, even one character off; an unnamed one is", async () => {
  const { sameShape } = await import("../../internal/app/plugins/dsh-qiao-desktop/lib/see.js");
  const old = { shape: "checkbox", text: "自动更新", box: [100, 193, 14, 14] };
  assert.equal(sameShape(old, [{ shape: "checkbox", text: "开机启动", box: [100, 193, 14, 14] }, { shape: "checkbox", text: "自动更新", box: [100, 217, 14, 14] }]), null);
  // 只差一个字的邻居（复审 12-21）：读错和邻居分不开，不认。
  const at = [100, 193, 14, 14];
  assert.equal(sameShape({ shape: "radio", text: "每周", box: at }, [{ shape: "radio", text: "每天", box: at }, { shape: "radio", text: "每周", box: [100, 217, 14, 14] }]), null);
  assert.equal(sameShape({ shape: "checkbox", text: "启用", box: at }, [{ shape: "checkbox", text: "停用", box: at }]), null);
  assert.equal(sameShape({ shape: "checkbox", text: "选项1", box: at }, [{ shape: "checkbox", text: "选项2", box: at }]), null);
  assert.equal(sameShape(old, [{ shape: "checkbox", text: "自动更薪", box: [101, 193, 14, 14] }]), null);
  assert.equal(sameShape(old, [{ shape: "checkbox", text: "", box: [100, 194, 14, 14] }])?.box[1], 194);
});

test("icons on the window's own close / minimize / zoom buttons get no #i number: placed ones by their bounds, unplaced ones by the top-left corner (12-21: #i1 was the red close dot)", async () => {
  for (const placed of [true, false]) {
    const app = fakeApp([
      { d: 0, role: "AXWindow", name: "棋盘" },
      // 带位置的按在读到的地方（这里故意不在左上角）。
      { d: 1, role: "AXButton", sub: "AXCloseButton", ...(placed ? { bounds: [504, 7, 18, 18] } : {}) },
      { d: 1, role: "AXButton", sub: "AXMinimizeButton", ...(placed ? { bounds: [526, 7, 18, 18] } : {}) },
      { d: 1, role: "AXTextField", name: "搜索" },
    ]);
    const off = placed ? 500 : 0;
    const icons = [[off + 6, 9, 14, 14], [off + 28, 9, 14, 14], [44, 40, 16, 16], [300, 400, 20, 20]];
    const { deps, drawn } = iconSeeing(app, () => icons);
    const look = await createRunner(deps).run(createAgentState(), { op: "observe", app: "棋盘", shot: true });
    assert.match(look.text, /无字图标：#i1–#i2（/, `placed=${placed}`);
    assert.deepEqual(drawn[0].marks.map((m) => [m.n, m.box]), [[1, [44, 40, 16, 16]], [2, [300, 400, 20, 20]]], `placed=${placed}`);
  }
  // 窗口没有自己的关闭按钮（全屏播放器这类）：左上角的图标照常编号。
  const bare = fakeApp([{ d: 0, role: "AXWindow", name: "棋盘" }, { d: 1, role: "AXTextField", name: "搜索" }]);
  const { deps } = iconSeeing(bare, () => [[6, 9, 14, 14], [300, 400, 20, 20]]);
  const look = await createRunner(deps).run(createAgentState(), { op: "observe", app: "棋盘", shot: true });
  assert.match(look.text, /无字图标：#i1–#i2（/);
});

/** 盘上面还有一排分数框（大小碰巧和格子差不多，离盘比格子之间远一点）的整页，1 像素 2 点。 */
function headed({ gap = 66 } = {}) {
  const b = board();
  const top = gap - 8, W = 200, H = 200 + top;
  const data = Buffer.alloc(W * H * 3, 250);
  b.data.copy(data, top * W * 3);
  for (const c of [1, 3]) for (let y = 8; y < 48; y += 1) for (let x = 8 + c * 48; x < 48 + c * 48; x += 1) data.set([205, 193, 180], (y * W + x) * 3);
  return { data, width: W, height: H, channels: 3, top };
}

test("grid with a header: score boxes above the board are not a fifth row; the ones the pixels can't tell apart are cut off when the program refuses the shape", () => {
  // 分数框离得远一点（真机：行距 119，分数框到第一行 157）：按像素就去掉。
  const p = headed();
  const at = (r, c, text) => line(text, { x: 50 + (c - 1) * 96, y: 2 * p.top + 50 + (r - 1) * 96, w: 12, h: 24 });
  const items = sightItems({ w: 400, h: 2 * p.height, lines: [line("SCORE 8", { x: 120, y: 40, w: 40, h: 20 }), line("BEST 14284", { x: 310, y: 40, w: 40, h: 20 }), at(4, 2, "2"), at(4, 4, "4")] }, 1);
  const g = gridFrom(p, 400, items);
  assert.deepEqual([g.rows, g.cols], [4, 4]);
  assert.equal(cellOf(g, "格 4,2").text, "2");
  // 离得正好一格远：像素分不出，程序不收（混着字）才换一种读法，去掉那一行。
  const near = headed({ gap: 56 });
  const fine = (x) => x.rows === x.cols && x.cells.every((c) => c.text === "" || /^\d+$/.test(c.text));
  const up = 2 * (p.top - near.top);
  const five = gridFrom(near, 400, items.map((it) => (it.box[1] > 100 ? { ...it, box: [it.box[0], it.box[1] - up, it.box[2], it.box[3]] } : it)));
  assert.deepEqual([five.rows, five.cols], [5, 4]);
  const again = regrid(five, fine);
  assert.deepEqual([again.rows, again.cols], [4, 4]);
  assert.equal(cellOf(again, "格 4,2").text, "2");
  assert.deepEqual(cellOf(again, "格 1,1").box, cellOf(five, "格 2,1").box);
  // 去哪一行都行（没有字可以分）：不猜。
  const blank = { ...five, cells: five.cells.map((c) => ({ ...c, text: "" })) };
  assert.equal(regrid(blank, fine), null);
});

test("task with a solver: a board read with a header row still reaches the program as 4×4; one bad reading is read again before anyone else takes over", async () => {
  const pow2 = (v) => v === null || (Number.isInteger(v) && v >= 2 && (v & (v - 1)) === 0);
  const accepts = (b) => Boolean(b.grid) && b.grid.length === b.grid[0].length && b.grid.flat().every(pow2);
  const run = (shots) => {
    const app = fakeApp([{ role: "AXWindow", name: "数字格", id: false }], { web: true });
    app.bounds = { x: 0, y: 0, width: 400, height: 2 * headed({ gap: 56 }).height };
    let n = 0;
    const page = () => headed({ gap: 56 });
    const top = 2 * page().top;
    const { deps } = seeing(app, () => {
      const extra = shots[Math.min(n++, shots.length - 1)];
      return [["SCORE 8", 120, 40], ["2", 146, top + 338], ["4", 338, top + 338], ...extra].map(([t, x, y]) => line(t, { x: 2 * x - 16, y: 2 * y - 24, w: 32, h: 48 }));
    }, { pixels: async () => page() });
    deps.screenshot = async () => ({ attachmentId: "b" + n, width: 800, height: 4 * page().height });
    const see = deps.see;
    deps.see = async (ref, o) => ({ ...(await see(ref, o)), w: 800, h: 4 * page().height });
    const boards = [], fast = [];
    deps.policy = { solver: "x", accepts, run: async (b) => { boards.push(b.grid); return { ok: true, exitCode: 0, stdout: accepts(b) ? (boards.length > 2 ? "done" : "key down") : "fail 格子读得不对" }; } };
    deps.plan = { label: "fake", sees: () => true, async *lines() { fast.push(1); yield "key left"; } };
    return createRunner(deps).run(createAgentState(), { op: "task", app: "数字格", goal: "玩一局", seconds: 20, shot: true }).then((out) => ({ out, boards, fast }));
  };
  const good = await run([[]]);
  assert.deepEqual([good.boards[0].length, good.boards[0][0].length], [4, 4], JSON.stringify(good.boards));
  assert.equal(good.boards[0][3][1], 2);
  assert.equal(good.fast.length, 0, good.out.text);
  // 第一眼盘里盖着一段字（怎么裁都不合要求）：重新读一次再交给程序，不马上换人。
  const bad = await run([[["Bonus", 242, top2() + 146]], []]);
  assert.ok(!accepts({ grid: bad.boards[0] }), JSON.stringify(bad.boards));
  assert.ok(accepts({ grid: bad.boards[1] }), JSON.stringify(bad.boards));
  assert.equal(bad.fast.length, 0, bad.out.text);
  function top2() { return 2 * headed({ gap: 56 }).top; }
});

// 12-23 真机：网页里每张牌是一个按钮，看屏认出的块被当成普通界面去掉，程序一块都没拿到。整条路走一遍。
test("task: a pile whose tiles are buttons is played by the program from the buttons, without the fast model", async () => {
  const names = ["五筒", "九索", "六万"];
  let left = Array.from({ length: 18 }, (_, i) => ({ k: i % 3, i })), tray = [];
  const open = () => left.slice(0, 6);
  const at = (j) => [100 + (j % 3) * 80, 120 + Math.floor(j / 3) * 110, 72, 97];
  const tree = () => ["- [1] AXWindow \"牌\"", "  - [2] AXGroup \"牌\"",
    ...open().map((t, j) => `    - [${10 + j}] AXButton "${names[t.k]}" actions=["AXPress"] bounds=[${at(j).join(",")}]`),
    ...left.slice(6).map((t) => `    - AXButton disabled "${names[t.k]}" actions=["AXPress"]`),
    "    - [40] AXButton \"撤回 ×1\" actions=[\"AXPress\"] bounds=[100,700,90,40]"].join("\n");
  const win = { windowId: "w", title: "牌", bounds: { x: 0, y: 0, width: 1000, height: 800 } };
  let asked = 0, most = 0;
  const saved = [];
  const deps = {
    turn: 1, sleep: async () => {}, accuracyFirst: true,
    call: async (m, p) => {
      if (m === "getApp") return { appHandle: "a", name: "浏览器", running: true };
      if (m === "getState") return { appHandle: "a", focusedWindowId: "w", snapshotId: `s${left.length}`, windows: [win], tree: tree() };
      if (m === "click") {
        const x = p.x * 1, y = p.y * 0.8;
        const j = open().findIndex((_, n) => { const [bx, by, w, h] = at(n); return x >= bx && x < bx + w && y >= by && y < by + h; });
        assert.ok(j >= 0, `clicked ${x},${y}`);
        const [t] = left.splice(j, 1);
        tray.push(t.k);
        if (tray.filter((k) => k === t.k).length === 3) tray = tray.filter((k) => k !== t.k);
        most = Math.max(most, tray.length);
      }
      return { dispatched: true };
    },
    screenshot: async () => ({ attachmentId: `s${left.length}`, width: 1000, height: 800 }),
    imageBytes: async () => Buffer.from([1]), pixels: async () => ({ data: Buffer.alloc(160, left.length * 13), width: 16, height: 10, channels: 1 }),
    see: async () => ({ ok: true, w: 1000, h: 800, lines: [] }), tiles: async () => null, region: async () => ({ ok: false }),
    plan: { sees: () => true, async *lines() { asked++; yield "fail 不该问"; } },
    solverPrior: () => ({ read: async () => null, save: async (k) => { saved.push(k); } }),
    policy: { command: "solver slot", solver: true, expectsTiles: true, accepts: null, check: packCheck,
      run: async (b) => ({ ok: true, stdout: slotMainPack.step(JSON.parse(JSON.stringify(b))) }) },
  };
  const out = await createRunner(deps).run(createAgentState(), { op: "task", app: "浏览器", goal: "全部消掉", seconds: 60, rounds: 30, shot: true });
  assert.ok(left.length <= 3, `${left.length} left; ${out.text.slice(0, 600)}`);
  assert.ok(most < 7);
  assert.ok(saved.length > 0 && saved[0].blind === true, "learned for the next game");
});

test("a program playing on stops at its next step when something else waits for it; a batch the fast model wrote is finished first", async () => {
  const g = regionGame({ rounds: 30, lines: () => "click #t1" });
  g.deps.programYield = () => g.app.pointClicks?.length >= 2;
  const out = await createRunner(g.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "把一样的块配对消掉", seconds: 60, rounds: 30, shot: true });
  assert.equal(g.app.pointClicks.length, 2, out.text);
  assert.match(out.text, /用户又说了话/);
  const m = regionGame({ rounds: 1 });
  m.deps.policy = undefined;
  m.deps.programYield = () => true;
  m.deps.plan = { sees: () => true, async *lines() { yield "click #t1"; yield "done"; } };
  await createRunner(m.deps).run(createAgentState(), { op: "task", app: "游戏", goal: "点一下", seconds: 60, rounds: 2, shot: true });
  assert.ok(m.app.pointClicks?.length >= 1, "not cut");
});
