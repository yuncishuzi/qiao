// 图标指纹（lib/icon-print.js）、按样子记名字（lib/icons.js 的 learnIcon / recallIcon）、#i 编号带名字（lib/marks.js）。
// 图标是这里自己画的线段（四倍超采样抗锯齿），按不同倍屏、深浅色、悬停底板、边框画出来比。
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { iconPrint, printDistance, SAME_MAX, NAME_MAX } = await import(join(PLUGIN, "lib/icon-print.js"));
const { createIconStore, printAt, printSite, recallTools, areaOf, ICONS_FILE_VERSION, PRINTS_PER_SITE } = await import(join(PLUGIN, "lib/icons.js"));
const { iconLine, namedIcons } = await import(join(PLUGIN, "lib/marks.js"));
const { SHAPES, segDist } = await import(join(ROOT, "scripts/desktop/icon-draw.mjs"));

/**
 * 画一个按钮：size 点的图标、scale 倍屏，按钮四周留 pad 点。theme：light / dark；hover：按钮垫一块底板；frame：一圈边框。
 * 回 `{ raw, box }`（box 是按钮在 raw 里的像素框），图标放在一张更大的图里的 (ox, oy) 点处。
 */
function button(name, { scale = 1, size = 20, pad = 6, theme = "light", hover = false, frame = false, ox = 30, oy = 20, stroke = 2, ink = null } = {}) {
  const W = Math.ceil((ox * 2 + size + pad * 2) * scale), H = Math.ceil((oy * 2 + size + pad * 2) * scale);
  const bg = theme === "dark" ? [30, 31, 34] : [255, 255, 255];
  const fg = ink ?? (theme === "dark" ? [228, 228, 228] : [50, 50, 50]);
  const plate = theme === "dark" ? [60, 62, 66] : [226, 229, 233];
  const border = theme === "dark" ? [88, 90, 96] : [200, 203, 208];
  const data = Buffer.alloc(W * H * 3);
  const bx = ox * scale, by = oy * scale, bw = (size + pad * 2) * scale, bh = bw;
  const segs = SHAPES[name];
  const S = 4;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      let base = bg;
      const inBtn = x >= bx && x < bx + bw && y >= by && y < by + bh;
      if (inBtn && hover) base = plate;
      if (inBtn && frame && (x < bx + scale || x >= bx + bw - scale || y < by + scale || y >= by + bh - scale)) base = border;
      let cover = 0;
      for (let sy = 0; sy < S; sy += 1) {
        for (let sx = 0; sx < S; sx += 1) {
          // 换回视图框坐标
          const vx = ((x + (sx + 0.5) / S) / scale - ox - pad) * (24 / size);
          const vy = ((y + (sy + 0.5) / S) / scale - oy - pad) * (24 / size);
          if (segs.some((s) => segDist(vx, vy, s) <= stroke / 2)) cover += 1;
        }
      }
      const a = cover / (S * S);
      const i = (y * W + x) * 3;
      for (let c = 0; c < 3; c += 1) data[i + c] = Math.round(base[c] * (1 - a) + fg[c] * a);
    }
  }
  return { raw: { data, width: W, height: H, channels: 3 }, box: [bx, by, bw, bh], scale };
}
const printOf = (b) => iconPrint(b.raw, b.box, { pad: 2 * b.scale });

test("icon print: the same icon at 1 / 1.25 / 1.5 / 2x, light and dark, with a hover plate or a frame stays within SAME_MAX", () => {
  for (const name of ["plus", "check", "download", "trash"]) {
    const ref = printOf(button(name, { scale: 2 }));
    assert.ok(ref, name);
    for (const scale of [1, 1.25, 1.5, 2]) {
      for (const theme of ["light", "dark"]) {
        for (const [hover, frame] of [[false, false], [true, false], [false, true]]) {
          const p = printOf(button(name, { scale, theme, hover, frame, ox: 30 + scale * 7 }));
          const d = printDistance(ref, p);
          assert.ok(d <= SAME_MAX, `${name} ${scale}x ${theme} hover=${hover} frame=${frame}: ${d.toFixed(3)}`);
        }
      }
    }
  }
});

test("icon print: different icons stay apart (mirrored arrows, plus and cross, menu and box)", () => {
  // 只差一小笔的成对图标另测（1 倍屏 20 点上还分不开，见下面）。
  const names = Object.keys(SHAPES).filter((n) => !["zoomout", "unlock"].includes(n));
  for (const scale of [1, 2]) {
    const prints = names.map((n) => printOf(button(n, { scale })));
    for (let i = 0; i < names.length; i += 1) {
      for (let j = i + 1; j < names.length; j += 1) {
        const d = printDistance(prints[i], prints[j]);
        assert.ok(d > SAME_MAX, `${names[i]} vs ${names[j]} at ${scale}x: ${d.toFixed(3)}`);
      }
    }
  }
});

test("icon print: color counts only when both are colored; blanks, solid blobs and bad input give null", () => {
  const red = printOf(button("check", { ink: [220, 40, 40] }));
  const green = printOf(button("check", { ink: [40, 170, 60] }));
  const gray = printOf(button("check"));
  assert.ok(printDistance(red, green) > SAME_MAX, "same shape, red vs green");
  assert.ok(printDistance(red, gray) <= SAME_MAX, "turning colored when selected still matches");
  const blank = { data: Buffer.alloc(40 * 40 * 3, 255), width: 40, height: 40, channels: 3 };
  assert.equal(iconPrint(blank, [5, 5, 30, 30]), null);
  const solid = Buffer.alloc(40 * 40 * 3, 255);
  for (let y = 8; y < 32; y += 1) for (let x = 8; x < 32; x += 1) solid.set([20, 20, 20], (y * 40 + x) * 3);
  assert.equal(iconPrint({ data: solid, width: 40, height: 40, channels: 3 }, [4, 4, 32, 32]), null, "a filled square is a swatch, not an icon");
  assert.equal(iconPrint(blank, [0, 0, 3, 3]), null);
  assert.equal(iconPrint(null, [0, 0, 10, 10]), null);
  assert.equal(printDistance("junk", red), 1);
});

test("icon print: a whole toolbar of 40 icons against 150 remembered takes a few ms", () => {
  const bs = Object.keys(SHAPES).map((n) => button(n, { scale: 2 }));
  const t0 = performance.now();
  const prints = [];
  for (let k = 0; k < 40; k += 1) prints.push(printOf(bs[k % bs.length]));
  const mem = Array.from({ length: 150 }, (_, k) => prints[k % prints.length]);
  for (const p of prints) for (const m of mem) printDistance(m, p);
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `${ms.toFixed(1)} ms`);
});

function memFs() {
  const files = new Map();
  return {
    files,
    readFile: async (f) => { if (!files.has(f)) throw Object.assign(new Error("no"), { code: "ENOENT" }); return files.get(f); },
    writeFile: async (f, d) => files.set(f, d),
    rename: async (a, b) => { files.set(b, files.get(a)); files.delete(a); },
    mkdir: async () => {},
  };
}

test("icon store: names are learned by look per site, only from the model or the user; recalled after a move or a scale change", async () => {
  const fs = memFs();
  let t = 1000;
  const store = createIconStore({ file: "/x/icons.json", fs, now: () => (t += 1) });
  await store.load();
  const undo = printOf(button("left", { scale: 2 }));
  const redo = printOf(button("right", { scale: 2 }));
  assert.equal(await store.learnIcon("draw.example.com", undo, "撤销", { box: [80, 10, 30, 30], by: "guess" }), false, "guesses are not kept");
  assert.equal(await store.learnIcon("draw.example.com", undo, "撤销", { box: [80, 10, 30, 30] }), false);
  assert.equal(await store.learnIcon("draw.example.com", undo, "撤销", { box: [80, 10, 30, 30], by: "model" }), true);
  await store.learnIcon("draw.example.com", redo, "重做", { box: [115, 10, 30, 30], by: "model" });
  // 换了位置、1 倍屏、深色：还认得
  const moved = printOf(button("left", { scale: 1, theme: "dark", ox: 300 }));
  assert.equal(store.recallIcon("draw.example.com", moved)?.name, "撤销");
  assert.deepEqual(store.recallIcon("draw.example.com", moved)?.box, [80, 10, 30, 30]);
  assert.equal(store.recallIcon("other.example.com", moved), null, "memory is per site");
  assert.equal(store.recallIcon("draw.example.com", printOf(button("menu"))), null);
  // 写进文件（版本 2），再读回来
  await store.flush();
  const saved = JSON.parse(fs.files.get("/x/icons.json"));
  assert.equal(saved.version, ICONS_FILE_VERSION);
  assert.equal(saved.prints["draw.example.com"].length, 2);
  assert.equal(saved.prints["draw.example.com"][0].by, "model");
  const again = createIconStore({ file: "/x/icons.json", fs });
  await again.load();
  assert.equal(again.recallIcon("draw.example.com", moved)?.name, "撤销");
});

test("icon store: two names on looks that are too alike are reported as ambiguous, not used; a later name at the same place replaces the old one", async () => {
  const store = createIconStore({ file: "/x/icons.json", fs: memFs(), now: () => 1 });
  await store.load();
  const a = printOf(button("plus", { scale: 2 }));
  const b = printOf(button("plus", { scale: 1.5 }));
  await store.learnIcon("app:画图", a, "加一页", { by: "model", box: [10, 10, 30, 30] });
  await store.learnIcon("app:画图", b, "放大", { by: "model" });
  const hit = store.recallIcon("app:画图", printOf(button("plus", { scale: 1 })));
  assert.deepEqual(hit?.ambiguous?.sort(), ["加一页", "放大"].sort());
  // recallTools 不拿分不清的
  const got = recallTools(store, "app:画图", [{ row: { id: 3 }, print: a }], [{ key: "zoom", label: "放大" }]);
  assert.equal(got.size, 0);
  assert.deepEqual(got.ambiguous, ["放大"]);
  // 用户说同一处的它叫「放大」：那一处像它的「加一页」去掉
  await store.learnIcon("app:画图", a, "放大", { by: "user", box: [12, 10, 30, 30] });
  assert.equal(store.recallIcon("app:画图", b)?.name, "放大");
});

test("icon store: a name said for a look elsewhere does not delete a near-alike icon at another place (lock and unlock)", async () => {
  const store = createIconStore({ file: "/x/icons.json", fs: memFs(), now: () => 1 });
  await store.load();
  const lock = printOf(button("lock", { scale: 2, size: 24 }));
  const unlock = printOf(button("unlock", { scale: 2, size: 24 }));
  await store.learnIcon("app:笔记", lock, "锁", { by: "model", box: [10, 10, 30, 30] });
  await store.learnIcon("app:笔记", unlock, "解锁", { by: "user", box: [200, 10, 30, 30] });
  assert.equal(store.printCount("app:笔记"), 2);
  assert.equal(store.recallIcon("app:笔记", lock)?.name, "锁");
  assert.equal(store.recallIcon("app:笔记", unlock)?.name, "解锁");
});

test("icon store: recalling does not refresh an entry (a wrong one can age out); confirm does; forget drops a name for a look", async () => {
  let t = 0;
  const fs = memFs();
  const store = createIconStore({ file: "/x/icons.json", fs, now: () => (t += 10) });
  await store.load();
  const p = printOf(button("trash", { scale: 2 }));
  await store.learnIcon("s.example.com", p, "删除", { by: "model" });
  assert.equal(store.recallIcon("s.example.com", p)?.name, "删除");
  await store.flush();
  const before = JSON.parse(fs.files.get("/x/icons.json")).prints["s.example.com"][0];
  store.recallIcon("s.example.com", p);
  await store.flush();
  assert.equal(JSON.parse(fs.files.get("/x/icons.json")).prints["s.example.com"][0].at, before.at, "recall leaves it alone");
  assert.equal(store.confirmIcon("s.example.com", p, "删除"), true);
  await store.flush();
  const after = JSON.parse(fs.files.get("/x/icons.json")).prints["s.example.com"][0];
  assert.ok(after.at > before.at && after.hits === before.hits + 1);
  assert.equal(store.forgetIcon("s.example.com", p, "删除"), 1);
  assert.equal(store.recallIcon("s.example.com", p), null);
});

test("icon store: site keys like constructor are plain keys; printSite skips pages without a host", async () => {
  const store = createIconStore({ file: "/x/icons.json", fs: memFs(), now: () => 1 });
  await store.load();
  const p = printOf(button("check"));
  assert.equal(store.recallIcon("constructor", p), null);
  assert.equal(store.printCount("constructor"), 0);
  assert.equal(await store.learnIcon("constructor", p, "完成", { by: "model" }), true);
  assert.equal(store.recallIcon("constructor", p)?.name, "完成");
  await store.put("__proto__", "need:笔", "g:x", 0.9);
  assert.equal(store.get("__proto__", "need:笔").value, "g:x");
  const page = (url) => ({ rows: [{ role: "AXWebArea", url }] });
  assert.equal(printSite(page("https://draw.example.com/a"), "浏览器"), "draw.example.com");
  assert.equal(printSite(page(undefined), "浏览器"), null, "a web page without its address is not the browser's");
  assert.equal(printSite(page("file:///Users/x/a.html"), "浏览器"), null);
  assert.equal(printSite(page("not a url"), "浏览器"), null);
  assert.equal(printSite({ rows: [{ role: "AXWindow" }] }, "画图"), "app:画图");
  assert.equal(iconPrint(button("check").raw, [NaN, 0, 10, 10]), null);
  assert.equal(iconPrint(button("check").raw, [0, 0, Infinity, 10]), null);
});

test("recallTools: only a close match (NAME_MAX) with no second look-alike on the page is used", async () => {
  const store = createIconStore({ file: "/x/icons.json", fs: memFs(), now: () => 1 });
  await store.load();
  await store.learnIcon("s", printOf(button("left", { scale: 2 })), "撤销", { by: "model" });
  const same = printOf(button("left", { scale: 2, ox: 80 }));
  const other = printOf(button("menu", { scale: 2 }));
  const one = recallTools(store, "s", [{ row: "a", print: other }, { row: "b", print: same }], [{ key: "undo", label: "撤销" }]);
  assert.equal(one.get("undo")?.row, "b");
  // 同一页上两个都像（同一个图标出现两次）：不用，问模型
  const two = recallTools(store, "s", [{ row: "a", print: same }, { row: "b", print: same }], [{ key: "undo", label: "撤销" }]);
  assert.equal(two.size, 0);
  assert.deepEqual(two.ambiguous, ["撤销"]);
});

test("icon store: version 1 files are read (need entries kept) and written back as version 2; newer files are left alone", async () => {
  const fs = memFs();
  fs.files.set("/x/icons.json", JSON.stringify({ version: 1, sites: { "s.example.com": { "need:橡皮": { value: "g:\uf12d", conf: 0.8, at: 1 } } } }));
  const store = createIconStore({ file: "/x/icons.json", fs, now: () => 5 });
  await store.load();
  assert.equal(store.get("s.example.com", "need:橡皮").value, "g:\uf12d");
  await store.learnIcon("s.example.com", printOf(button("check")), "完成", { by: "model" });
  await store.flush();
  const saved = JSON.parse(fs.files.get("/x/icons.json"));
  assert.equal(saved.version, 2);
  assert.equal(saved.sites["s.example.com"]["need:橡皮"].value, "g:\uf12d");
  assert.equal(saved.prints["s.example.com"][0].name, "完成");
  const newer = memFs();
  newer.files.set("/x/icons.json", JSON.stringify({ version: 9, sites: {}, prints: {} }));
  const ro = createIconStore({ file: "/x/icons.json", fs: newer });
  await ro.load();
  await ro.learnIcon("s.example.com", printOf(button("check")), "完成", { by: "model" });
  await ro.flush();
  assert.equal(JSON.parse(newer.files.get("/x/icons.json")).version, 9, "not overwritten");
});

test("icon store: same name and look refreshes one entry; per-site cap drops the least recently used", async () => {
  let t = 0;
  const store = createIconStore({ file: "/x/icons.json", fs: memFs(), now: () => (t += 1) });
  await store.load();
  const p = printOf(button("trash", { scale: 2 }));
  await store.learnIcon("s", p, "删除", { by: "model" });
  await store.learnIcon("s", printOf(button("trash", { scale: 2, ox: 90 })), "删除", { by: "model" });
  assert.equal(store.printCount("s"), 1);
  // 塞满：一样的样子换名字会算分不清，这里只看条数上限
  for (let k = 0; k < PRINTS_PER_SITE + 5; k += 1) await store.learnIcon("s", p, `名字${k}`, { by: "user" });
  assert.ok(store.printCount("s") <= PRINTS_PER_SITE);
});

test("marks: numbered icons close to the memory (NAME_MAX) are named 像「…」; one name goes to the nearest icon only", () => {
  const b = button("left", { scale: 2, ox: 40, oy: 10 });
  const ref = printOf(button("left", { scale: 1 }));
  const icons = [{ id: "i1", box: [40 + 6, 10 + 6, 20, 20] }, { id: "i2", box: [0, 0, 8, 8] }, { id: "i3", box: [40 + 6, 10 + 6, 20, 20] }];
  const recall = (p) => { const d = printDistance(p, ref); return d <= SAME_MAX ? { name: "撤销", d } : null; };
  const n = namedIcons(icons, { ...b.raw, left: 0, top: 0 }, 2, recall, printAt);
  assert.equal(n, 1);
  assert.equal(icons.filter((it) => it.name).length, 1, "the same name is not given twice");
  assert.equal(icons[0].name, "撤销");
  assert.match(iconLine(icons), /^无字图标：#i1–#i3（[^）]+）；#i1 像「撤销」$/);
  // 在 SAME_MAX 里、但不到 NAME_MAX 那么像：不起名
  const loose = [{ id: "i1", box: [46, 16, 20, 20] }];
  assert.equal(namedIcons(loose, { ...b.raw, left: 0, top: 0 }, 2, () => ({ name: "撤销", d: NAME_MAX + 0.05 }), printAt), 0);
  assert.doesNotMatch(iconLine([{ id: "i1", box: [0, 0, 1, 1] }]), /像/);
  assert.deepEqual(areaOf([[10, 10, 20, 20], [100, 5, 10, 10]], { width: 105, height: 500 }), { x: 2, y: 0, w: 103, h: 38 });
});

test("icon print: icons that differ by one small stroke (zoom in / out, lock / unlock) are far apart at 2x", () => {
  for (const [a, b] of [["zoomin", "zoomout"], ["lock", "unlock"]]) {
    for (const size of [20, 24]) {
      const d = printDistance(printOf(button(a, { scale: 2, size })), printOf(button(b, { scale: 2, size })));
      assert.ok(d > SAME_MAX, `${a}/${b} ${size}pt: ${d.toFixed(3)}`);
    }
  }
});
