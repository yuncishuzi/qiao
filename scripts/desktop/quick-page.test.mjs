// The quick box's page (internal/app/quick_page.go), run with a small stand-in
// for the DOM, the microphone and the clock.
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/quick-page.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const SOURCE = readFileSync(join(ROOT, "internal/app/quick_page.go"), "utf8");
const SCRIPT = (() => {
  const at = SOURCE.lastIndexOf("<script>\n(function(){");
  const end = SOURCE.lastIndexOf("</script></body>");
  assert.ok(at > 0 && end > at, "the page's script");
  return SOURCE.slice(at + "<script>".length, end);
})();

/** Samples in one buffer of the microphone, as the page asks for them. */
const BLOCK = Number(/MIC_BLOCK = (\d+)/.exec(SCRIPT)[1]);
/** Buffers in half a second. */
const HALF_S = Math.round(500 / (BLOCK / 48));

/** #wrap's padding, from the page's own style sheet. */
const WRAP_PADDING = (() => {
  const v = /#wrap\{[^}]*padding:([^;}]+)/.exec(SOURCE)[1].trim().split(/\s+/);
  const [t, r = t, b = t, l = r] = v;
  return { paddingTop: t, paddingRight: r, paddingBottom: b, paddingLeft: l };
})();

/** One page: its elements, what it posted, a clock moved by hand. speech: the system's voice (speechSynthesis), if any. */
function openPage({ speech, rt = false, refuse = {}, frames = false, ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15" } = {}) {
  let now = 1_000_000;
  let timers = [];
  let nextTimer = 1;
  const setTimer = (fn, ms, every) => {
    const id = nextTimer++;
    timers.push({ id, fn, at: now + Math.max(0, ms || 0), every: every ? Math.max(1, ms || 0) : 0 });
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

  const waiting = {};
  const sizeWatch = {};
  const posts = [];
  let doc;
  class El {
    constructor(tag, id = "") {
      this.tagName = tag.toUpperCase();
      this.id = id;
      this.cls = [];
      this.children = [];
      this.parentNode = null;
      this.listeners = {};
      this.attrs = {};
      this.text = "";
      this.value = "";
      this.placeholder = "";
      this.disabled = false;
      const props = {};
      this.style = new Proxy(props, {
        get: (o, k) => (k === "setProperty" ? (name, v) => (o[name] = v) : k === "getPropertyValue" ? (name) => o[name] ?? "" : o[k] ?? ""),
        set: (o, k, v) => ((o[k] = v), true),
      });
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
    get className() {
      return this.cls.join(" ");
    }
    set className(v) {
      this.cls = String(v).split(/\s+/).filter(Boolean);
    }
    get textContent() {
      return this.text + this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this.text = String(v ?? "");
      this.children = [];
    }
    set innerHTML(v) {
      this.text = "";
      this.children = [];
      if (v === "<i></i>") this.appendChild(new El("i"));
    }
    get firstChild() {
      return this.children[0] ?? null;
    }
    get offsetHeight() {
      return this.size?.[1] ?? 40;
    }
    get offsetWidth() {
      return this.size?.[0] ?? 260;
    }
    appendChild(c) {
      c.parentNode = this;
      this.children.push(c);
      return c;
    }
    remove() {
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    }
    cloneNode() {
      const c = new El(this.tagName);
      c.cls = [...this.cls];
      return c;
    }
    closest(sel) {
      const one = (el, part) => part === "#" + el.id || part === el.tagName.toLowerCase() || (part[0] === "." && el.cls.includes(part.slice(1)));
      for (let el = this; el; el = el.parentNode) if (sel.split(",").some((part) => one(el, part.trim()))) return el;
      return null;
    }
    matches() {
      return false;
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    }
    getAttribute(k) {
      return this.attrs[k] ?? null;
    }
    removeAttribute(k) {
      delete this.attrs[k];
    }
    getBoundingClientRect() {
      return { width: 120, height: 40 };
    }
    getAnimations() {
      return [];
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    fire(type, ev = {}) {
      const e = { type, target: this, key: "", preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of this.listeners[type] ?? []) fn(e);
      return e;
    }
    focus() {
      if (doc.activeElement === this) return;
      const was = doc.activeElement;
      doc.activeElement = this;
      was?.fire?.("blur");
      this.fire("focus");
    }
    blur() {
      if (doc.activeElement !== this) return;
      doc.activeElement = doc.body;
      this.fire("blur");
    }
  }
  const ids = {};
  const make = (tag, id, parent) => {
    const el = new El(tag, id);
    ids[id] = el;
    parent?.appendChild(el);
    return el;
  };
  const body = new El("body");
  const wrap = make("div", "wrap", body);
  const bubble = make("div", "bubble", wrap);
  const row = make("div", "row", bubble);
  make("div", "say", row);
  make("button", "fix", row);
  make("div", "ask", bubble);
  make("div", "desk", wrap);
  const guide = make("div", "guide", wrap);
  make("span", "guidekey", guide);
  make("button", "guideok", guide);
  const pill = make("div", "pill", wrap);
  make("button", "close", pill);
  const bars = make("span", "bars", pill);
  const strokes = make("g", "strokes", make("svg", "lead", bars));
  for (let i = 0; i < 5; i++) strokes.appendChild(new El("path"));
  make("span", "faces", pill);
  make("span", "jobtext", pill);
  make("input", "text", pill).placeholder = "要我做什么";
  make("span", "note", pill);
  const res = make("div", "res", pill);
  res.className = "res";
  make("div", "rhead", res);
  make("div", "rsay", res);
  make("button", "rmore", res);
  make("span", "rmoret", ids.rmore);
  make("span", "behindn", make("button", "behind", pill));
  make("button", "stop", pill);
  make("button", "mic", pill);
  ids.bubble.className = "glass";
  ids.pill.className = "glass";

  const docListeners = {};
  const winListeners = {};
  let windowFocused = true;
  /** What the shell answers (JSON) to a path; not set: 204, no body. */
  const replies = {};
  doc = {
    body,
    activeElement: body,
    visibilityState: "visible",
    documentElement: new El("html"),
    getElementById: (id) => ids[id] ?? null,
    createElement: (tag) => new El(tag),
    createTextNode: (text) => Object.assign(new El("#text"), { text: String(text) }),
    addEventListener: (type, fn) => (docListeners[type] ||= []).push(fn),
    hasFocus: () => windowFocused,
  };

  // The microphone: processors the test feeds by hand (page.sound), each from its stream.
  // opened: openings as it is (no echo cancellation); asked: what each opening asked for (getUserMedia's audio);
  // stopped: the microphone closed (a stop leaving no stream open); streams: all of them.
  // warmup: buffers of nothing a stream with echo cancellation gives first (the call processing starting);
  // refuseFree: an opening with echo cancellation fails; held: openings that wait until let go (release()).
  const audio = { processor: null, opened: 0, stopped: 0, asked: [], streams: [], nodes: [], warmup: 0, refuseFree: false, held: [] };
  audio.live = () => audio.streams.filter((s) => s.live).length;
  class FakeAudioContext {
    constructor() {
      this.sampleRate = 48000;
      this.state = "running";
      this.destination = {};
    }
    resume() {
      return Promise.resolve();
    }
    suspend() {
      return Promise.resolve();
    }
    createMediaStreamSource(stream) {
      return {
        connect(node) {
          node.stream = stream;
        },
        disconnect() {},
      };
    }
    createScriptProcessor() {
      const node = {
        stream: null,
        dead: false,
        connect() {},
        disconnect() {
          node.dead = true;
        },
        onaudioprocess: null,
      };
      audio.processor = node;
      audio.nodes.push(node);
      return node;
    }
  }
  let source = null;
  class FakeEventSource {
    constructor() {
      source = this;
    }
  }
  const ctx = {
    document: doc,
    getComputedStyle: (el) => (el.id === "wrap" ? WRAP_PADDING : {}),
    location: { search: "?t=tok" },
    URLSearchParams,
    Date: FakeDate,
    Math,
    JSON,
    String,
    Promise,
    Float32Array,
    Uint8Array,
    ArrayBuffer,
    DataView,
    btoa,
    setTimeout: (fn, ms) => setTimer(fn, ms, false),
    clearTimeout: clearTimer,
    setInterval: (fn, ms) => setTimer(fn, ms, true),
    clearInterval: clearTimer,
    fetch: (url, init = {}) => {
      const path = url.split("?")[0];
      posts.push({ path, query: url.split("?")[1] ?? "", body: typeof init.body === "string" ? JSON.parse(init.body) : null, raw: init.body && typeof init.body !== "string" ? init.body : null });
      if (path in waiting) return new Promise((resolve, reject) => waiting[path].push({ resolve, reject }));
      if (path in refuse) return Promise.resolve({ ok: false, status: refuse[path], json: () => Promise.resolve({}), text: () => Promise.resolve("") });
      if (path in replies) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(replies[path]), text: () => Promise.resolve(JSON.stringify(replies[path])) });
      return Promise.resolve({ ok: true, status: 204, json: () => Promise.reject(new SyntaxError("no body")), text: () => Promise.resolve("") });
    },
    EventSource: FakeEventSource,
    ResizeObserver: class {
      constructor(fn) {
        sizeWatch.fn = fn;
      }
      observe(el) {
        sizeWatch.el = el;
      }
    },
    AudioContext: FakeAudioContext,
    navigator: {
      userAgent: ua,
      mediaDevices: {
        getUserMedia: (c) => {
          const free = Boolean(c?.audio?.echoCancellation);
          if (!free) audio.opened++;
          audio.asked.push(c?.audio);
          if (free && audio.refuseFree) return Promise.reject(Object.assign(new Error("could not start audio source"), { name: "NotReadableError" }));
          const stream = { free, live: true, zeros: free ? audio.warmup : 0, offset: free ? audio.offset ?? 0 : 0 };
          const track = {
            onended: null,
            stop() {
              if (!stream.live) return;
              stream.live = false;
              if (!audio.live()) audio.stopped++;
            },
            // The system took it away (unplugged): ended fires, as a stop() of the page's own does not.
            end() {
              stream.live = false;
              track.onended?.({ type: "ended" });
            },
          };
          stream.track = track;
          stream.getTracks = () => [track];
          stream.getAudioTracks = () => [track];
          audio.streams.push(stream);
          if (audio.holdNext) {
            audio.holdNext = false;
            return new Promise((resolve) => audio.held.push(() => resolve(stream)));
          }
          return Promise.resolve(stream);
        },
      },
    },
    addEventListener: (type, fn) => (winListeners[type] ||= []).push(fn),
    getSelection: () => "",
  };
  if (speech) ctx.speechSynthesis = speech;
  if (frames) ctx.requestAnimationFrame = (fn) => ctx.setTimeout(fn, 16);
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(rt ? SCRIPT.replace("/*quick-rt*/false", "/*quick-rt*/true") : SCRIPT, ctx);

  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };
  const page = {
    $: (id) => ids[id],
    doc,
    fireDoc: (type, ev = {}) => (docListeners[type] ?? []).forEach((fn) => fn({ type, preventDefault() {}, stopPropagation() {}, ...ev })),
    posts,
    audio,
    replies,
    /** path → the posts to it not answered yet, once the test puts a list there. */
    waiting,
    /** The box is this size now. */
    async size(w, h) {
      sizeWatch.el.size = [w, h];
      sizeWatch.fn();
      await page.advance(0);
    },
    /** The box's window loses the keyboard (a click elsewhere, an app coming to the front). */
    async away() {
      windowFocused = false;
      for (const fn of winListeners.blur ?? []) fn({ type: "blur" });
      await page.advance(0);
    },
    /** The line to the shell breaks (EventSource error). */
    async lineBroken() {
      source.onerror?.({ type: "error" });
      await page.advance(0);
    },
    /** The line to the shell opens (again, after a break). */
    async lineOpen() {
      source.onopen?.({ type: "open" });
      await page.advance(0);
    },
    /** The page is hidden (visibilitychange). */
    async hidden() {
      doc.visibilityState = "hidden";
      for (const fn of docListeners.visibilitychange ?? []) fn({ type: "visibilitychange" });
      await page.advance(0);
    },
    /** The keyboard comes back to the box (the shell took it back). */
    async back() {
      windowFocused = true;
      for (const fn of winListeners.focus ?? []) fn({ type: "focus" });
      await page.advance(0);
    },
    get now() {
      return now;
    },
    /** posted to path (without the query) */
    sent: (path) => posts.filter((p) => p.path === path),
    async event(e) {
      source.onmessage({ data: JSON.stringify(e) });
      await page.advance(0); // what the page put off to "at once" (setTimeout 0)
    },
    async key(key, extra = {}) {
      const e = { type: "keydown", key, keyCode: 0, isComposing: false, target: doc.activeElement, preventDefault() {}, stopPropagation() {}, ...extra };
      for (const fn of docListeners.keydown ?? []) fn(e);
      await page.advance(0);
    },
    /** Moves the clock, running what falls due on the way. */
    async advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        now = due.at;
        if (due.every) due.at += due.every;
        else clearTimer(due.id);
        due.fn();
        await flush();
      }
      now = until;
      await flush();
    },
    /** Sound into the microphone: ms of a level (0..1). */
    async sound(level, ms) {
      const step = BLOCK / 48; /* ms of one buffer at 48 kHz */
      for (let t = 0; t + step / 2 < ms; t += step) {
        // Each open microphone gives a buffer (playbackTime: the audio graph's clock); newFirst: the newest one's
        // buffer comes first. A stream's first sound after its nothing starts offset samples into the buffer.
        const at = (audio.tick = (audio.tick ?? 0) + 1) * (BLOCK / 48000);
        const nodes = audio.nodes.slice();
        if (audio.newFirst) nodes.reverse();
        for (const node of nodes) {
          if (node.dead || !node.stream?.live) continue;
          const s = node.stream;
          const zero = s.zeros > 0;
          if (zero) s.zeros -= 1;
          const d = new Float32Array(BLOCK).fill(zero ? 0 : level);
          if (!zero && s.offset) {
            d.fill(0, 0, s.offset);
            s.offset = 0;
          }
          node.onaudioprocess?.({ playbackTime: at, inputBuffer: { getChannelData: () => d } });
        }
        await page.advance(step);
      }
    },
    /** Types and sends words, as the user would: returns the request's id. */
    async send(words) {
      ids.text.focus();
      ids.text.value = words;
      ids.text.fire("input");
      ids.text.fire("keydown", { key: "Enter", keyCode: 13 });
      await flush();
      return page.sent("/quick/submit").at(-1).body.id;
    },
  };
  return page;
}

/** A request typed into the box and being worked on. */
async function working() {
  const page = openPage();
  await page.event({ kind: "open" });
  const id = await page.send("打开备忘录");
  await page.event({ kind: "status", phase: "started", id, text: "打开备忘录" });
  return { page, id };
}

test("while worked on the pill shows just the user's own words, no 在做了 / 补充了 / 接着刚才的 before them", async () => {
  const { page } = await working();
  assert.equal(page.$("note").textContent, "打开备忘录");
  assert.ok(page.$("pill").classList.contains("noting"));
  const s2 = await page.send("再新建一条");
  await page.event({ kind: "status", phase: "steered", id: s2, text: "再新建一条" });
  assert.equal(page.$("note").textContent, "再新建一条");
  const s3 = await page.send("嗯");
  await page.event({ kind: "status", phase: "steered", id: s3 });
  assert.equal(page.$("note").textContent, "再新建一条", "a steer without words keeps what was shown");
  const a1 = await page.send("选第二个");
  await page.event({ kind: "status", phase: "answered", id: a1, text: "选第二个" });
  assert.equal(page.$("note").textContent, "选第二个", "an answer shows without 回答了");

  const next = openPage();
  await next.event({ kind: "open" });
  const id2 = await next.send("接着做");
  await next.event({ kind: "status", phase: "started", id: id2, text: "接着做", follow: true });
  assert.equal(next.$("note").textContent, "接着做");

  const bare = openPage();
  await bare.event({ kind: "open" });
  const id3 = await bare.send("x");
  await bare.event({ kind: "status", phase: "started", id: id3 });
  assert.equal(bare.$("note").textContent, "");
  assert.ok(!bare.$("pill").classList.contains("noting"), "no empty bar: the input shows with its placeholder");
  assert.equal(bare.$("text").placeholder, "补充或改口");
});

test("closed and opened again while worked on: what is worked on is in sight again, as it is now, and typing takes its place (用户 12-23)", async () => {
  const { page, id } = await working();
  await page.event({ kind: "hide" });
  await page.advance(600_000);
  await page.event({ kind: "open", running: true });
  assert.ok(!page.$("pill").classList.contains("noting"), "the input, to add to it");
  assert.equal(page.$("text").placeholder, "打开备忘录");
  assert.equal(page.$("pill").getAttribute("data-lead"), "ring");
  // More said to it, taken up while the box is closed: opened, it is what it is now.
  const more = await page.send("标题写会议纪要");
  await page.event({ kind: "hide" });
  await page.event({ kind: "status", phase: "steered", id: more, text: "标题写会议纪要" });
  await page.event({ kind: "open", running: true });
  assert.equal(page.$("text").placeholder, "标题写会议纪要");
  // Words typed and not sent stay.
  page.$("text").value = "再加一";
  page.$("text").fire("input");
  await page.event({ kind: "hide" });
  await page.event({ kind: "open", running: true });
  assert.equal(page.$("text").value, "再加一");
  // A question not answered yet comes back, its own hint in the input.
  await page.event({ kind: "status", phase: "ask", id, ask: { id: "a1", questions: [{ question: "用哪个？", options: [{ label: "A" }, { label: "B" }] }] } });
  await page.event({ kind: "hide" });
  await page.event({ kind: "open", running: true });
  assert.equal(page.$("say").textContent, "用哪个？");
  assert.equal(page.$("text").placeholder, "回答，或补充");
});

test("opened again after the work ended: nothing of it is left in the input", async () => {
  const { page, id } = await working();
  await page.event({ kind: "hide" });
  await page.event({ kind: "status", phase: "done", id, reply: "好了" });
  await page.event({ kind: "open", running: false });
  assert.equal(page.$("text").placeholder, "要我做什么");
});

test("Esc while a request is worked on stops it, like the stop button; the box stays", async () => {
  const { page, id } = await working();
  await page.key("Escape");
  assert.deepEqual(page.sent("/quick/stop").map((p) => p.body), [{ id }]);
  assert.equal(page.$("note").textContent, "在停下…");
  await page.advance(1000);
  assert.equal(page.sent("/quick/hide").length, 0, "the box stays to show how it ends");
  // Already stopping: the next Esc closes the box.
  await page.key("Escape");
  await page.advance(200);
  assert.equal(page.sent("/quick/hide").length, 1);
  assert.equal(page.sent("/quick/stop").length, 1);
});

test("Esc pressed in another app (the shell's stop) stops it the stop button's way, once", async () => {
  const { page, id } = await working();
  await page.event({ kind: "stop" });
  assert.deepEqual(page.sent("/quick/stop").map((p) => p.body), [{ id }]);
  assert.equal(page.$("note").textContent, "在停下…");
  await page.event({ kind: "stop" });
  assert.equal(page.sent("/quick/stop").length, 1, "already stopping");
  assert.equal(page.sent("/quick/hide").length, 0);
});

test("Esc after the end closes the box", async () => {
  const { page, id } = await working();
  await page.event({ kind: "status", phase: "done", id, reply: "好了" });
  await page.key("Escape");
  await page.advance(200);
  assert.equal(page.sent("/quick/stop").length, 0);
  assert.equal(page.sent("/quick/hide").length, 1);
});

test("Esc while worked on keeps words typed and not sent, in sight", async () => {
  const { page, id } = await working();
  await page.event({ kind: "open", running: true }); // the shortcut again, to add to it
  page.$("text").value = "改成";
  page.$("text").fire("input");
  await page.key("Escape");
  assert.deepEqual(page.sent("/quick/stop").map((p) => p.body), [{ id }]);
  assert.equal(page.$("text").value, "改成");
  assert.ok(!page.$("pill").classList.contains("noting"), "the input stays in sight");
});

test("Esc while nothing runs closes the box", async () => {
  const page = openPage();
  await page.event({ kind: "open" });
  await page.key("Escape");
  await page.advance(200);
  assert.equal(page.sent("/quick/hide").length, 1);
});

test("the card stays by the words in sight (2.5 s + 120 ms a character, 3–12 s; failed 2 s more, 5 s at least)", async () => {
  const fiveLines = Array.from({ length: 5 }, () => "字".repeat(10)).join("\n"); // folded: three lines in sight
  for (const [phase, extra, ms] of [
    ["done", { reply: "好了" }, 3000], // 2 characters: the least
    ["failed", { error: "打不开" }, 5000], // the least, +2 s
    ["done", { reply: "字".repeat(20) }, 4900], // one line
    ["failed", { error: "字".repeat(20) }, 6900],
    ["done", { reply: fiveLines }, 6100], // three lines of 10 in sight
    ["failed", { error: fiveLines }, 8100],
    ["done", { reply: "字".repeat(300) }, 10780], // three full lines (23 each)
    ["failed", { error: "字".repeat(300) }, 12780],
    ["failed", { error: "停下了" }, 3000], // stopped by the user: not a failure; 3 characters, the least
  ]) {
    const { page, id } = await working();
    await page.event({ kind: "status", phase, id, ...extra });
    assert.ok(page.$("pill").classList.contains("result"), `${phase}: the card`);
    await page.advance(ms - 1);
    assert.ok(!page.$("wrap").classList.contains("leaving"), `${phase} ${extra.error ?? ""}: not before ${ms} ms`);
    await page.advance(1);
    assert.ok(page.$("wrap").classList.contains("leaving"), `${phase} ${extra.error ?? ""}: leaving at ${ms} ms`);
    await page.advance(200); // the hide waits for the fade (170 ms)
    assert.deepEqual(page.sent("/quick/hide").map((p) => p.query), ["auto=1&t=tok"], `${phase}: closed after ${ms} ms`);
  }
});

test("the mouse on the card holds it; off it, 1.5 s at least are left", async () => {
  const { page, id } = await working();
  await page.event({ kind: "status", phase: "done", id, reply: "好了" });
  page.$("wrap").fire("mouseenter");
  await page.advance(20000);
  assert.equal(page.sent("/quick/hide").length, 0);
  page.$("wrap").fire("mouseleave");
  await page.advance(1400);
  assert.equal(page.sent("/quick/hide").length, 0);
});

test("opened to read (展开), the card waits for the user; 收起: three lines again, and it goes by itself (用户 12-22)", async () => {
  const { page, id } = await working();
  await page.event({ kind: "status", phase: "done", id, reply: "第一段很长".repeat(20) + "\n第二段" });
  const pill = page.$("pill");
  assert.equal(pill.style.width, "360px");
  page.$("rmore").fire("click");
  assert.ok(page.$("res").classList.contains("open") && pill.classList.contains("opened"));
  assert.equal(page.$("rmoret").textContent, "收起");
  assert.equal(pill.style.width, "360px", "only higher");
  await page.advance(30000);
  assert.equal(page.sent("/quick/hide").length, 0);
  page.$("rmore").fire("click");
  assert.ok(!page.$("res").classList.contains("open") && !pill.classList.contains("opened"));
  assert.equal(page.$("rmoret").textContent, "展开");
  await page.advance(15000);
  assert.equal(page.sent("/quick/hide").length, 1);
});

test("a short end stays one line in the box (240), a longer one is the 360 card; the Agent's own words after an early one: wider once, never back (用户 12-22)", async () => {
  const { page, id } = await working();
  const pill = page.$("pill"), say = () => page.$("rsay").textContent;
  await page.event({ kind: "status", phase: "done", id, reply: "微信已经打开了", early: true, session: "s1" });
  assert.equal(pill.style.width, "240px");
  assert.equal(pill.style.height, "38px");
  assert.ok(pill.classList.contains("one"));
  assert.equal(say(), "微信已经打开了");
  await page.event({ kind: "status", phase: "done", id, again: true, reply: "微信已经打开了，另外群里有两条没回的消息，我没有动", session: "s1" });
  assert.equal(pill.style.width, "360px");
  assert.ok(!pill.classList.contains("one"));
  const bad = await working();
  await bad.page.event({ kind: "status", phase: "failed", id: bad.id, error: "打不开" });
  assert.ok(bad.page.$("rhead").classList.contains("bad"));
  assert.equal(bad.page.$("rsay").textContent, "打不开");
});

test("other words in the card just before it goes: they get their own time; the same words do not; under the mouse, once it is off (复查 3d2b2ddd9)", async () => {
  const early = async () => {
    const { page, id } = await working();
    await page.event({ kind: "status", phase: "done", id, reply: "已发出", early: true, session: "s1" }); // 3 s
    return { page, id, end: (o) => page.event({ kind: "status", phase: "done", id, again: true, session: "s1", ...o }) };
  };
  const left = (page) => page.sent("/quick/hide").length;
  const a = await early();
  await a.page.advance(2800);
  await a.end({ reply: "字".repeat(60) }); // 9.7 s
  await a.page.advance(9600);
  assert.equal(left(a.page), 0);
  await a.page.advance(400);
  assert.equal(left(a.page), 1);
  const bad = await early();
  await bad.page.advance(2800);
  await bad.end({ phase: "failed", error: "没发出去" });
  await bad.page.advance(4900);
  assert.equal(left(bad.page), 0);
  const same = await early();
  await same.page.advance(2800);
  await same.end({ reply: "已发出" });
  await same.page.advance(500);
  assert.equal(left(same.page), 1);
  const mouse = await early();
  await mouse.page.advance(2800);
  mouse.page.$("wrap").fire("mouseenter");
  await mouse.end({ reply: "字".repeat(60) });
  await mouse.page.advance(20000);
  assert.equal(left(mouse.page), 0);
  mouse.page.$("wrap").fire("mouseleave");
  await mouse.page.advance(9600);
  assert.equal(left(mouse.page), 0);
  await mouse.page.advance(400);
  assert.equal(left(mouse.page), 1);
});

test("the box as work starts: 360 at once if the words fit only without the spinner and the stop button (复查 3d2b2ddd9)", async () => {
  const page = openPage();
  await page.event({ kind: "open" });
  const words = "打开微信给陆小满发"; // 126 px: 214 with the spinner, 248 with the stop button too
  page.$("text").value = words;
  page.$("text").fire("input");
  assert.equal(page.$("pill").style.width, "240px");
  const id = await page.send(words);
  await page.event({ kind: "status", phase: "started", id, text: words });
  assert.ok(page.$("stop").classList.contains("show"));
  assert.equal(page.$("pill").style.width, "360px");
  assert.equal(page.$("pill").classList.contains("job"), true);
});

test("the words stay where they are from the bars to the ring to the tick: 35 px in, one line or a card, nothing eased (用户 12-22)", () => {
  const num = (re) => { const m = re.exec(SOURCE); assert.ok(m, String(re)); return m.slice(1).map(Number); };
  const [gap, left] = num(/#pill\{position:relative;display:flex;align-items:center;gap:(\d+)px;[^}]*padding:0 5px 0 (\d+)px/);
  const [wide, back] = num(/#pill\[data-lead=listen\] #bars,#pill\[data-lead=ring\] #bars,#pill\[data-lead=done\] #bars\{width:(\d+)px;margin:0 0 0 -(\d+)px/);
  const [mark] = num(/\.rhead svg\{width:(\d+)px/);
  const [one] = num(/#pill\.result\.one\{[^}]*padding:0 16px 0 (\d+)px/), [oneGap] = num(/\.res\.one\{gap:(\d+)px/);
  const [card] = num(/#pill\.result\{[^}]*padding:10px 18px 10px (\d+)px/), [cardGap] = num(/\.res\{gap:(\d+)px/);
  assert.deepEqual([left - back + wide + gap, one + mark + oneGap, card + mark + cardGap], [34, 34, 34]); // and the 1 px edge
  assert.doesNotMatch(/#pill\.result\{[^}]*\}/.exec(SOURCE)[0], /padding \.\d/);
});

test("no countdown line; the page has no second number for the card's time", () => {
  assert.doesNotMatch(SOURCE, /rtimer|--rtime|hideSoon\(\d{4,}/);
});

// ── hands-free (a double tap of the key) ──

/** The box opened by the first tap, then talk: listening, the room measured. */
async function talking(room = 0.005) {
  const page = openPage();
  await page.event({ kind: "open" });
  await page.event({ kind: "tap" });
  await page.event({ kind: "talk", id: "1" }); // the shell's number, as it always sends one
  assert.equal(page.audio.opened, 1, "the microphone opens");
  assert.equal(page.$("note").textContent, "一直在听…");
  await page.sound(room, 340); // the first 300 ms: the room
  return page;
}

test("hands-free: a pause after speech sends what was said, and listening goes on", async () => {
  const page = await talking();
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1000);
  assert.equal(page.sent("/quick/submit").length, 0, "not before 1.2 s of quiet");
  await page.sound(0.005, 300);
  const sent = page.sent("/quick/submit");
  assert.equal(sent.length, 1);
  assert.ok(sent[0].body.audio.length > 1000);
  assert.equal(page.sent("/quick/talked").length, 0, "still listening");
  assert.equal(page.audio.stopped, 0, "the microphone stays open");
  assert.ok(page.$("mic").classList.contains("on"));
  assert.equal(page.$("note").textContent, "一直在听…");
  assert.equal(page.$("bars").className, "on");
});

test("hands-free: the key again ends it at once and sends", async () => {
  const page = await talking();
  await page.sound(0.3, 800);
  await page.event({ kind: "talk-end" });
  assert.equal(page.sent("/quick/submit").length, 1);
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.ok(page.audio.stopped >= 1, "the microphone closes");
  await page.sound(0.005, 2000);
  assert.equal(page.sent("/quick/submit").length, 1, "sent once");
});

test("hands-free: Esc throws it away, nothing is sent, the box stays", async () => {
  const page = await talking();
  await page.sound(0.3, 800);
  await page.key("Escape");
  await page.sound(0.005, 2000);
  await page.advance(500);
  assert.equal(page.sent("/quick/submit").length, 0);
  assert.equal(page.sent("/quick/hide").length, 0);
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.equal(page.$("note").textContent, "");
});

test("hands-free: nothing said for 30 s ends it, nothing sent", async () => {
  const page = await talking();
  await page.sound(0.005, 29500);
  assert.equal(page.sent("/quick/talked").length, 0, "still listening at 29.8 s");
  await page.sound(0.005, 500);
  assert.equal(page.sent("/quick/submit").length, 0);
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.ok(page.audio.stopped >= 1);
});

test("hands-free: speech is judged against the room — a noisy room's level is not speech", async () => {
  const page = await talking(0.05); // a loud room: speech above 0.15
  await page.sound(0.1, 3000);
  await page.sound(0.05, 27000);
  assert.equal(page.sent("/quick/submit").length, 0, "the room's own noise is not speech");
  assert.equal(page.sent("/quick/talked").length, 1, "nothing said for 30 s");
  const quiet = await talking(0.005); // a quiet room: the same level is speech
  await quiet.sound(0.1, 1000);
  await quiet.sound(0.005, 1300);
  assert.equal(quiet.sent("/quick/submit").length, 1);
});

test("hands-free: talking on without a pause is cut at 60 s and sent; listening goes on", async () => {
  const page = await talking();
  await page.sound(0.3, 59000);
  assert.equal(page.sent("/quick/submit").length, 0);
  await page.sound(0.3, 1000);
  assert.equal(page.sent("/quick/submit").length, 1);
  assert.equal(page.sent("/quick/talked").length, 0);
});

/** Sound that changes every buffer: the levels in turn, for ms. */
async function sounds(page, levels, ms) {
  const step = BLOCK / 48;
  let i = 0;
  for (let t = 0; t + step / 2 < ms; t += step) await page.sound(levels[i++ % levels.length], step);
}
/** A double tap's listening, no room measured yet. */
async function talkOpen(opts) {
  const page = openPage(opts);
  await page.event({ kind: "open" });
  await page.event({ kind: "tap" });
  await page.event({ kind: "talk", id: "1" });
  return page;
}
const MUSIC = [0.03, 0.25, 0.12, 0.3];

test("hands-free: music on all along — the words stopping end it (the plugin's over), the level never would", async () => {
  for (const told of [true, false]) {
    const page = await talkOpen();
    await sounds(page, MUSIC, 340);
    await sounds(page, [0.5, 0.4], 1500); // the user, over the music
    const id = page.sent("/quick/partial")[0].body.id;
    await page.event({ kind: "status", phase: "partial", id, text: "打开微信" });
    const said = page.now;
    await sounds(page, MUSIC, 1800); // what the plugin waits: 1.6 s of the same words, and hearing them
    if (told) {
      assert.equal(page.sent("/quick/submit").length, 0);
      await page.event({ kind: "status", phase: "over", id });
      assert.equal(page.sent("/quick/submit").length, 1, "sent");
      assert.equal(page.sent("/quick/submit")[0].body.id, id, "under the recording's own id");
      assert.ok(page.now - said <= 2000, "about 2 s after the last word");
      assert.equal(page.sent("/quick/talked").length, 0, "listening goes on");
      assert.ok(page.$("note").textContent.includes("打开微信"), "the user's own words stay in sight, nothing else");
      assert.equal(page.$("bars").className, "on");
      await page.event({ kind: "status", phase: "over", id });
      assert.equal(page.sent("/quick/submit").length, 1, "sent once");
    } else {
      await sounds(page, MUSIC, 8000);
      assert.equal(page.sent("/quick/submit").length, 0, "the music's loud beats look like speech");
      assert.equal(page.sent("/quick/talked").length, 0);
    }
  }
});

test("hands-free: over is only for the hands-free recording going on — a hold waits for the key, another id is not this one", async () => {
  const held = openPage();
  await held.event({ kind: "open" });
  await held.event({ kind: "press", at: held.now });
  await held.event({ kind: "hold" });
  await held.sound(0.3, 1500);
  const id = held.sent("/quick/partial")[0].body.id;
  await held.event({ kind: "status", phase: "over", id });
  assert.equal(held.sent("/quick/submit").length, 0);
  const page = await talking();
  await page.sound(0.3, 1500);
  await page.event({ kind: "status", phase: "over", id: "someone-else" });
  assert.equal(page.sent("/quick/submit").length, 0);
});

test("hands-free: a sound that goes on becomes the room — a fan, or a microphone giving nothing at first", async () => {
  // The room measured quiet, then a fan comes on: before, the fan was speech till 60 s.
  const fan = await talking(0.005);
  await fan.sound(0.04, 500);
  await fan.sound(0.3, 1500);
  await fan.sound(0.04, 1000);
  assert.equal(fan.sent("/quick/submit").length, 0, "not before a pause's 1.2 s");
  await fan.sound(0.04, 1000);
  assert.equal(fan.sent("/quick/submit").length, 1, "ended by the pause over the fan, within 2 s");
  // The first buffers of nothing (the microphone opening) are not the room: 0.03 of it is not speech.
  const zero = await talkOpen();
  await zero.sound(0, 200);
  await zero.sound(0.03, 340);
  await zero.sound(0.3, 1000);
  await zero.sound(0.03, 1300);
  assert.equal(zero.sent("/quick/submit").length, 1, "ended 1.2 s after the words");
});

test("hands-free: talking from the very start — the room is found once it shows; soft words still count", async () => {
  // Loud words in the first 300 ms: ends 1.2 s after them, as in a quiet room.
  const early = await talkOpen();
  await early.sound(0.3, 1500);
  await early.sound(0.005, 1000);
  assert.equal(early.sent("/quick/submit").length, 0);
  await early.sound(0.005, 300);
  assert.equal(early.sent("/quick/submit").length, 1);
  // Soft words from the start (their level taken as the room): before, never heard and thrown away at 8 s.
  const soft = await talkOpen();
  await soft.sound(0.1, 340);
  await sounds(soft, [0.1, 0.03], 1500);
  await soft.sound(0.005, 1300);
  assert.equal(soft.sent("/quick/submit").length, 1, "heard and sent");
});

test("hands-free: the box's own voice is not the user — not speech before they speak, a pause under it", async () => {
  const speech = { speaking: false, cancel() {}, getVoices: () => [] };
  // Only the box talking: nothing heard, over at 30 s with nothing sent.
  const alone = await talkOpen({ speech });
  await alone.sound(0.005, 340);
  speech.speaking = true;
  await alone.sound(0.3, 29800);
  assert.equal(alone.sent("/quick/submit").length, 0);
  assert.equal(alone.sent("/quick/talked").length, 1);
  // The user, then the box talking: the pause is counted under its voice.
  speech.speaking = false;
  const page = await talkOpen({ speech });
  await page.sound(0.005, 340);
  await page.sound(0.3, 1000);
  speech.speaking = true;
  await page.sound(0.3, 1300);
  assert.equal(page.sent("/quick/submit").length, 1);
});

test("hands-free in a quiet room: as before — words still coming hold the pause off a little, late ones do not", async () => {
  // The last words shown 0.4 s into the pause (heard a little late): it ends 1 s after them, 1.4 s in.
  const page = await talking();
  await page.sound(0.3, 1000);
  const id = page.sent("/quick/partial")[0].body.id;
  await page.sound(0.005, 400);
  await page.event({ kind: "status", phase: "partial", id, text: "打开微信" });
  await page.sound(0.005, 1100);
  assert.equal(page.sent("/quick/submit").length, 1);
  // Words still changing 1 s into a quiet stretch (said softly): not a pause yet.
  const soft = await talking();
  await soft.sound(0.3, 1000);
  const sid = soft.sent("/quick/partial")[0].body.id;
  await soft.sound(0.005, 1000);
  await soft.event({ kind: "status", phase: "partial", id: sid, text: "打开微信给张三" });
  await soft.sound(0.005, 300);
  assert.equal(soft.sent("/quick/submit").length, 0, "words came 0.3 s ago");
  await soft.sound(0.005, 800);
  assert.equal(soft.sent("/quick/submit").length, 1);
});

test("hands-free: a long sentence said on at a middling level is not cut — the room does not rise while words still come", async () => {
  const page = await talking();
  const SPEECH = [0.18, 0.09, 0.12, 0.07];
  const words = "打开微信给张三发一条消息说明天上午十点开会";
  let id = "";
  for (let i = 1; i <= 9; i++) {
    await sounds(page, SPEECH, 900);
    id ||= page.sent("/quick/partial")[0]?.body.id;
    await page.event({ kind: "status", phase: "partial", id, text: words.slice(0, 2 * i) });
  }
  assert.equal(page.sent("/quick/submit").length, 0, "8 s on: not handed over in the middle");
  await page.sound(0.005, 1300);
  assert.equal(page.sent("/quick/submit").length, 1, "the pause after it ends it");
});

test("hands-free: steady music under the words — once the words stop, the music becomes the room and the pause ends it", async () => {
  const page = await talking();
  await page.sound(0.05, 500); // the music comes on
  let id = "";
  for (const text of ["打开", "打开微信", "打开微信看看"]) {
    await page.sound(0.3, 900);
    id ||= page.sent("/quick/partial")[0]?.body.id;
    await page.event({ kind: "status", phase: "partial", id, text });
  }
  await page.sound(0.05, 1000);
  assert.equal(page.sent("/quick/submit").length, 0);
  await page.sound(0.05, 5000);
  assert.equal(page.sent("/quick/submit").length, 1, "ended without the plugin's over");
});

test("hands-free: words heard but never loud enough — at 8 s they are sent, not thrown away", async () => {
  const page = await talking(0.05); // a loud room: 0.1 is under the line
  await page.sound(0.1, 1500);
  const id = page.sent("/quick/partial")[0].body.id;
  await page.event({ kind: "status", phase: "partial", id, text: "打开微信" });
  await page.sound(0.05, 6500);
  assert.equal(page.sent("/quick/submit").length, 1);
  assert.equal(page.sent("/quick/talked").length, 0, "listening goes on");
});

test("hands-free: a soft voice in a loud room, words still coming at 8 s — it listens on, and sends once they stop", async () => {
  const page = await talking(0.04);
  const words = "帮我打开微信找到张三然后给他发一条消息说明天上午十点在三楼会议室开会别迟到";
  let id = "";
  for (let i = 1; i <= 13; i++) {
    await page.sound(0.08, 900);
    id ||= page.sent("/quick/partial")[0]?.body.id;
    await page.event({ kind: "status", phase: "partial", id, text: words.slice(0, 2 * i) });
  }
  assert.equal(page.sent("/quick/submit").length, 0, "12 s on, words still coming: not cut");
  await page.sound(0.04, 1000);
  assert.equal(page.sent("/quick/submit").length, 0);
  await page.sound(0.04, 800);
  assert.equal(page.sent("/quick/submit").length, 1, "sent once the words stopped");
});

test("hands-free: marks alone are no words — nothing loud, only 「。」 heard: not sent at 8 s, over at 30 s", async () => {
  const page = await talking(0.05);
  await page.sound(0.1, 1500);
  const id = page.sent("/quick/partial")[0].body.id;
  await page.event({ kind: "status", phase: "partial", id, text: "。" });
  await page.sound(0.05, 6500);
  assert.equal(page.sent("/quick/submit").length, 0);
  assert.equal(page.sent("/quick/talked").length, 0);
  await page.sound(0.05, 22500);
  assert.equal(page.sent("/quick/submit").length, 0);
  assert.equal(page.sent("/quick/talked").length, 1);
});

test("hands-free carries the shell's number: the end it reports names it", async () => {
  const page = openPage();
  await page.event({ kind: "open" });
  await page.event({ kind: "tap" });
  await page.event({ kind: "talk", id: "7" });
  await page.sound(0.005, 340);
  await page.key("Escape");
  assert.deepEqual(page.sent("/quick/talked").map((p) => p.body), [{ id: "7" }]);
});

/** Samples (16 kHz) in a sent recording. */
const samplesOf = (b64) => (Buffer.from(b64, "base64").length - 44) / 2;

test("hands-free: sentence after sentence on one microphone — each its own request id and partials, nothing between them lost", async () => {
  const page = await talking();
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  assert.equal(page.sent("/quick/submit").length, 1);
  // The next one begins right away.
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  const sent = page.sent("/quick/submit");
  assert.equal(sent.length, 2);
  assert.notEqual(sent[0].body.id, sent[1].body.id, "a new request for each sentence");
  assert.equal(page.audio.opened, 1, "the microphone opened once");
  assert.equal(page.audio.stopped, 0);
  const partials = new Set(page.sent("/quick/partial").map((p) => p.body.id));
  assert.ok(partials.has(sent[0].body.id) && partials.has(sent[1].body.id), "partials under each sentence's own id");
  assert.equal(partials.size, 2);
  // Every buffer from the first sound on is in one of them (the second also begins with a little of the first's end).
  const fed = Math.floor(((Math.round(page.now - 1_000_000) / 1000) * 16000));
  const got = samplesOf(sent[0].body.audio) + samplesOf(sent[1].body.audio);
  assert.ok(got >= fed - 2000, `all the audio went: ${got} of ${fed}`);
  assert.ok(samplesOf(sent[1].body.audio) >= 16000 * (1 + 1.2), "the second one whole");
  // A third, cut in the middle of its sound by the key: sent, then over.
  await page.sound(0.3, 600);
  await page.event({ kind: "talk-end" });
  assert.equal(page.sent("/quick/submit").length, 3);
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.ok(!page.$("mic").classList.contains("on"));
});

test("hands-free: the key after a sentence went, with nothing said since: nothing more sent, no complaint", async () => {
  const page = await talking();
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  await page.sound(0.005, 2000);
  await page.event({ kind: "talk-end" });
  assert.equal(page.sent("/quick/submit").length, 1);
  assert.equal(page.$("say").textContent, "", "no 说得太短了 / 没听到声音");
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.ok(page.audio.stopped >= 1);
});

test("hands-free: 30 s of nothing after a sentence ends the listening; a click or a breath is not sent", async () => {
  const page = await talking();
  await page.sound(0.3, 1000);
  await page.event({ kind: "status", phase: "partial", id: page.sent("/quick/partial")[0].body.id, text: "打开备忘录" });
  await page.sound(0.005, 1300);
  assert.equal(page.sent("/quick/submit").length, 1);
  await page.sound(0.3, 100); // a click: loud, too short
  await page.sound(0.005, 1500);
  assert.equal(page.sent("/quick/submit").length, 1, "too short: quietly gone");
  assert.equal(page.$("say").textContent, "");
  await page.sound(0.005, 26000);
  assert.equal(page.sent("/quick/talked").length, 0, "under 30 s since the sentence (the click does not count)");
  await page.sound(0.005, 3000);
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.equal(page.sent("/quick/submit").length, 1);
});

test("hands-free: quiet while something is worked on is not counted; once it is over, 30 s of nothing ends the listening", async () => {
  const page = await talking();
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  const id = page.sent("/quick/submit")[0].body.id;
  await page.event({ kind: "status", phase: "started", id, text: "打开备忘录" });
  await page.sound(0.005, 45000);
  assert.equal(page.sent("/quick/talked").length, 0, "45 s of quiet while it is worked on: still listening");
  await page.event({ kind: "status", phase: "done", id, reply: "开好了" });
  await page.sound(0.005, 29000);
  assert.equal(page.sent("/quick/talked").length, 0, "29 s after the end");
  await page.sound(0.005, 1500);
  assert.equal(page.sent("/quick/talked").length, 1, "30 s after the end");
  assert.equal(page.sent("/quick/submit").length, 1);
  // A background run (the turn over, its run going on) counts as worked on until background-end.
  const bg = await talking();
  await bg.sound(0.3, 1000);
  await bg.sound(0.005, 1300);
  const bid = bg.sent("/quick/submit")[0].body.id;
  await bg.event({ kind: "status", phase: "started", id: bid });
  await bg.event({ kind: "status", phase: "done", id: bid, reply: "在玩了" });
  await bg.event({ kind: "status", phase: "background", id: bid });
  await bg.sound(0.005, 40000);
  assert.equal(bg.sent("/quick/talked").length, 0, "still going on in the background");
  await bg.event({ kind: "status", phase: "background-end", id: bid });
  await bg.sound(0.005, 29000);
  assert.equal(bg.sent("/quick/talked").length, 0);
  await bg.sound(0.005, 1500);
  assert.equal(bg.sent("/quick/talked").length, 1);
});

// ── the computer's own sound (micFree) ──

/** Hands-free by the mic button (the way on a Mac with no key): the box opened, the button clicked. */
async function micButton(opts) {
  const page = openPage(opts);
  page.replies["/quick/talk"] = { id: "9" };
  await page.event({ kind: "open" });
  page.$("mic").fire("click");
  await page.advance(0);
  return page;
}
const notes = (page) => page.sent("/quick/micnote").map((p) => p.body);

test("the computer's own sound: held down, the microphone as it is and nothing more; hands-free, a second one without it is opened beside and taken over from its first sound", async () => {
  const held = openPage();
  await held.event({ kind: "open" });
  await held.event({ kind: "press", at: held.now });
  await held.advance(0);
  await held.sound(0.3, 500);
  assert.equal(held.audio.asked.length, 1, "held down: one microphone");
  assert.equal(held.audio.asked[0].echoCancellation, false, "as it is (call processing swallows the first sound)");
  assert.equal(held.audio.asked[0].noiseSuppression, false);
  assert.equal(held.audio.asked[0].autoGainControl, false);

  for (const page of [await talking(), await micButton()]) {
    assert.equal(page.audio.asked[0].echoCancellation, false, "first as it is: heard at once");
    assert.equal(page.audio.asked[1].echoCancellation, true, "then the computer's own sound taken out");
    assert.equal(page.audio.asked[1].autoGainControl, false);
    await page.sound(0.005, 200);
    assert.equal(page.audio.live(), 1, "the one as it is closed once the other gives sound");
    assert.equal(page.audio.streams[1].live, true);
    assert.equal(page.audio.stopped, 0, "the microphone never closed");
    assert.equal(notes(page)[0].what, "free");
    await page.sound(0.3, 1000);
    await page.sound(0.005, 1300);
    assert.equal(page.sent("/quick/submit").length, 1, "heard from the new one");
    await page.event({ kind: "talk-end" });
    await page.event({ kind: "press", at: page.now });
    await page.advance(0);
    assert.equal(page.audio.asked.at(-1).echoCancellation, false, "the next hold: as it is again");
  }

  // A double tap: its first press opened the microphone as it is; the second opens the other beside it.
  const tap2 = openPage();
  await tap2.event({ kind: "open" });
  await tap2.event({ kind: "press", at: tap2.now });
  await tap2.advance(0);
  await tap2.event({ kind: "talk", id: "3" });
  await tap2.advance(0);
  assert.deepEqual(tap2.audio.asked.map((c) => c.echoCancellation), [false, true]);
  // …and the second press before the first microphone came back: the other once it has.
  const quick = openPage();
  quick.audio.holdNext = true;
  await quick.event({ kind: "open" });
  await quick.event({ kind: "press", at: quick.now });
  await quick.event({ kind: "talk", id: "4" });
  await quick.advance(0);
  assert.equal(quick.audio.asked.length, 1, "nothing more asked before the first one is there");
  quick.audio.held.shift()();
  await quick.advance(0);
  assert.deepEqual(quick.audio.asked.map((c) => c.echoCancellation), [false, true]);

  const win = await micButton({ ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0" });
  assert.equal(win.audio.asked[1].echoCancellation, "all", "Windows: all of the computer's sound, not only the page's own");
});

/** Hands-free by the mic button, someone speaking from the first moment (1 s), then a pause: what was sent, and the page. */
async function sayOnce({ warmup = 0, offset = 0, newFirst = false, extra = 0, refuseFree = false } = {}) {
  const page = openPage();
  Object.assign(page.audio, { warmup, offset, newFirst, refuseFree });
  page.replies["/quick/talk"] = { id: "9" };
  await page.event({ kind: "open" });
  page.$("mic").fire("click");
  await page.advance(0);
  await page.sound(0.3, 1000 + extra);
  await page.sound(0.005, 1300);
  const sent = page.sent("/quick/submit");
  assert.equal(sent.length, 1);
  return { len: sent[0].body.audio.length, page };
}

test("the computer's own sound: the new microphone gives nothing for half a second — the one as it is goes on meanwhile; the change over at most a buffer more or less; the time logged", async () => {
  const plain = (await sayOnce({ refuseFree: true })).len; // one microphone only, never changed
  const block = Math.ceil(((BLOCK / 3) * 2 * 4) / 3) + 4; // one buffer more of sound: 16 kHz, 16 bits, base64
  const { len, page } = await sayOnce({ warmup: HALF_S }); // ~0.5 s of nothing
  assert.ok(Math.abs(len - plain) <= block, `nothing lost while it gave nothing: ${len} vs ${plain}`);
  assert.equal(page.audio.live(), 1, "taken over once it gave sound");
  assert.equal(page.audio.streams[1].live, true);
  const n = notes(page)[0];
  assert.equal(n.what, "free");
  assert.ok(n.ms >= 400 && n.ms <= 700, `from asking to its first sound: ${n.ms} ms`);
  assert.equal(n.zeros, 0, "the one as it is never gave nothing meanwhile");
  // The two microphones' buffers not lined up (a quarter of one, or nearly all of it, apart), in either order.
  for (const offset of [BLOCK / 4, BLOCK - 128]) {
    for (const newFirst of [false, true]) {
      const r = await sayOnce({ warmup: HALF_S, offset, newFirst });
      assert.ok(Math.abs(r.len - plain) <= block, `offset ${offset}${newFirst ? ", new first" : ""}: ${r.len} vs ${plain} (a buffer: ${block})`);
    }
  }
});

test("one microphone's buffers all go in, two with the same playbackTime too (the main thread late)", async () => {
  const hold = async (same) => {
    const page = openPage();
    await page.event({ kind: "open" });
    await page.event({ kind: "press", at: page.now });
    await page.advance(0);
    for (let i = 0; i < 12; i++) {
      const d = new Float32Array(BLOCK).fill(0.3);
      page.audio.processor.onaudioprocess({ playbackTime: same ? 1 + Math.floor(i / 2) : 1 + i, inputBuffer: { getChannelData: () => d } });
      await page.advance(BLOCK / 48);
    }
    await page.event({ kind: "release" });
    await page.advance(0);
    return page.sent("/quick/submit")[0].body.audio.length;
  };
  assert.equal(await hold(true), await hold(false));
});

test("the computer's own sound: the new microphone silent for 3 s — closed, listening goes on as it is; the silent buffers as it is meanwhile logged", async () => {
  const page = openPage();
  page.audio.warmup = 1000;
  page.replies["/quick/talk"] = { id: "9" };
  await page.event({ kind: "open" });
  page.$("mic").fire("click");
  await page.advance(0);
  await page.sound(0, 500); // the one as it is breaking off too: nothing
  await page.sound(0.005, 2700);
  assert.equal(page.audio.live(), 1);
  assert.equal(page.audio.streams[1].live, false, "the silent one closed");
  assert.ok(page.audio.nodes[1].dead, "and taken off the audio graph");
  const n = notes(page);
  assert.deepEqual(n.map((x) => x.what), ["free-timeout"]);
  assert.equal(n[0].zeros, HALF_S);
  assert.ok(n[0].ms >= 3000 && n[0].ms < 3200, `${n[0].ms} ms`);
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  assert.equal(page.sent("/quick/submit").length, 1, "heard as it is");
  assert.equal(page.audio.asked.length, 2, "not asked again");
});

test("the computer's own sound: the second microphone cannot be opened — listening goes on as it is, logged once", async () => {
  const page = openPage();
  page.audio.refuseFree = true;
  page.replies["/quick/talk"] = { id: "9" };
  await page.event({ kind: "open" });
  page.$("mic").fire("click");
  await page.advance(0);
  await page.sound(0.005, 340);
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  assert.equal(page.sent("/quick/submit").length, 1, "heard as it is");
  assert.equal(page.audio.live(), 1);
  assert.deepEqual(notes(page).map((x) => [x.what, x.why]), [["free-failed", "NotReadableError"]]);
  assert.ok(!page.$("bubble").className.includes("show"), "nothing shown for it");
  assert.equal(page.audio.asked.length, 2, "not asked again");
});

test("the microphone ends (unplugged) — hands-free stops and the box says 麦克风断开了; the second one ending before its sound: as it is goes on", async () => {
  const page = await micButton();
  await page.sound(0.005, 340);
  await page.sound(0.3, 500);
  page.audio.streams[1].track.end();
  await page.advance(0);
  assert.equal(page.sent("/quick/talked").length, 1, "listening over");
  assert.equal(page.sent("/quick/submit").length, 0, "half a sentence from a microphone gone: not sent");
  assert.equal(page.$("bubble").textContent, "麦克风断开了");
  assert.ok(notes(page).some((x) => x.what === "ended"));
  assert.ok(!page.$("mic").classList.contains("on"));

  const early = openPage();
  early.audio.warmup = 100;
  early.replies["/quick/talk"] = { id: "9" };
  await early.event({ kind: "open" });
  early.$("mic").fire("click");
  await early.advance(0);
  await early.sound(0.005, 200);
  early.audio.streams[1].track.end();
  await early.advance(0);
  assert.deepEqual(notes(early).map((x) => x.what), ["free-ended"]);
  assert.ok(early.audio.nodes[1].dead, "its node taken off the audio graph");
  await early.sound(0.005, 200);
  await early.sound(0.3, 1000);
  await early.sound(0.005, 1300);
  assert.equal(early.sent("/quick/submit").length, 1, "heard as it is");
  assert.equal(early.sent("/quick/talked").length, 0);
});

test("hands-free: the mic button listens on as a double tap does, and tells the shell; again, it stops and sends", async () => {
  const page = openPage();
  page.replies["/quick/talk"] = { id: "9" };
  await page.event({ kind: "open" });
  page.$("mic").fire("click");
  await page.advance(0);
  assert.equal(page.sent("/quick/talk").length, 1, "the shell knows (its key ends it)");
  assert.ok(page.$("mic").classList.contains("on"));
  assert.equal(page.$("note").textContent, "一直在听…");
  await page.sound(0.005, 340);
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  assert.equal(page.sent("/quick/submit").length, 1, "a pause sends it");
  assert.ok(page.$("mic").classList.contains("on"), "still listening");
  await page.sound(0.3, 700);
  page.$("mic").fire("click");
  await page.advance(0);
  assert.equal(page.sent("/quick/submit").length, 2, "what was being said goes");
  assert.deepEqual(page.sent("/quick/talked").map((p) => p.body), [{ id: "9" }]);
  assert.ok(!page.$("mic").classList.contains("on"));
  // Ended before the shell answered: it is told that one is over once its number comes (no 「whichever」).
  const quick = openPage();
  quick.replies["/quick/talk"] = { id: "4" };
  await quick.event({ kind: "open" });
  quick.$("mic").fire("click");
  await quick.key("Escape");
  assert.deepEqual(quick.sent("/quick/talked").map((p) => p.body), [{ id: "4" }]);
});

test("hands-free: Esc in another app (talk-drop) throws the sentence being said away and stops; those sent stand", async () => {
  const page = await talking();
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  await page.sound(0.3, 1000);
  const id = page.sent("/quick/partial").at(-1).body.id;
  await page.event({ kind: "talk-drop" });
  assert.equal(page.sent("/quick/submit").length, 1);
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.ok(page.sent("/quick/partial").some((p) => p.body.id === id && p.body.drop), "its early guess voided");
  assert.equal(page.sent("/quick/stop").length, 0, "nothing worked on is stopped");
  assert.equal(page.sent("/quick/hide").length, 0);
});

test("hands-free: what was handed over is worked on while listening goes on; the box shows only what the user says", async () => {
  const page = await talking();
  await page.sound(0.3, 1000);
  const first = page.sent("/quick/partial")[0].body.id;
  await page.event({ kind: "status", phase: "partial", id: first, text: "打开备忘录" });
  await page.sound(0.005, 1300);
  assert.equal(page.sent("/quick/submit")[0].body.id, first);
  await page.event({ kind: "status", phase: "hearing", id: first });
  assert.equal(page.$("bars").className, "on", "still listening, not busy");
  assert.ok(page.$("note").textContent.includes("打开备忘录"));
  await page.event({ kind: "status", phase: "heard", id: first, text: "打开备忘录。" });
  assert.ok(page.$("note").textContent.includes("打开备忘录。"));
  await page.event({ kind: "status", phase: "started", id: first, text: "打开备忘录。" });
  assert.equal(page.$("bars").className, "on");
  // The next sentence: its words take the line.
  await page.sound(0.3, 1000);
  const second = page.sent("/quick/partial").at(-1).body.id;
  assert.notEqual(second, first);
  await page.event({ kind: "status", phase: "partial", id: second, text: "写一句你好" });
  assert.ok(page.$("note").textContent.includes("写一句你好"));
  await page.event({ kind: "status", phase: "heard", id: first, text: "打开备忘录。" });
  assert.ok(page.$("note").textContent.includes("写一句你好"), "an earlier sentence does not take the line from the one being said");
  await page.event({ kind: "status", phase: "done", id: first, reply: "开好了" });
  assert.equal(page.sent("/quick/hide").length, 0);
  await page.advance(15000);
  assert.equal(page.sent("/quick/hide").length, 0, "not closed while listening");
  assert.ok(page.$("mic").classList.contains("on"));
});

test("hands-free: 「停」 said in the sentence going on — that sentence goes, listening goes on with the next", async () => {
  const page = await talking();
  await page.sound(0.3, 1000);
  const id = page.sent("/quick/partial")[0].body.id;
  await page.event({ kind: "status", phase: "partial", id, text: "停" });
  await page.event({ kind: "status", phase: "dropped", id, text: "停下了" });
  assert.equal(page.$("note").textContent.replace(/\u200e/g, ""), "停", "the line keeps the user's own words, no 停下了 (user 12-21)");
  assert.equal(page.$("bars").className, "on");
  await page.sound(0.005, 1300);
  assert.equal(page.sent("/quick/submit").length, 0, "the stopped sentence is not sent");
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  const sent = page.sent("/quick/submit");
  assert.equal(sent.length, 1);
  assert.notEqual(sent[0].body.id, id);
  assert.equal(page.sent("/quick/talked").length, 0);
});

test("「停」 heard in the sentence going on: its recording is thrown away and the plugin told so, once — nothing said again, nothing sent", async () => {
  for (const how of ["talk", "hold"]) {
    const page = how === "talk" ? await talking() : openPage();
    if (how === "hold") for (const e of [{ kind: "open" }, { kind: "press", at: page.now }, { kind: "hold" }]) await page.event(e);
    await page.sound(0.3, 1000);
    const id = page.sent("/quick/partial")[0].body.id;
    await page.event({ kind: "status", phase: "dropped", id, text: "停下了", stopped: "half" });
    const drops = () => page.sent("/quick/partial").filter((p) => p.body.drop).map((p) => p.body.id);
    assert.deepEqual(drops(), [id], how);
    await page.sound(0.005, 1300);
    await page.event({ kind: "status", phase: "dropped", id, text: "停下了", stopped: "half" });
    assert.deepEqual([drops(), page.sent("/quick/submit").length], [[id], 0], how);
  }
});

test("hands-free: listening over while a sentence is still being heard — the box shows it is busy with it, then what is worked on", async () => {
  const page = await talking();
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  const id = page.sent("/quick/submit")[0].body.id;
  await page.key("Escape");
  assert.equal(page.$("note").textContent, "在识别…");
  await page.event({ kind: "status", phase: "started", id, text: "打开备忘录" });
  assert.equal(page.$("note").textContent, "打开备忘录");
  // What it waited for is forgotten with that listening: the next one, ended with nothing sent, waits for nothing.
  const again = await talking();
  await again.sound(0.3, 1000);
  await again.sound(0.005, 1300);
  await again.key("Escape"); // a sentence still being heard, its answer never comes
  assert.equal(again.$("note").textContent, "在识别…");
  await again.event({ kind: "talk", id: "2" });
  await again.sound(0.005, 500);
  await again.key("Escape");
  assert.notEqual(again.$("note").textContent, "在识别…", "nothing waited for in this one");
});

/** A hands-free sentence said and handed over, and started: the box shows it worked on while listening goes on. */
async function talkWorking() {
  const page = await talking();
  await page.sound(0.3, 1000);
  await page.event({ kind: "status", phase: "partial", id: page.sent("/quick/partial")[0].body.id, text: "打开备忘录" });
  await page.sound(0.005, 1300);
  const id = page.sent("/quick/submit")[0].body.id;
  await page.event({ kind: "status", phase: "started", id, text: "打开备忘录" });
  return { page, id };
}

/** One more sentence said hands-free (words, then the pause): its request id. */
async function sayMore(page, words) {
  const p0 = page.sent("/quick/partial").length;
  await page.sound(0.3, 1000);
  await page.event({ kind: "status", phase: "partial", id: page.sent("/quick/partial").slice(p0)[0].body.id, text: words });
  await page.sound(0.005, 1300);
  return page.sent("/quick/submit").at(-1).body.id;
}

/** Nothing of an end in sight: no card, no 做完了 / the Agent's words; still listening, the user's words in the line. */
function listeningOnly(page, words, why) {
  assert.ok(!page.$("pill").classList.contains("result"), `${why}: no result card`);
  const say = page.$("say").textContent;
  assert.ok(!say.includes("做完了") && !say.includes("开好了") && !say.includes("写好了") && !say.includes("停下了"), `${why}: bubble ${JSON.stringify(say)}`);
  assert.equal(page.$("bars").className, "on", `${why}: still listening`);
  assert.ok(page.$("mic").classList.contains("on"));
  assert.ok(page.$("note").textContent.includes(words), `${why}: the line ${JSON.stringify(page.$("note").textContent)}`);
}

test("hands-free: no 做完了 while listening (user 12-21) — ends that went well show nothing, the question still shows, a failure only a short line; once listening is over the last 做完了 does not come up either (user 12-22), the box goes", async () => {
  const { page, id } = await talkWorking();
  await page.event({ kind: "status", phase: "done", id, reply: "开好了", acted: true });
  listeningOnly(page, "打开备忘录", "first done");
  await page.advance(15000);
  assert.equal(page.sent("/quick/hide").length, 0);
  // A second one: asked a question while worked on, then done.
  const second = await sayMore(page, "写一句你好");
  await page.event({ kind: "status", phase: "started", id: second, text: "写一句你好" });
  await page.event({ kind: "status", phase: "ask", id: second, ask: { id: "a1", questions: [{ question: "写在哪？", options: [{ label: "标题" }, { label: "正文" }] }] } });
  assert.equal(page.$("ask").className, "show", "the question shows");
  assert.equal(page.$("say").textContent, "写在哪？");
  assert.equal(page.$("bars").className, "on");
  await page.event({ kind: "status", phase: "ask-gone", id: second, ask: "a1" });
  await page.event({ kind: "status", phase: "done", id: second, reply: "写好了", acted: true });
  listeningOnly(page, "写一句你好", "second done");
  // Stopped by the user: nothing either.
  const third = await sayMore(page, "再打开计算器");
  await page.event({ kind: "status", phase: "started", id: third, text: "再打开计算器" });
  await page.event({ kind: "status", phase: "failed", id: third, error: "停下了" });
  listeningOnly(page, "再打开计算器", "stopped");
  assert.ok(!page.$("bubble").className.includes("show"));
  // A real failure: a short line above, listening goes on.
  const fourth = await sayMore(page, "发给张三");
  await page.event({ kind: "status", phase: "started", id: fourth, text: "发给张三" });
  await page.event({ kind: "status", phase: "failed", id: fourth, error: "没做完，出了点问题", reply: "微信没有登录，所以没发出去，请先登录再说一次。" });
  assert.equal(page.$("say").textContent, "没做完，出了点问题\n微信没有登录，所以没发出去，请先登录再说一次。", "the short line and what to do about it");
  assert.ok(!page.$("pill").classList.contains("result"));
  assert.equal(page.$("bars").className, "on");
  // A fifth goes well; then listening ends: nothing comes up, the box goes.
  const fifth = await sayMore(page, "那算了打开备忘录");
  await page.event({ kind: "status", phase: "started", id: fifth, text: "那算了打开备忘录" });
  await page.event({ kind: "status", phase: "done", id: fifth, reply: "备忘录开好了", acted: true });
  listeningOnly(page, "那算了打开备忘录", "fifth done");
  assert.equal(page.sent("/quick/hide").length, 0);
  page.$("mic").fire("click");
  await page.advance(0);
  assert.equal(page.sent("/quick/talked").length, 1);
  const shown = page.$("pill").classList.contains("result") ? page.$("rsay").textContent : page.$("say").textContent;
  assert.ok(!shown.includes("备忘录开好了"), "no 做完了 as it closes");
  assert.ok(!page.$("pill").classList.contains("result"));
  await page.advance(1000);
  assert.ok(page.sent("/quick/hide").length >= 1, "and the box goes by itself as ever");
});

test("hands-free: listening over while something still runs — its end shows as ever when it comes; an end kept from before it is not shown", async () => {
  const { page, id } = await talkWorking();
  await page.event({ kind: "status", phase: "done", id, reply: "开好了", acted: true });
  const second = await sayMore(page, "写一句你好");
  await page.event({ kind: "status", phase: "started", id: second, text: "写一句你好" });
  await page.key("Escape"); // listening over; the second still runs
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.ok(!page.$("pill").classList.contains("result"));
  assert.ok(!page.$("say").textContent.includes("开好了"), "the earlier end is not brought back");
  assert.equal(page.$("note").textContent, "写一句你好");
  await page.event({ kind: "status", phase: "done", id: second, reply: "写好了" });
  const shown = page.$("pill").classList.contains("result") ? page.$("rsay").textContent : page.$("say").textContent;
  assert.equal(shown, "写好了");
});

const shownOf = (page) => (page.$("pill").classList.contains("result") ? page.$("rsay").textContent : page.$("say").textContent);

test("hands-free: the Agent's words still show while listening when there is something in them — a question to the user, or the answer to a question asked", async () => {
  // A question at the end of what it said, after working the computer.
  const { page, id } = await talkWorking();
  await page.event({ kind: "status", phase: "done", id, reply: "搜到了。\n找到两个张三，要发给哪一个？", acted: true });
  assert.equal(page.$("say").textContent, "找到两个张三，要发给哪一个？");
  assert.ok(!page.$("pill").classList.contains("result"), "no card");
  assert.equal(page.$("bars").className, "on");
  // The answer to a question asked (「现在几点」, answer): its lines, up to four.
  const second = await sayMore(page, "现在几点");
  await page.event({ kind: "status", phase: "started", id: second, text: "现在几点" });
  await page.event({ kind: "status", phase: "done", id: second, reply: "现在是下午三点。\n还有别的要帮忙吗", answer: true });
  assert.equal(page.$("say").textContent, "现在是下午三点。\n还有别的要帮忙吗");
  assert.ok(page.$("note").textContent.includes("现在几点"), "the line keeps the user's words");
  // Only 「打开好了」 after working the computer: nothing.
  const third = await sayMore(page, "打开计算器");
  await page.event({ kind: "status", phase: "started", id: third, text: "打开计算器" });
  await page.event({ kind: "status", phase: "done", id: third, reply: "计算器打开好了", acted: true });
  assert.ok(!page.$("say").textContent.includes("打开好了"));
  assert.ok(!page.$("pill").classList.contains("result"));
  // A question with a closing quote, bracket or mark after the ？ is still a question.
  const fourth = await sayMore(page, "写个备忘");
  await page.event({ kind: "status", phase: "started", id: fourth, text: "写个备忘" });
  await page.event({ kind: "status", phase: "done", id: fourth, reply: "好的。\n要我顺便把它发给张三吗？」", acted: true });
  assert.equal(page.$("say").textContent, "要我顺便把它发给张三吗？」");
});

test("hands-free: an answer shows (no 做完了), and goes once read or when the next sentence comes; closing words after something done never show (user 12-21: the volume line stayed above the box)", async () => {
  const { page, id } = await talkWorking();
  // Something done with words only (the volume set by a command, no desktop call): not an answer, nothing shown.
  await page.event({ kind: "status", phase: "done", id, reply: "音量已调到一半（50%）。" });
  assert.ok(!page.$("bubble").className.includes("show"), "closing words after something done");
  // A question asked (the weather): the answer, a few lines, a longer one cut with …
  const second = await sayMore(page, "明天天气怎么样");
  await page.event({ kind: "status", phase: "started", id: second, text: "明天天气怎么样" });
  const long = ["明天多云，12 到 18 度。", "早上有雾。", "下午转晴。", "风不大。", "适合出门。"].join("\n");
  await page.event({ kind: "status", phase: "done", id: second, reply: long, answer: true, acted: true });
  assert.equal(page.$("say").textContent, "明天多云，12 到 18 度。\n早上有雾。\n下午转晴。\n风不大。 …");
  assert.ok(!page.$("say").textContent.includes("做完了"));
  assert.ok(!page.$("pill").classList.contains("result"), "no card while listening");
  // Read: it goes (resTime), listening goes on.
  await page.advance(12000);
  assert.ok(!page.$("bubble").className.includes("show"), "the answer went once read");
  assert.equal(page.$("bars").className, "on");
  // The next sentence handed over takes the line away at once.
  const third = await sayMore(page, "明天什么日子");
  await page.event({ kind: "status", phase: "started", id: third, text: "明天什么日子" });
  await page.event({ kind: "status", phase: "done", id: third, reply: "明天是 12 月 22 日，冬至。", answer: true });
  assert.equal(page.$("say").textContent, "明天是 12 月 22 日，冬至。");
  const fourth = await sayMore(page, "打开备忘录");
  await page.event({ kind: "status", phase: "started", id: fourth, text: "打开备忘录" });
  assert.ok(!page.$("bubble").className.includes("show"), "the next sentence: the old answer goes");
});

test("hands-free: the answer shown again once listening is over (in the bubble) is not taken away by the timer of the line shown before", async () => {
  const { page, id } = await talkWorking();
  await page.event({ kind: "status", phase: "done", id, reply: "明天是 12 月 22 日，冬至。", answer: true });
  assert.equal(page.$("say").textContent, "明天是 12 月 22 日，冬至。");
  await page.advance(2000); // part of the line's time
  page.$("text").value = "x"; // the card cannot grow: the end shows in the bubble
  page.$("mic").fire("click");
  await page.advance(0);
  assert.ok(page.$("bubble").className.includes("show"));
  await page.advance(3000); // past where the line's own timer would have run out
  assert.ok(page.$("bubble").className.includes("show"), "taken away by the old line's timer");
  assert.equal(page.$("say").textContent, "明天是 12 月 22 日，冬至。");
});

test("an answer ends in the card as the answer itself, no tick; something done has the tick and its own words, no 做完了 over them (用户 12-22)", async () => {
  for (const [reply, answer] of [["明天是 12 月 22 日，星期二。", true], ["开好了", false]]) {
    const { page, id } = await working();
    await page.event({ kind: "status", phase: "done", id, reply, answer, acted: true });
    assert.ok(page.$("pill").classList.contains("result"));
    assert.equal(page.$("rsay").textContent, reply);
    assert.equal(page.$("rhead").style.display === "none", answer);
  }
  const { page, id } = await working();
  await page.event({ kind: "status", phase: "done", id, acted: true, title: "" });
  assert.equal(page.$("rsay").textContent, "做完了", "nothing else to say");
});

test("hands-free S1: an end kept from one listening (its last sentence was answered) does not show when the next listening ends with nothing", async () => {
  const { page, id } = await talkWorking();
  await page.event({ kind: "status", phase: "done", id, reply: "开好了", acted: true });
  await page.sound(0.3, 600);
  await page.event({ kind: "talk-end" });
  const last = page.sent("/quick/submit").at(-1).body.id;
  await page.event({ kind: "status", phase: "hearing", id: last });
  await page.event({ kind: "status", phase: "answered", id: last, text: "正文" });
  await page.event({ kind: "talk", id: "7" });
  await page.sound(0.005, 400);
  await page.key("Escape");
  assert.ok(!shownOf(page).includes("开好了"), shownOf(page));
});

test("hands-free B1: the key ends listening with a sound in the last sentence — the end kept waits for it: dropped quietly, 做完了 does not come up, the box goes by itself", async () => {
  const { page, id } = await talkWorking();
  await page.event({ kind: "status", phase: "done", id, reply: "开好了", acted: true });
  await page.sound(0.3, 400);
  await page.event({ kind: "talk-end" });
  const last = page.sent("/quick/submit").at(-1).body;
  assert.equal(page.sent("/quick/submit").length, 2);
  assert.equal(last.talk, true);
  await page.event({ kind: "status", phase: "hearing", id: last.id });
  assert.notEqual(shownOf(page), "开好了", "not while it is being heard");
  await page.event({ kind: "status", phase: "dropped", id: last.id });
  await page.advance(100);
  assert.ok(!shownOf(page).includes("开好了"));
  await page.advance(20000);
  assert.ok(page.sent("/quick/hide").length >= 1, "the box goes by itself");
  // The last sentence started something new: the end kept is not shown.
  const next = await talkWorking();
  await next.page.event({ kind: "status", phase: "done", id: next.id, reply: "开好了", acted: true });
  await next.page.sound(0.3, 600);
  await next.page.event({ kind: "talk-end" });
  const more = next.page.sent("/quick/submit").at(-1).body.id;
  await next.page.event({ kind: "status", phase: "started", id: more, text: "再写一句" });
  assert.notEqual(shownOf(next.page), "开好了");
  // Its failure: shown, the end kept not after it.
  await next.page.event({ kind: "status", phase: "failed", id: more, error: "没做完，出了点问题" });
  assert.ok(shownOf(next.page).includes("没做完"));
});

test("hands-free B2: Esc in another app with a cough still being heard — then dropped: 做完了 does not come up, the box goes by itself", async () => {
  const { page, id } = await talkWorking();
  await page.event({ kind: "status", phase: "done", id, reply: "开好了", acted: true });
  await page.sound(0.3, 400);
  await page.sound(0.005, 1300);
  const cough = page.sent("/quick/submit").at(-1).body.id;
  await page.event({ kind: "talk-drop" });
  assert.equal(page.$("note").textContent, "在识别…");
  await page.event({ kind: "status", phase: "dropped", id: cough });
  await page.advance(100);
  assert.ok(!shownOf(page).includes("开好了"));
  assert.notEqual(page.$("note").textContent, "在识别…");
  await page.advance(20000);
  assert.ok(page.sent("/quick/hide").length >= 1);
});

test("hands-free B3: Esc in the box — 做完了 does not come up, the box stays for typing; a failure kept goes in the bubble (no card over the input); clicked away, the box goes as ever", async () => {
  const { page, id } = await talkWorking();
  await page.event({ kind: "status", phase: "done", id, reply: "开好了", acted: true });
  await page.key("Escape");
  assert.ok(!page.$("pill").classList.contains("result"), "no card over the input");
  assert.ok(!page.$("bubble").className.includes("show"));
  await page.advance(3000);
  assert.equal(page.sent("/quick/hide").length, 0, "the input has the keyboard");
  await page.away();
  await page.advance(500);
  assert.ok(page.sent("/quick/hide").length >= 1);
  const bad = await talkWorking();
  await bad.page.event({ kind: "status", phase: "failed", id: bad.id, error: "没做完，出了点问题" });
  await bad.page.key("Escape");
  assert.ok(!bad.page.$("pill").classList.contains("result"));
  assert.ok(bad.page.$("say").textContent.includes("没做完"));
});

test("hands-free: a cough sent while something is worked on comes to nothing quietly — the stop button and the question stay, Esc still stops", async () => {
  const { page, id } = await talkWorking();
  assert.equal(page.sent("/quick/submit")[0].body.talk, true, "cut from listening: says so");
  await page.event({ kind: "status", phase: "ask", id, ask: { id: "a1", questions: [{ question: "用哪个？", options: [{ label: "A" }, { label: "B" }] }] } });
  assert.ok(page.$("stop").classList.contains("show"));
  assert.equal(page.$("ask").className, "show");
  await page.sound(0.3, 400); // a cough, 0.4 s, no words
  await page.sound(0.005, 1300);
  const cough = page.sent("/quick/submit").at(-1).body;
  assert.equal(page.sent("/quick/submit").length, 2);
  assert.equal(cough.talk, true);
  await page.event({ kind: "status", phase: "hearing", id: cough.id });
  await page.event({ kind: "status", phase: "dropped", id: cough.id });
  assert.ok(page.$("stop").classList.contains("show"), "the stop button stays");
  assert.equal(page.$("ask").className, "show", "the question stays");
  assert.equal(page.$("say").textContent, "用哪个？", "no complaint in its place");
  assert.equal(page.$("bars").className, "on", "still listening");
  // Another request's end (an older plugin's 没听清 for it) does not end the work either.
  await page.event({ kind: "status", phase: "failed", id: "someone-else", error: "没听清，再说一次" });
  await page.event({ kind: "status", phase: "done", id: "other", reply: "x" });
  assert.ok(page.$("stop").classList.contains("show"));
  assert.equal(page.$("ask").className, "show");
  // Esc: the listening first, then the work.
  await page.key("Escape");
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.equal(page.sent("/quick/stop").length, 0);
  await page.key("Escape");
  assert.deepEqual(page.sent("/quick/stop").map((p) => p.body), [{ id }]);
});

test("hands-free: a long quiet while something is worked on does not pile up — the next sentence goes with little before it, its partials too", async () => {
  const { page } = await talkWorking();
  await page.sound(0.005, 70000);
  assert.equal(page.sent("/quick/talked").length, 0, "worked on: still listening");
  const p0 = page.sent("/quick/partial").length;
  await page.sound(0.3, 1500);
  await page.sound(0.005, 1500);
  const subs = page.sent("/quick/submit").slice(1);
  assert.equal(subs.length, 1);
  const secs = samplesOf(subs[0].body.audio) / 16000;
  // At most 4.5 s kept before it (1.5 s at least once trimmed), the sentence, the pause after it.
  assert.ok(secs >= 2.5 && secs <= 7.5, `the sentence and a little before it: ${secs.toFixed(2)} s`);
  const parts = page.sent("/quick/partial").slice(p0).filter((p) => p.body.audio);
  assert.ok(parts.length >= 2, "partials while it is said");
  assert.ok(Math.max(...parts.map((p) => samplesOf(p.body.audio) / 16000)) <= 7.5);
  // Nothing worked on, 25 s of quiet: the same.
  const idle = await talking();
  await idle.sound(0.005, 25000);
  await idle.sound(0.3, 1500);
  await idle.sound(0.005, 1500);
  const sent = idle.sent("/quick/submit");
  assert.equal(sent.length, 1);
  assert.ok(samplesOf(sent[0].body.audio) / 16000 <= 7.5);
});

/** Soft words (under the loud line in a loud room), recognition answering each partial one step later. */
async function softSay(page, ms, words) {
  let said = 0, pending = null;
  for (let t = 0; t < ms; t += 450) {
    await page.sound(0.08, 450);
    if (pending) { said += 2; await page.event({ kind: "status", phase: "partial", id: pending, text: words.slice(0, said) }); }
    pending = page.sent("/quick/partial").filter((p) => p.body.audio).at(-1)?.body.id ?? null;
  }
}

test("hands-free: a soft sentence after a long quiet while something is worked on is sent once, whole — the 60 s of a sentence counts from what its recording begins with", async () => {
  const page = await talking(0.04);
  await page.sound(0.3, 1000);
  await page.sound(0.04, 1500);
  const id = page.sent("/quick/submit")[0].body.id;
  await page.event({ kind: "status", phase: "started", id, text: "x" });
  await page.sound(0.04, 70000);
  const s0 = page.sent("/quick/submit").length;
  await softSay(page, 3600, "帮我把这个文件发给张三谢谢你啦");
  await page.sound(0.04, 10000);
  const subs = page.sent("/quick/submit").slice(s0);
  assert.equal(subs.length, 1, "one sentence, sent once");
  const secs = samplesOf(subs[0].body.audio) / 16000;
  assert.ok(secs >= 3.6, `whole: ${secs.toFixed(2)} s`);
  assert.equal(page.sent("/quick/talked").length, 0);
});

test("hands-free: a soft sentence begun a little into the quiet is not trimmed away under its words", async () => {
  for (const lead of [1200, 1800, 2400]) {
    const page = await talking(0.04);
    await page.sound(0.04, lead);
    const p0 = page.sent("/quick/partial").length;
    await softSay(page, 3600, "帮我把这个文件发给张三谢谢你啦");
    const drops = page.sent("/quick/partial").slice(p0).filter((p) => p.body.drop).length;
    await page.sound(0.04, 10000);
    const subs = page.sent("/quick/submit");
    assert.equal(subs.length, 1, `lead ${lead}: sent once`);
    assert.equal(drops, 0, `lead ${lead}: nothing voided while it is said`);
    assert.ok(samplesOf(subs[0].body.audio) / 16000 >= 3.6, `lead ${lead}: whole`);
  }
});

test("hands-free: a quiet sound with partials, then quiet: what the partials went for is voided, the next ones under a new id", async () => {
  const page = await talking(0.05); // a loud room: partials go for its noise
  await page.sound(0.05, 6000);
  const ids = [...new Set(page.sent("/quick/partial").filter((p) => p.body.audio).map((p) => p.body.id))];
  assert.ok(ids.length >= 2, "a new id after the trim");
  assert.ok(page.sent("/quick/partial").some((p) => p.body.id === ids[0] && p.body.drop), "the first voided");
});

test("hands-free: the mic button to stop just after a sentence went — the click on the way is not sent", async () => {
  const page = await talking();
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  await page.sound(0.3, 90); // the mouse's click
  page.$("mic").fire("click");
  await page.advance(0);
  assert.equal(page.sent("/quick/submit").length, 1);
  assert.equal(page.sent("/quick/talked").length, 1);
  // Words in it: sent, marked as cut from listening.
  const more = await talking();
  await more.sound(0.3, 1000);
  await more.sound(0.005, 1300);
  await more.sound(0.3, 600);
  more.$("mic").fire("click");
  await more.advance(0);
  assert.equal(more.sent("/quick/submit").length, 2);
  assert.equal(more.sent("/quick/submit")[1].body.talk, true);
});

test("hands-free: the stop button while listening stops the work, 「在听」 and its bars stay", async () => {
  const { page, id } = await talkWorking();
  page.$("stop").fire("click");
  await page.advance(0);
  assert.deepEqual(page.sent("/quick/stop").map((p) => p.body), [{ id }]);
  assert.equal(page.$("bars").className, "on");
  assert.notEqual(page.$("note").textContent, "在停下…");
  assert.ok(page.$("mic").classList.contains("on"));
  assert.equal(page.audio.stopped, 0);
});

test("before the words: bars while listening, the ring while it works, in one place of one width", async () => {
  const lead = (page) => page.$("pill").getAttribute("data-lead");
  const page = await talking();
  assert.equal(lead(page), "listen");
  const { page: both } = await talkWorking();
  assert.equal(both.$("bars").className, "on", "still listening");
  assert.equal(lead(both), "ring", "the work goes before the bars");
  assert.equal(both.$("strokes").children.length, 5, "the same five strokes");
  assert.ok(both.$("strokes").children.every((p) => /^M/.test(p.getAttribute("d"))));
  const css = SOURCE;
  assert.match(css, /#pill\[data-lead=listen\] #bars,#pill\[data-lead=ring\] #bars,#pill\[data-lead=done\] #bars\{width:20px;/);
});

test("hands-free: a sound with no words sent does not start the idle time again; words do", async () => {
  const page = await talking();
  await page.sound(0.3, 400); // 0.4 s, no words: sent (it may be a short word), the idle time goes on
  await page.sound(0.005, 1300);
  assert.equal(page.sent("/quick/submit").length, 1);
  await page.sound(0.005, 27500);
  assert.equal(page.sent("/quick/talked").length, 0);
  await page.sound(0.005, 1000);
  assert.equal(page.sent("/quick/talked").length, 1, "30 s from the start, not from the sound");
  // Its words come back as the whole sentence is heard: the idle time starts again from there.
  const heard = await talking();
  await heard.sound(0.3, 400);
  await heard.sound(0.005, 1300);
  const id = heard.sent("/quick/submit")[0].body.id;
  await heard.sound(0.005, 5000);
  await heard.event({ kind: "status", phase: "heard", id, text: "好" });
  await heard.sound(0.005, 27000);
  assert.equal(heard.sent("/quick/talked").length, 0, "under 30 s since its words");
  await heard.sound(0.005, 3500);
  assert.equal(heard.sent("/quick/talked").length, 1);
});

test("hands-free: the page keeps its microphone safe — the line to the shell broken or back after a break, or the page hidden, ends the listening", async () => {
  for (const how of ["broken", "reopened", "hidden"]) {
    const page = await talking();
    await page.sound(0.3, 800);
    if (how === "broken") await page.lineBroken();
    if (how === "reopened") {
      await page.lineOpen(); // the first open: as ever
      assert.equal(page.sent("/quick/talked").length, 0, "the first open is no break");
      await page.lineOpen();
    }
    if (how === "hidden") await page.hidden();
    assert.equal(page.sent("/quick/talked").length, 1, how);
    assert.equal(page.sent("/quick/submit").length, 0, `${how}: the sentence being said is thrown away`);
    assert.ok(page.audio.stopped >= 1, `${how}: the microphone closes`);
  }
});

test("hands-free: no 10 min cap any more (user 12-21) — speaking now and then keeps it on; only a 2 h safety cap ends it", async () => {
  const page = await rtTalking();
  const start = page.now;
  for (let i = 0; i < 200 && !page.sent("/quick/talked").length; i++) {
    await page.sound(0.3, 1000);
    await page.event({ kind: "status", phase: "answered", id: `${rtId(page)}.${i + 1}`, text: "好的" });
    await page.sound(0.005, 47000);
    if (page.now - start < 7_000_000) assert.equal(page.sent("/quick/talked").length, 0, `still on at ${Math.round((page.now - start) / 60000)} min`);
  }
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.ok(page.now - start >= 7_200_000 - 500 && page.now - start < 7_200_000 + 240_000, "at 2 h");
});

test("Esc in another app just after letting go takes back what was said, as the box's own Esc", async () => {
  const page = openPage();
  await page.event({ kind: "open" });
  await page.event({ kind: "press", at: page.now });
  await page.event({ kind: "hold" });
  await page.sound(0.3, 800);
  await page.event({ kind: "release" });
  const id = page.sent("/quick/submit").at(-1).body.id;
  await page.event({ kind: "status", phase: "started", id });
  await page.advance(500);
  await page.event({ kind: "stop" });
  assert.deepEqual(page.sent("/quick/stop").map((p) => p.body), [{ id, back: true }], "taken back, not stopped");
  // Past the 2 s: the shell's Esc stops the request.
  const more = await working();
  await more.page.advance(2500);
  await more.page.event({ kind: "stop" });
  assert.deepEqual(more.page.sent("/quick/stop").map((p) => p.body), [{ id: more.id }]);
});

test("a hold of a solo key voided by another key throws the recording away", async () => {
  const page = openPage();
  await page.event({ kind: "open" });
  await page.event({ kind: "press", at: page.now });
  await page.event({ kind: "hold" });
  await page.sound(0.3, 500);
  await page.event({ kind: "void" });
  await page.event({ kind: "release" });
  await page.advance(500);
  assert.equal(page.sent("/quick/submit").length, 0);
  assert.equal(page.$("note").textContent, "");
});

// ── words said into the input through the system's or an input method's own voice typing ──
// The event orders here are what the engines give (WebKit and Chromium):
//   typing:        keydown(key) → input insertText (each character)
//   pinyin:        keydown(229) → compositionstart → input insertCompositionText … keydown(229) → input insertFromComposition → compositionend
//   pinyin, a candidate clicked (WebKit): … → input deleteCompositionText (empty) → input insertFromComposition (no key) → compositionend
//   pinyin not shown in the input: keydown … (no input) → input insertText (no key of its own; a candidate clicked, Shift for the letters)
//   voice, pieces: input insertText / insertReplacementText (no keydown), one on the heels of the other
//   voice, marked: compositionstart → input insertCompositionText (growing, no keydown) … → compositionend
async function woken() {
  const page = openPage();
  await page.event({ kind: "open" });
  page.$("text").focus();
  return page;
}
const box = (page) => page.$("text");
/** Words put in with no key behind them (data: the piece; null for a replacement). */
async function said(page, words, inputType = "insertText", data) {
  const t = box(page);
  const before = t.value;
  t.value = words;
  t.fire("input", { inputType, data: data === undefined ? words.slice(before.length) : data });
  await page.advance(0);
}
/** A key and what it types, as the keyboard does it. */
async function typed(page, ch, inputType = "insertText") {
  const t = box(page);
  t.fire("keydown", { key: ch === "" ? "Backspace" : ch, keyCode: ch === "" ? 8 : 65 });
  t.value = ch === "" ? t.value.slice(0, -1) : t.value + ch;
  t.fire("input", { inputType: ch === "" ? "deleteContentBackward" : inputType, data: ch || null });
  await page.advance(30);
}
async function enter(page) {
  box(page).fire("keydown", { key: "Enter", keyCode: 13 });
  await page.advance(0);
}
const pieces = (page) => page.sent("/quick/partial").filter((p) => p.body.text).map((p) => p.body.text);
/** Voice typing: pieces 100 ms apart (the last one just put in). */
async function speak(page, ...parts) {
  for (let i = 0; i < parts.length; i++) {
    if (i) await page.advance(100);
    await said(page, parts[i]);
  }
}
/** Keys with no input of their own (an input method that shows nothing in the input). */
function keys(page, ...list) {
  for (const key of list) box(page).fire("keydown", { key, keyCode: 229 });
}

test("voice typing: pieces with no key, one on the heels of the other, go as what was heard so far, the whole input each time; 1.2 s still sends the sentence as the same request", async () => {
  const page = await woken();
  await said(page, "打开");
  assert.deepEqual(pieces(page), [], "one piece: not yet");
  await page.advance(100);
  await said(page, "打开微信");
  assert.deepEqual(pieces(page), ["打开微信"], "more on its heels: at once");
  await page.advance(100);
  await said(page, "打开微信给张三");
  await page.advance(100);
  await said(page, "打开微信给张三发");
  await page.advance(100);
  assert.deepEqual(pieces(page), ["打开微信", "打开微信给张三发"], "about one every 300 ms, the newest words");
  await page.advance(350);
  assert.deepEqual(pieces(page), ["打开微信", "打开微信给张三发", "打开微信给张三发"], "still for a while: the same words again (a pause, as Qiao's own listening has it)");
  await page.advance(1200 - 450 - 1);
  assert.equal(page.sent("/quick/submit").length, 0, "not before 1.2 s still");
  await page.advance(1);
  const sent = page.sent("/quick/submit");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.text, "打开微信给张三发");
  assert.equal(sent[0].body.said, true);
  const ids = new Set(page.sent("/quick/partial").map((p) => p.body.id));
  assert.deepEqual([...ids], [sent[0].body.id], "the pieces and the sentence are one request");
  assert.equal(box(page).value, "");
  await page.advance(3000);
  assert.equal(page.sent("/quick/submit").length, 1, "sent once");
});

test("voice typing: a composition going on is not the end; it clearing what it shows before its words is not an emptied input; its end is counted from", async () => {
  const page = await woken();
  const t = box(page);
  t.fire("compositionstart");
  await said(page, "打", "insertCompositionText", "打");
  assert.deepEqual(pieces(page), [], "one character: too little to tell");
  await said(page, "打开备忘", "insertCompositionText", "打开备忘");
  await page.advance(3000);
  assert.deepEqual(pieces(page), [], "one piece so far");
  await said(page, "打开备忘录", "insertCompositionText", "打开备忘录");
  assert.deepEqual(pieces(page), ["打开备忘录"]);
  await page.advance(3000);
  assert.equal(page.sent("/quick/submit").length, 0, "still composing: not sent");
  await said(page, "", "deleteCompositionText", null);
  await said(page, "打开备忘录。", "insertFromComposition", "打开备忘录。");
  t.fire("compositionend");
  await page.advance(1199);
  assert.equal(page.sent("/quick/submit").length, 0);
  await page.advance(1);
  const sent = page.sent("/quick/submit").at(-1).body;
  assert.equal(sent.text, "打开备忘录。");
  assert.ok(page.sent("/quick/partial").every((p) => !p.body.drop && p.body.id === sent.id), "one request all along, nothing dropped");
});

test("voice typing as a composition, called off (the input ends empty): voided, and what is typed next is a request of its own", async () => {
  const page = await woken();
  const t = box(page);
  t.fire("compositionstart");
  await said(page, "打开", "insertCompositionText", "打开");
  await page.advance(100);
  await said(page, "打开微信", "insertCompositionText", "打开微信");
  const pid = page.sent("/quick/partial")[0].body.id;
  await said(page, "", "deleteCompositionText", null);
  t.fire("compositionend");
  await page.advance(0);
  assert.equal(page.sent("/quick/partial").at(-1).body.drop, true);
  assert.equal(page.sent("/quick/partial").at(-1).body.id, pid);
  await page.advance(1500);
  await typed(page, "a");
  await typed(page, "b");
  await enter(page);
  const sent = page.sent("/quick/submit").at(-1).body;
  assert.equal(sent.text, "ab");
  assert.notEqual(sent.id, pid);
});

test("keys pressed in the empty input a while ago (an arrow, Esc), or before it was woken, do not keep voice typing from being told", async () => {
  const page = await woken();
  box(page).fire("keydown", { key: "ArrowLeft", keyCode: 37 });
  await page.advance(1000);
  await speak(page, "打开", "打开微信");
  assert.deepEqual(pieces(page), ["打开微信"], "a key over 1 s ago is not behind it");

  const other = await woken();
  box(other).fire("keydown", { key: "ArrowLeft", keyCode: 37 });
  await other.event({ kind: "open" });
  await speak(other, "打开", "打开微信");
  assert.deepEqual(pieces(other), ["打开微信"], "woken again: keys before do not count");
});

test("pinyin with a candidate clicked (WebKit: the composition clears, then its words come with no key): typing", async () => {
  const page = await woken();
  const t = box(page);
  t.fire("keydown", { key: "Process", keyCode: 229, isComposing: false });
  t.fire("compositionstart");
  await said(page, "da", "insertCompositionText", "da");
  t.fire("keydown", { key: "Process", keyCode: 229, isComposing: true });
  await said(page, "dakai", "insertCompositionText", "dakai");
  await page.advance(800);
  await said(page, "", "deleteCompositionText", null);
  await said(page, "打开", "insertFromComposition", "打开");
  t.fire("compositionend");
  await page.advance(3000);
  assert.equal(page.sent("/quick/partial").length, 0);
  assert.equal(page.sent("/quick/submit").length, 0);
  await enter(page);
  assert.equal(page.sent("/quick/submit").at(-1).body.text, "打开");
});

test("an input method that shows nothing in the input: keys, then its words with no key of their own (a candidate clicked, Shift for the letters): typing", async () => {
  const page = await woken();
  keys(page, "d", "a", "k", "a", "i");
  await page.advance(1500);
  await said(page, "打开");
  await page.advance(100);
  keys(page, "w", "e", "i");
  await page.advance(100);
  await said(page, "打开微信");
  await page.advance(3000);
  assert.equal(page.sent("/quick/partial").length, 0);
  assert.equal(page.sent("/quick/submit").length, 0);

  const other = await woken();
  keys(other, "h", "e", "l", "l", "o");
  box(other).fire("keydown", { key: "Shift", keyCode: 16, shiftKey: true });
  await said(other, "hello");
  await other.advance(80);
  keys(other, "w");
  box(other).fire("keydown", { key: "Shift", keyCode: 16, shiftKey: true });
  await said(other, "hello w");
  await other.advance(3000);
  assert.equal(other.sent("/quick/partial").length, 0, "letters put in with Shift are typed");
  assert.equal(other.sent("/quick/submit").length, 0);
});

test("one piece with nothing after it (a phrase from a panel, a link put in at once, a sentence dictated in one go): typing, sent at Enter", async () => {
  const page = await woken();
  await said(page, "https://example.com/a/b");
  await page.advance(3000);
  assert.equal(page.sent("/quick/partial").length, 0);
  assert.equal(page.sent("/quick/submit").length, 0);
  await said(page, "https://example.com/a/b 打开");
  await page.advance(3000);
  assert.equal(page.sent("/quick/partial").length, 0, "more long after: still typing");
  await enter(page);
  assert.equal(page.sent("/quick/submit").at(-1).body.said, undefined);
});

test("typing (keys, and pinyin with its keys) sends nothing early and nothing by itself; Enter sends it", async () => {
  const page = await woken();
  for (const ch of "abc") await typed(page, ch);
  const t = box(page);
  t.fire("keydown", { key: "Process", keyCode: 229, isComposing: true });
  t.fire("compositionstart");
  t.value = "abc da kai";
  t.fire("input", { inputType: "insertCompositionText", data: "da kai" });
  await page.advance(30);
  t.fire("keydown", { key: "Process", keyCode: 229, isComposing: true });
  t.value = "abc打开";
  t.fire("input", { inputType: "insertFromComposition", data: "打开" });
  t.fire("compositionend");
  await page.advance(3000);
  assert.equal(page.sent("/quick/partial").length, 0);
  assert.equal(page.sent("/quick/submit").length, 0);
  await enter(page);
  assert.equal(page.sent("/quick/submit").at(-1).body.text, "abc打开");
});

test("one character with no key (a symbol picked from a panel) is not speech; typed words before voice keep it typing", async () => {
  const page = await woken();
  await said(page, "★");
  await page.advance(3000);
  assert.equal(page.sent("/quick/partial").length, 0);
  assert.equal(page.sent("/quick/submit").length, 0);
  await typed(page, "a");
  await page.advance(300);
  await said(page, "★a打开微信");
  await page.advance(3000);
  assert.equal(page.sent("/quick/partial").length, 0, "the input holds typed words: unsure, typing");
  assert.equal(page.sent("/quick/submit").length, 0);
});

test("voice typing, then the user types or deletes: no sending by itself; Enter sends it as the same request", async () => {
  for (const ch of ["！", ""]) {
    const page = await woken();
    await speak(page, "打开微信", "打开微信给张三");
    await page.advance(200);
    await typed(page, ch);
    await page.advance(3000);
    assert.equal(page.sent("/quick/submit").length, 0, `after ${ch ? "typing" : "deleting"}: waits for Enter`);
    assert.deepEqual(pieces(page), ["打开微信给张三"], "and nothing more goes early");
    await enter(page);
    const sent = page.sent("/quick/submit");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.text, ch ? "打开微信给张三！" : "打开微信给张");
    assert.equal(sent[0].body.id, page.sent("/quick/partial")[0].body.id);
    assert.equal(sent[0].body.said, undefined, "changed by hand: typed words");
  }
});

test("said and done, then a key (an arrow, Home, Backspace) or a click in the input: typing takes over, nothing goes by itself", async () => {
  for (const act of ["ArrowLeft", "Home", "Backspace", "click"]) {
    const page = await woken();
    await speak(page, "打开微信", "打开微信给张三");
    await page.advance(1000);
    if (act === "click") box(page).fire("mousedown");
    else box(page).fire("keydown", { key: act, keyCode: 37 });
    await page.advance(3000);
    assert.equal(page.sent("/quick/submit").length, 0, `${act}: waits for Enter`);
    await enter(page);
    assert.equal(page.sent("/quick/submit").at(-1).body.id, page.sent("/quick/partial")[0].body.id, `${act}: the same request`);
  }
});

test("voice typing: Enter sends at once, once", async () => {
  const page = await woken();
  await speak(page, "打开", "打开微信");
  await page.advance(100);
  await enter(page);
  const sent = page.sent("/quick/submit");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.text, "打开微信");
  assert.equal(sent[0].body.said, true);
  assert.equal(sent[0].body.id, page.sent("/quick/partial")[0].body.id);
  await page.advance(3000);
  assert.equal(page.sent("/quick/submit").length, 1);
  assert.deepEqual(pieces(page), ["打开微信"]);
});

test("voice typing: a change of mind (words put in place of others) goes as the new whole input", async () => {
  const page = await woken();
  await speak(page, "打开", "打开微信");
  await page.advance(400);
  await said(page, "打开企业微信", "insertReplacementText", null);
  assert.deepEqual(pieces(page), ["打开微信", "打开企业微信"]);
  await page.advance(1200);
  assert.equal(page.sent("/quick/submit").at(-1).body.text, "打开企业微信");
});

test("voice typing: Esc keeps the words in the input, unsent, and voids what went early; the input emptied voids it too", async () => {
  const page = await woken();
  await speak(page, "打开", "打开微信");
  await page.key("Escape");
  await page.advance(3000);
  assert.equal(page.sent("/quick/submit").length, 0);
  assert.equal(page.sent("/quick/hide").length, 0, "the box stays");
  assert.equal(box(page).value, "打开微信");
  const drop = page.sent("/quick/partial").at(-1).body;
  assert.equal(drop.drop, true);
  assert.equal(drop.id, page.sent("/quick/partial")[0].body.id);

  const other = await woken();
  await speak(other, "打开", "打开微信");
  await said(other, "", "deleteContentBackward", null);
  await other.advance(3000);
  assert.equal(other.sent("/quick/submit").length, 0);
  assert.equal(other.sent("/quick/partial").at(-1).body.drop, true);
});

test("voice typing while a request is worked on goes in as more words for it, the same way", async () => {
  const { page } = await working();
  await page.advance(300);
  box(page).focus();
  await speak(page, "改成", "改成发给李四");
  await page.advance(1200);
  const sent = page.sent("/quick/submit").at(-1).body;
  assert.equal(sent.text, "改成发给李四");
  assert.equal(sent.id, page.sent("/quick/partial").at(-1).body.id);
});

test("voice typing, then Qiao's own listening: the words stay as typed and what went early is voided; Esc then is the recording's", async () => {
  const page = await woken();
  await speak(page, "打开", "打开微信");
  const pid = page.sent("/quick/partial")[0].body.id;
  await page.event({ kind: "press", at: page.now });
  await page.event({ kind: "hold" });
  const drop = page.sent("/quick/partial").find((p) => p.body.drop);
  assert.equal(drop?.body.id, pid, "the early words are voided");
  assert.equal(box(page).value, "打开微信");
  await page.sound(0.3, 800);
  await page.key("Escape");
  const sent = page.sent("/quick/submit");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.fill, true, "Esc fills what was heard into the input");
  await page.advance(3000);
  assert.equal(page.sent("/quick/submit").length, 1, "the typed words do not go by themselves");
});

test("voice typing: still while something else is being sent, it tries once more after as long again", async () => {
  const { page, id } = await working();
  await page.advance(300);
  box(page).focus();
  await page.event({ kind: "status", phase: "hearing", id });
  await speak(page, "改成", "改成发给李四");
  await page.advance(1200);
  assert.equal(page.sent("/quick/submit").length, 1, "busy: not yet");
  await page.event({ kind: "status", phase: "steered", id, text: "x" });
  await page.advance(1200);
  const sent = page.sent("/quick/submit");
  assert.equal(sent.length, 2);
  assert.equal(sent[1].body.text, "改成发给李四");
});

test("voice typing: losing the keyboard while words are said into the input (an app came to the front) keeps the box and the words; the shell is asked whether the user left (and takes the keyboard back if not); without the keyboard the words wait for Enter, with it back they go once still", async () => {
  const page = await woken();
  page.replies["/quick/away"] = { clicked: false };
  await speak(page, "打开", "打开微信");
  await page.away();
  assert.equal(page.sent("/quick/away").length, 1, "the shell is asked");
  await page.advance(200);
  assert.equal(page.sent("/quick/hide").length, 0, "the box stays");
  assert.equal(box(page).value, "打开微信");
  await page.advance(1200);
  assert.equal(page.sent("/quick/submit").length, 0, "no keyboard: not sent by itself");
  assert.equal(box(page).value, "打开微信", "the words wait in the input");
  // the shell took the keyboard back: the input method goes on writing into the box
  await page.back();
  await said(page, "打开微信给张三");
  await page.advance(1200);
  const sent = page.sent("/quick/submit");
  assert.equal(sent.length, 1, "the words go by themselves once still");
  assert.equal(sent[0].body.text, "打开微信给张三");
  assert.equal(sent[0].body.said, true);

  // Just after a key-less piece (mode not settled yet, or typed before): kept for a moment too.
  const one = await woken();
  one.replies["/quick/away"] = { clicked: false };
  await said(one, "打开微信");
  await one.away();
  await one.advance(200);
  assert.equal(one.sent("/quick/hide").length, 0);
  assert.equal(box(one).value, "打开微信");
});

test("voice typing: a click away or ⌘Tab (the shell saw it) closes the box as ever; so does no answer from the shell", async () => {
  const page = await woken();
  page.replies["/quick/away"] = { clicked: true };
  await speak(page, "打开", "打开微信");
  await page.away();
  await page.advance(200);
  assert.equal(page.sent("/quick/hide").length, 1);

  const old = await woken(); // a shell without the call (204, no body)
  await speak(old, "打开", "打开微信");
  await old.away();
  await old.advance(200);
  assert.equal(old.sent("/quick/hide").length, 1);
});

test("idle with nothing said into the input (or typed words): losing the keyboard closes the box at once, the shell not asked", async () => {
  const page = await woken();
  page.replies["/quick/away"] = { clicked: false };
  await page.away();
  await page.advance(200);
  assert.equal(page.sent("/quick/hide").length, 1);
  assert.equal(page.sent("/quick/away").length, 0);

  const typing = await woken();
  typing.replies["/quick/away"] = { clicked: false };
  for (const ch of "打开微信") await typed(typing, ch);
  await typing.away();
  await typing.advance(200);
  assert.equal(typing.sent("/quick/hide").length, 1);
  assert.equal(typing.sent("/quick/away").length, 0);
});

// ── hands-free, heard as it is said (on unless QIAO_QUICK_REALTIME=0) ──

/** Listening hands-free with the switch on, the room measured (quiet). */
async function rtTalking(opts = {}) {
  const page = openPage({ rt: true, ...opts });
  await page.event({ kind: "open" });
  await page.event({ kind: "tap" });
  await page.event({ kind: "talk", id: "1" });
  await page.sound(0.005, 340);
  return page;
}
const pcmOf = (page, op) => page.sent("/quick/pcm").filter((p) => new URLSearchParams(p.query).get("op") === op);
const samples = (page) => pcmOf(page, "audio").reduce((n, p) => n + p.raw.byteLength / 2, 0);
const rtId = (page) => new URLSearchParams(pcmOf(page, "start")[0].query).get("id");

test("heard as it is said: switch off — nothing goes to /quick/pcm, the sentences are cut here as ever", async () => {
  const page = await talking();
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  assert.equal(page.sent("/quick/pcm").length, 0);
  assert.equal(page.sent("/quick/submit").length, 1);
  assert.ok(!page.sent("/quick/submit")[0].body.held, "cut here: not waited for");
  assert.ok(page.sent("/quick/partial").length > 0);
});

test("heard as it is said: nothing sent while nobody speaks; speech goes with 0.3 s before it and 0.4 s after (only speech goes up; the plugin adds the quiet to end a sentence); no cuts, no pieces here", async () => {
  const page = await rtTalking();
  assert.equal(pcmOf(page, "start").length, 1, "the plugin is told at the start");
  await page.sound(0.005, 3000);
  assert.equal(pcmOf(page, "audio").length, 0, "the room alone: not a byte");
  await page.sound(0.3, 1000);
  assert.ok(pcmOf(page, "audio").length > 0);
  await page.sound(0.005, 4000);
  const n = samples(page);
  // lead 0.3 s (a buffer more at most) + 1 s of speech + 0.4 s after, at 16 kHz
  assert.ok(n >= 16000 * 1.65 && n <= 16000 * 1.95, `samples sent: ${n}`);
  const before = pcmOf(page, "audio").length;
  await page.sound(0.005, 5000);
  assert.equal(pcmOf(page, "audio").length, before, "quiet again: nothing more");
  for (const p of pcmOf(page, "audio")) {
    const v = new Int16Array(p.raw);
    assert.ok(v.length > 0 && v.length <= 32000);
  }
  assert.equal(page.sent("/quick/submit").length, 0, "the plugin cuts the sentences");
  assert.equal(page.sent("/quick/partial").length, 0);
  assert.equal(page.$("bars").className, "on");
});

test("heard as it is said: the words show as they come, just the user's own; a sentence handed over is this page's — its end holds while listening", async () => {
  const page = await rtTalking();
  const id = rtId(page);
  await page.sound(0.3, 600);
  await page.event({ kind: "status", phase: "talk-words", id, text: "打开备忘录" });
  assert.equal(page.$("note").textContent.replace(/\u200e/g, ""), "打开备忘录");
  await page.event({ kind: "status", phase: "talk-words", id: "other", text: "别的" });
  assert.equal(page.$("note").textContent.replace(/\u200e/g, ""), "打开备忘录", "another listening's words are not these");
  const sid = `${id}.1`;
  await page.event({ kind: "status", phase: "talk-said", id: sid, text: "打开备忘录。" });
  await page.event({ kind: "status", phase: "started", id: sid, text: "打开备忘录。" });
  assert.ok(page.$("stop").classList.contains("show"), "the stop button for it");
  await page.event({ kind: "status", phase: "done", id: sid, reply: "开好了" });
  assert.ok(!page.$("note").textContent.includes("做完了"));
  assert.equal(page.$("bars").className, "on", "still listening");
  // A stranger's sentence (not this page's listening) is not taken as this page's.
  await page.event({ kind: "status", phase: "talk-said", id: "zz.1", text: "x" });
  assert.equal(page.sent("/quick/submit").length, 0);
});

test("heard as it is said: the plugin says local — from there on the sentences are cut here, nothing more to /quick/pcm", async () => {
  const page = await rtTalking();
  await page.event({ kind: "status", phase: "talk-local", id: rtId(page) });
  const sent = page.sent("/quick/pcm").length;
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  assert.equal(page.sent("/quick/pcm").length, sent);
  assert.equal(page.sent("/quick/submit").length, 1, "cut and sent the local way");
  assert.equal(page.sent("/quick/submit")[0].body.talk, true);
});

test("heard as it is said: the shell has no listener (start refused) — the local way at once, nothing shown about it", async () => {
  const page = await rtTalking({ refuse: { "/quick/pcm": 503 } });
  await page.sound(0.3, 1000);
  await page.sound(0.005, 1300);
  assert.equal(page.sent("/quick/submit").length, 1);
  assert.equal(page.$("say").textContent, "");
});

test("heard as it is said: the key ends it — the plugin is told to finish the sentence (flush), nothing sent from here; Esc ends it without", async () => {
  const page = await rtTalking();
  await page.sound(0.3, 800);
  await page.event({ kind: "talk-end" });
  const end = pcmOf(page, "end");
  assert.equal(end.length, 1);
  assert.equal(new URLSearchParams(end[0].query).get("flush"), "1");
  assert.equal(page.sent("/quick/submit").length, 0);
  assert.ok(page.audio.stopped >= 1, "the microphone closes");
  // The sentence comes after listening ended: still this page's.
  const sid = `${rtId(page)}.1`;
  await page.event({ kind: "status", phase: "talk-said", id: sid, text: "打开备忘录" });
  await page.event({ kind: "status", phase: "started", id: sid, text: "打开备忘录" });
  assert.equal(page.$("note").textContent, "打开备忘录");

  const esc = await rtTalking();
  await esc.sound(0.3, 500);
  await esc.key("Escape");
  const end2 = pcmOf(esc, "end");
  assert.equal(end2.length, 1);
  assert.equal(new URLSearchParams(end2[0].query).get("flush"), null);
  assert.equal(esc.sent("/quick/submit").length, 0);
});

test("heard as it is said: 1 min with nobody speaking ends the listening (user 12-23); its last 10 s the mic button dims, speaking then starts the count again", async () => {
  const page = await rtTalking();
  await page.sound(0.005, 31000);
  assert.equal(pcmOf(page, "end").length, 0, "not at 30 s any more");
  await page.sound(0.005, 60000 - 31000 - 10000 + 500);
  assert.ok(page.$("mic").classList.contains("dim"), "the last 10 s: dimmed");
  assert.equal(page.$("note").textContent, "没听到说话，快要停了");
  assert.equal(pcmOf(page, "end").length, 0);
  await page.sound(0.3, 1000);
  await page.event({ kind: "status", phase: "answered", id: `${rtId(page)}.1`, text: "好的" });
  await page.sound(0.005, 600);
  assert.ok(!page.$("mic").classList.contains("dim"), "spoke: bright again");
  assert.equal(page.$("note").textContent, "一直在听…");
  await page.sound(0.005, 50000);
  assert.equal(pcmOf(page, "end").length, 0, "counted from the speech");
  await page.sound(0.005, 11000);
  assert.equal(pcmOf(page, "end").length, 1);
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.ok(!page.$("mic").classList.contains("dim"));
  assert.equal(page.sent("/quick/submit").length, 0);
});

const wavMs = (b64) => ((Buffer.from(b64, "base64").length - 44) / 2 / 16);

test("listening with others talking near it: over 1 min after the last sentence said to Qiao (within 30 s more while someone speaks); what is worked on is not counted", async () => {
  const page = await rtTalking();
  const others = async (ms) => {
    for (let t = 0; t < ms && !page.sent("/quick/talked").length; t += 4000) {
      await page.sound(0.3, 3000);
      await page.event({ kind: "status", phase: "talk-words", id: rtId(page), text: "明天几点开会" });
      await page.event({ kind: "status", phase: "talk-said", id: `${rtId(page)}.${++said}`, text: "明天几点开会" });
      await page.event({ kind: "status", phase: "dropped", id: `${rtId(page)}.${said}` });
      await page.sound(0.3, 1000);
    }
  };
  let said = 0;
  await others(40000);
  await page.event({ kind: "status", phase: "started", id: `${rtId(page)}.1000`, text: "打开备忘录" });
  await others(400000);
  assert.equal(page.sent("/quick/talked").length, 0, "worked on: not counted");
  await page.event({ kind: "status", phase: "done", id: `${rtId(page)}.1000`, text: "打开了" });
  const over = page.now;
  await others(50000);
  assert.equal(page.sent("/quick/talked").length, 0);
  await others(60000);
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.ok(page.now - over >= 60000 && page.now - over <= 96000, `${page.now - over}`);
  // The one being said right then (the user, maybe) is finished and judged, not thrown away.
  assert.ok(new URLSearchParams(pcmOf(page, "end")[0].query).get("flush"));
});

test("listening with others talking near it: its last 10 s dim the mic button and say 快要停了; said to Qiao then, it goes on", async () => {
  const page = await rtTalking();
  const talkOn = async (ms) => { for (const end = page.now + ms; page.now < end;) { await page.sound(0.3, 1000); await page.event({ kind: "status", phase: "talk-words", id: rtId(page), text: "明天几点开会" }); } };
  await talkOn(45000);
  assert.ok(!page.$("mic").classList.contains("dim"));
  await talkOn(8000);
  assert.ok(page.$("mic").classList.contains("dim"));
  assert.match(page.$("note").textContent, /明天几点开会/, "the words just heard first");
  await page.sound(0.3, 1700);
  assert.equal(page.$("note").textContent, "快要停了", "no new words: that it is about to end");
  assert.ok(page.$("mic").classList.contains("dim"));
  await page.event({ kind: "status", phase: "answered", id: `${rtId(page)}.1`, text: "好的" });
  await talkOn(40000);
  assert.ok(!page.$("mic").classList.contains("dim"));
  assert.notEqual(page.$("note").textContent, "快要停了");
  assert.equal(page.sent("/quick/talked").length, 0);
});

test("said to stop listening, begun while it was being said: that round is not something worked on — the box goes too", async () => {
  const page = await rtTalking();
  const id = rtId(page);
  await page.sound(0.3, 1000);
  await page.event({ kind: "status", phase: "talk-said", id: `${id}.1`, text: "不用听了" });
  await page.event({ kind: "status", phase: "started", id: `${id}.1`, text: "不用听了" });
  await page.event(said停(`${id}.1`, { stopped: "end" }));
  assert.equal(page.sent("/quick/talked").length, 1);
  await page.event({ kind: "status", phase: "talk-over", id });
  await page.advance(1500);
  assert.equal(page.sent("/quick/hide").length, 1);
});

test("heard as it is said: each post says how much of it was speech (v, ms)", async () => {
  const page = await rtTalking();
  await page.sound(0.3, 1000);
  await page.sound(0.005, 2000);
  const v = pcmOf(page, "audio").reduce((n, p) => n + Number(new URLSearchParams(p.query).get("v") || 0), 0);
  assert.ok(v >= 900 && v <= 1150, `speech said to be ${v} ms`);
});

test("heard as it is said: ended by the key — the recording is kept until the plugin says; talk-over: nothing sent from here, the box stops waiting", async () => {
  const page = await rtTalking();
  const id = rtId(page);
  await page.sound(0.3, 800);
  await page.event({ kind: "talk-end" });
  assert.ok(page.audio.stopped >= 1, "the microphone closes at once");
  assert.equal(page.$("note").textContent, "在识别…", "waits for the last sentence");
  await page.event({ kind: "status", phase: "talk-over", id });
  assert.equal(page.$("note").textContent, "");
  await page.advance(20000);
  assert.equal(page.sent("/quick/submit").length, 0, "nothing sent from here");
});

test("heard as it is said: ended by the key, the plugin leaves the last sentence to the page (talk-local) — sent from here as a sentence cut from listening; Esc within 2 s takes it back", async () => {
  const page = await rtTalking();
  const id = rtId(page);
  await page.sound(0.3, 1500);
  await page.event({ kind: "talk-end" });
  await page.advance(300);
  await page.event({ kind: "status", phase: "talk-local", id, ms: 1500 });
  const sub = page.sent("/quick/submit");
  assert.equal(sub.length, 1);
  assert.equal(sub[0].body.talk, true);
  assert.ok(wavMs(sub[0].body.audio) >= 1400, "the sentence whole");
  await page.key("Escape");
  const back = page.sent("/quick/stop");
  assert.deepEqual(back.at(-1).body, { id: sub[0].body.id, back: true });
});

test("heard as it is said: the plugin never says — after a while the last sentence is sent from here", async () => {
  const page = await rtTalking();
  await page.sound(0.3, 800);
  await page.event({ kind: "talk-end" });
  assert.equal(page.sent("/quick/submit").length, 0);
  await page.advance(13000);
  assert.equal(page.sent("/quick/submit").length, 1);
});

test("heard as it is said: Esc right after the key, before the plugin says — the sentence handed over there goes back into the input", async () => {
  const page = await rtTalking();
  const id = rtId(page);
  await page.sound(0.3, 800);
  await page.event({ kind: "talk-end" });
  await page.advance(200);
  await page.key("Escape");
  const sid = `${id}.1`;
  await page.event({ kind: "status", phase: "talk-said", id: sid, text: "打开备忘录" });
  assert.deepEqual(page.sent("/quick/stop").at(-1).body, { id: sid, back: true });
  await page.event({ kind: "status", phase: "talk-over", id });
  assert.equal(page.sent("/quick/submit").length, 0);
  // Left to the page instead: heard into the input, not sent.
  const p2 = await rtTalking();
  await p2.sound(0.3, 800);
  await p2.event({ kind: "talk-end" });
  await p2.key("Escape");
  await p2.event({ kind: "status", phase: "talk-local", id: rtId(p2), ms: 800 });
  const sub = p2.sent("/quick/submit");
  assert.equal(sub.length, 1);
  assert.equal(sub[0].body.fill, true);
});

test("heard as it is said: the plugin says local while listening, with what nobody took up (ms) — only that last part is cut here, nothing twice", async () => {
  async function run(ms) {
    const page = await rtTalking();
    await page.sound(0.3, 3000);
    await page.event({ kind: "status", phase: "talk-local", id: rtId(page), ...(ms === undefined ? {} : { ms }) });
    await page.sound(0.3, 200);
    await page.sound(0.005, 1500);
    const sub = page.sent("/quick/submit");
    assert.equal(sub.length, 1);
    return wavMs(sub[0].body.audio);
  }
  const all = await run(undefined);
  const tail = await run(600);
  assert.ok(all >= 3000, `all kept: ${all}`);
  assert.ok(tail < 2400 && tail >= 900, `only the tail: ${tail}`);
});

test("heard as it is said: a /quick/pcm post fails midway — the local way from there, the sentence cut here", async () => {
  const refuse = {};
  const page = await rtTalking({ refuse });
  await page.sound(0.3, 400);
  const before = pcmOf(page, "audio").length;
  assert.ok(before > 0);
  refuse["/quick/pcm"] = 503;
  await page.sound(0.3, 600);
  const after = page.sent("/quick/pcm").length;
  await page.sound(0.3, 300);
  await page.sound(0.005, 1500);
  assert.ok(page.sent("/quick/pcm").length <= after + 1, "no more sound posted");
  assert.equal(page.sent("/quick/submit").length, 1, "cut and sent the local way");
  assert.equal(page.$("say").textContent, "");
});

test("heard as it is said: ended by the key twice in a row — each listening's recording is kept apart; the first one's late word is still known, nothing sent twice or 12 s late", async () => {
  const page = await rtTalking();
  const a = rtId(page);
  await page.sound(0.3, 1200);
  await page.event({ kind: "talk-end" });
  await page.event({ kind: "tap" });
  await page.event({ kind: "talk", id: "2" });
  await page.sound(0.005, 340);
  const b = new URLSearchParams(pcmOf(page, "start")[1].query).get("id");
  assert.notEqual(a, b);
  await page.sound(0.3, 900);
  await page.event({ kind: "talk-end" });
  // The plugin, starting b, leaves a's last sentence to the page; b's comes over there.
  await page.event({ kind: "status", phase: "talk-local", id: a, ms: 1200 });
  let sub = page.sent("/quick/submit");
  assert.equal(sub.length, 1, "a's sentence sent from here once");
  assert.ok(wavMs(sub[0].body.audio) >= 1100);
  await page.event({ kind: "status", phase: "talk-said", id: `${b}.1`, text: "打开备忘录" });
  await page.event({ kind: "status", phase: "talk-over", id: b });
  await page.advance(20000);
  sub = page.sent("/quick/submit");
  assert.equal(sub.length, 1, "neither sent again later");
});

test("heard as it is said: ended by the key, the end refused by the shell (the plugin reloading) — sent from here at once, not 12 s later", async () => {
  const refuse = {};
  const page = await rtTalking({ refuse });
  await page.sound(0.3, 900);
  refuse["/quick/pcm"] = 503;
  await page.event({ kind: "talk-end" });
  await page.advance(50);
  const sub = page.sent("/quick/submit");
  assert.equal(sub.length, 1);
  assert.equal(sub[0].body.talk, true);
  assert.ok(wavMs(sub[0].body.audio) >= 800, "all that was kept");
  await page.advance(20000);
  assert.equal(page.sent("/quick/submit").length, 1);
});

test("heard as it is said: ended by the key, the plugin did not know that listening (talk-local with no ms) — all that was kept is sent from here", async () => {
  const page = await rtTalking();
  const id = rtId(page);
  await page.sound(0.3, 2500);
  await page.event({ kind: "talk-end" });
  await page.event({ kind: "status", phase: "talk-local", id });
  const sub = page.sent("/quick/submit");
  assert.equal(sub.length, 1);
  assert.ok(wavMs(sub[0].body.audio) >= 2400, "the whole of it");
  assert.ok(!sub[0].body.held, "left to the page: not waited for");
});

test("held down, heard as it is said: the sound goes to /quick/pcm under the recording's own id (hold), no pieces to /quick/partial; let go — the end with flush, the recording sent as ever under that id", async () => {
  const page = openPage({ rt: true });
  await page.event({ kind: "open" });
  await page.event({ kind: "press", at: page.now });
  await page.event({ kind: "hold" });
  await page.sound(0.3, 1200);
  const start = pcmOf(page, "start");
  assert.equal(start.length, 1);
  const q = new URLSearchParams(start[0].query);
  assert.equal(q.get("hold"), "1");
  assert.ok(samples(page) > 0, "the sound goes as it is said");
  assert.equal(page.sent("/quick/partial").length, 0, "no pieces heard here");
  await page.event({ kind: "release" });
  await page.advance(50);
  const end = pcmOf(page, "end");
  assert.equal(end.length, 1);
  assert.equal(new URLSearchParams(end[0].query).get("flush"), "1");
  const sub = page.sent("/quick/submit");
  assert.equal(sub.length, 1);
  assert.equal(sub[0].body.id, q.get("id"), "one request: the words heard come back under its id");
  assert.ok(sub[0].body.audio, "the recording goes too (heard the old way if the words do not come)");
  assert.equal(sub[0].body.held, true, "the plugin waits for the words heard as it was said");
});

test("held down, the line refused (503) — pieces heard here again, as without it", async () => {
  const page = openPage({ rt: true, refuse: { "/quick/pcm": 503 } });
  await page.event({ kind: "open" });
  await page.event({ kind: "press", at: page.now });
  await page.event({ kind: "hold" });
  await page.sound(0.3, 1500);
  assert.ok(page.sent("/quick/partial").length > 0);
  await page.event({ kind: "release" });
  const sub = page.sent("/quick/submit");
  assert.equal(sub.length, 1);
  assert.ok(!sub[0].body.held, "not heard that way: nothing to wait for");
});

test("held down and let go too short — the end without flush (thrown away)", async () => {
  const page = openPage({ rt: true });
  await page.event({ kind: "open" });
  await page.event({ kind: "press", at: page.now });
  await page.event({ kind: "hold" });
  await page.sound(0.3, 200);
  await page.event({ kind: "release" });
  await page.advance(50);
  const end = pcmOf(page, "end");
  assert.equal(end.length, 1);
  assert.equal(new URLSearchParams(end[0].query).get("flush"), null);
  assert.equal(page.sent("/quick/submit").length, 0);
});

test("heard as it is said: a sentence of the listening ended by the key was handed over, then talk-local with no ms — not all of it again", async () => {
  const page = await rtTalking();
  const id = rtId(page);
  await page.sound(0.3, 2500);
  await page.event({ kind: "talk-end" });
  await page.event({ kind: "status", phase: "talk-said", id: `${id}.1`, text: "打开备忘录" });
  await page.event({ kind: "status", phase: "talk-local", id });
  assert.equal(page.sent("/quick/submit").length, 0, "that sentence went there; not twice");
});

test("no way to hear (failed with voiceOff) — quiet: no words shown, the mic button hidden, the key does nothing for 60 s; voice-on or words heard open it at once", async () => {
  const page = openPage();
  await page.event({ kind: "open" });
  await page.event({ kind: "press", at: page.now });
  await page.event({ kind: "hold" });
  await page.sound(0.3, 800);
  await page.event({ kind: "release" });
  const id = page.sent("/quick/submit").at(-1).body.id;
  await page.event({ kind: "status", phase: "failed", id, error: "", voiceOff: true });
  assert.equal(page.$("bubble").textContent, "");
  assert.equal(page.$("mic").style.display, "none");
  await page.event({ kind: "press", at: page.now });
  await page.event({ kind: "hold" });
  await page.sound(0.3, 800);
  await page.event({ kind: "release" });
  assert.equal(page.sent("/quick/submit").length, 1, "nothing recorded");
  assert.ok(!page.$("mic").classList.contains("on"));
  await page.advance(60000 + 10);
  assert.equal(page.$("mic").style.display, "");
  await page.event({ kind: "status", phase: "failed", id, error: "", voiceOff: true });
  assert.equal(page.$("mic").style.display, "none");
  await page.event({ kind: "status", phase: "voice-on", id: "" });
  assert.equal(page.$("mic").style.display, "", "signed in again");
  await page.event({ kind: "status", phase: "failed", id, error: "", voiceOff: true });
  await page.event({ kind: "status", phase: "heard", id: "x", text: "打开微信" });
  assert.equal(page.$("mic").style.display, "", "something was heard");
});

test("today's voice used up (voiceOff with voiceOffMs) — locked for that long, not the usual 60 s", async () => {
  const page = openPage();
  await page.event({ kind: "open" });
  await page.event({ kind: "status", phase: "failed", id: "x", error: "", voiceOff: true, voiceOffMs: 3 * 3600000 });
  assert.equal(page.$("mic").style.display, "none");
  await page.advance(60000 + 10);
  assert.equal(page.$("mic").style.display, "none", "still locked after a minute");
  await page.advance(3 * 3600000);
  assert.equal(page.$("mic").style.display, "");
});

test("today's voice used up with words (voiceOff + error) — shown as a failure; pressing again meanwhile shows only it, nothing recorded", async () => {
  const page = openPage();
  await page.event({ kind: "open" });
  const say = "语音识别用完，请使用键盘输入吧";
  await page.event({ kind: "status", phase: "failed", id: "x", error: say, voiceOff: true, voiceOffMs: 3600000 });
  assert.equal(page.$("say").textContent, say);
  assert.equal(page.$("say").className, "err");
  await page.advance(20000);
  await page.event({ kind: "open" });
  await page.event({ kind: "press", at: page.now });
  await page.event({ kind: "hold" });
  await page.sound(0.3, 800);
  await page.event({ kind: "release" });
  assert.equal(page.sent("/quick/submit").length, 0, "nothing recorded");
  assert.equal(page.$("say").textContent, say, "only the notice again");
  await page.advance(3600000);
  await page.event({ kind: "open" });
  assert.equal(page.$("mic").style.display, "");
});

test("heard as it is said: a long quiet while something is worked on (or runs on in the background) does not end the listening; 1 min after it is over does", async () => {
  const page = await rtTalking();
  await page.event({ kind: "status", phase: "started", id: rtId(page), text: "打开备忘录" });
  await page.sound(0.005, 400000);
  assert.equal(pcmOf(page, "end").length, 0, "worked on: still listening");
  assert.ok(!page.$("mic").classList.contains("dim"));
  await page.event({ kind: "status", phase: "background", id: rtId(page) });
  await page.sound(0.005, 400000);
  assert.equal(pcmOf(page, "end").length, 0, "running on in the background: still listening");
  await page.event({ kind: "status", phase: "background-end", id: rtId(page) });
  await page.sound(0.005, 55000);
  assert.equal(pcmOf(page, "end").length, 0);
  await page.sound(0.005, 6000);
  assert.equal(pcmOf(page, "end").length, 1, "1 min after it is over");
});

test("what was paused for something else is not shown (用户 12-22): nothing above the input, and the box closes by itself after the card", async () => {
  const { page, id } = await working();
  const third = await page.send("把字体调大");
  await page.event({ kind: "status", phase: "started", id: third, text: "把字体调大" });
  await page.event({ kind: "status", phase: "done", id: third, reply: "调好了" });
  await page.event({ kind: "status", phase: "resumable", id, text: "打开备忘录", session: "s1" });
  assert.ok(!SOURCE.includes('id="paused"'));
  assert.doesNotMatch(page.$("say").textContent + page.$("rsay").textContent, /打开备忘录/);
  await page.advance(60_000);
  assert.ok(page.sent("/quick/hide").length > 0, "the box is not kept for it");
  await page.event({ kind: "status", phase: "resume-gone", id });
});

test("paused after its card came out early (复审 6c3ab104e 3): the card says 还没做完, not 做完了", async () => {
  const { page, id } = await working();
  await page.event({ kind: "status", phase: "done", id, reply: "已在微信发出", early: true, session: "s1" });
  assert.ok(page.$("pill").classList.contains("result"));
  assert.equal(page.$("rsay").textContent, "已在微信发出");
  await page.event({ kind: "status", phase: "paused", id, text: "打开备忘录", session: "s1" });
  assert.equal(page.$("rsay").textContent, "「打开备忘录」还没做完");
  assert.ok(page.$("rhead").classList.contains("stop"));
});

test("two requests at once (复审 6): each keeps its own — A's end, while B is worked on, goes in the bubble and leaves B's work line and stop button, and does not close the box", async () => {
  const { page, id } = await working();
  const b = await page.send("声音调小一点");
  await page.event({ kind: "status", phase: "started", id: b, text: "声音调小一点" });
  assert.equal(page.$("note").textContent, "声音调小一点");
  await page.event({ kind: "status", phase: "done", id, reply: "备忘录打开了" });
  assert.equal(page.$("note").textContent, "声音调小一点", "B's line stays");
  assert.ok(page.$("stop").classList.contains("show"), "B can still be stopped");
  assert.ok(!page.$("pill").classList.contains("result"), "no card over B");
  assert.match(page.$("say").textContent, /备忘录打开了/);
  await page.advance(60_000);
  assert.equal(page.sent("/quick/hide").length, 0, "A's end does not close the box while B runs");
  // B's own end ends it as usual
  await page.event({ kind: "status", phase: "done", id: b, reply: "调好了" });
  assert.ok(!page.$("stop").classList.contains("show"));
});

test("held: the double-tap line shows above while listening, gone on release; shown: the box springs up", async () => {
  const page = openPage();
  await page.event({ kind: "shown" });
  assert.ok(page.$("wrap").classList.contains("enter"));
  await page.event({ kind: "press" });
  await page.event({ kind: "hold", text: "松手后再按一下，可以持续录音" });
  assert.equal(page.$("say").textContent, "松手后再按一下，可以持续录音");
  assert.ok(page.$("bubble").classList.contains("show"));
  await page.event({ kind: "release" });
  assert.notEqual(page.$("say").textContent, "松手后再按一下，可以持续录音");
  // Voided (another key): gone too. Without a line, none.
  await page.event({ kind: "press" });
  await page.event({ kind: "hold", text: "松手后再按一下，可以持续录音" });
  await page.event({ kind: "void" });
  assert.ok(!page.$("bubble").classList.contains("show"));
  await page.event({ kind: "press" });
  await page.event({ kind: "hold" });
  assert.ok(!page.$("bubble").classList.contains("show"));
});

test("fill: words said before go in the input, not sent; not over a recording", async () => {
  const page = openPage();
  await page.event({ kind: "open" });
  await page.event({ kind: "fill", text: "打开微信" });
  assert.equal(page.$("text").value, "打开微信");
  assert.equal(page.sent("/quick/submit").length, 0);
  await page.event({ kind: "press" });
  await page.event({ kind: "hold" });
  await page.event({ kind: "fill", text: "关掉微信" });
  assert.equal(page.$("text").value, "打开微信");
});

test("held down on a quiet microphone: words heard as it was said — sent; none heard — nothing said about it, its level logged", async () => {
  const page = openPage({ rt: true });
  await page.event({ kind: "open" });
  await page.event({ kind: "press", at: page.now });
  await page.event({ kind: "hold" });
  await page.sound(0.008, 1200);
  const id = new URLSearchParams(pcmOf(page, "start")[0].query).get("id");
  await page.event({ kind: "status", phase: "partial", id, text: "打开微信" });
  await page.event({ kind: "release" });
  await page.advance(50);
  assert.equal(new URLSearchParams(pcmOf(page, "end")[0].query).get("flush"), "1");
  assert.equal(page.sent("/quick/submit").length, 1);
  assert.equal(page.sent("/quick/submit")[0].body.held, true);

  const none = openPage({ rt: true });
  await none.event({ kind: "open" });
  await none.event({ kind: "press", at: none.now });
  await none.event({ kind: "hold" });
  await none.sound(0.008, 1200);
  await none.event({ kind: "release" });
  assert.equal(none.sent("/quick/submit").length, 0);
  assert.equal(none.$("note").textContent + none.$("say").textContent, "", "no word about it");
  assert.equal(none.sent("/quick/micnote").at(-1).body.zeros, 80);
});

/** A hold too short to be anything. */
async function tooShort(focused) {
  const page = openPage();
  await page.event({ kind: "open" });
  await page.event({ kind: "press", at: page.now });
  await page.event({ kind: "hold" });
  if (!focused) await page.away();
  await page.sound(0.3, 200);
  await page.event({ kind: "release" });
  assert.equal(page.$("note").textContent + page.$("say").textContent, "", "no word about it");
  return page;
}
const hides = (page) => page.posts.filter((p) => p.path === "/quick/hide").length;

test("nothing said, or too short: no word about it, the box goes; not if the user is in it, something runs, or the key comes again", async () => {
  const away = await tooShort(false);
  await away.advance(400);
  assert.equal(hides(away), 0, "the key may come again");
  await away.advance(300);
  assert.equal(hides(away), 1);
  const here = await tooShort(true);
  await here.advance(3000);
  assert.equal(hides(here), 0, "the user is in it");
  const again = await tooShort(false);
  await again.event({ kind: "talk", id: "1" });
  await again.advance(1000);
  assert.equal(hides(again), 0, "listening on");
  assert.ok(!again.$("pill").classList.contains("gone"));
  const { page: busy } = await working();
  await busy.away();
  await busy.event({ kind: "press", at: busy.now });
  await busy.event({ kind: "hold" });
  await busy.sound(0.3, 200);
  await busy.event({ kind: "release" });
  await busy.advance(1000);
  assert.equal(hides(busy), 0);
  assert.equal(busy.$("note").textContent, "打开备忘录", "the work shows on");
});

test("Esc pressed elsewhere (the shell's watch) closes a box with nothing to stop, once", async () => {
  const page = await tooShort(false);
  await page.event({ kind: "stop" });
  await page.advance(200);
  assert.equal(hides(page), 1);
  // Something runs: it stops, and the same press as a key does not close the box over it.
  const { page: busy } = await working();
  await busy.event({ kind: "stop" });
  await busy.key("Escape");
  await busy.advance(250);
  assert.equal(busy.sent("/quick/stop").length, 1);
  assert.equal(hides(busy), 0);
});

test("the box's size goes to the shell one post at a time, then the latest: a late one cannot leave the window smaller than the box (12-22: the paused list cut off); one that fails does not stop the rest", async () => {
  const page = openPage();
  await page.advance(0);
  const before = page.sent("/quick/size").length;
  const sizes = () => page.sent("/quick/size").slice(before).map((p) => [p.body.width, p.body.height]);
  page.waiting["/quick/size"] = [];
  await page.size(330, 91);
  await page.size(380, 100);
  await page.size(412, 113);
  assert.deepEqual(sizes(), [[330, 91]], "the next waits");
  page.waiting["/quick/size"][0].resolve({ ok: true });
  await page.advance(0);
  assert.deepEqual(sizes(), [[330, 91], [412, 113]], "only the latest");
  await page.size(288, 66);
  page.waiting["/quick/size"][1].reject(new Error("gone"));
  await page.advance(0);
  assert.deepEqual(sizes().at(-1), [288, 66]);
});

test("the end card: the window is asked at once for the size the box ends at (its margins as the style sheet has them), nothing more once it has grown", async () => {
  const { page, id } = await working();
  page.$("text").blur();
  const before = page.sent("/quick/size").length;
  const sizes = () => page.sent("/quick/size").slice(before).map((p) => [p.body.width, p.body.height]);
  await page.event({ kind: "status", phase: "done", id, reply: "好了" });
  await page.advance(0);
  const pill = page.$("pill");
  assert.ok(pill.classList.contains("result"));
  const px = (v) => parseFloat(v);
  const end = [px(pill.style.width) + px(WRAP_PADDING.paddingLeft) + px(WRAP_PADDING.paddingRight),
    px(pill.style.height) + px(WRAP_PADDING.paddingTop) + px(WRAP_PADDING.paddingBottom)];
  assert.deepEqual(sizes(), [end]);
  await page.size(...end);
  await page.advance(400);
  assert.deepEqual(sizes(), [end], "no second jump");
});

/** What is worked on, as the box shows it: its words; "·" only the spinner (the user's own words beside it); null: not there. */
const jobLine = (page) => {
  const c = page.$("pill").classList;
  return c.contains("job") ? page.$("jobtext").textContent : c.contains("jobsmall") ? "·" : null;
};

test("worked on, in the box itself (用户 12-22, B): its words while nobody speaks; the user's own words as they speak, the work a small spinner; the mic button is the only one while recording", async () => {
  const { page, id } = await working();
  page.$("text").blur();
  assert.equal(jobLine(page), "打开备忘录");
  await page.event({ kind: "open", running: true });
  assert.equal(jobLine(page), "·", "opened to add to it: the input");
  await page.event({ kind: "talk", id: "t1" });
  await page.sound(0.005, 340);
  assert.equal(jobLine(page), "打开备忘录", "listening, nothing said: the work");
  await page.sound(0.3, 600);
  assert.ok(page.$("pill").classList.contains("rec"));
  assert.ok(page.$("mic").classList.contains("on") && page.$("mic").classList.contains("loud"), "a voice heard");
  const said = page.sent("/quick/partial").at(-1).body.id;
  await page.event({ kind: "status", phase: "partial", id: said, text: "再新建一条" });
  assert.equal(jobLine(page), "·", "the user's words now");
  assert.ok(page.$("note").textContent.includes("再新建一条"));
  // handed over: they are the work now
  await page.sound(0.005, 2000);
  assert.equal(page.sent("/quick/submit").at(-1).body.id, said);
  await page.event({ kind: "status", phase: "steered", id: said, text: "再新建一条", session: "s1" });
  assert.equal(jobLine(page), "再新建一条");
  await page.sound(0.002, 300);
  assert.ok(!page.$("mic").classList.contains("loud"));
  // done meanwhile: a tick for a moment, no words about it, then listening shows again
  await page.event({ kind: "status", phase: "done", id, reply: "开了", session: "s1" });
  assert.ok(page.$("pill").classList.contains("jobdone"));
  await page.advance(1600);
  assert.equal(jobLine(page), null);
  assert.equal(page.$("note").textContent, "一直在听…");
  assert.ok(page.$("mic").classList.contains("on"));
});

test("stopping shows in the box; an end's card takes the work's place", async () => {
  const { page } = await working();
  page.$("text").blur();
  page.$("stop").fire("click");
  assert.equal(page.sent("/quick/stop").length, 1);
  assert.equal(jobLine(page), "在停下…");
  const other = await working();
  other.page.$("text").blur();
  await other.page.event({ kind: "status", phase: "done", id: other.id, reply: "开了", early: true, session: "s1" });
  assert.ok(other.page.$("pill").classList.contains("result"));
  assert.equal(jobLine(other.page), null);
});

test("held for 3 s: the key again listens on is said even to someone who has done it (用户 12-22); not in a short hold", async () => {
  const page = openPage();
  await page.event({ kind: "open" });
  for (const [ms, want] of [[1500, ""], [3500, "松手后再按一下，可以持续录音"]]) {
    await page.event({ kind: "press", at: page.now });
    await page.event({ kind: "hold" });
    await page.sound(0.3, ms);
    assert.equal(page.$("say").textContent, want);
    await page.event({ kind: "release" });
    assert.equal(page.$("say").textContent, "");
    await page.advance(100);
    const id = page.sent("/quick/submit").at(-1).body.id;
    await page.event({ kind: "status", phase: "dropped", id });
  }
});

test("the input narrow to begin with, 360 at once when its words no longer fit, nothing in between (用户 12-22); the window never narrower than the box on its way", async () => {
  const page = openPage();
  await page.event({ kind: "open" });
  const width = () => parseFloat(page.$("pill").style.width);
  assert.equal(width(), 240);
  assert.match(SOURCE, /#pill\{[^}]*width:240px;/);
  const type = async (t) => { page.$("text").value = t; page.$("text").fire("input"); await page.advance(0); };
  await type("打开微信");
  assert.equal(width(), 240, "a few words fit");
  await type("打开微信给陆小满发一句明天");
  const some = width();
  assert.equal(some, 360, "at once");
  assert.equal(page.sent("/quick/size").at(-1).body.width, some + parseFloat(WRAP_PADDING.paddingLeft) + parseFloat(WRAP_PADDING.paddingRight), "the window first");
  await type("打开微信");
  assert.equal(width(), some, "not back and forth while something is in it");
  await type("很长的一句话".repeat(30));
  assert.equal(width(), 360, "at most");
  await type("");
  await page.advance(1000);
  assert.equal(width(), 240, "empty again");
  // Above: a short line said at once is a tag around it; more is 360 from the start, never wider bit by bit.
  const tip = () => page.$("bubble").classList.contains("tip");
  await page.event({ kind: "status", phase: "ready", text: "语音准备好了" });
  assert.ok(tip());
  assert.equal(width(), 240, "what is said above does not widen the input");
  await page.event({ kind: "status", phase: "ready", text: "语音准备好了，现在" });
  assert.ok(!tip(), "more of the same words: the wide one at once");
  await page.event({ kind: "status", phase: "ready", text: "语音准备好了，现在按住" });
  assert.ok(!tip());
  assert.match(SOURCE, /#bubble\{display:none;width:360px;/);
  assert.ok(!page.$("bubble").style.width, "no width of its content's");
});

test("the input turned round halfway (emptied, then typed in again): the window keeps the widest until it is over, then takes the box's own size", async () => {
  const page = openPage();
  await page.event({ kind: "open" });
  const room = parseFloat(WRAP_PADDING.paddingLeft) + parseFloat(WRAP_PADDING.paddingRight);
  const type = (t) => { page.$("text").value = t; page.$("text").fire("input"); };
  type("很长的一句话".repeat(30));
  await page.advance(1000);
  type("");
  await page.advance(250); // on its way back to the narrow one
  assert.equal(page.$("pill").style.width, "240px");
  const n = page.sent("/quick/size").length;
  type("打开");
  await page.advance(20);
  const wide = page.sent("/quick/size").slice(n).map((p) => p.body.width);
  assert.ok([page.sent("/quick/size")[n - 1].body.width, ...wide].every((w) => w >= 360 + room), `${wide}`);
  await page.advance(1000);
  assert.ok(page.sent("/quick/size").at(-1).body.width < 360 + room, "not left wide (its clear sides would take the clicks)");
});

for (const rt of [false, true])
  test(`a hold let go and the key again at once: it listens on, nothing said between lost (用户 12-22)${rt ? ", heard as it is said" : ""}`, async () => {
    const page = openPage({ rt });
    await page.event({ kind: "open" });
    await page.event({ kind: "press", at: page.now });
    await page.event({ kind: "hold" });
    await page.sound(0.005, 600);
    await page.sound(0.3, 1000);
    await page.event({ kind: "release" });
    assert.equal(page.sent("/quick/submit").length, 1, "handed over at the release, no wait");
    assert.equal(page.audio.live(), 1, "the microphone stays a moment");
    await page.sound(0.3, 260); // still talking
    const before = pcmOf(page, "audio").reduce((n, p) => n + p.raw.byteLength / 2, 0);
    const asked = page.audio.opened;
    await page.event({ kind: "talk", id: "1" });
    assert.equal(page.audio.opened, asked, "the same microphone, not opened again");
    assert.ok(page.$("mic").classList.contains("on"));
    if (rt) {
      await page.sound(0.3, 90);
      assert.ok(pcmOf(page, "audio").reduce((n, p) => n + p.raw.byteLength / 2, 0) - before >= 16 * 330, "what was said between goes too");
      return;
    }
    await page.sound(0.3, 700);
    await page.sound(0.005, 2000);
    const sent = page.sent("/quick/submit");
    assert.equal(sent.length, 2, "the next sentence, listening on");
    assert.ok(sent[1].body.audio.length * 0.75 / 2 >= 16 * (260 + 700), "with what was said between");
    assert.ok(page.$("mic").classList.contains("on"));
    await page.event({ kind: "talk-end" });
    assert.equal(page.audio.live(), 0);
  });

test("a hold let go and nothing more: the microphone closes by itself, nothing else sent; at once when the box closes or the key is held again", async () => {
  const hold = async () => {
    const page = openPage();
    await page.event({ kind: "open" });
    await page.event({ kind: "press", at: page.now });
    await page.event({ kind: "hold" });
    await page.sound(0.3, 800);
    await page.event({ kind: "release" });
    assert.equal(page.audio.live(), 1);
    return page;
  };
  const page = await hold();
  await page.sound(0.3, 300);
  await page.advance(300);
  assert.equal(page.audio.live(), 0);
  assert.equal(page.sent("/quick/submit").length, 1);
  const closed = await hold();
  await closed.event({ kind: "hide" });
  assert.equal(closed.audio.live(), 0);
  const again = await hold();
  await again.event({ kind: "press", at: again.now });
  await again.event({ kind: "hold" });
  assert.equal(again.audio.live(), 1, "only the new one");
  await again.sound(0.3, 800);
  await again.event({ kind: "release" });
  assert.equal(again.sent("/quick/submit").length, 2);
});

test("the words while listening (用户 12-22): 在听… held, 一直在听… hands-free; the words last heard go back to it once quiet a while", async () => {
  const held = openPage();
  await held.event({ kind: "open" });
  await held.event({ kind: "press", at: held.now });
  await held.event({ kind: "hold" });
  assert.equal(held.$("note").textContent, "在听…");
  const page = await rtTalking();
  assert.equal(page.$("note").textContent, "一直在听…");
  const id = new URLSearchParams(pcmOf(page, "start")[0].query).get("id");
  await page.sound(0.3, 500);
  await page.event({ kind: "status", phase: "talk-words", id, text: "打开备忘录" });
  await page.sound(0.3, 5000);
  assert.ok(page.$("note").textContent.includes("打开备忘录"), "still speaking");
  await page.sound(0.005, 3000);
  assert.ok(page.$("note").textContent.includes("打开备忘录"));
  await page.sound(0.005, 1500);
  assert.equal(page.$("note").textContent, "一直在听…");
  assert.ok(page.$("mic").classList.contains("on"));
});

test("the words being said run on one after another, what stands stays, and the sentence over shows whole at once", async () => {
  const page = await openPage({ rt: true, frames: true });
  const shown = () => page.$("note").textContent.replace(/\u200e/g, "");
  await page.event({ kind: "talk", id: "7" });
  await page.advance(0);
  await page.sound(0.3, 200);
  const id = new URLSearchParams(page.sent("/quick/pcm")[0].query).get("id");
  await page.event({ kind: "status", phase: "talk-words", id, text: "看一下" });
  assert.equal(shown(), "看", "the first at once");
  await page.advance(130);
  assert.equal(shown(), "看一下");
  await page.event({ kind: "status", phase: "talk-words", id, text: "看一下新奥那个群里" });
  assert.equal(shown(), "看一下新");
  await page.advance(400);
  assert.equal(shown(), "看一下新奥那个群里", "all of it within LIVE_RUN_MS");
  await page.event({ kind: "status", phase: "talk-words", id, text: "看一下鑫奥那个群里" });
  assert.equal(shown(), "看一下鑫奥那个群里", "a word put right changes in place");
  await page.event({ kind: "status", phase: "talk-words", id, text: "看一下鑫奥那个群里说了什么" });
  await page.event({ kind: "status", phase: "talk-said", id: `${id}.1`, text: "看一下鑫奥那个群里说了什么。" });
  assert.equal(shown(), "看一下鑫奥那个群里说了什么。");
  await page.advance(500);
  assert.equal(shown(), "看一下鑫奥那个群里说了什么。", "nothing left running");
});

test("the solo key: the microphone opens as it goes down, nothing shown or sent until it is a hold; then what was said from the start goes first", async () => {
  const page = openPage({ rt: true });
  await page.event({ kind: "listen", at: page.now });
  await page.sound(0.3, 500);
  assert.equal(page.audio.live(), 1, "open");
  assert.ok(!page.$("bars").className && !page.$("pill").className.includes("rec"), "nothing shown");
  assert.equal(page.sent("/quick/pcm").length + page.sent("/quick/partial").length, 0, "nothing sent");
  await page.event({ kind: "open" });
  await page.event({ kind: "press", at: page.now - 500 });
  await page.event({ kind: "hold" });
  await page.sound(0.3, 500);
  assert.equal(page.audio.opened, 1, "the same microphone");
  const bytes = pcmOf(page, "audio").reduce((n, p) => n + p.raw.byteLength, 0);
  assert.ok(bytes >= 32 * 900, `from the press on: ${bytes / 32} ms`);
  await page.event({ kind: "release" });
  await page.advance(0);
  assert.equal(pcmOf(page, "end").length + pcmOf(page, "flush").length > 0 || page.sent("/quick/submit").length > 0, true, "handed over");

  // No hold: ⌥ and a letter, a tap, or nothing more said about it — thrown away, nothing sent.
  for (const end of [{ kind: "unlisten" }, { kind: "tap" }, null]) {
    const p = openPage({ rt: true });
    await p.event({ kind: "listen", at: p.now });
    await p.sound(0.3, 200);
    if (end) await p.event(end);
    else await p.advance(1000);
    assert.equal(p.audio.live(), 0, JSON.stringify(end));
    assert.equal(p.sent("/quick/pcm").length + p.sent("/quick/partial").length + p.sent("/quick/submit").length, 0);
  }

  // The second tap of a double tap: hands-free on the same microphone.
  const two = openPage({ rt: true });
  await two.event({ kind: "listen", at: two.now });
  await two.sound(0.005, 150);
  await two.event({ kind: "talk", id: "3" });
  await two.sound(0.3, 1200);
  assert.ok(two.$("bars").className);
  assert.ok(two.audio.live() >= 1, "listens on");
  assert.ok(pcmOf(two, "audio").length > 0);
});

test("the solo key down, not a hold yet: the mic button, the keyboard gone or the microphone gone throw it away, nothing handed over", async () => {
  const early = async () => {
    const p = openPage({ rt: true });
    await p.event({ kind: "open" });
    await p.event({ kind: "listen", at: p.now });
    await p.sound(0.3, 450);
    return p;
  };
  const clicked = await early();
  clicked.$("mic").fire("click");
  await clicked.advance(0);
  assert.equal(clicked.sent("/quick/submit").length, 0, "that recording is not sent");
  assert.ok(clicked.$("bars").className, "the click listens hands-free, afresh");
  assert.equal(clicked.audio.opened, 2);
  const gone = await early();
  gone.audio.streams[0].track.end();
  await gone.advance(0);
  assert.ok(!gone.$("bubble").className.includes("show"), "nobody was told it is open");
  for (const p of [gone]) assert.equal(p.sent("/quick/submit").length + p.sent("/quick/pcm").length, 0);
});

// Said 「停」 (user 12-22: 用户说停之后，停下后就收起快捷输入框).
const said停 = (id, more = {}) => ({ kind: "status", phase: "dropped", id, text: "停下了", stopped: "said", ...more });

test("said to stop, hands-free: what is worked on stops, the line says so, listening goes on (user 12-22: 停下 2048 closed the microphone)", async () => {
  const { page, id: first } = await talkWorking();
  const stop = await sayMore(page, "停下2048");
  await page.event(said停(stop));
  assert.match(page.$("note").textContent, /停下了/);
  await page.event({ kind: "status", phase: "failed", id: first, error: "停下了" });
  await page.advance(4000);
  assert.equal(page.sent("/quick/talked").length, 0, "still listening");
  assert.equal(page.sent("/quick/hide").length, 0);
  assert.equal(page.$("bars").className, "on");
  assert.ok(!page.$("pill").classList.contains("result"), "no card for the stopped one");
  const n = page.sent("/quick/submit").length;
  await sayMore(page, "打开备忘录");
  assert.equal(page.sent("/quick/submit").length, n + 1, "the next one is heard");
});

test("said to stop with the next sentence already being said: neither is lost, its words are not written over", async () => {
  const { page, id: first } = await talkWorking();
  const stop = await sayMore(page, "停一下");
  const p0 = page.sent("/quick/partial").length;
  await page.sound(0.3, 1000);
  await page.event({ kind: "status", phase: "partial", id: page.sent("/quick/partial").slice(p0)[0].body.id, text: "打开日历" });
  const n = page.sent("/quick/submit").length;
  await page.event(said停(stop));
  assert.match(page.$("note").textContent, /打开日历/, "the words being said stay");
  await page.event({ kind: "status", phase: "failed", id: first, error: "停下了" });
  assert.equal(page.sent("/quick/submit").length, n, "not cut short");
  await page.sound(0.005, 1300);
  assert.equal(page.sent("/quick/submit").length, n + 1);
  assert.equal(page.sent("/quick/talked").length, 0);
});

test("said to stop listening: with nothing worked on the line is ended with its last sentence finished, then the box goes", async () => {
  const page = await rtTalking();
  const id = rtId(page);
  await page.sound(0.3, 1000);
  await page.event({ kind: "status", phase: "talk-said", id: `${id}.1`, text: "不用听了" });
  await page.event(said停(`${id}.1`, { stopped: "end" }));
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.notEqual(page.$("bars").className, "on");
  const end = pcmOf(page, "end");
  assert.equal(end.length, 1);
  assert.ok(new URLSearchParams(end[0].query).get("flush"), "finished, not thrown away");
  await page.advance(1500);
  assert.equal(page.sent("/quick/hide").length, 0, "until the plugin says what was left");
  await page.event({ kind: "status", phase: "talk-over", id });
  await page.advance(1000);
  assert.equal(page.sent("/quick/hide").length, 1);
});

test("said to stop listening while something is worked on: the microphone closes, that goes on, the box stays and shows its end", async () => {
  const { page, id: first } = await talkWorking();
  const stop = await sayMore(page, "不用听了");
  await page.event(said停(stop, { stopped: "end" }));
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.notEqual(page.$("bars").className, "on");
  assert.doesNotMatch(page.$("note").textContent, /停下了/, "it is not stopped");
  await page.advance(4000);
  assert.equal(page.sent("/quick/hide").length, 0);
  assert.equal(page.sent("/quick/cancel").length, 0);
  await page.event({ kind: "status", phase: "done", id: first, reply: "开好了，共 3 封没读", acted: true });
  await page.advance(300);
  assert.ok(page.$("say").textContent.includes("开好了") || page.$("pill").classList.contains("result"), "its end is shown");
});

test("said to stop listening and something to do in one sentence: the microphone closes, the box stays for it and shows its end; one kept from before is not shown", async () => {
  for (const first of ["talk-end", "started"]) {
    const page = await rtTalking();
    const id = rtId(page);
    await page.event({ kind: "status", phase: "started", id: "t0", text: "明天几号" });
    await page.event({ kind: "status", phase: "done", id: "t0", reply: "明天二十三号", answer: true });
    await page.sound(0.3, 1000);
    await page.event({ kind: "status", phase: "talk-said", id: `${id}.1`, text: "不用听了，打开计算器" });
    for (const phase of first === "started" ? ["started", "talk-end"] : ["talk-end", "started"]) {
      await page.event({ kind: "status", phase, id: `${id}.1`, ...(phase === "started" ? { text: "不用听了，打开计算器" } : {}) });
      if (phase === "talk-end") assert.ok(!page.$("say").textContent.includes("二十三号") && !page.$("pill").classList.contains("result"), first);
    }
    assert.equal(page.sent("/quick/talked").length, 1, first);
    assert.notEqual(page.$("bars").className, "on", first);
    await page.event({ kind: "status", phase: "talk-over", id });
    await page.advance(4000);
    assert.equal(page.sent("/quick/hide").length, 0, first);
    assert.equal(page.sent("/quick/cancel").length, 0, first);
    await page.event({ kind: "status", phase: "done", id: `${id}.1`, reply: "计算器开好了", acted: true });
    await page.advance(300);
    assert.ok(page.$("say").textContent.includes("计算器开好了") || page.$("pill").classList.contains("result"), first);
  }
});

test("said to stop listening and something to do: the user's words stay in the line until it is begun, no 在识别… and no empty box meanwhile", async () => {
  const words = "不用听了，打开计算器";
  for (const rt of [true, false]) {
    const page = rt ? await rtTalking() : (await talkWorking()).page;
    let id;
    if (rt) {
      await page.sound(0.3, 1000);
      id = `${rtId(page)}.1`;
      await page.event({ kind: "status", phase: "talk-said", id, text: words });
    } else id = await sayMore(page, words);
    const line = (why) => { assert.equal(page.$("note").textContent, words, `${rt} ${why}`); assert.match(page.$("pill").className, /noting/); assert.doesNotMatch(page.$("pill").className, /gone/); };
    await page.event({ kind: "status", phase: "talk-end", id, text: words });
    assert.notEqual(page.$("bars").className, "on");
    line("closed");
    if (rt) await page.event({ kind: "status", phase: "talk-over", id: rtId(page) });
    await page.advance(1500);
    line("still on its way");
    assert.equal(page.sent("/quick/hide").length, 0);
    await page.event({ kind: "status", phase: rt ? "started" : "steered", id, text: words });
    await page.event({ kind: "status", phase: "done", id, reply: "开好了", acted: true });
    await page.advance(300);
    assert.notEqual(page.$("note").textContent, words, "over with its end");
  }
  // Begun before the word to close comes: nothing is kept past its end.
  const page = await rtTalking(), id = `${rtId(page)}.1`;
  await page.sound(0.3, 1000);
  await page.event({ kind: "status", phase: "talk-said", id, text: words });
  await page.event({ kind: "status", phase: "started", id, text: words });
  await page.event({ kind: "status", phase: "done", id, reply: "开好了", acted: true });
  await page.event({ kind: "status", phase: "talk-end", id, text: words });
  await page.event({ kind: "status", phase: "talk-over", id: rtId(page) });
  assert.notEqual(page.$("note").textContent, words);
});

test("half a sentence heard as stop: the line says so, listening goes on whether the whole comes or not", async () => {
  const page = await rtTalking();
  const id = rtId(page);
  await page.event({ kind: "status", phase: "started", id: "t0", text: "打开备忘录" });
  await page.sound(0.3, 1000);
  await page.event({ kind: "status", phase: "talk-words", id, text: "停" });
  await page.event(said停(`${id}.1`, { stopped: "half" }));
  assert.match(page.$("note").textContent, /停下了/);
  await page.sound(0.3, 12000); // a voice nearby, no words of it
  assert.equal(page.sent("/quick/talked").length, 0);
  // No stop after all, once whole
  await page.event({ kind: "status", phase: "talk-words", id, text: "停车费的表格" });
  assert.match(page.$("note").textContent, /停/);
  assert.doesNotMatch(page.$("note").textContent, /停下了/);
  await page.event({ kind: "status", phase: "talk-said", id: `${id}.1`, text: "停车费的表格打开" });
  await page.advance(15000);
  assert.equal(page.sent("/quick/talked").length + page.sent("/quick/hide").length, 0);
});

test("said to stop with a hold: goes once it is over; typing meanwhile keeps it; a stop that never ends leaves it", async () => {
  for (const [what, act, hides] of [
    ["over", (page, id) => page.event({ kind: "status", phase: "failed", id, error: "停下了" }), 1],
    ["typing", async (page, id) => { page.$("text").value = "改成红色"; await page.event({ kind: "status", phase: "failed", id, error: "停下了" }); }, 0],
    ["never", async () => {}, 0],
  ]) {
    const { page, id } = await working();
    await page.event(said停("s1"));
    await act(page, id);
    await page.advance(1000);
    assert.equal(page.sent("/quick/hide").length, hides, what);
    if (what === "never") { await page.advance(16000); assert.equal(page.sent("/quick/hide").length, 0); }
  }
});

test("said to stop: opened again meanwhile the box stays; what came to its own end after all is shown as ever", async () => {
  {
    const { page, id } = await working();
    await page.event(said停("s1", { stopped: "half" }));
    await page.event({ kind: "status", phase: "failed", id, error: "停下了" });
    await page.advance(300);
    await page.event({ kind: "open", running: false });
    await page.event(said停("s1"));
    await page.advance(3000);
    assert.equal(page.sent("/quick/hide").length, 0, "opened by the user");
  }
  for (const before of [false, true]) {
    const { page, id } = await working();
    const end = { kind: "status", phase: "done", id, reply: "开好了，共 3 封没读", acted: true };
    if (before) await page.event(end);
    await page.event(said停("s1"));
    if (!before) await page.event(end);
    await page.advance(1500);
    assert.equal(page.sent("/quick/hide").length, 0, `the end can be read (${before})`);
  }
  for (const end of [{ phase: "done", reply: "开好了，共 3 封没读", acted: true }, { phase: "failed", error: "没连上知识库" }]) {
    const { page, id } = await talkWorking();
    const stop = await sayMore(page, "停一下");
    await page.event(said停(stop));
    await page.event({ kind: "status", id, ...end });
    await page.advance(1500);
    assert.equal(page.sent("/quick/hide").length, 0);
    assert.equal(page.sent("/quick/talked").length, 0, "listening goes on");
  }
});

test("half a sentence heard as stop, listening ended by the user and begun again within 10 s: the new one goes on", async () => {
  for (const kind of ["talk-end", "talk-drop"]) {
    const page = await rtTalking();
    const id = rtId(page);
    await page.sound(0.3, 1000);
    await page.event(said停(`${id}.1`, { stopped: "half" }));
    await page.advance(2000);
    await page.event({ kind });
    assert.equal(page.sent("/quick/talked").length, 1, kind);
    await page.event({ kind: "status", phase: "talk-over", id });
    await page.event({ kind: "tap" });
    await page.event({ kind: "talk", id: "2" });
    await page.sound(0.005, 12000);
    assert.equal(page.sent("/quick/talked").length, 1, `${kind}: the new listening is not ended by the old one's wait`);
    assert.equal(page.$("bars").className, "on");
  }
});

const chatLine = async (page, n) => {
  await page.sound(0.3, 1500);
  await page.event({ kind: "status", phase: "talk-said", id: `${rtId(page)}.${n}`, text: "明天几点开会" });
  await page.event({ kind: "status", phase: "dropped", id: `${rtId(page)}.${n}`, chat: true });
  await page.sound(0.005, 1500);
};

test("talking with someone else: about 30 s after it began listening ends by itself and the box says why", async () => {
  const page = await rtTalking();
  const from = page.now;
  for (let n = 1; n < 20 && !page.sent("/quick/talked").length; n += 1) await chatLine(page, n);
  assert.equal(page.sent("/quick/talked").length, 1);
  assert.ok(page.now - from >= 30000 && page.now - from <= 38000, `${page.now - from}`);
  assert.equal(page.$("say").textContent, "你在和别人说话，先不听了");
  assert.equal(page.sent("/quick/submit").length, 0);
});

test("talking with someone else: something said to Qiao starts it over; one such sentence alone ends nothing; not while something is worked on", async () => {
  const page = await rtTalking();
  for (let n = 1; n < 8; n += 1) await chatLine(page, n);
  await page.event({ kind: "status", phase: "answered", id: `${rtId(page)}.8`, text: "好的" });
  await chatLine(page, 9);
  await page.sound(0.005, 40000);
  assert.equal(page.sent("/quick/talked").length, 0, "one alone");
  await page.event({ kind: "status", phase: "started", id: `${rtId(page)}.10`, text: "打开备忘录" });
  for (let n = 11; n < 30; n += 1) await chatLine(page, n);
  assert.equal(page.sent("/quick/talked").length, 0, "worked on");
});

// ── what she does in her own chat (user 12-23) ──
const JOB = (more = {}) => ({ id: "j1", title: "《新品介绍》", line: "我来改昨天的《新品介绍》", session: "chat", rows: [], faces: [], more: 0, ...more });
const deskOf = (page) => page.$("desk");
const buttons = (el) => [...(el.tagName === "BUTTON" ? [el] : []), ...el.children.flatMap(buttons)];

test("her work: its line in the box with the stop button, still there closed and opened again; a letter typed takes its place", async () => {
  const page = openPage();
  page.$("text").value = "昨天那个PPT标题太长了";
  page.$("text").fire("keydown", { key: "Enter" });
  await page.advance(0);
  const id = page.sent("/quick/submit").at(-1).body.id;
  await page.event({ kind: "status", id, phase: "work", work: { front: JOB(), jobs: [] } });
  assert.ok(page.$("pill").classList.contains("job"));
  assert.equal(page.$("jobtext").textContent, "我来改昨天的《新品介绍》");
  assert.ok(page.$("stop").classList.contains("show"));
  await page.event({ kind: "hide" });
  await page.event({ kind: "open" });
  await page.advance(10);
  assert.equal(page.$("text").placeholder, "我来改昨天的《新品介绍》");
  assert.ok(page.$("stop").classList.contains("show"));
  page.$("stop").fire("click");
  await page.advance(0);
  assert.equal(page.sent("/quick/answer").at(-1).body.answer.work, "stop");
  assert.equal(page.sent("/quick/stop").length, 0, "not the computer's");
});

test("her work behind: the icon and its number, nothing else; pressed, a line each; Esc closes the box and stops nothing", async () => {
  const page = openPage();
  await page.event({ kind: "open" });
  await page.event({ kind: "status", id: "work", phase: "work", work: { front: null, jobs: [JOB(), JOB({ id: "j2", title: "上半年开支", line: "我来做" })] } });
  assert.ok(page.$("behind").classList.contains("show"));
  assert.equal(page.$("behindn").textContent, "2");
  assert.equal(page.$("text").placeholder, "要我做什么");
  assert.ok(!page.$("stop").classList.contains("show"));
  page.$("behind").fire("click");
  assert.equal(buttons(deskOf(page)).length, 2);
  buttons(deskOf(page))[1].fire("click");
  await page.advance(0);
  assert.deepEqual({ ...page.sent("/quick/answer").at(-1).body.answer }, { work: "front", job: "j2" });
  await page.event({ kind: "status", id: "work", phase: "work", work: { front: null, jobs: [] } });
  assert.ok(!page.$("behind").classList.contains("show"));
  assert.ok(!deskOf(page).classList.contains("show"));
  await page.key("Escape");
  await page.advance(300);
  assert.equal(page.sent("/quick/stop").length, 0);
  assert.ok(page.sent("/quick/hide").length);
});

test("her work and the computer's: the computer's line and stop button, hers counted behind; who does what on a press", async () => {
  const page = openPage();
  const front = JOB({ title: "发布会方案", line: "在做，交回 1 份", faces: ["data:x", "data:y"], more: 1, rows: [{ name: "甲 · 文案", face: "data:x", busy: true, text: "8 分钟", session: "s2" }, { name: "乙", face: "", done: true, text: "交回了" }] });
  await page.event({ kind: "status", id: "work", phase: "work", work: { front, jobs: [] } });
  assert.equal(page.$("faces").children.length, 3);
  page.$("jobtext").fire("click");
  assert.equal(buttons(deskOf(page)).length, 2);
  buttons(deskOf(page))[0].fire("click");
  await page.advance(0);
  assert.equal(page.sent("/quick/open").at(-1).body.session, "s2");
  page.$("text").value = "打开微信";
  page.$("text").fire("keydown", { key: "Enter" });
  await page.advance(0);
  page.$("pill").focus();
  await page.event({ kind: "status", id: page.sent("/quick/submit").at(-1).body.id, phase: "started", text: "打开微信" });
  assert.equal(page.$("jobtext").textContent, "打开微信");
  assert.equal(page.$("behindn").textContent, "1");
  assert.ok(!page.$("faces").classList.contains("show"));
  page.$("stop").fire("click");
  await page.advance(0);
  assert.equal(page.sent("/quick/stop").length, 1, "the computer's");
});

test("her work done: the card with 打开 and 撤回改动; pressed, asked for; read, it goes", async () => {
  const page = openPage();
  await page.away();
  const card = { ok: true, text: "标题都改短了", job: "j1", open: true, undo: true };
  await page.event({ kind: "status", id: "work", phase: "work-end", work: { front: null, jobs: [], card } });
  assert.deepEqual(buttons(deskOf(page)).map((b) => b.textContent), ["打开", "撤回改动"]);
  buttons(deskOf(page))[1].fire("click");
  await page.advance(0);
  assert.deepEqual({ ...page.sent("/quick/answer").at(-1).body.answer }, { work: "undo", job: "j1" });
  assert.ok(!deskOf(page).classList.contains("show"));
  await page.event({ kind: "status", id: "work", phase: "work-end", work: { front: null, jobs: [], card } });
  await page.advance(30_000);
  assert.ok(page.sent("/quick/hide").length, "gone by itself");
});

test("her question: her face and which work it is; the answer leaves no words behind", async () => {
  const page = openPage();
  await page.event({ kind: "status", id: "work", phase: "ask", ask: { id: "w3", questions: [{ id: "q", header: "发布会方案", face: "data:x", question: "加媒体吗？", options: [{ label: "加上" }, { label: "不加" }] }] } });
  assert.ok(page.$("ask").classList.contains("show"));
  assert.equal(page.$("ask").children[0].children[0].tagName, "IMG");
  buttons(page.$("ask"))[0].fire("click");
  await page.advance(0);
  assert.equal(page.sent("/quick/answer").at(-1).body.answer.ask, "w3");
  assert.equal(page.$("note").textContent, "");
});

test("her question stays while the computer's work ends, and after a question of the computer's own", async () => {
  const page = openPage();
  const hers = { id: "w3", questions: [{ id: "q", question: "加媒体吗？", options: [{ label: "加上" }] }] };
  await page.event({ kind: "status", id: "work", phase: "ask", ask: hers });
  page.$("text").value = "打开微信";
  page.$("text").fire("keydown", { key: "Enter" });
  await page.advance(0);
  const id = page.sent("/quick/submit").at(-1).body.id;
  await page.event({ kind: "status", id, phase: "started", text: "打开微信" });
  await page.event({ kind: "status", id, phase: "ask", ask: { id: "c1", questions: [{ id: "q", question: "哪个窗口？", options: [{ label: "左边" }] }] } });
  assert.equal(page.$("say").textContent, "哪个窗口？");
  await page.event({ kind: "status", id, phase: "ask-gone", ask: "c1" });
  assert.equal(page.$("say").textContent, "加媒体吗？");
  await page.event({ kind: "status", id, phase: "done", reply: "打开了微信" });
  assert.equal(page.$("say").textContent, "打开了微信");
  await page.advance(20_000);
  assert.equal(page.$("say").textContent, "加媒体吗？");
  assert.ok(page.$("ask").classList.contains("show"));
  await page.event({ kind: "status", id: "work", phase: "ask-gone", ask: "w3" });
  assert.ok(!page.$("ask").classList.contains("show"));
});

test("the first open says how the key is used: until 知道了, a request, or the box goes; not on other opens (用户 12-30)", async () => {
  const shown = (page) => page.$("guide").classList.contains("show");
  const page = openPage();
  await page.event({ kind: "open", guide: "右侧 ⌥ Option" });
  assert.ok(shown(page));
  assert.equal(page.$("guidekey").textContent, "右侧 ⌥ Option");
  await page.event({ kind: "hide" });
  assert.ok(!shown(page));
  await page.event({ kind: "open" });
  assert.ok(!shown(page), "once");

  const sent = openPage();
  await sent.event({ kind: "open", guide: "Fn" });
  await sent.send("打开备忘录");
  assert.ok(!shown(sent));
});

test("pressed on the box and moved: the shell drags it; the click after opens nothing; buttons and typed words are not a grip", async () => {
  const page = openPage();
  const pill = page.$("pill");
  pill.classList.add("glass");
  const drags = () => page.posts.filter((p) => p.path === "/quick/drag").length;
  const press = (target, moves = 1) => {
    page.fireDoc("mousedown", { target, button: 0, screenX: 10, screenY: 10 });
    page.fireDoc("mousemove", { target, buttons: 1, screenX: 11, screenY: 11 });
    for (let i = 1; i <= moves; i++) page.fireDoc("mousemove", { target, buttons: 1, screenX: 10 + 10 * i, screenY: 10 });
    page.fireDoc("mouseup", { target });
    let stopped = false;
    page.fireDoc("click", { target, stopPropagation: () => (stopped = true) });
    return stopped;
  };
  assert.equal(press(pill, 0), false, "a plain click goes through");
  assert.equal(drags(), 0);
  assert.equal(press(pill, 3), true);
  assert.equal(drags(), 1, "once a drag");
  assert.equal(press(page.$("mic"), 3), false);
  assert.equal(press(page.$("say"), 3), false, "words that can be selected");
  assert.equal(drags(), 1);
  press(page.$("text"), 2);
  assert.equal(drags(), 2, "the empty input is a grip");
  page.$("text").value = "打开备忘录";
  press(page.$("text"), 2);
  assert.equal(drags(), 2, "words typed in it are selected instead");
  const top = () => page.doc.body.classList.contains("top");
  await page.event({ kind: "side", top: true });
  assert.ok(top());
  await page.event({ kind: "shown" });
  assert.ok(!top());
});
