// The pointer's page (internal/app/pointer_page.go), run with a small stand-in
// for the DOM and the clock: how long each step's words stay in the pill.
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/pointer-page.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const SOURCE = readFileSync(join(ROOT, "internal/app/pointer_page.go"), "utf8");
const SCRIPT = (() => {
  const at = SOURCE.lastIndexOf("<script>\n(function(){");
  const end = SOURCE.lastIndexOf("</script></body>");
  assert.ok(at > 0 && end > at, "the page's script");
  return SOURCE.slice(at + "<script>".length, end);
})();

function openPage() {
  let now = 1_000_000;
  let timers = [];
  let nextTimer = 1;
  const setTimer = (fn, ms) => {
    const id = nextTimer++;
    timers.push({ id, fn, at: now + Math.max(0, ms || 0) });
    return id;
  };
  const clearTimer = (id) => {
    timers = timers.filter((t) => t.id !== id);
  };
  class FakeDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  }
  class El {
    constructor(tag, id = "") {
      this.tagName = tag.toUpperCase();
      this.id = id;
      this.cls = [];
      this.children = [];
      this.parentNode = null;
      this.text = "";
      this.style = {};
      const el = this;
      this.classList = {
        add: (...c) => c.forEach((x) => el.cls.includes(x) || el.cls.push(x)),
        remove: (...c) => (el.cls = el.cls.filter((x) => !c.includes(x))),
        toggle: (c, force) => {
          const on = force === undefined ? !el.cls.includes(c) : !!force;
          el.classList.remove(c);
          if (on) el.cls.push(c);
          return on;
        },
        contains: (c) => el.cls.includes(c),
      };
    }
    set className(v) {
      this.cls = String(v).split(/\s+/).filter(Boolean);
    }
    get className() {
      return this.cls.join(" ");
    }
    get textContent() {
      return this.text + this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this.text = String(v ?? "");
      this.children = [];
    }
    set innerHTML(_) {}
    get offsetWidth() {
      return 100;
    }
    setAttribute() {}
    appendChild(c) {
      c.parentNode = this;
      this.children.push(c);
      return c;
    }
    remove() {
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    }
  }
  const ids = { p: new El("div", "p"), b: new El("div", "b") };
  const doc = {
    getElementById: (id) => ids[id] ?? null,
    createElement: (tag) => new El(tag),
    createElementNS: (_, tag) => new El(tag),
  };
  const ctx = {
    document: doc,
    Date: FakeDate,
    Math,
    JSON,
    Array,
    String,
    setTimeout: setTimer,
    clearTimeout: clearTimer,
    innerWidth: 1600,
    innerHeight: 900,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SCRIPT, ctx);

  const shown = []; // [ms since open, pill text] each time the pill's words change
  const start = now;
  let lastText = "";
  const look = () => {
    const t = ids.b.classList.contains("on") ? ids.b.textContent : "";
    if (t !== lastText) {
      lastText = t;
      shown.push([now - start, t]);
    }
  };
  const page = {
    shown,
    get transform() {
      return ids.p.style.transform;
    },
    get text() {
      return ids.b.classList.contains("on") ? ids.b.textContent : "";
    },
    get pill() {
      return ids.b;
    },
    qp(frame) {
      ctx.qp(frame);
      look();
    },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        now = due.at;
        clearTimer(due.id);
        due.fn();
        look();
      }
      now = until;
    },
  };
  return page;
}

const say = (text, x) => ({ kind: "say", text, icon: "click", ...(x !== undefined ? { x, y: 100, gesture: "move" } : {}) });

test("four step lines in one second: the first shows at once, the last after the first's hold, the two between never", () => {
  const page = openPage();
  page.qp(say("点「保存」", 100));
  page.advance(250);
  page.qp(say("输入「你好」"));
  page.advance(250);
  page.qp(say("按 回车"));
  page.advance(250);
  page.qp(say("点「关闭」"));
  page.advance(5000);
  const texts = page.shown.map(([, t]) => t);
  assert.deepEqual(texts, ["点「保存」", "点「关闭」"]);
  // 「点「保存」」 is 5 characters: 1.2 s + 5 × 60 ms.
  assert.equal(page.shown[1][0], 1500);
});

test("each line stays at least 1.2 s, longer for longer text, 3 s at most", () => {
  const page = openPage();
  page.qp(say("点", 100));
  page.qp(say("下一句"));
  page.advance(5000);
  assert.equal(page.shown[1][0], 1260, "one character: 1.2 s + 60 ms");

  const long = openPage();
  long.qp(say("字".repeat(60), 100));
  long.qp(say("下一句"));
  long.advance(5000);
  assert.equal(long.shown[1][0], 3000, "capped at 3 s");
});

test("a line after the hold has passed shows at once", () => {
  const page = openPage();
  page.qp(say("点「保存」", 100));
  page.advance(2000);
  page.qp(say("按 回车"));
  assert.equal(page.text, "按 回车");
});

test("the pointer moves at once; only its words wait", () => {
  const page = openPage();
  page.qp(say("点「保存」", 100));
  page.qp({ kind: "op", x: 400, y: 300, gesture: "click" });
  assert.equal(page.transform, "translate(400px,300px)");
  page.qp(say("点「发送」", 500));
  assert.equal(page.transform, "translate(500px,100px)");
  assert.equal(page.text, "点「保存」");
  page.advance(1500);
  assert.equal(page.text, "点「发送」");
});

test("thinking words wait for the step line's time, then start; each stays 1.2 s before a step line takes its place", () => {
  const page = openPage();
  page.qp(say("点「保存」", 100));
  page.advance(200);
  page.qp({ kind: "think" });
  assert.equal(page.text, "点「保存」");
  page.advance(1300);
  const word = page.text;
  assert.ok(word && word !== "点「保存」", "a thinking word");
  page.advance(300);
  page.qp(say("按 回车"));
  assert.equal(page.text, word, "the thinking word has been up 0.3 s only");
  page.advance(899);
  assert.equal(page.text, word);
  page.advance(1);
  assert.equal(page.text, "按 回车");
  page.qp({ kind: "think" });
  page.advance(1500);
  assert.notEqual(page.text, "按 回车");
  page.advance(2000);
  page.qp(say("点「关闭」"));
  assert.equal(page.text, "点「关闭」", "a thinking word up for long enough goes at once");
});

test("thinking words change every 3–4 s", () => {
  const page = openPage();
  page.qp({ kind: "op", x: 10, y: 10 });
  page.qp({ kind: "think" });
  page.advance(60_000);
  const at = page.shown.map(([ms]) => ms);
  assert.ok(at.length >= 15 && at.length <= 21, `${at.length} words in a minute`);
  for (let i = 1; i < at.length; i++) {
    const gap = at[i] - at[i - 1];
    assert.ok(gap >= 3000 && gap <= 4000, `gap ${gap}`);
  }
});

test("another session taking the pointer (reset) drops the last one's waiting words", () => {
  const page = openPage();
  page.qp(say("点「保存」", 100));
  page.qp(say("点「关闭」"));
  page.qp({ kind: "reset" });
  page.qp(say("输入「你好」", 300));
  assert.equal(page.text, "输入「你好」", "the new session's first line shows at once");
  page.advance(5000);
  assert.deepEqual(page.shown.map(([, t]) => t), ["点「保存」", "输入「你好」"]);
});

test("a step line pending when thinking starts still shows, then the thinking words", () => {
  const page = openPage();
  page.qp(say("点「保存」", 100));
  page.advance(200);
  page.qp(say("点「关闭」"));
  page.qp({ kind: "think" });
  page.advance(1300);
  assert.equal(page.text, "点「关闭」");
  page.advance(1500);
  assert.notEqual(page.text, "点「关闭」");
});

test("the end shows at once and drops what was waiting; the next turn starts fresh", () => {
  const page = openPage();
  page.qp(say("点「保存」", 100));
  page.qp(say("点「关闭」"));
  page.qp({ kind: "done" });
  assert.equal(page.text, "做完了");
  page.advance(1000);
  assert.equal(page.text, "做完了", "the pending line does not come back");
  page.qp({ kind: "hide" });
  page.qp(say("点「打开」", 100));
  assert.equal(page.text, "点「打开」");
});

test("while the quick box listens hands-free a turn done well reads 在听 (no check, user 12-21); stopped and failed stay; the next end without it is 做完了 again", () => {
  const page = openPage();
  page.qp(say("点「保存」", 100));
  page.qp({ kind: "done", text: "在听", icon: "listen" });
  assert.equal(page.text, "在听");
  assert.ok(!page.pill.children.some((c) => c.tagName === "SVG"), "no check icon");
  assert.ok(page.pill.classList.contains("listen"));
  page.qp({ kind: "hide" });
  page.qp(say("点「关闭」", 100));
  page.qp({ kind: "done", text: "停下了", icon: "stopped" });
  assert.equal(page.text, "停下了");
  assert.ok(!page.pill.classList.contains("listen"));
  page.qp({ kind: "hide" });
  page.qp(say("点「打开」", 100));
  page.qp({ kind: "done" });
  assert.equal(page.text, "做完了");
  assert.ok(page.pill.children.some((c) => c.tagName === "SVG"), "the check is back");
});
