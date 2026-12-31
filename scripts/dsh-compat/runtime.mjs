// Shared helpers for the dsh compatibility suite: where the runtime under test
// is, how to read its packages, and how to compose the patch rows of the web
// profile the way dsh does (dsh-app-boot applyEntryPatches), without booting.
//
// The runtime is the directory scripts/sync-dsh.sh fills (node, VERSION,
// node_modules/@deepseek-ai/dsh): QIAO_RT, else DSH_VENDOR_DIR, else
// vendor/dsh.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const RT = resolve(process.env.QIAO_RT || process.env.DSH_VENDOR_DIR || join(ROOT, "vendor", "dsh"));
export const PLUGINS = join(ROOT, "internal", "app", "plugins");
export const PATCH_FILE = join(ROOT, "internal", "app", "qiao.patch.yml");
export const NM = join(RT, "node_modules");
export const DSH_PACKAGE = join(NM, "@deepseek-ai", "dsh", "package.json");

if (!existsSync(DSH_PACKAGE)) {
  throw new Error(`no dsh runtime at ${RT}; run scripts/sync-dsh.sh or set QIAO_RT`);
}

/** js-yaml from the runtime, so the suite needs no install of its own. */
const yaml = createRequire(DSH_PACKAGE)("js-yaml");

/** `!!js` expressions are kept as { js } and never evaluated. */
const JS_TYPE = new yaml.Type("tag:yaml.org,2002:js", { kind: "scalar", construct: (source) => ({ js: source }) });
const SCHEMA = yaml.DEFAULT_SCHEMA.extend([JS_TYPE]);

export function parseYAML(text) {
  return yaml.load(text, { schema: SCHEMA }) ?? [];
}

export function readJSON(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function pinnedVersion() {
  return readFileSync(join(ROOT, "dsh.version"), "utf8").trim();
}

export function packageDir(name) {
  return join(NM, ...name.split("/"));
}

export function hasPackage(name) {
  return existsSync(join(packageDir(name), "package.json"));
}

/** The package a module specifier names: `@scope/pkg/sub` → `@scope/pkg`. */
export function packageOf(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** Every file under dir whose name passes keep, depth first. */
export function walk(dir, keep = () => true, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, keep, out);
    else if (keep(path)) out.push(path);
  }
  return out;
}

const isCode = (path) => /\.(m?js|cjs)$/.test(path) && !/[\\/]types[\\/]/.test(path);

/** The compiled code of one runtime package, concatenated (cached). */
const codeCache = new Map();
export function packageCode(name) {
  if (!codeCache.has(name)) {
    codeCache.set(name, walk(packageDir(name), isCode).map((path) => readFileSync(path, "utf8")).join("\n"));
  }
  return codeCache.get(name);
}

/** The compiled code of every @deepseek-ai package, concatenated (cached). */
let allCode;
export function runtimeCode() {
  if (allCode === undefined) {
    const scope = join(NM, "@deepseek-ai");
    allCode = readdirSync(scope)
      .filter((name) => statSync(join(scope, name)).isDirectory())
      .map((name) => packageCode(`@deepseek-ai/${name}`))
      .join("\n");
  }
  return allCode;
}

// ── minification-proof matching ─────────────────────────────────────────────
// From 0.2.2 dsh ships its browser packages minified: no whitespace, strings in
// backticks (`a` for "a"), `!0` for true. Anchors are written against the
// readable build, so both sides are flattened before they are compared: all
// whitespace dropped, every ' and ` turned into ". Local variable names are not
// mangled (the build keeps them), so the rest of an anchor still means what it
// meant.

/** text with whitespace removed and every quote character turned into ". */
export function flatten(text) {
  return text.replace(/[`']/g, '"').replace(/\s+/g, "");
}

const flatCache = new Map();
/** packageCode(name), flattened (cached). */
export function packageFlat(name) {
  if (!flatCache.has(name)) flatCache.set(name, flatten(packageCode(name)));
  return flatCache.get(name);
}

let allFlat;
/** runtimeCode(), flattened (cached). */
export function runtimeFlat() {
  allFlat ??= flatten(runtimeCode());
  return allFlat;
}

/**
 * A regular expression written against readable code, rewritten to run on
 * flattened code: literal spaces, \n, \t and \s (with its quantifier) dropped,
 * ' and ` turned into ". [\s\S] becomes [\S], which on flattened code still
 * matches any character.
 */
export function flatPattern(re) {
  const source = re.source.replace(/\\s[*+?]?/g, "").replace(/\\[nt]/g, "").replace(/ /g, "").replace(/['`]/g, '"');
  return new RegExp(source, re.flags);
}

/** Whether a package's code contains anchor (a string or a RegExp), readable or minified. */
export function packageHas(name, anchor) {
  const code = packageCode(name);
  if (typeof anchor === "string") return code.includes(anchor) || packageFlat(name).includes(flatten(anchor));
  return anchor.test(code) || flatPattern(anchor).test(packageFlat(name));
}

/**
 * Modules browser plugins get from the page instead of node_modules (react,
 * cordis, dsh-client-store, ...): since dsh 0.3.0 the client packages'
 * `provides` plus the frontend's static table; before, one object literal in
 * the frontend's boot code, `{react:…,"react/jsx-runtime":…,…}`. undefined
 * when none is found.
 */
export function sharedClientModules() {
  // dsh 0.3.0: client packages register the modules they share through the
  // module loader's `provides: { "react": … }` (react and friends come from
  // dsh-client-ui-react); before, the web frontend's bundle held one table.
  const provided = new Set();
  for (const name of readdirSync(join(NM, "@deepseek-ai"))) {
    const client = join(NM, "@deepseek-ai", name, "lib", "client.js");
    if (!existsSync(client)) continue;
    const m = readFileSync(client, "utf8").match(/\bprovides:\{([^}]*)\}/);
    if (m) for (const x of m[1].matchAll(/"([^"]+)":/g)) provided.add(x[1]);
  }
  // The frontend still links a few itself: Object.values({"@deepseek-ai/cordis":…,zod:…,"@deepseek-ai/dsh-client-store":…}).
  const frontend = join(packageDir("@deepseek-ai/dsh-web-frontend"), "dist");
  for (const file of walk(frontend, (path) => path.endsWith(".js"))) {
    const m = readFileSync(file, "utf8").match(/Object\.values\(\{("@deepseek-ai\/cordis":[^}]*)\}\)/);
    if (m) for (const x of m[1].matchAll(/(?:"([^"]+)"|\b([\w$]+)):\w+\(/g)) provided.add(x[1] ?? x[2]);
  }
  if (provided.size > 0) return provided;
  const dist = join(packageDir("@deepseek-ai/dsh-web-frontend"), "dist");
  for (const file of walk(dist, (path) => path.endsWith(".js"))) {
    const m = readFileSync(file, "utf8").match(/\{react:\w+,("react\/jsx-runtime":[^}]*)\}/);
    if (m) return new Set(["react", ...[...m[1].matchAll(/"([^"]+)":/g)].map((x) => x[1])]);
  }
  return undefined;
}

/**
 * The bundles of the stock web profile, read from the profile templates
 * (`web: { bundles: [...] }`): in dsh-official-bundles since 0.2.2, in
 * dsh-app-boot before. undefined when the line is gone from both.
 */
export function webBundles() {
  for (const pkg of ["@deepseek-ai/dsh-official-bundles", "@deepseek-ai/dsh-app-boot"]) {
    if (!hasPackage(pkg)) continue;
    const m = packageCode(pkg).match(/\bweb:\s*\{\s*bundles:\s*\[([^\]]*)\]/);
    if (m) return [...m[1].matchAll(/["'`]([^"'`]+)["'`]/g)].map((x) => x[1]);
  }
  return undefined;
}

/** A bundle's patch files, in the order its package.json lists them. */
export function bundlePatchFiles(name) {
  const dir = packageDir(name);
  const declared = readJSON(join(dir, "package.json")).dsh?.bundle?.patch ?? "./cordis.patch.yml";
  return (Array.isArray(declared) ? declared : [declared]).map((file) => join(dir, file));
}

/**
 * Applies patch lists in order the way dsh-app-boot's applyEntryPatches does,
 * tracking only what the suite needs: each row's package name, whether it is a
 * group, its `disabled` value (true, or an unevaluated { js } expression) and
 * where it came from. Returns the rows and the warnings dsh would
 * print ("entry not found", "not a group").
 */
export function composeRows(layers) {
  const rows = new Map();
  const warnings = [];
  const add = (entries, source) => {
    for (const entry of entries ?? []) {
      if (entry?.id) rows.set(entry.id, { name: entry.name, group: entry.group === true, disabled: entry.disabled, source });
      if (entry?.group && Array.isArray(entry.config)) add(entry.config, source);
    }
  };
  for (const { source, patches } of layers) {
    for (const patch of patches) {
      const { id, insert, name } = patch ?? {};
      if (insert) {
        if (id) {
          const target = rows.get(id);
          if (!target) { warnings.push(`${source}: patch insert: entry ${id} not found`); continue; }
          if (!target.group) { warnings.push(`${source}: patch insert: entry ${id} is not a group`); continue; }
        }
        add(insert, source);
        continue;
      }
      if (!id) { warnings.push(`${source}: patch: id is required for non-insert patches`); continue; }
      const target = rows.get(id);
      if (!target) { warnings.push(`${source}: patch: entry ${id} not found`); continue; }
      if (name) target.name = name;
      if ("disabled" in patch) target.disabled = patch.disabled;
    }
  }
  return { rows, warnings };
}

/** The web profile's bundle layers, parsed. */
export function webProfileLayers() {
  const bundles = webBundles() ?? ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"];
  return bundles.flatMap((bundle) =>
    bundlePatchFiles(bundle).map((file) => ({ source: `${bundle}/${file.slice(packageDir(bundle).length + 1)}`, patches: parseYAML(readFileSync(file, "utf8")) })),
  );
}

/** qiao.patch.yml with {{QIAO_PLUGINS}} and {{QIAO_DSH_RUNTIME}} filled in as launchpatch.go does. */
export function renderedPatch(pluginsDir = PLUGINS) {
  return readFileSync(PATCH_FILE, "utf8")
    .replaceAll("{{QIAO_PLUGINS}}", pluginsDir.replaceAll("\\", "/"))
    .replaceAll("{{QIAO_DSH_RUNTIME}}", RT.replaceAll("\\", "/"));
}

export function qiaoPatch() {
  return parseYAML(renderedPatch());
}

/** Qiao's plugin directories (dsh-qiao-*, browser-skill, qiao-im, ...). */
export function qiaoPlugins() {
  return readdirSync(PLUGINS).filter((name) => existsSync(join(PLUGINS, name, "package.json")));
}

/** A Qiao plugin's code: its .js/.mjs/.cjs files outside node_modules. */
export function pluginFiles(name) {
  return walk(join(PLUGINS, name), (path) => /\.(m?js|cjs)$/.test(path));
}
