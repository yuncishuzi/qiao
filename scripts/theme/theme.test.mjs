// Unit tests for dsh-qiao-theme, the bridge that makes dsh's own UI follow the
// qiao-ui palette through dsh's theme service (theme.overrideTokens).
// The browser half is one ModuleLoader factory, loaded with a stub loader; the
// page is a small fake DOM whose getComputedStyle resolves var(--qu-*) from a
// token table per palette × mode, the way qiao-ui's tokens.css does on the
// hidden probes.
// Run with the runtime's Node: "$RT/node" --test scripts/theme/*.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-theme/client.js");

/** The qiao-ui tokens the fake page knows (test values, not qiao-ui's). */
function tokens(primary, extra = {}) {
  return {
    light: {
      "--qu-bg": "#fafafa", "--qu-surface": "#ffffff", "--qu-surface-2": "#f5f5f5", "--qu-fill": "#eeeeee",
      "--qu-hover": "rgba(0, 0, 0, 0.04)", "--qu-press": "rgba(0, 0, 0, 0.07)", "--qu-border": "#e5e5e5",
      "--qu-border-strong": "#d5d5d5", "--qu-control-border": "#888888", "--qu-fg": "#111111", "--qu-muted": "#555555",
      "--qu-subtle": "#666666", "--qu-primary": primary.light, "--qu-primary-deep": "#000001", "--qu-on-primary": "#ffffff",
      "--qu-danger": "#d00000", "--qu-danger-text": "#c00000", "--qu-ok": "#00a000", "--qu-ok-text": "#007000",
      "--qu-ok-soft": "#e0f5e0", "--qu-info-text": "#2060c0", "--qu-warn": "#805000", "--qu-warn-dot": "#f0b000",
      "--qu-ind-warn": "#a06000", "--qu-link-underline": "none", ...extra.light,
    },
    dark: {
      "--qu-bg": "#101010", "--qu-surface": "#181818", "--qu-surface-2": "#202020", "--qu-fill": "#2a2a2a",
      "--qu-hover": "rgba(255, 255, 255, 0.06)", "--qu-press": "rgba(255, 255, 255, 0.1)", "--qu-border": "#333333",
      "--qu-border-strong": "#444444", "--qu-control-border": "#777777", "--qu-fg": "#eeeeee", "--qu-muted": "#bbbbbb",
      "--qu-subtle": "#999999", "--qu-primary": primary.dark, "--qu-primary-deep": "#fffffe", "--qu-on-primary": "#101010",
      "--qu-danger": "#cc3333", "--qu-danger-text": "#ff6666", "--qu-ok": "#55cc88", "--qu-ok-text": "#55cc88",
      "--qu-ok-soft": "#102010", "--qu-info-text": "#77bbff", "--qu-warn": "#ffd060", "--qu-warn-dot": "#faa010",
      "--qu-ind-warn": "#ffd060", "--qu-link-underline": "none", ...extra.dark,
    },
  };
}
const PALETTES = {
  dusk: tokens({ light: "#b85a3a", dark: "#e08a68" }),
  sea: tokens({ light: "#2b6cf0", dark: "#5b92ff" }),
  ink: tokens({ light: "#1c1c1f", dark: "#ececef" }, { light: { "--qu-link-underline": "underline" }, dark: { "--qu-link-underline": "underline" } }),
};

/** A fake page: elements, attributes, inline custom properties, getComputedStyle, MutationObserver. */
function fakePage({ palettes = PALETTES, platform } = {}) {
  const observers = new Set();
  class El {
    constructor(tag) { this.tag = tag; this.attrs = new Map(); this.children = []; this.parent = null; this.props = new Map(); const el = this;
      this.style = { set cssText(v) { el.cssText = v; }, setProperty: (n, v) => el.props.set(n, v), getPropertyValue: (n) => el.props.get(n) ?? "" }; }
    setAttribute(name, value) {
      const old = this.attrs.get(name);
      this.attrs.set(name, String(value));
      for (const mo of observers) if (mo.target === this && mo.filter.includes(name) && old !== String(value)) mo.cb([{ attributeName: name }]);
    }
    getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
    appendChild(child) { child.parent = this; this.children.push(child); return child; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  }
  const root = new El("html");
  const body = root.appendChild(new El("body"));
  if (platform) root.setAttribute("data-platform", platform);
  const document = { documentElement: root, body, createElement: (tag) => new El(tag) };
  const resolve = (value, table) => {
    let missing = false;
    const out = value.replace(/var\((--qu-[\w-]+)\)/g, (_, name) => (name in table ? table[name] : ((missing = true), "")));
    return missing ? "" : out;
  };
  document.defaultView = {
    getComputedStyle: (el) => {
      assert.ok(el.parent && el.parent.parent === body, "probes are read while they are in the document");
      const table = palettes[el.getAttribute("data-qu-palette")]?.[el.getAttribute("data-qu-mode")] ?? {};
      return { getPropertyValue: (name) => (name.startsWith("--qu-") ? table[name] ?? "" : resolve(el.props.get(name) ?? "", table)) };
    },
  };
  class MutationObserver {
    constructor(cb) { this.cb = cb; }
    observe(target, opts) { this.target = target; this.filter = opts.attributeFilter; observers.add(this); }
    disconnect() { observers.delete(this); }
  }
  return { document, MutationObserver, root, body, observers };
}

function loadClient(page) {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  const stubRequire = (name) => (name === "dsh-qiao-ui" ? { DEFAULT_PALETTE: "dusk" } : {});
  new Function("window", "document", "MutationObserver", readFileSync(CLIENT, "utf8"))(window, page.document, page.MutationObserver);
  return exported;
}

/** A fake client ctx: theme.overrideTokens records each call and its disposer; ctx.effect runs and keeps the teardown. */
function fakeCtx() {
  const log = [];
  const effects = [];
  const ctx = {
    theme: {
      overrideTokens(source, tokens) {
        const call = { source, tokens, disposed: false };
        log.push({ op: "override", call });
        return () => { call.disposed = true; log.push({ op: "dispose", call }); };
      },
    },
    effect(fn, label) { effects.push({ teardown: fn(), label }); },
  };
  return { ctx, log, effects, overrides: () => log.filter((e) => e.op === "override").map((e) => e.call) };
}

function start({ platform, palette } = {}) {
  const page = fakePage({ platform });
  if (palette) page.root.setAttribute("data-qu-palette", palette);
  const client = loadClient(page);
  const fake = fakeCtx();
  client.apply(fake.ctx);
  return { page, client, ...fake };
}

test("the plugin injects the theme service and exports apply", () => {
  const { client } = start();
  assert.deepEqual(client.inject, ["theme"]);
  assert.equal(typeof client.apply, "function");
});

test("overrideTokens gets one { light, dark } pair of plain strings per --dsw-* token", () => {
  const { overrides, page } = start({ palette: "dusk" });
  const [call] = overrides();
  assert.equal(overrides().length, 1);
  assert.equal(call.source, "dsh-qiao-theme");
  const entries = Object.entries(call.tokens);
  assert.ok(entries.length > 50, `only ${entries.length} tokens`);
  for (const [name, value] of entries) {
    assert.match(name, /^--dsw-/);
    assert.deepEqual(Object.keys(value).sort(), ["dark", "light"], name);
    assert.equal(typeof value.light, "string", name);
    assert.equal(typeof value.dark, "string", name);
    assert.ok(value.light !== "" && value.dark !== "", name);
    assert.doesNotMatch(value.light + value.dark, /var\(/, `${name} still has a var()`);
  }
  // Values come from the probe of each mode, not from the plugin.
  assert.deepEqual(call.tokens["--dsw-alias-bg-base"], { light: "#fafafa", dark: "#101010" });
  assert.deepEqual(call.tokens["--dsw-alias-state-business-primary"], { light: "#b85a3a", dark: "#e08a68" });
  assert.deepEqual(call.tokens["--dsw-alias-label-on-color"], { light: "#ffffff", dark: "#101010" });
  assert.deepEqual(call.tokens["--dsw-alias-bg-layer-2"], { light: "#ffffff", dark: "#202020" });
  assert.deepEqual(call.tokens["--dsw-alias-bg-document-selection"], { light: "color-mix(in srgb, #b85a3a 30%, transparent)", dark: "color-mix(in srgb, #e08a68 30%, transparent)" });
  // The toast is a reversed surface: its action takes the other scheme's primary-deep.
  assert.deepEqual(call.tokens["--dsw-alias-toast-action"], { light: "#fffffe", dark: "#000001" });
  // Coloured palettes link in the primary.
  assert.deepEqual(call.tokens["--dsw-alias-link"], { light: "#b85a3a", dark: "#e08a68" });
  // Probes are gone afterwards; only the elevation style (ELEVATION_CSS, no head in the fake page) stays.
  assert.deepEqual(page.body.children.map((el) => el.attrs.get("data-plugin-css")), ["dsh-qiao-theme/elevation"]);
});

test("without a data-qu-palette the default palette is used", () => {
  const { overrides } = start();
  assert.equal(overrides()[0].tokens["--dsw-alias-brand-primary"].light, "#b85a3a");
});

test("ink (underlined links in qiao-ui) links in the info colour, not in the text colour", () => {
  const { overrides } = start({ palette: "ink" });
  assert.deepEqual(overrides()[0].tokens["--dsw-alias-link"], { light: "#2060c0", dark: "#77bbff" });
});

test("tokens with a fixed meaning stay dsh's", () => {
  const { overrides, client } = start({ palette: "dusk" });
  const names = Object.keys(overrides()[0].tokens);
  const fixed = /^--dsw-(alias-(chart|json-tree|code-diff|file-diff|illustration|hovercard|bg-mask|button-tool-bar)-|alias-(trajectory-accent|state-done-primary)$|specific-(file-upload-track|guide-hero|sidebar-glass)|static-)/;
  assert.deepEqual(names.filter((n) => fixed.test(n)), []);
  // No colour literal is copied into the map: every value is built from --qu-* tokens.
  const exprs = Object.values({ ...client.__test.MAP, ...client.__test.PLATFORM.darwin }).flatMap((v) => (typeof v === "string" ? [v] : typeof v === "function" ? [] : Object.values(v)));
  for (const e of exprs) assert.doesNotMatch(e, /#[0-9a-f]{3}|rgba?\(|hsla?\(/i, e);
});

test("changing the palette disposes the old layer first, then overrides again", () => {
  const { page, log, overrides } = start({ palette: "dusk" });
  page.root.setAttribute("data-qu-palette", "sea");
  assert.deepEqual(log.map((e) => e.op), ["override", "dispose", "override"]);
  assert.equal(log[1].call, log[0].call, "the disposed layer is the first one");
  const [first, second] = overrides();
  assert.equal(first.disposed, true);
  assert.equal(second.disposed, false);
  assert.deepEqual(second.tokens["--dsw-alias-brand-primary"], { light: "#2b6cf0", dark: "#5b92ff" });
  // Setting the same palette again does nothing.
  page.root.setAttribute("data-qu-palette", "sea");
  page.root.setAttribute("data-qu-mode", "dark");
  assert.equal(overrides().length, 2);
});

test("on macOS the menu and the sidebar glass are re-tinted and stay translucent", () => {
  const mac = start({ platform: "darwin", palette: "dusk" }).overrides()[0].tokens;
  assert.deepEqual(mac["--dsw-specific-sidebar-tint"], { light: "color-mix(in srgb, #f5f5f5 75%, transparent)", dark: "color-mix(in srgb, #101010 70%, transparent)" });
  assert.deepEqual(mac["--dsw-specific-menu"], { light: "color-mix(in srgb, #f5f5f5 94%, transparent)", dark: "color-mix(in srgb, #2a2a2a 94%, transparent)" });
  const other = start({ palette: "dusk" }).overrides()[0].tokens;
  assert.equal(other["--dsw-specific-sidebar-tint"], undefined);
  assert.equal(other["--dsw-specific-menu"], undefined, "elsewhere --dsw-specific-menu is var(--dsw-menu-surface-fill), which is mapped");
  assert.match(other["--dsw-menu-surface-fill"].light, /transparent\)$/);
});

test("a platform change re-resolves the layer", () => {
  const { page, log, overrides } = start({ palette: "dusk" });
  page.root.setAttribute("data-platform", "darwin");
  assert.deepEqual(log.map((e) => e.op), ["override", "dispose", "override"]);
  assert.ok(overrides()[1].tokens["--dsw-specific-sidebar-tint"]);
});

test("disposing the plugin removes the layer and stops following the palette", () => {
  const { page, effects, log, overrides } = start({ palette: "dusk" });
  // Two effects: the elevation style (dsh declares those on body, body *) and the token layer.
  assert.equal(effects.length, 2);
  assert.match(page.body.children[0].textContent, /:root body,:root body \*\{--dsw-elevation-soft:/);
  for (const e of effects) e.teardown();
  assert.deepEqual(page.body.children, []);
  assert.deepEqual(log.map((e) => e.op), ["override", "dispose"]);
  assert.equal(page.observers.size, 0);
  page.root.setAttribute("data-qu-palette", "sea");
  assert.equal(overrides().length, 1);
});

test("without qiao-ui's tokens on the page nothing is overridden", () => {
  const page = fakePage({ palettes: {} });
  const client = loadClient(page);
  const fake = fakeCtx();
  client.apply(fake.ctx);
  assert.equal(fake.overrides().length, 0);
});

test("a token whose qiao-ui source is missing is left to dsh, the rest still apply", () => {
  const palettes = { dusk: tokens({ light: "#b85a3a", dark: "#e08a68" }) };
  delete palettes.dusk.dark["--qu-ind-warn"];
  const page = fakePage({ palettes });
  page.root.setAttribute("data-qu-palette", "dusk");
  const client = loadClient(page);
  const fake = fakeCtx();
  client.apply(fake.ctx);
  const t = fake.overrides()[0].tokens;
  assert.equal(t["--dsw-alias-state-warn-primary"], undefined);
  assert.ok(t["--dsw-alias-bg-base"]);
});
