// The native view's placement loop (dsh-qiao-browser useNativePlacement): it still follows the viewport and
// reports every change, but it no longer measures 60 times a second forever (2026-12, Windows laptops ran hot):
// shown and unchanged for a second it measures every 250 ms, any event that can move it (resize, scroll,
// pointer, keys, DOM changes outside the live avatars, a re-render) brings it back to every frame, and hidden
// it only looks once a second; asked to (the host found the view gone) it sends its place again unchanged. Fake React, DOM and clock; no host.
// Run with the runtime's Node: "$RT/node" --test scripts/browser/placement.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-browser/client.js");

test("placement follows the viewport at full rate while things change, slows down when calm, and idles while hidden", () => {
  let now = 1000;
  let frames = [];
  let timers = [];
  const posts = [];
  const winHandlers = {};
  const docHandlers = {};
  let mutated = null;
  const effects = [];
  const react = {
    createElement: () => null,
    useRef: (v) => ({ current: v }),
    useEffect: (fn) => { effects.push(fn); },
  };
  const window = {
    location: { origin: "http://127.0.0.1:1" },
    devicePixelRatio: 1,
    innerWidth: 1200,
    webkit: { messageHandlers: { external: { postMessage: (m) => posts.push(JSON.parse(m.slice(m.indexOf("{")))) } } },
    addEventListener: (type, fn) => { winHandlers[type] = fn; },
    removeEventListener: (type, fn) => { if (winHandlers[type] === fn) delete winHandlers[type]; },
  };
  let exported;
  window.__ModuleLoader__ = { load: ({ factory }) => { exported = factory((name) => (name === "react" ? react : {})); } };
  new Function("window", readFileSync(CLIENT, "utf8"))(window);
  const { useNativePlacement } = exported.__test;

  const saved = {};
  const globals = {
    document: {
      hidden: false, body: {},
      querySelector: () => null, querySelectorAll: () => [],
      addEventListener: (type, fn) => { docHandlers[type] = fn; },
      removeEventListener: (type, fn) => { if (docHandlers[type] === fn) delete docHandlers[type]; },
    },
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
    cancelAnimationFrame: () => {},
    setTimeout: (fn, ms) => { timers.push({ fn, at: now + ms }); return timers.length; },
    clearTimeout: (id) => { if (id && timers[id - 1]) timers[id - 1].fn = null; },
    MutationObserver: class { constructor(fn) { mutated = fn; } observe() {} disconnect() {} },
    ResizeObserver: undefined,
    performance: { now: () => now },
  };
  for (const [k, v] of Object.entries(globals)) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  try {
    let rect = { left: 10, top: 20, width: 400, height: 300 };
    const el = { isConnected: true, getBoundingClientRect: () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height }) };
    const live = { current: { visible: true, started: true, pendingUrl: "https://example.com/", profile: "" } };
    const resend = useNativePlacement("v1", { current: el }, live, () => {});
    const cleanups = effects.map((fn) => fn()).filter(Boolean);

    const pending = () => timers.filter((t) => t.fn);
    // advance by one display frame, or to the next timer when no frame is asked for
    let measured = 0;
    const step = () => {
      if (frames.length) { now += 16; const due = frames; frames = []; due.forEach((fn) => { measured += 1; fn(now); }); return; }
      const next = pending().sort((a, b) => a.at - b.at)[0];
      if (!next) return;
      now = Math.max(now, next.at); timers = timers.filter((t) => t !== next); next.fn();
    };
    const run = (ms) => { const end = now + ms; while (now < end && (frames.length || pending().length)) step(); };
    // finish the frame a slow timer may just have asked for: then only a timer is waiting
    const settle = () => { while (frames.length) step(); };

    assert.deepEqual(posts.at(-1), { op: "show", id: "v1", url: "https://example.com/", profile: "", x: 10, y: 20, w: 400, h: 300, holes: [], seq: posts.at(-1).seq });

    // calm: after a second it drops to 250 ms
    run(1200);
    measured = 0;
    run(2000);
    assert.ok(measured <= 10, `measured ${measured} times in 2 s while calm`);

    // moved without any event (layout): still caught within one slow step
    rect = { ...rect, left: 50 };
    run(300);
    assert.equal(posts.at(-1).op, "show");
    assert.equal(posts.at(-1).x, 50);
    // and that change brings it back to every frame for a while
    measured = 0;
    run(500);
    assert.ok(measured >= 25, `measured ${measured} times in the 500 ms after a move`);

    // events wake it to every frame at once
    run(2000);
    for (const type of ["resize", "scroll", "pointermove", "pointerdown", "wheel", "keydown"]) {
      assert.equal(typeof winHandlers[type], "function", type);
      settle();
      assert.equal(frames.length, 0);
      winHandlers[type]();
      assert.equal(frames.length, 1, `${type} asks for a frame`);
      run(1500);
    }
    // a CSS transition or animation starting (a sidebar folding, a menu fading in)
    for (const type of ["transitionrun", "animationstart"]) {
      assert.equal(typeof docHandlers[type], "function", type);
      settle();
      docHandlers[type]();
      assert.equal(frames.length, 1, `${type} asks for a frame`);
      run(1500);
    }
    // DOM changes: only inside a live avatar or the graph's labels they do not count
    const inside = (quiet) => ({ nodeType: 1, closest: () => (quiet ? {} : null) });
    settle();
    mutated([{ target: inside(true) }]);
    assert.equal(frames.length, 0, "avatar redraw: still slow");
    mutated([{ target: inside(true) }, { target: inside(false) }]);
    assert.equal(frames.length, 1, "a menu or dialog appearing: every frame");
    run(1500);

    // hidden (tab in the background): hides the view and only looks once a second
    live.current.visible = false;
    effects[0]();
    run(100);
    assert.deepEqual(posts.at(-1), { op: "hide", id: "v1" });
    measured = 0;
    run(3000);
    assert.ok(measured <= 4, `measured ${measured} times in 3 s while hidden`);
    // shown again via a re-render: placed at once
    settle();
    live.current.visible = true;
    effects[0]();
    assert.equal(frames.length, 1);
    step();
    assert.equal(posts.at(-1).op, "show");

    // the host found the native view gone (revive): the same place is sent again, so the host makes the view anew
    run(1500);
    settle();
    const shows = posts.filter((m) => m.op === "show").length;
    live.current.pendingUrl = "https://b.com/";
    resend.current();
    run(100);
    const again = posts.filter((m) => m.op === "show");
    assert.equal(again.length, shows + 1, "revive sends show again at an unchanged place");
    assert.equal(again.at(-1).url, "https://b.com/");
    assert.equal(again.at(-1).x, 50);

    const sent = posts.length;
    for (const fn of cleanups) fn();
    assert.deepEqual(posts.at(-1), { op: "hide", id: "v1" });
    assert.equal(posts.length, sent + 1);
    assert.equal(winHandlers.pointermove, undefined, "listeners removed");
    assert.equal(docHandlers.visibilitychange, undefined);
    assert.equal(docHandlers.transitionrun, undefined);
    assert.equal(docHandlers.animationstart, undefined);
  } finally {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  }
});
