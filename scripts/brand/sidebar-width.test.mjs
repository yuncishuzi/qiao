// node --test scripts/brand/sidebar-width.test.mjs
// dsh-qiao-brand starts the left sidebar at dsh's narrowest width (264) instead of
// its 280 default, and puts it back at 264 when it reopens after a collapse.
// The browser half is one ModuleLoader factory, loaded with a stub loader and
// stub React, as in scripts/annotate/annotate.test.mjs. The store below behaves
// like dsh-client-store's: actions write synchronously and notify subscribers
// synchronously, also when a subscriber writes again.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CLIENT = join(ROOT, "internal/app/plugins/dsh-qiao-brand/client.js");

function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  const stubRequire = (name) => (name === "react/jsx-runtime" ? { jsx: () => null, jsxs: () => null } : {});
  new Function("window", readFileSync(CLIENT, "utf8"))(window);
  return exported;
}

const { pinSidebarWidth } = loadClient();

/** ui-layout's store, reduced to the sidebar: the same actions and clamp. */
function layoutStore({ viewportWidth = 1440 } = {}) {
  let state = { layoutInfo: { sidebar: 280, viewportWidth, narrowExpanded: false } };
  const listeners = new Set();
  const update = (fn) => {
    const draft = structuredClone(state);
    fn(draft);
    state = draft;
    for (const listener of [...listeners]) listener();
  };
  const instance = {
    getSnapshot: () => state,
    subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    actions: {
      setSidebar: (px) => update((d) => { d.layoutInfo.sidebar = Math.min(420, Math.max(264, Math.round(px))); }),
      toggleSidebar: () => update((d) => {
        if (d.layoutInfo.viewportWidth < 1024) d.layoutInfo.narrowExpanded = !d.layoutInfo.narrowExpanded;
        else d.layoutInfo.sidebar = d.layoutInfo.sidebar === 0 ? 280 : 0;
      }),
    },
  };
  // ui-layout registers `{ ...handle, create: () => instance }` into 'root'.
  const slots = { entries: (key) => (key === "root" ? [{ options: {}, store: { spec: {}, create: () => instance } }] : []) };
  return { instance, slots, width: () => state.layoutInfo.sidebar };
}

test("the sidebar starts at 264 before anything reads the store", () => {
  const { slots, width } = layoutStore();
  pinSidebarWidth(slots);
  assert.equal(width(), 264);
});

test("reopening after a collapse gives 264 again, and no subscriber ever sees 280", () => {
  const { instance, slots, width } = layoutStore();
  pinSidebarWidth(slots);
  instance.actions.setSidebar(360); // dragged wider in this run
  const seen = [];
  instance.subscribe(() => seen.push(width()));
  instance.actions.toggleSidebar();
  assert.equal(width(), 0);
  instance.actions.toggleSidebar();
  assert.equal(width(), 264);
  // A React-like reader subscribed after the pin reads the snapshot when notified: the pin has already corrected it.
  assert.ok(!seen.includes(280), `seen ${seen}`);
});

test("a width the user dragged to stays as long as the sidebar stays open", () => {
  const { instance, slots, width } = layoutStore();
  pinSidebarWidth(slots);
  instance.actions.setSidebar(280);
  assert.equal(width(), 280);
  instance.actions.setSidebar(400);
  assert.equal(width(), 400);
});

test("narrow windows only flip the expansion; the width stays 264", () => {
  const { instance, slots, width } = layoutStore({ viewportWidth: 900 });
  pinSidebarWidth(slots);
  instance.actions.toggleSidebar();
  instance.actions.toggleSidebar();
  assert.equal(width(), 264);
});

test("the disposer stops the reopen correction", () => {
  const { instance, slots, width } = layoutStore();
  const off = pinSidebarWidth(slots);
  off();
  instance.actions.toggleSidebar();
  instance.actions.toggleSidebar();
  assert.equal(width(), 280);
});

test("without ui-layout's store under 'root' it does nothing and does not throw", () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const off = pinSidebarWidth({ entries: () => [{ options: {} }] });
    assert.equal(typeof off, "function");
    off();
  } finally {
    console.warn = warn;
  }
});

test("the plugin hooks in on the 'sidebar' slot's declaration", () => {
  assert.match(readFileSync(CLIENT, "utf8"), /ctx\.slots\.inject\("sidebar", \(\) => pinSidebarWidth\(ctx\.slots\)\)/);
});
