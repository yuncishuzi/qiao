// Static compatibility checks between Qiao (qiao.patch.yml and the plugins
// under internal/app/plugins) and a dsh runtime, without starting dsh.
// Upstream changes to row ids, packages, config keys, slots, services, locale
// keys or DOM class names do not make dsh fail: the patch row only warns and
// the plugin quietly does nothing. These tests turn each of them into a
// failure that names what moved.
//
// Run with the runtime's Node (scripts/dsh-compat.sh does this for you):
//   QIAO_RT="$RT" "$RT/node" --test scripts/dsh-compat/compat.test.mjs
// $RT is a runtime directory from scripts/sync-dsh.sh (default vendor/dsh).
//
// When a check fails because Qiao relies on something dsh renamed, fix Qiao,
// not the expectation, and record the new anchor here.
//
// From 0.2.2 dsh's browser packages are minified. Slots, services and anchors
// are matched through runtime.mjs flatten() (no whitespace, one kind of quote),
// so an anchor written against the readable build still holds on the minified
// one, and a failure means the code really changed.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  DSH_PACKAGE, PLUGINS, RT, composeRows, hasPackage, packageCode, packageDir, packageFlat, packageHas, packageOf,
  pinnedVersion, pluginFiles, qiaoPatch, qiaoPlugins, readJSON, runtimeCode, runtimeFlat, sharedClientModules,
  walk, webBundles, webProfileLayers,
} from "./runtime.mjs";

const read = (path) => readFileSync(path, "utf8");
const rows = composeRows(webProfileLayers());

// ── the runtime itself ──────────────────────────────────────────────────────

test("runtime matches dsh.version", () => {
  const version = readJSON(DSH_PACKAGE).version;
  if (process.env.QIAO_COMPAT_ANY_VERSION === "1") return;
  assert.equal(version, pinnedVersion(), `runtime at ${RT} is ${version}; set QIAO_COMPAT_ANY_VERSION=1 to test another version on purpose`);
  const stamp = join(RT, "VERSION");
  if (existsSync(stamp)) assert.equal(read(stamp).trim(), version, "VERSION stamp differs from the installed @deepseek-ai/dsh");
});

test("web profile is still dsh-base + dsh-web-app", () => {
  // Qiao starts `--profile web`; the composition below assumes these bundles.
  assert.deepEqual(webBundles(), ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"]);
  assert.deepEqual(rows.warnings, [], "the stock web profile itself has patch warnings");
});

// ── qiao.patch.yml against the web profile ─────────────────────────────────

const patch = qiaoPatch();
const overrides = patch.filter((item) => !item.insert);
const inserted = patch.flatMap((item) => item.insert ?? []);

test("every row qiao.patch.yml overrides or disables exists", () => {
  const { warnings } = composeRows([...webProfileLayers(), { source: "qiao.patch.yml", patches: patch }]);
  assert.deepEqual(warnings, [], "dsh only warns about these and leaves the row as it was");
});

test("every package qiao.patch.yml names is in the runtime", () => {
  const missing = [];
  for (const row of [...overrides, ...inserted]) {
    if (typeof row.name !== "string") continue;
    if (row.name.startsWith("@deepseek-ai/")) {
      if (!hasPackage(row.name)) missing.push(`${row.id}: ${row.name}`);
    } else if (!existsSync(row.name)) {
      missing.push(`${row.id}: ${row.name} (Qiao plugin file)`);
    }
  }
  assert.deepEqual(missing, []);
});

test("every Qiao row id is unused by the web profile", () => {
  // An inserted row whose id dsh also uses would shadow or be shadowed by it.
  const clashes = inserted.filter((row) => rows.rows.has(row.id)).map((row) => `${row.id} (dsh: ${rows.rows.get(row.id).name})`);
  assert.deepEqual(clashes, []);
});

test("Qiao inserts no second row of a package the web profile already mounts", () => {
  // Two rows of one package register the same providers and tools; dsh throws
  // on the second ("a skill provider named … is already registered") and that
  // row does not activate. 0.2.2 added skill-office and workspace-dependencies
  // to the web profile, which Qiao used to insert itself. Patch the stock row
  // instead, or disable it with `disabled: true` before inserting another.
  // boot.test.mjs cannot see this when the rows are conditionally disabled.
  // dsh-agent-preset rows are declarations, one per preset id (the web profile
  // itself has four); the registry refuses a repeated id, which "every Qiao row
  // id is unused" and the boot cover.
  const DECLARATIONS = new Set(["@deepseek-ai/dsh-agent-preset"]);
  const { rows: composed } = composeRows([...webProfileLayers(), { source: "qiao.patch.yml", patches: overrides }]);
  const stock = new Map();
  for (const [id, row] of composed) if (typeof row.name === "string" && row.disabled !== true) stock.set(row.name, id);
  const doubled = inserted
    .filter((row) => typeof row.name === "string" && row.name.startsWith("@deepseek-ai/") && !DECLARATIONS.has(row.name) && stock.has(row.name))
    .map((row) => `${row.id} (${row.name}) duplicates the web profile's ${stock.get(row.name)}`);
  assert.deepEqual(doubled, []);
});

test("no browser row the web profile keeps waits for a service only a row Qiao disables provides", () => {
  // A client plugin whose top-level inject names a service nobody provides never starts, and dsh's Plugins page
  // then reports "client-modules: … is waiting for activation" (0.3.0's ui-account-notifications waited for
  // accountUi from ui-settings-account, which Qiao disables). Disable such a row too, or provide the service.
  const { rows: composed } = composeRows([...webProfileLayers(), { source: "qiao.patch.yml", patches: overrides }]);
  const PROVIDES = /(?:super\(ctx,\s*|\.provide\()[`"']([\w.]+)[`"']/g;
  const servicesOf = (name) => {
    const dir = packageDir(packageOf(name));
    return existsSync(dir) ? new Set([...packageCode(packageOf(name)).matchAll(PROVIDES)].map((m) => m[1])) : new Set();
  };
  const live = [...composed].filter(([, row]) => typeof row.name === "string" && row.disabled !== true);
  const off = [...composed].filter(([, row]) => typeof row.name === "string" && row.disabled === true);
  const alive = new Set(live.flatMap(([, row]) => [...servicesOf(row.name)]));
  for (const plugin of qiaoPlugins()) for (const file of pluginFiles(plugin)) for (const m of read(file).matchAll(PROVIDES)) alive.add(m[1]);
  const lost = new Map();
  for (const [id, row] of off) for (const service of servicesOf(row.name)) if (!alive.has(service)) lost.set(service, id);
  const waiting = [];
  for (const [id, row] of live) {
    const client = join(packageDir(packageOf(row.name)), "lib", "client.js");
    if (!existsSync(client)) continue;
    const top = readFileSync(client, "utf8").match(/const inject=\[([^\]]*)\]/);
    for (const [, service] of top ? top[1].matchAll(/[`"']([\w.]+)[`"']/g) : []) {
      if (lost.has(service)) waiting.push(`${id} (${row.name}) waits for ${service}, provided only by the disabled ${lost.get(service)}`);
    }
  }
  assert.deepEqual(waiting, []);
});

test("every plugin's declared detail page is in the runtime (scripts/prune-dsh.sh keeps DETAIL*.md)", () => {
  // Since 0.3.0 the Plugins page reads each plugin's detail file (locale/*.json meta.detail); a missing one shows
  // 「插件声明的详细介绍文件无效」 and the page keeps reloading it, so every plugin page flickers.
  const missing = [];
  const scope = join(packageDir("@deepseek-ai/dsh"), "..");
  for (const pkg of readdirSync(scope)) {
    const locale = join(scope, pkg, "locale");
    if (!existsSync(locale)) continue;
    for (const file of readdirSync(locale).filter((name) => name.endsWith(".json"))) {
      let detail;
      try {
        detail = JSON.parse(read(join(locale, file)))?.meta?.detail;
      } catch {
        continue;
      }
      if (typeof detail === "string" && !existsSync(join(scope, pkg, detail))) missing.push(`@deepseek-ai/${pkg}: ${detail}`);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

test("every markdown file dsh's own code reads by a relative path is in the runtime (skills, references)", () => {
  // 0.3.0's official-plugins skill reads ../skills/official-plugins.md; pruned away, the skill failed with ENOENT and
  // the model never got the card instructions. scripts/prune-dsh.sh keeps @deepseek-ai packages' markdown.
  const missing = [];
  const scope = join(packageDir("@deepseek-ai/dsh"), "..");
  for (const pkg of readdirSync(scope)) {
    const lib = join(scope, pkg, "lib");
    if (!existsSync(lib)) continue;
    for (const file of readdirSync(lib).filter((name) => name.endsWith(".js"))) {
      for (const [, rel] of read(join(lib, file)).matchAll(/["'`](\.\.?\/[\w./-]+\.md)["'`]/g)) {
        if (!existsSync(join(lib, rel))) missing.push(`@deepseek-ai/${pkg}: ${rel} (from lib/${file})`);
      }
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

/** Config keys whose children are names Qiao chooses, not schema keys. */
const FREE_KEYS = new Set(["providers", "headers"]);

function configKeys(config, prefix = "", out = []) {
  if (config === null || typeof config !== "object" || Array.isArray(config) || "js" in config) return out;
  for (const [key, value] of Object.entries(config)) {
    out.push({ key, path: prefix + key });
    if (FREE_KEYS.has(key) && value && typeof value === "object") {
      for (const [name, child] of Object.entries(value)) configKeys(child, `${prefix}${key}.${name}.`, out);
    } else {
      configKeys(value, `${prefix}${key}.`, out);
    }
  }
  return out;
}

/** The file a package's `exports["./config"]` points at (string or condition object), or null. */
function configModule(pkg) {
  let target = readJSON(join(packageDir(pkg), "package.json")).exports?.["./config"];
  while (target !== null && typeof target === "object") target = target.import ?? target.default ?? target.require ?? null;
  if (typeof target !== "string") return null;
  const file = join(packageDir(pkg), target);
  return existsSync(file) ? file : null;
}

test("config keys Qiao sets on dsh rows are still read by their package", (t) => {
  // A row's config replaces the whole config; a renamed key is dropped by the
  // schema without an error. The check is textual: the key must still appear
  // as a property name in the package's compiled code.
  const missing = [];
  for (const row of [...overrides, ...inserted]) {
    if (row.config === undefined) continue;
    const name = row.name ?? rows.rows.get(row.id)?.name;
    if (typeof name !== "string" || !name.startsWith("@deepseek-ai/")) continue;
    // A platform package not in this runtime (dsh-cua-windows on a Mac) has nothing to check here:
    // say which keys went unchecked, so a run on the other platform is known to be needed.
    if (!hasPackage(name)) {
      t.diagnostic(`skipped ${row.id} (${name}, not in this runtime): ${configKeys(row.config).map((k) => k.path).join(", ")}`);
      continue;
    }
    // A package can take its config schema from another one (dsh-cua-macos reads
    // @deepseek-ai/dsh-cua/config): the keys are read in that package's config module only.
    let code = packageCode(name);
    for (const [, from] of code.matchAll(/["'](@deepseek-ai\/[\w-]+)\/config["']/g)) {
      if (from === name || !hasPackage(from)) continue;
      const file = configModule(from);
      if (file) code += "\n" + read(file);
      else t.diagnostic(`${row.id} (${name}) imports ${from}/config, which has no exports["./config"] file`);
    }
    for (const { key, path } of configKeys(row.config)) {
      const used = new RegExp(`(^|[^\\w$])${key}\\s*[:?(]|["'\`]${key}["'\`]`).test(code);
      if (!used) missing.push(`${row.id} (${name}): ${path}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("repeat-tool-reminder keeps dsh's thresholds and only adds the excluded group_relay", () => {
  // The row replaces the whole config to add group_relay to `exclude`, so the stock values are restated by hand.
  const find = (entries) => {
    for (const entry of entries ?? []) {
      if (entry?.id === "repeat-tool-reminder" && !entry.group) return entry;
      const inner = find(entry?.group ? entry.config : entry?.insert);
      if (inner) return inner;
    }
  };
  const stock = webProfileLayers().map((layer) => find(layer.patches)).filter(Boolean).at(-1)?.config;
  const ours = overrides.find((row) => row.id === "repeat-tool-reminder")?.config;
  assert.ok(stock && ours, "the row and Qiao's override are both there");
  const { exclude, ...rest } = ours;
  const { exclude: stockExclude = [], ...stockRest } = stock;
  assert.deepEqual(rest, stockRest, "dsh-base changed repeat-tool-reminder's config; restate the new values in qiao.patch.yml");
  assert.deepEqual(exclude, [...stockExclude, "group_relay"], "dsh-base's own exclude list, then group_relay");
  assert.match(read(join(PLUGINS, "qiao-bot", "src", "host", "groups.js")), /name: 'group_relay'/, "the excluded tool is still named so");
});

// ── Qiao's plugins against the runtime ─────────────────────────────────────

/** @deepseek-ai packages a plugin imports or depends on, with where. */
function pluginDependencies(name) {
  const found = new Map();
  const note = (spec, where) => {
    if (!spec.startsWith("@deepseek-ai/")) return;
    const pkg = packageOf(spec);
    if (!found.has(pkg)) found.set(pkg, where);
  };
  const manifest = readJSON(join(PLUGINS, name, "package.json"));
  for (const field of ["dependencies", "peerDependencies"]) {
    for (const spec of Object.keys(manifest[field] ?? {})) note(spec, `package.json ${field}`);
  }
  const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bdshImport\s*\(\s*)["'](@deepseek-ai\/[^"']+)["']/g;
  for (const file of pluginFiles(name)) {
    for (const m of read(file).matchAll(IMPORT)) note(m[1], file.slice(PLUGINS.length + 1));
  }
  return found;
}

test("Standard and Batch still carry the persona line dsh-qiao-brand swaps", async () => {
  // dsh-qiao-brand replaces the preset's persona at assembly only when it is exactly this
  // line (Agent spec 2026-11-25 §A1); a reworded upstream line would silently keep "coding agent".
  const { STOCK_PERSONA } = await import(pathToFileURL(join(PLUGINS, "dsh-qiao-brand", "index.js")).href);
  const presets = webProfileLayers().flatMap((layer) => layer.patches.flatMap((patch) => patch?.insert ?? []))
    .filter((row) => row?.name === "@deepseek-ai/dsh-agent-preset");
  const personaOf = (id) => presets.find((row) => row.config?.id === id)?.config.plugins.find((plugin) => plugin.id === "persona")?.config?.prefix;
  assert.equal(personaOf("standard"), STOCK_PERSONA);
  assert.equal(personaOf("ptc"), STOCK_PERSONA);
  assert.notEqual(String(personaOf("cordis")).trim(), STOCK_PERSONA, "Creator mode's persona must stay its own");
});

test("every dsh package Qiao's plugins import is in the runtime", () => {
  // Host code resolves from node_modules; browser code also gets the modules
  // the web frontend shares (react, dsh-client-ui-primitives, ...).
  const shared = sharedClientModules();
  assert.ok(shared, "the web frontend's shared module table moved; update sharedClientModules()");
  const missing = [];
  for (const plugin of qiaoPlugins()) {
    for (const [pkg, where] of pluginDependencies(plugin)) {
      if (!hasPackage(pkg) && !shared.has(pkg)) missing.push(`${plugin}: ${pkg} (${where})`);
    }
  }
  assert.deepEqual(missing, []);
});

test("dsh.client.inject packages", (t) => {
  // Informational: dsh treats these edges as loading hints, never as apply
  // order (dsh-client-ui-workspace), so a missing one does not stop a plugin.
  const shared = sharedClientModules() ?? new Set();
  for (const plugin of qiaoPlugins()) {
    for (const spec of readJSON(join(PLUGINS, plugin, "package.json")).dsh?.client?.inject ?? []) {
      if (!hasPackage(spec) && !shared.has(spec)) t.diagnostic(`${plugin}: dsh.client.inject names ${spec}, which the runtime does not have`);
    }
  }
});

test("every plugin that requires dsh-qiao-ui declares it and the patch mounts it", () => {
  // Without dsh.client.external the module graph does not order dsh-qiao-ui first, and require("dsh-qiao-ui")
  // throws when the page loads; without the qiao-ui row its bundle is not in the graph at all.
  const users = qiaoPlugins().filter((plugin) => {
    const client = join(PLUGINS, plugin, "client.js");
    return existsSync(client) && /require\("dsh-qiao-ui"\)/.test(read(client));
  });
  for (const plugin of users) {
    const external = readJSON(join(PLUGINS, plugin, "package.json")).dsh?.client?.external ?? [];
    assert.ok(external.includes("dsh-qiao-ui"), `${plugin} requires dsh-qiao-ui but its package.json has no dsh.client.external entry for it`);
  }
  if (users.length > 0) assert.ok(inserted.some((row) => row.id === "qiao-ui" && /dsh-qiao-ui\/index\.js$/.test(row.name)), "qiao.patch.yml does not insert the qiao-ui row");
});

test("browser-skill's dshImport names are exported", async () => {
  // patch.py routes browser-skill's dsh imports through qiao-dsh.mjs, which
  // loads them from QIAO_DSH_PACKAGE; check the names it destructures.
  process.env.QIAO_DSH_PACKAGE = DSH_PACKAGE;
  const { dshImport } = await import(join(PLUGINS, "browser-skill", "qiao-dsh.mjs"));
  const missing = [];
  const DESTRUCTURE = /const\s*\{([^}]*)\}\s*=\s*await\s+dshImport\(\s*["']([^"']+)["']\s*\)/g;
  for (const file of pluginFiles("browser-skill")) {
    for (const [, names, spec] of read(file).matchAll(DESTRUCTURE)) {
      const mod = await dshImport(spec);
      for (const part of names.split(",")) {
        const exported = part.split(":")[0].trim();
        if (exported && !(exported in mod)) missing.push(`${spec}: ${exported}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test("browser-skill has no page half and its peer ranges take this dsh", () => {
  // Since 0.6 the vendored plugin is a skill plus `bsk` in the shell: no client.cjs to check against
  // dsh's primitives. scripts/browser-skill/patch.py widens any dsh-* peer range to this dsh (dsh
  // refuses a plugin whose ranges leave the runtime out); the two it keeps must be in the runtime.
  assert.equal(existsSync(join(PLUGINS, "browser-skill", "lib", "client.cjs")), false, "a page half is back: check what it uses");
  const pkg = readJSON(join(PLUGINS, "browser-skill", "package.json"));
  const version = readJSON(DSH_PACKAGE).version;
  const peers = pkg.peerDependencies ?? {};
  const major = version.split(".").slice(0, 2).join(".");
  const left = Object.entries(peers).filter(([name, spec]) => name.startsWith("@deepseek-ai/dsh-") && !spec.includes(`^${major}.`)).map(([name]) => name);
  assert.deepEqual(left, [], `peer ranges without ^${major}: rerun scripts/sync-browser-skill.sh (patch.py widens them)`);
  for (const name of Object.keys(peers).filter((n) => !n.startsWith("@deepseek-ai/dsh-"))) assert.ok(hasPackage(name), `${name} is not in the runtime`);
});

// ── The dsh adapter (internal/app/plugins/qiao-bot/src/dsh) ────────────────
// dsh calls that changed between versions go through one module each there, which uses the new
// form when the runtime has it and the old one otherwise; plugins call the module. A dsh upgrade
// then changes those modules, not every plugin (see src/dsh/README.md). Most of these failed
// silently when dsh moved: a tool shown to every Agent, a route answering 400, a turn ending at once.

const ADAPTER = join("qiao-bot", "src", "dsh");
// [what plugins must not write, the adapter module to call instead, why]
const ADAPTED = [
  [/\bconnection\.requestRejection\(/, "connection.js", "0.3.0 dropped connection.requestRejection"],
  [/\btools\??\.(schemas|names)\??\.?\(/, "tool-names.js", "0.3.0 dropped tools.schemas() for tools.names(agent)"],
  [/\.register\((?:(?!\.register\()[\s\S]){0,4000}?,\s*\{\s*when\s*:/, "tool-when.js", "0.3.0 ignores tools.register's when: the tool shows for every Agent"],
  [/\.inspectSession\(|\.observeSession\(/, "session-log.js", "0.3.0 replaced sessionQuery.inspectSession with observeSession"],
  [/["']@deepseek-ai\/dsh-session(-store)?["']/, "dsh-session-store.js", "0.3.0 moved the plugin records to dsh-session-store"],
  [/\bbuildForkSeed\b|\.createFromData\(|\bdata\.fork\(/, "fork.js", "0.3.0 forks in the data layer (data.fork + agents.createFromData)"],
  [/\bmaxImageBytes\b|\bimageTargetBytes\b/, "image-target.js", "0.3.0 renamed an image target's maxBytes"],
  [/\.registerWritableRoot\(|\bAclWriteGrant\b|\bworkspaceWriteSid\b/, "writable-root.js", "a project's linked folders: dsh's per-Session grant, and on Windows the ACE its sandboxed processes need"],
  [/\bMcpClientHost\b/, "mcp-host.js", "testing an MCP server and OAuth sign-in go through Qiao's own isolated McpClientHost"],
  [/\bretire\s*:/, "system-prompt.js", "0.3.0 logs the system prompt by section; a retirement is text on 0.2.2"],
];
// Code Qiao does not write (bundled from elsewhere, with its own handling) and deliberate exceptions.
const NOT_QIAO = ["browser-skill", "qiao-im", join("qiao-bot", "vendor"), join("dsh-qiao-bot", "client")];
const EXCEPTIONS = [
  // show_view is registered in each Agent's own scope, which restrict() cannot reach: it registers and unregisters per Agent (and still passes when).
  [join("qiao-bot", "src", "host", "tools.js"), "tool-when.js"],
  // Moving a conversation reads the source through the same lease it then forks (fork.js takes it).
  [join("dsh-qiao-move", "index.js"), "session-log.js"],
];

test("Qiao's plugins reach the dsh calls that changed between versions through the adapter in qiao-bot/src/dsh", () => {
  const code = (file) => read(file).split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
  const found = [];
  for (const plugin of qiaoPlugins()) {
    for (const file of pluginFiles(plugin)) {
      const rel = file.slice(PLUGINS.length + 1);
      if (rel.startsWith(ADAPTER + sep) || NOT_QIAO.some((dir) => rel === dir || rel.startsWith(dir))) continue;
      const text = code(file);
      for (const [pattern, module, why] of ADAPTED) {
        if (pattern.test(text) && !EXCEPTIONS.some(([path, allowed]) => path === rel && allowed === module)) found.push(`${rel}: use ${ADAPTER}/${module} (${why})`);
      }
    }
  }
  assert.deepEqual(found, []);
  for (const [, module] of [...ADAPTED, ...EXCEPTIONS]) assert.ok(existsSync(join(PLUGINS, ADAPTER, module)), `${ADAPTER}/${module} is gone: update ADAPTED`);
});

// ── qiao-bot, the Bot mode's backend (internal/app/plugins/qiao-bot) ───────

const QIAO_BOT = join(PLUGINS, "qiao-bot");

test("qiao-bot loads against this runtime", async () => {
  // Its dsh imports go through src/dsh/*.js, which throw when this runtime lacks
  // a name the plugin uses.
  process.env.QIAO_DSH_PACKAGE = DSH_PACKAGE;
  const plugin = await import(pathToFileURL(join(QIAO_BOT, "index.js")).href);
  assert.equal(plugin.name, "qiao-bot");
  assert.equal(typeof plugin.apply, "function");
});

test("config keys Qiao sets on the bot row are still read by qiao-bot", () => {
  // qiao-bot reads its options as config.<key>, with no schema: a renamed key
  // is silently ignored.
  const row = inserted.find((item) => item.id === "bot");
  assert.ok(row, "qiao.patch.yml has no bot row");
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
  const code = walk(QIAO_BOT).filter((path) => path.endsWith(".js")).map(read).join("\n");
  const missing = Object.keys(row.config ?? {}).filter((key) => !new RegExp(`\\bconfig\\.${key}\\b`).test(code));
  assert.deepEqual(missing, []);
});

const skillBody = (text) => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
const skillDescription = (text) => text.match(/^---\r?\n[\s\S]*?^description:\s*(.+)$/m)?.[1].trim();

// dsh-skill-office's skills as Qiao ships them: the skill-office row reads
// them from plugins/dsh-office-skills (assetRoot in qiao.patch.yml), not from
// the runtime. The published 0.2.2-rc.3 zips had lost every *.md (dsh-go's
// prune), and with them the skills themselves (office-docx/pptx/xlsx before
// dsh 0.3.0 folded them into `office`). scripts/sync-office-skills.sh refreshes
// the copy.
const OFFICE_SKILLS = join(PLUGINS, "dsh-office-skills");
const officeSkillNames = () => {
  const list = packageCode("@deepseek-ai/dsh-skill-office").match(/\bSKILL_NAMES\s*=\s*\[([^\]]*)\]/)?.[1];
  assert.ok(list, "dsh-skill-office has no SKILL_NAMES list any more; recheck how it finds its skills");
  return [...list.matchAll(/["'`]([a-z][a-z-]*)["'`]/g)].map((m) => m[1]);
};

test("the skill-office row reads Qiao's copy of the Office skills", () => {
  const row = overrides.find((item) => item.id === "skill-office");
  assert.ok(row, "qiao.patch.yml no longer overrides skill-office");
  assert.equal(row.config?.assetRoot, OFFICE_SKILLS.replaceAll("\\", "/"), "assetRoot must name plugins/dsh-office-skills");
  const names = officeSkillNames();
  assert.deepEqual(readdirSync(OFFICE_SKILLS).sort(), [...names].sort(), "plugins/dsh-office-skills has other skills than dsh-skill-office reads");
  for (const name of names) {
    const text = read(join(OFFICE_SKILLS, name, "SKILL.md"));
    assert.ok(skillDescription(text), `${name}/SKILL.md has no description: skill-office would drop it`);
  }
});

test("Qiao's copy of the Office skills is the runtime's, byte for byte", (t) => {
  // So a dsh upgrade that changes them shows up here instead of Qiao keeping old ones.
  const assets = join(packageDir("@deepseek-ai/dsh-skill-office"), "assets");
  const shipped = walk(assets);
  if (shipped.length === 0) {
    // A runtime packaged without them (the published 0.2.2-rc.3 zips): nothing
    // to compare against, and Qiao's copy is what users get.
    // scripts/publish-runtime.sh refuses to publish such a runtime.
    t.diagnostic(`${assets} is empty or missing: this runtime was packaged without its SKILL.md; compared nothing`);
    return;
  }
  const rel = (root, files) => files.map((file) => file.slice(root.length + 1).replaceAll("\\", "/")).sort();
  assert.deepEqual(rel(OFFICE_SKILLS, walk(OFFICE_SKILLS)), rel(assets, shipped), "file lists differ: run scripts/sync-office-skills.sh");
  const drifted = rel(assets, shipped).filter((file) => !readFileSync(join(assets, file)).equals(readFileSync(join(OFFICE_SKILLS, file))));
  assert.deepEqual(drifted, [], "dsh changed these Office skills: run scripts/sync-office-skills.sh, then recheck qiao-bot's router");
});

test("qiao-bot's Office skill keeps every line of dsh's", () => {
  // qiao-bot registers its own `office` skill above dsh's (rank 550): a copy of
  // dsh-skill-office's with an office-tools row and the Chinese-font note.
  // When dsh's skill gains or changes a line, the copy would hide it, so every
  // line of dsh's must still be in the copy. dsh's is read from Qiao's copy
  // (checked against the runtime above).
  const router = join(OFFICE_SKILLS, "office", "SKILL.md");
  const lines = (text) => skillBody(text).split("\n").map((line) => line.trim()).filter(Boolean);
  const oursText = read(join(QIAO_BOT, "src", "office", "skills", "office", "SKILL.md"));
  const dshText = read(router);
  const ours = lines(oursText);
  assert.equal(ours.filter((line) => line.includes("`office-tools`")).length, 1, "qiao-bot's router no longer has exactly one office-tools row; recheck this test");
  assert.equal(skillDescription(oursText), skillDescription(dshText), "keep dsh's description: it tells the model loading `office` enables the tools");
  assert.deepEqual(lines(dshText).filter((line) => !ours.includes(line)), [],
    "dsh's Office skill has lines qiao-bot's copy lacks: merge them into internal/app/plugins/qiao-bot/src/office/skills/office/SKILL.md");
});

test("every skill qiao-bot's Office skill names resolves", () => {
  // The skill tells the model to load `office` / `office-tools`; each must be a
  // skill Qiao registers: qiao-bot's own (office, office-tools) or one of
  // skill-office's, read from Qiao's copy.
  const text = read(join(QIAO_BOT, "src", "office", "skills", "office", "SKILL.md"));
  const named = [...new Set([...skillBody(text).matchAll(/`(office(?:-[a-z]+)*)`/g)].map((m) => m[1]))];
  assert.ok(named.includes("office-tools"), "the skill names no office-tools; recheck this test");
  const own = readdirSync(join(QIAO_BOT, "src", "office", "skills"));
  const office = officeSkillNames();
  const unresolved = named.filter((name) => !own.includes(name) && !(office.includes(name) && existsSync(join(OFFICE_SKILLS, name, "SKILL.md"))));
  assert.deepEqual(unresolved, []);
});

test("qiao-bot hides every Agent Teams tool from Bots", async () => {
  // tool-scope.js AGENT_TEAM_TOOLS names dsh-tool-agent-team's tools; one dsh
  // adds later would reach the Bots, one it renames would stop being hidden.
  const code = packageCode("@deepseek-ai/dsh-tool-agent-team");
  const shipped = [...new Set([...code.matchAll(/\bname:\s*["'`](team_[a-z_]+)["'`]/g)].map((m) => m[1]))].sort();
  assert.ok(shipped.length > 0, "dsh-tool-agent-team names no team_* tools; update this test");
  const { AGENT_TEAM_TOOLS } = await import(pathToFileURL(join(QIAO_BOT, "qiao", "tool-scope.js")).href);
  assert.deepEqual([...AGENT_TEAM_TOOLS].sort(), shipped);
});

test("qiao-bot hides every delegation tool from Bots", async () => {
  // Bots hand work to other Bots, never to subagents (tool-scope.js
  // DELEGATION_TOOLS). dsh 0.2.2 added list_agents and wait_agent to
  // subagent-control; a tool these packages add later would reach the Bots.
  const { DELEGATION_TOOLS } = await import(pathToFileURL(join(QIAO_BOT, "qiao", "tool-scope.js")).href);
  const packages = ["@deepseek-ai/dsh-tool-subagent", "@deepseek-ai/dsh-tool-subagent-control", "@deepseek-ai/dsh-tool-workflow"].filter(hasPackage);
  assert.ok(packages.length > 0, "no delegation tool package in the runtime; update this test");
  const shipped = packages.flatMap((name) => [...packageCode(name).matchAll(/\bname:\s*["'`]([a-z][a-z_]+)["'`]/g)].map((m) => m[1]))
    // Field names in parameter schemas, not tools.
    .filter((name) => !["prompt", "name", "description", "provider", "model"].includes(name));
  assert.deepEqual([...new Set(shipped)].filter((name) => !DELEGATION_TOOLS.includes(name)).sort(), []);
});

test("tool-document activates on the skill Qiao's Office skill is named", () => {
  // dsh-tool-document shows document_render / document_convert /
  // document_recalculate after one of its activationSkills is loaded; qiao-bot's
  // skill keeps the name `office`, and the Office component's skill is dsh's.
  const code = packageCode("@deepseek-ai/dsh-tool-document");
  const block = code.match(/activationSkills:[\s\S]{0,200}?\.default\(\[([^\]]*)\]/)?.[1] ?? "";
  for (const name of officeSkillNames()) assert.match(block, new RegExp(`["'\`]${name}["'\`]`), `${name} no longer activates tool-document`);
  for (const tool of ["document_render", "document_convert", "document_recalculate"]) assert.match(code, new RegExp(`name: "${tool}"`), `dsh-tool-document no longer has ${tool} (qiao-bot lead.js / plugin-tools.js, experts name it)`);
});

/** Slot names a plugin's browser code registers into, injects or reads. */
function pluginSlots(name) {
  const SLOT = /\bslots\.(?:inject|entries|subscribe|getVersion|spec|entriesOfSlot)\(\s*["']([a-z][\w-]*(?:\.[\w-]+)*)["']|\brenderSlot\(\s*["']([a-z][\w-]*(?:\.[\w-]+)*)["']/g;
  const found = new Set();
  for (const file of pluginFiles(name)) {
    for (const m of read(file).matchAll(SLOT)) found.add(m[1] ?? m[2]);
  }
  return [...found].filter((slot) => !slot.startsWith("qiao."));
}

test("every dsh slot Qiao's plugins use is in the runtime's slot catalog", () => {
  // dsh-cordis-client-runner carries CLIENT_SLOT_API, one { key: "<slot>" }
  // per declared slot; registering into an undeclared slot renders nothing.
  const runner = packageCode("@deepseek-ai/dsh-cordis-client-runner");
  assert.match(runner, /CLIENT_SLOT_API\s*=/, "slot catalog moved; update this test to find it");
  const flat = packageFlat("@deepseek-ai/dsh-cordis-client-runner");
  const missing = [];
  for (const plugin of qiaoPlugins()) {
    for (const slot of pluginSlots(plugin)) {
      if (!flat.includes(`key:"${slot}"`)) missing.push(`${plugin}: ${slot}`);
    }
  }
  assert.deepEqual(missing, []);
});

/** Service names a plugin injects or gets. */
function pluginServices(name) {
  const found = new Set();
  const LIST = /\b(?:inject\s*=|inject:|\.inject\()\s*\[([^\]]*)\]/g;
  const GET = /\bctx\.get\(\s*["']([\w.]+)["']\s*\)/g;
  for (const file of pluginFiles(name)) {
    const code = read(file);
    for (const [, list] of code.matchAll(LIST)) for (const [, s] of list.matchAll(/["']([\w.]+)["']/g)) found.add(s);
    for (const [, s] of code.matchAll(GET)) found.add(s);
  }
  return [...found];
}

test("every service Qiao's plugins inject is still named in the runtime", () => {
  // A plugin that injects a service nobody provides stays pending forever
  // (boot.test.mjs catches that for the rows that start); this catches it for
  // the browser plugins too. Textual: the quoted name must occur in dsh code
  // (flattened, so `name` in minified code counts).
  const code = runtimeFlat();
  const missing = [];
  for (const plugin of qiaoPlugins().filter((p) => p.startsWith("dsh-qiao-") || p === "browser-skill")) {
    for (const service of pluginServices(plugin)) {
      // `remote.session` is `remote` scoped to a Session.
      const name = service === "remote.session" ? "remote" : service;
      if (!code.includes(`"${name}"`)) {
        missing.push(`${plugin}: ${service}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test("every dsh CSS class suffix Qiao matches still exists", () => {
  // dsh's CSS modules hash their class names (`hHd-Xa_brandMark`); Qiao
  // matches the suffix with [class*='_name'] in its plugins and brandJS.
  const sources = [...qiaoPlugins().flatMap(pluginFiles), join(PLUGINS, "..", "brand.go")];
  const suffixes = new Set();
  for (const file of sources) for (const [, s] of read(file).matchAll(/\[class\*=\\?["']?(_[\w-]+)\\?["']?\]/g)) suffixes.add(s);
  const code = runtimeCode();
  const missing = [...suffixes].filter((s) => !code.includes(s));
  assert.deepEqual(missing, []);
});

test("every --dsw-* token a Qiao web plugin uses is defined by the runtime", () => {
  // A var() of a token nobody defines resolves to nothing, silently: no color,
  // no border. dsh defines its tokens in ui-theme (and the web frontend's CSS).
  const frontend = join(packageDir("@deepseek-ai/dsh-web-frontend"), "dist", "assets");
  const css = existsSync(frontend) ? readdirSync(frontend).filter((name) => name.endsWith(".css")).map((name) => read(join(frontend, name))).join("\n") : "";
  const defined = new Set([...`${runtimeCode()}\n${css}`.matchAll(/(--dsw-[\w-]+)\s*:/g)].map((match) => match[1]));
  const missing = {};
  for (const plugin of readdirSync(PLUGINS)) {
    const file = join(PLUGINS, plugin, "client.js");
    if (!existsSync(file)) continue;
    const used = new Set([...read(file).matchAll(/var\((--dsw-[\w-]+)/g)].map((match) => match[1]));
    const undefinedHere = [...used].filter((token) => !defined.has(token)).sort();
    if (undefinedHere.length > 0) missing[plugin] = undefinedHere;
  }
  assert.deepEqual(missing, {});
});

test("every --dsw-* token dsh-qiao-theme overrides is still one of dsh-client-ui-theme's", () => {
  // The theme bridge hands its map to theme.overrideTokens, which takes any name: a token dsh renamed or
  // dropped is set on <body> and read by nothing, so that part of dsh quietly goes back to its own colour.
  // The macOS-only ones must still be redefined under html[data-platform=darwin] body (that is why they
  // keep their own translucency there).
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "dsh-qiao-ui" ? { DEFAULT_PALETTE: "dusk" } : {})); } } };
  new Function("window", read(join(PLUGINS, "dsh-qiao-theme", "client.js")))(window);
  const { MAP, PLATFORM, REFERENCED_ONLY = [] } = exported.__test;
  const code = packageCode("@deepseek-ai/dsh-client-ui-theme");
  const defined = new Set([...code.matchAll(/(--dsw-[\w-]+)\s*:/g)].map((match) => match[1]));
  const darwin = new Set();
  for (const [, block] of code.matchAll(/html\[data-platform=['"]?darwin['"]?\]\s*body\s*\{([^}]*)\}/g)) {
    for (const [, name] of block.matchAll(/(--dsw-[\w-]+)\s*:/g)) darwin.add(name);
  }
  assert.ok(Object.keys(MAP).length > 50, "dsh-qiao-theme's MAP moved; update this test");
  assert.deepEqual(Object.keys(MAP).filter((name) => !defined.has(name) && !REFERENCED_ONLY.includes(name)), []);
  // dsh references these without defining them (var(--x, fallback) or bare var(--x)); the bridge gives them a value.
  // One dsh stopped referencing is dead weight; one dsh started defining belongs with the others.
  const everywhere = runtimeCode();
  assert.deepEqual(REFERENCED_ONLY.filter((name) => !everywhere.includes(`var(${name}`)), [], "dsh no longer references these");
  assert.deepEqual(REFERENCED_ONLY.filter((name) => defined.has(name)), [], "dsh-client-ui-theme defines these now: move them out of REFERENCED_ONLY");
  assert.deepEqual(Object.keys(PLATFORM.darwin).filter((name) => !darwin.has(name)), []);
});

// ── colours come from the theme ─────────────────────────────────────────────
// Qiao's own CSS takes every colour from a token: --qu-* (qiao-ui, follows the palette × light/dark) or
// --dsw-alias-* (dsh's, which dsh-qiao-theme maps onto --qu-*). A literal colour is a patch that the
// palette and dark mode cannot reach. Allowed:
//   - var(--token, <literal>): the literal is only a fallback. Colours with a fixed meaning (Word blue,
//     DingTalk blue, the Windows close red, page accents…) are written this way with a proposed --qu-*
//     name until qiao-ui defines it.
//   - SVG drawing data (fill=/stroke= attributes and fill:/stroke: props on svg nodes): logos and the app
//     icon keep their own colours.
//   - canvas drawing (ctx.fillStyle / strokeStyle / shadowColor =): canvas cannot read CSS variables.
//   - a line marked `// colour data: <why>`: colours used as data, not painted through CSS — pen colours
//     drawn into an image's pixels, the measured backgrounds a contrast check runs against, the fallback
//     table that var(--qu-avatar-N, <colour>) is written from. The reason goes after the colon.
//   - dsh-qiao-bot's 巧仔头像引擎 region: the pixel avatars' drawing palette (skin, hair, clothes), copied in
//     by scripts/bot/qiao-pfp.mjs from qiao-bot/qiao/pfp/pfp.js and drawn as SVG; not hand-edited here.
//   - comments.
// Not checked (whitelist), and why:
//   - dsh-qiao-ui: the qiao-ui build output; it is where the --qu-* values are defined.
//   - dsh-qiao-deep-view: a vendored third-party build.

const COLOR_UNCHECKED = new Set(["dsh-qiao-ui", "dsh-qiao-deep-view"]);
const COLOR_LITERAL = /(?<![&\w$])#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(|--dsw-static-/gi;

/** Blanks the fallback of every var(--x, fallback) (to its closing paren, nested parens included). */
function blankFallbacks(source) {
  let out = "";
  let at = 0;
  for (let start = source.indexOf("var(--"); start !== -1; start = source.indexOf("var(--", at)) {
    let depth = 0;
    let comma = -1;
    let end = -1;
    for (let i = start + 3; i < source.length; i++) {
      const c = source[i];
      if (c === "(") depth++;
      else if (c === ")" && --depth === 0) { end = i; break; }
      else if (c === "," && depth === 1 && comma === -1) comma = i;
      else if (c === "\n") break;
    }
    if (end === -1 || comma === -1) { out += source.slice(at, start + 6); at = start + 6; continue; }
    out += source.slice(at, comma) + " ".repeat(end - comma);
    at = end;
  }
  return out + source.slice(at);
}

/** Blanks what may hold a literal colour (see above), keeping line breaks so line numbers still match. */
function blankAllowedColors(source) {
  const blank = (text) => text.replace(/[^\n]/g, " ");
  return blankFallbacks(source.replace(/^.*\/\/ colour data: \S.*$/gm, blank).replace(/\/\/#region 巧仔头像引擎[\s\S]*?\/\/#endregion 巧仔头像引擎/g, blank))
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[\s;{}(),])\/\/(?!\/).*$/gm, (all, lead) => lead + blank(all.slice(lead.length)))
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/\b(?:fill|stroke|stopColor|stop-color)\s*[:=]\s*\\?["'][^"'\\]*\\?["']/g, blank)
    .replace(/\b(?:fillStyle|strokeStyle|shadowColor)\s*=\s*[`"'][^`"']*[`"']/g, blank);
}

/** "file:line: text" for every literal colour left in source after blankAllowedColors. */
function literalColors(file, source) {
  const out = [];
  blankAllowedColors(source).split("\n").forEach((line, i) => {
    for (const match of line.matchAll(COLOR_LITERAL)) out.push(`${file}:${i + 1}: ${source.split("\n")[i].trim().slice(Math.max(0, match.index - 40), match.index + 40)}`);
  });
  return out;
}

test("colour checker: what counts as a literal colour", () => {
  assert.deepEqual(literalColors("x", ".a{color:#fff}").length, 1);
  assert.deepEqual(literalColors("x", ".a{color:rgb(0 0 0/.1)}").length, 1);
  assert.deepEqual(literalColors("x", ".a{color:var(--dsw-static-deepseek-450)}").length, 1);
  assert.deepEqual(literalColors("x", ".a{color:var(--qu-file-word, #2b6be0)}"), []);
  assert.deepEqual(literalColors("x", ".a{box-shadow:var(--qu-shadow-knob, 0 1px 4px rgba(0, 0, 0, .3))}"), []);
  assert.deepEqual(literalColors("x", "h('path', { fill: \"#00D6B9\", d: 'M0' })"), []);
  assert.deepEqual(literalColors("x", "ctx.fillStyle = `rgba(255, 255, 255, ${a})`;"), []);
  assert.deepEqual(literalColors("x", "// was #F9FAFB\n/* #EDEEF0 */"), []);
  assert.deepEqual(literalColors("x", "ctx.shadowColor = \"rgba(0,0,0,.35)\";"), []);
  assert.deepEqual(literalColors("x", "const INKS = [\"#FFFFFF\", \"#FA5151\"]; // colour data: pen colours drawn into the image"), []);
  assert.deepEqual(literalColors("x", "const INKS = [\"#FFFFFF\"]; // colour data:").length, 1, "the marker needs a reason");
  assert.deepEqual(literalColors("x", "const INK = \"#FFFFFF\";\n// colour data: the next line").length, 1, "the marker covers its own line only");
  assert.deepEqual(literalColors("x", "//#region styles\nconst u = 'http://x/#abc';").length, 1, "a #hex inside a URL still counts: avoid it or allow it here");
});

test("Qiao's plugin CSS and the welcome pages take colours from tokens, not literals", () => {
  const found = [];
  for (const plugin of readdirSync(PLUGINS).sort()) {
    if (!plugin.startsWith("dsh-qiao-") || COLOR_UNCHECKED.has(plugin)) continue;
    const file = join(PLUGINS, plugin, "client.js");
    if (!existsSync(file)) continue;
    found.push(...literalColors(`${plugin}/client.js`, read(file)));
  }
  const welcome = join(PLUGINS, "..", "..", "..", "frontend", "welcome.css");
  found.push(...literalColors("frontend/welcome.css", read(welcome)));
  assert.deepEqual(found, [], "write the colour as a --qu-* / --dsw-alias-* token (or var(--qu-…, <fallback>) for a fixed-meaning colour)");
});

// ── named anchors: runtime internals Qiao relies on ────────────────────────
// Each row: the package, what must be in its code, and who relies on it.
// README marks these "升级运行时要核对".

const ANCHORS = [
  // dsh-qiao-chat hides a settled reasoning row's summary: separator span[data-shimmer-decoration] + the summary span after it.
  ["@deepseek-ai/dsh-client-ui-chat", /className:ReasoningRow_module_css_default\.separator,"data-shimmer-decoration":true[\s\S]{0,120}className:ReasoningRow_module_css_default\.summary/, "dsh-qiao-chat collapses a finished thought to 已思考"],
  // dsh-qiao-log: the one exporter on dsh's logger (dsh web mounts none), replaying the buffer first; messages carry name / type / args.
  ["@deepseek-ai/cordis", "exporter(exporter) {", "dsh-qiao-log mounts its exporter with ctx.logger.exporter"],
  ["@deepseek-ai/cordis", "buffer = [];", "dsh-qiao-log replays ctx.logger.buffer"],
  ["@deepseek-ai/cordis", /type,\s*level,\s*name: this\.name,[\s\S]{0,40}args/, "dsh-qiao-log reads message.type / name / args"],
  ["@deepseek-ai/dsh-client-locale", /\blookup\s*\(\s*ns\s*,\s*key/, "dsh-qiao-brand wraps LocaleRuntime.lookup"],
  ["@deepseek-ai/dsh-client-locale", /\bresolveText\s*\(/, "dsh-qiao-brand wraps LocaleRuntime.resolveText"],
  ["@deepseek-ai/dsh-client-ui-layout", 'THEME_SOURCE_ATTRIBUTE = "data-ds-theme-source"', "theme.go themeWatchJS waits for the theme presenter"],
  ["@deepseek-ai/dsh-client-ui-layout", 'DARK_ATTRIBUTE = "data-ds-dark-theme"', "theme.go themeWatchJS reads the resolved scheme"],
  // dsh-qiao-brand pinSidebarWidth: the left sidebar starts, and reopens, at SIDEBAR_MIN instead of SIDEBAR_DEFAULT.
  ["@deepseek-ai/dsh-client-ui-layout", "const store = { ...handle, create: () => instance }", "dsh-qiao-brand pinSidebarWidth reaches the layout store through the 'root' entry"],
  ["@deepseek-ai/dsh-client-ui-layout", /sidebar===void 0\|\|sidebar<=0\?280:clampWidth\(sidebar,264,[\s\S]*sidebar=d\.layoutInfo\.sidebar===0\?280:0/, "dsh-qiao-brand pinSidebarWidth: the sidebar starts at 280 (its SIDEBAR_DEFAULT)"],
  ["@deepseek-ai/dsh-client-ui-layout", "d.layoutInfo.sidebar = d.layoutInfo.sidebar === 0 ? 280 : 0", "dsh-qiao-brand pinSidebarWidth: reopening goes 0 → 280"],
  ["@deepseek-ai/dsh-client-ui-layout", "d.layoutInfo.sidebar = clampWidth(px, 264, 420)", "dsh-qiao-brand pinSidebarWidth sets 264 (its SIDEBAR_MIN) through setSidebar"],
  ["@deepseek-ai/dsh-client-ui-chat", "data-chat-running", "dsh-qiao-brand running icon"],
  ["@deepseek-ai/dsh-client-ui-chat", '"chat.deepDiving"', "dsh-qiao-brand RUNNING_TEXT"],
  ["@deepseek-ai/dsh-client-ui-chat", '"chat.deepDivingFor"', "dsh-qiao-brand RUNNING_TEXT"],
  ["@deepseek-ai/dsh-client-ui-conversation", '"hero.headline"', "dsh-qiao-brand hero headline"],
  ["@deepseek-ai/dsh-client-ui-agent-preset", '"presetCordisName"', "dsh-qiao-brand advanced tag"],
  ["@deepseek-ai/dsh-client-ui-agent-preset", "requiresCodingTools", "Batch mode follows Show coding view"],
  ["@deepseek-ai/dsh-client-ui-agent-preset", "data-agent-preset-id", "dsh-qiao-brand puts 只读模式 under 内置"],
  ["@deepseek-ai/dsh-client-ui-agent-preset", "customGroup", "dsh-qiao-brand puts 只读模式 under 内置"],
  ["@deepseek-ai/dsh-client-ui-chat", "data-step-process-body", "dsh-qiao-brand hides the step group's sideways scrollbar"],
  ["@deepseek-ai/dsh-client-ui-plugin-manager", "data-plugin-panel", "dsh-qiao-extensions crumb"],
  ["@deepseek-ai/dsh-client-ui-plugin-manager", "_pageHead", "dsh-qiao-extensions header spacing"],
  ["@deepseek-ai/dsh-client-ui-plugin-manager", /\bsetTab\b[\s\S]*\bsetView\b/, "dsh-qiao-extensions drives the manager's store"],
  ["@deepseek-ai/dsh-client-ui-plugin-manager", '"pluginNavigation"', "Plugins navigation lands on Extensions"],
  ["@deepseek-ai/dsh-client-ui-model-selection", '"modelDirectories"', "dsh-qiao-model"],
  ["@deepseek-ai/dsh-client-ui-model-selection", /\bdirectoryFor\b/, "dsh-qiao-model"],
  ["@deepseek-ai/dsh-client-ui-model-selection", /\bretainedEffort\b/, "dsh-qiao-model reads the directory snapshot"],
  ["@deepseek-ai/dsh-api-session-controller", /\bsubagentAddress\b/, "dsh-qiao-model hides the picker in subagents"],
  ["@deepseek-ai/dsh-client-ui-model-selection", /["'`]conversation\.input\.model\.options["'`]/, "dsh-qiao-model declares and renders the same options child slot"],
  ["@deepseek-ai/dsh-client-ui-agent-team", /name:\s*["'`]conversation\.input\.model\.options["'`]/, "dsh-qiao-model renders the Agent Teams switch through the options slot"],
  ["@deepseek-ai/dsh-agent-team", /["'`]agentTeam["'`]/, "dsh-qiao-model reads the agentTeam projection for the trigger's team icon"],
  ["@deepseek-ai/dsh-client-ui-workspace", /\bstartSession\b/, "dsh-qiao-skills New skill"],
  // dsh-qiao-bot draws presented files with copies of these (scripts/sync-dsh-preview.mjs) and gives them these props.
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", "const { retainTab, actions, t, ZoomViewport, zoomSurfaceClass } = props;", "dsh-qiao-bot's preview gives PdfBody these props"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", /const \{ tab \} = props\.useTabInfo\(\);\s*const view = props\.useStore\(\(?state\)? => state\.byTab\[tab\.id\] \?\? DEFAULT_PDF_VIEW\);\s*const data = props\.content\.kind === "bytes" \? props\.content\.data : void 0;/, "dsh-qiao-bot's preview: PdfBody reads its tab, its view and the bytes so"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", "function ExcelBody({ content, format, limits, t, loading }) {", "dsh-qiao-bot's preview gives ExcelBody these props"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", "EXCEL_DEFAULTS=Object.freeze({maxBytes:16*1024*1024,maxCells:25e4,timeoutMs:15e3})", "dsh-qiao-bot's EXCEL_LIMITS repeat dsh's spreadsheet defaults"],
  ["@deepseek-ai/dsh-office-kit", "async render(workspaceFileScope, path, priority, signal) {", "qiao-bot's presented/pdf calls officeKit.render({ sessionId, workspaceRoot }, path, priority, signal)"],
  ["@deepseek-ai/dsh-office-kit", "data: result.pdf,", "qiao-bot's presented/pdf sends back render().data"],
  ["@deepseek-ai/dsh-office-kit", 'super(ctx, "officeKit")', "qiao-bot's presented/pdf gets the service as officeKit"],
  ["@deepseek-ai/dsh-tool-document", 'ctx.get("officeKit")', "the qiao-tool-document row renders through the web profile's office-kit"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", '"data-textpreview-body"', "dsh-qiao-annotate finds the tab's body beside the header actions"],
  // dsh-qiao-desktop lib/quick-sessions.js（快捷输入的会话）：
  // hiddenCall 读 invocation.request 的 namespace/method（同 remoteAccess.allows 拼动作名），手机的 Peer 从 invocation.peer 认
  ["@deepseek-ai/dsh-api-remote-access", "const action = `${invocation.request.namespace}/${invocation.request.method}`;", "dsh-qiao-desktop hiddenCall reads invocation.request.namespace / method"],
  ["@deepseek-ai/dsh-typert-protocol", "const principal = invocation?.peer.principal;", "dsh-qiao-desktop hiddenCall tells the phone's calls by invocation.peer (dsh-qiao-remote registers its Peers)"],
  // cleanQuick：列表的 updatedAt = max(建会话的时间, 最后一句话的时间)，不是最后一条事件；删之前另读日志末尾确认
  ["@deepseek-ai/dsh-api-session-controller", "return Math.max(header.createdAt, metadata?.lastPromptAt ?? 0);", "dsh-qiao-desktop cleanQuick: session/list updatedAt is createdAt or the last prompt, so the log's last event is read before deleting"],
  ["@deepseek-ai/dsh-api-session-controller", "events: events.slice(cut, end),", "dsh-qiao-desktop lastEventAt: a page runs from its cut to the end of the log, so maxMessages 1 ends at the last event"],
  ["@deepseek-ai/dsh-workspace", "get pinnedSessionIds() {", "dsh-qiao-desktop: pinned quick sessions stay in the sidebar and are not cleaned (workspaceRegistry.pinnedSessionIds)"],
  // dsh-qiao-desktop foldQuickEntry: the sidebar registration's inject hands out the panel pins (setPinned + hooks.entryPins = unpinned ids); unpinned panels sit in the 更多 menu when it has actions.
  ["@deepseek-ai/dsh-client-ui-sidebar", /setPinned:panelPins\.setPinned,[\s\S]{0,200}?hooks:\{panels,shortcuts:ctx\.shortcuts\.catalog,entryPins:panelPins\.unpinned,entryActions\}/, "dsh-qiao-desktop folds the 快捷输入 entry into 更多 through the sidebar registration's setPinned / hooks.entryPins"],
  ["@deepseek-ai/dsh-client-ui-sidebar", "panels.filter(({id})=>id===`plugins`||!hasEntryActions||!unpinned.includes(id))", "unpinned panels leave the sidebar list only while the 更多 menu has actions (otherwise 快捷输入 stays outside)"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", /renderSlot\("sidebar\.right\.tab\.document\.actions", fileOwner\)/, "dsh-qiao-annotate reads absolutePath from the actions owner"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", /fileOwner = absolutePath === void 0 \? void 0 : \{ absolutePath \}/, "dsh-qiao-annotate reads absolutePath from the actions owner"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", '"data-document-markdown"', "dsh-qiao-annotate Markdown body"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", '"data-code-preview"', "dsh-qiao-annotate code body"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", '"data-textpreview-line"', "dsh-qiao-annotate plain-text line numbers"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", /remote\.workspaceFiles\.read\(sessionId, path, \{ offset \}/, "dsh-qiao-annotate reads the source like the preview"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", '"data-excel-preview"', "dsh-qiao-annotate spreadsheet body"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", /showFormulaBar: true/, "dsh-qiao-annotate reads the name box"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", 'className: "fortune-name-box"', "dsh-qiao-annotate finds the workbook context from the name box"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", /\bluckysheet_select_save\b/, "dsh-qiao-annotate reads the selection"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", /\bluckysheetfile\b[\s\S]*\bcurrentSheetId\b/, "dsh-qiao-annotate reads the current sheet's cells"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", 'className: "luckysheet-cell-selected"', "dsh-qiao-annotate anchors the note box"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", 'className: "fortune-cell-area"', "dsh-qiao-annotate only picks clicks on cells"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", "luckysheet-sheets-item-active", "dsh-qiao-annotate sheet name without the workbook context"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", /header:!1,dynamicTyping:!1,skipEmptyLines:!1/, "dsh-qiao-annotate maps CSV rows to records"],
  ["@deepseek-ai/dsh-client-ui-react", "__reactFiber$", "dsh-qiao-annotate walks React fibers to the workbook context"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", '"data-html-preview": true', "dsh-qiao-annotate finds and hides the HTML preview frame"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", 'sandbox: "allow-scripts"', "dsh-qiao-annotate follows the interactive HTML mode"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", 'sandbox: ""', "dsh-qiao-annotate follows the static HTML mode (no page scripts)"],
  ["@deepseek-ai/dsh-api-workspace-files", /options\.baseFile === void 0 \? path : await this\.relativePath/, "dsh-qiao-annotate reads HTML assets relative to the page"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", '"data-pdf-preview": true', "dsh-qiao-annotate PDF body (also Word / PowerPoint)"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", '"data-pdf-page": page', "dsh-qiao-annotate page number of a selection"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", '"data-pdf-text": true', "dsh-qiao-annotate selects in the pdf.js text layer"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", '`sidebar.right.tab.document.office.spreadsheet`:`sidebar.right.tab.document.office.pdf`', "dsh-qiao-annotate: Word / PowerPoint previews are the PDF body (since 0.3.0 xlsx gets the spreadsheet body; the native Office view is an opt-in experimental bundle Qiao does not mount)"],
  ["@deepseek-ai/dsh-client-ui-sidebar-documentpreview", /"canvas", \{\s*ref: canvas,/, "dsh-qiao-annotate crops the boxed area from the page canvas"],
  ["@deepseek-ai/dsh-client-ui-conversation", /createDrafts\(sessionId, files(?:, uploadImages)?\) \{/, "dsh-qiao-annotate sends box screenshots as image attachments (without uploadImages they go inline at send, as before 0.2.2)"],
  ["@deepseek-ai/dsh-client-ui-conversation", /async sendSession\(session, text, attachmentIds, mode, signal(?:, accept)?\) \{/, "dsh-qiao-annotate sends box screenshots as image attachments"],
  ["@deepseek-ai/dsh-client-ui-conversation", /releaseDraftAttachments\(attachments\) \{/, "dsh-qiao-annotate releases attachments of a failed send"],
  ["@deepseek-ai/dsh-client-ui-conversation", /sessions\.binding\(session\.sessionId\)[\s\S]{0,80}binding\.session !== session/, "dsh-qiao-annotate passes sessions.binding(id).session to sendSession"],
  // dsh-qiao-brand 占住品牌标的两格（画空），dsh 就不画自己的鲸鱼兜底；Q 标由 brand.go 画在外层 ::before 上。
  ["@deepseek-ai/dsh-client-ui-sidebar", /className: (\w+)\.railMark, "aria-hidden": "true", children: renderSlot\("sidebar\.brand\.mark"/, "dsh-qiao-brand fills sidebar.brand.mark inside the rail mark brand.go paints"],
  ["@deepseek-ai/dsh-client-ui-conversation", /className: (\w+)\.fishHitbox[\s\S]{0,800}renderSlot\("conversation\.hero\.brand\.mark"/, "dsh-qiao-brand fills conversation.hero.brand.mark inside the hero box brand.go paints"],
  ["@deepseek-ai/dsh-client-ui-sidebar", /renderSlot\("sidebar\.workspaces", \{\s*wide,\s*expandSidebar/, "dsh-qiao-bot TeamSidebar props (wide, expandSidebar)"],
  ["@deepseek-ai/dsh-client-ui-sidebar", "_brandName", "brand.go wordmark and dsh-qiao-bot switch layout"],
  ["@deepseek-ai/dsh-client-ui-sidebar", "_newSession", "dsh-qiao-bot hides New session in Bot mode"],
  ["@deepseek-ai/dsh-client-ui-sidebar", "_panelList", "dsh-qiao-bot hides the global panel rows in Bot mode"],
  ["@deepseek-ai/dsh-client-ui-layout", /(?:const panelId = usePanelInfo\(\(?info\)? => info\.activePanelId\);[\s\S]{0,400}renderSlot\("main", \{\}, \{ entryKey: panelId \?\? "conversation" \}\)|renderSlot\("main", \{\}, \{ entryKey: usePanelInfo\(\(info\) => info\.activePanelId\) \?\? "conversation" \}\))/, "dsh-qiao-bot opens its page with layout.selectPanel"],
  ["@deepseek-ai/dsh-client-ui-chat", /function markdownLabels\(t\)[\s\S]{0,300}"codeBlock\.title"[\s\S]{0,200}"markdown\.footnotes"/, "dsh-qiao-bot builds MarkdownText labels from the chat namespace"],
  ["@deepseek-ai/dsh-client-ui-theme", "--dsw-specific-bubble:", "dsh-qiao-bot user bubble matches Agent mode (the token Agent mode's bubble uses; its style moved from ui-chat to the web frontend's CSS in 0.2.2)"],
  ["@deepseek-ai/dsh-client-ui-theme", "body[data-ds-dark-theme]", "dsh-qiao-bot avatar colors and deep-view cards follow dark mode"],
  ["@deepseek-ai/dsh-client-ui-primitives", '"data-code-block-content":true', "dsh-qiao-annotate code lines"],
  ["@deepseek-ai/dsh-client-ui-primitives", 'className:"line"', "dsh-qiao-annotate code lines (one span.line per source line)"],
  ["@deepseek-ai/dsh-client-ui-conversation", /async send\(text\) \{/, "dsh-qiao-annotate sends the notes (session-scoped conversation.send)"],
  ["@deepseek-ai/dsh-client-ui-conversation", /scoped\.get\("conversation"\)/, "dsh-qiao-annotate reaches conversation through sessions.scope(id)"],
  ["@deepseek-ai/dsh-client-ui-conversation", /userText\.register\(/, "dsh-qiao-annotate message card rule"],
  ["@deepseek-ai/dsh-client-ui-conversation", /renderSlot\("conversation\.user\.text\.node", \{\s*node,/, "dsh-qiao-annotate message card (node id dispatch)"],
  ["@deepseek-ai/dsh-client-ui-conversation", "--dsh-composer-dock-inset", "dsh-qiao-annotate dock width"],
  ["@deepseek-ai/dsh-client-ui-conversation", "--dsh-composer-card-max-width", "dsh-qiao-annotate dock width"],
  ["@deepseek-ai/dsh-web-deepseek-api", "deepseek-search-api", "web.searchProvider in qiao.patch.yml"],
  ["@deepseek-ai/dsh-api-workspace-controller", '"deepseek-harness"', "dsh-qiao-account default project directory"],
  ["@deepseek-ai/dsh-api-workspace-controller", "default-workspace", "dsh-qiao-account default project directory"],
  // dsh-qiao-backup re-homes restored sessions with its own copy of projectKey and reads session.v<N>.jsonl(.zstd) logs.
  ["@deepseek-ai/dsh-session-persistence-jsonl", 'return `--${(readable.replace(/^-+/, "") || "root").slice(0, 251)}--`;', "dsh-qiao-backup projectKey (session folder names)"],
  ["@deepseek-ai/dsh-session-persistence-jsonl", /else if \(ch !== "~" && \/\^\[A-Za-z0-9\._-\]\$\/\.test\(ch\)\)/, "dsh-qiao-backup projectKey (kept characters)"],
  ["@deepseek-ai/dsh-session-persistence-jsonl", 'return compression === "zstd" ? ".zstd" : "";', "dsh-qiao-backup reads zstd session logs"],
  ["@deepseek-ai/dsh-session-persistence-jsonl", /function scanZstdFrames\(buffer[\s\S]{0,3000}const payloadBytes = blockType === 1 \? 1 : blockSize;/, "dsh-qiao-backup zstdFrames (a log is a run of independent frames)"],
  ["@deepseek-ai/dsh-session-persistence-jsonl", "const CHECKSUM_OPTIONS = { params: { [constants.ZSTD_c_checksumFlag]: 1 } };", "dsh-qiao-backup re-compresses rewritten frames with a checksum"],
  ["@deepseek-ai/dsh-llm-pi-ai", "if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE", "dsh-qiao-account quota banner: the platform's 429 \"Quota exceeded.\" arrives as QUOTA"],
  ["@deepseek-ai/dsh-client-ui-chat", /code !== "QUOTA" && code !== "ACCOUNT_QUOTA"\) continue;\s*quotaNotice\.set\(/, "dsh-qiao-account quota banner: a QUOTA turn end raises the quota notice"],
  ["@deepseek-ai/dsh-client-ui-chat", /code: notice\.code,\s*message: t\("message\.failure\.quota"\),\s*dismiss: dismissNotice/, "dsh-qiao-account quota banner: QuotaNoticeClaim reads matched.code / message / dismiss"],
  // dsh-qiao-account stands in for dsh's feedback UI (ui-message-feedback, disabled in qiao.patch.yml): the More-menu
  // entry of a Session shows while a `feedbackUi` service exists and calls its openSession; the dialog then reads the
  // Session's export ZIP from the Host route and sends it to the knowledge base.
  ["@deepseek-ai/dsh-session-log-export", /ctx\.inject\(\[["'`]feedbackUi["'`]\]/, "dsh-qiao-account provides feedbackUi: the Session menu's Feedback entry shows while it exists"],
  ["@deepseek-ai/dsh-session-log-export", /ctx\.get\(["'`]feedbackUi["'`]\)\?\.openSession\(sessionId\)/, "dsh-qiao-account feedbackUi.openSession(sessionId) opens Qiao's feedback dialog"],
  ["@deepseek-ai/dsh-session-log-export", /["'`]\/api\/session\.export["'`]/, "dsh-qiao-account reads the Session ZIP it attaches to feedback"],
  ["@deepseek-ai/dsh-session-log-export", /includeDescendants/, "dsh-qiao-account asks the export for subagent Sessions too"],
  ["@deepseek-ai/dsh-client-ui-message-feedback", /ctx\.provide\(["'`]feedbackUi["'`]/, "the row qiao.patch.yml disables is the one that provides feedbackUi"],
  // qiao-bot's qiao/agent-separation.js keeps the Bots' Sessions out of Agent mode by wrapping these two.
  ["@deepseek-ai/dsh-api-remote-access", /allows\(resource\) \{\s*const invocation = this\.ctx\.invocation;/, "agent-separation: remoteAccess.allows reads the Remote call from this.ctx"],
  ["@deepseek-ai/dsh-api-session-controller", /\.filter\(\(item\) => this\.ctx\.remoteAccess\.allows\(\{\s*kind: "session",\s*id: item\.sessionId/, "agent-separation: session.list and search filter through remoteAccess.allows"],
  ["@deepseek-ai/dsh-api-workspace-controller", /const sessions = \(sessionIds\) => sessionIds\.filter\(\(sessionId\) => access\.allows\(/, "agent-separation: the workspace feed filters sessions through remoteAccess.allows"],
  ["@deepseek-ai/dsh-api-gateway", /else this\.broadcastRemoteEvent\(dispatch\);/, "agent-separation: forwarded events go out through typertGateway.broadcastRemoteEvent"],
  ["@deepseek-ai/dsh-session-reference", /async remoteExportCandidates\(agent, query, signal\) \{/, "agent-separation: the @ menu's session candidates come from sessionReferenceResolver.remoteExportCandidates(agent, …)"],
  ["@deepseek-ai/dsh-api-gateway", /const method = Reflect\.get\(callReceiver, implementation\);/, "agent-separation: the gateway reads a Remote method off the Service at call time (so a replaced method is the one called)"],
  // dsh-qiao-suggest: the gray prediction sits in the composer placeholder's spot, → fills it in through inputActions.setDraft.
  ["@deepseek-ai/dsh-client-ui-conversation", '"data-input-scroll": true', "dsh-qiao-suggest finds the draft box from its overlay anchor"],
  ["@deepseek-ai/dsh-client-ui-conversation", '"data-composer-placeholder": true', "dsh-qiao-suggest shows the prediction in the placeholder's place"],
  ["@deepseek-ai/dsh-client-ui-conversation", /props: \["inputActions"\]/, "dsh-qiao-suggest reads inputActions in conversation.input.overlay"],
  ["@deepseek-ai/dsh-client-ui-conversation", /setDraft: \(?text\)? => \{\s*this\.setDraft\(text\)/, "dsh-qiao-suggest fills the draft with inputActions.setDraft"],
  ["@deepseek-ai/dsh-client-ui-conversation", /draft: this\.projection\.clipboardText,/, "dsh-qiao-suggest reads useInput(state => state.draft)"],
  ["@deepseek-ai/dsh-client-ui-session-status", /next\.set\(id, \{\s*running: this\.running\.get\(id\),\s*pendingInteraction:/, "dsh-qiao-suggest reads uiSession.sessionStatus running / pendingInteraction"],
  // dsh-qiao-settings replaces dsh's settings shell (ui-settings-general is off) and draws Settings → General / 外观
  // one row at a time; scripts/settings/settings.test.mjs compares its slot declarations with dsh's.
  ["@deepseek-ai/dsh-client-ui-renderer", /opts\?\.only !== void 0\)\s*list = list\.filter\(\(?item\)? => item\.id === opts\.only\)/, "dsh-qiao-settings renders one settings.general.item row per renderSlot(…, { only })"],
  ["@deepseek-ai/dsh-client-ui-renderer", "return (0, react_jsx_runtime.jsx)(SlotOutlet, {", "dsh-qiao-settings calls renderSlot from its section components (it returns an element, no hooks)"],
  ["@deepseek-ai/dsh-client-ui-session", "ctx.slots.provideRoot({", "dsh-qiao-settings reads useSessions (root hook) for the onboarding fact"],
  ["@deepseek-ai/dsh-client-ui-settings", "this.developerTools = new DeveloperToolsPreference(", "dsh-qiao-settings' 显示代码工作视图 row uses configForms.developerTools"],
  // dsh-qiao-settings 给 dsh 画的设置行套 qiao-ui 设置行（ui.skin.css("settings-row…")），只认插槽锚点和结构：
  // [data-slot] 锚点下每个孩子是一行，行的第一个孩子是文字块（标题、说明），最后一个是控件；下拉按钮带 aria-haspopup="menu"。
  ["@deepseek-ai/dsh-client-ui-renderer", '"data-slot": slotKey, style: ANCHOR_STYLE', "dsh-qiao-settings finds each settings.general.item row under its [data-slot] anchor"],
  ["@deepseek-ai/dsh-client-ui-renderer", /"data-slot-item": (""|``), style: ANCHOR_STYLE/, "dsh-qiao-settings finds each row inside the per-entry [data-slot-item] wrapper of a list slot"],
  // dsh-qiao-composer/branch-usage.js re-folds these two projections for forked Sessions, skipping the inherited
  // prefix; a change to either rule (or to how init learns the prefix) must be copied there.
  ["@deepseek-ai/dsh-session-data", "let state = def.init(header, inheritedEventCount);", "dsh-qiao-composer qiaoBranchUsage learns the fork-inherited prefix length in init"],
  ["@deepseek-ai/dsh-session", /return prefix\.concat\(openTurnClosers\(prefix, \{ kind: "forked" \}\)\)/, "dsh-qiao-composer qiaoBranchUsage skips the source's turn closers dsh appends after the fork prefix, counting from the branch's first turn/start"],
  ["@deepseek-ai/dsh-token-meter", "totals: addReplacing(state.totals, previous, buckets)", "dsh-qiao-composer qiaoBranchUsage copies tokenUsage's per-step replacing sum"],
  ["@deepseek-ai/dsh-token-meter", 'if (event.type === "llm/retry-started") return state.last?.turn === event.data.turn && state.last.step === event.data.step ?', "dsh-qiao-composer qiaoBranchUsage copies tokenUsage's retry rule"],
  ["@deepseek-ai/dsh-session-stats", "turns: state.lastTurn === event.data.turn ? state.turns : state.turns + 1", "dsh-qiao-composer qiaoBranchUsage copies sessionStats' turn and step counts"],
  ["@deepseek-ai/dsh-session-stats", "llmMs: state.llmMs + Math.max(0, event.time - open.startTime)", "dsh-qiao-composer qiaoBranchUsage copies sessionStats' model time"],
  ["@deepseek-ai/dsh-session-stats", "toolMs: state.toolMs + Math.max(0, event.time - dispatched)", "dsh-qiao-composer qiaoBranchUsage copies sessionStats' tool time"],
  ["@deepseek-ai/dsh-client-locale", /className: (\w+)\.row, children: \[\(0, react_jsx_runtime\.jsx\)\("div", \{ className: \1\.rowText, children: \(0, react_jsx_runtime\.jsx\)\("div", \{ className: \1\.title[\s\S]{0,1500}"aria-haspopup": "menu"/, "dsh-qiao-settings: 语言 row = text block (title) + menu button"],
  ["@deepseek-ai/dsh-client-ui-chat", /className: PreferenceRow_module_css_default\.row, children: \[\(0, react_jsx_runtime\.jsxs\)\("div", \{ className: PreferenceRow_module_css_default\.rowText, children: \[\(0, react_jsx_runtime\.jsx\)\("div", \{ className: PreferenceRow_module_css_default\.title, children: title \}\), \(0, react_jsx_runtime\.jsx\)\("div", \{ className: PreferenceRow_module_css_default\.desc/, "dsh-qiao-settings: 工作步骤 / 链接 / 性能 rows = text block (title, desc) + menu"],
  ["@deepseek-ai/dsh-client-ui-chat", /className: PreferenceRow_module_css_default\.selector, "aria-haspopup": "menu"/, "dsh-qiao-settings skins the row's menu button as a qiao-ui Select trigger"],
  ["@deepseek-ai/dsh-client-ui-conversation", /className: (\w+)\.row, children: \[\(0, react_jsx_runtime\.jsxs\)\("div", \{ className: \1\.rowText, children: \[\(0, react_jsx_runtime\.jsx\)\("div", \{ className: \1\.title[\s\S]{0,1500}"aria-haspopup": "menu"/, "dsh-qiao-settings: 回车发送 row = text block + menu button"],
  ["@deepseek-ai/dsh-client-ui-permission-presets", /className: (\w+)\.row, children: \[\(0, react_jsx_runtime\.jsxs\)\("div", \{ className: \1\.rowText, children: \[\(0, react_jsx_runtime\.jsx\)\("div", \{ className: \1\.title[\s\S]{0,2500}"aria-haspopup": "menu"/, "dsh-qiao-settings: 默认权限 row = text block + menu button"],
  ["@deepseek-ai/dsh-client-ui-shortcuts", /className: (\w+)\.setting, children: \[\(0, react_jsx_runtime\.jsxs\)\("div", \{ className: \1\.settingText, children: \[\(0, react_jsx_runtime\.jsx\)\("div", \{ className: \1\.settingTitle/, "dsh-qiao-settings: 快捷键 row = text block + 查看 button"],
  // dsh-qiao-settings 给「Agent 预设」分区套 qiao-ui：分区根 section > 和菜单同名的 h2（藏掉）+ 说明 p + 每组 section > h3 / ul >
  // li[data-agent-preset-id] > 主按钮 aria-pressed（选中）+ 底部一排按钮；创建按钮是组 section 的直接孩子。
  ["@deepseek-ai/dsh-client-ui-agent-preset", /className: AgentPresetSection_module_css_default\.section, children: \[(?:\(0, react_jsx_runtime\.jsxs\)\("div", \{ className: AgentPresetSection_module_css_default\.sectionHeader, children: \[)?\(0, react_jsx_runtime\.jsx\)\("h2", \{ className: AgentPresetSection_module_css_default\.title, children: t\("nav"\) \}\), \(0, react_jsx_runtime\.jsx\)\("p"/, "dsh-qiao-settings: the section's own h2 (same text as the page title, hidden) then the intro p"],
  ["@deepseek-ai/dsh-client-ui-agent-preset", /\("li", \{\s*"data-agent-preset-id": row\.id,/, "dsh-qiao-settings lays li[data-agent-preset-id] out as a settings row"],
  // 行里的结构：主按钮 > 头（名字那一组 > 名字 … Tag，然后 code 英文 id，藏掉）+ 说明（第 2 个孩子）；li 的另一个孩子是按钮那一排
  ["@deepseek-ai/dsh-client-ui-agent-preset", /cardHead,\s*children:\s*\[[\s\S]{0,900}?\(\s*["`]code["`],\s*\{\s*className:\s*AgentPresetSection_module_css_default\.cardId[\s\S]{0,200}?CardDescription,/, "dsh-qiao-settings: preset row = head (identity, code id hidden) then description as the main button's 2nd child"],
  ["@deepseek-ai/dsh-client-ui-agent-preset", /"aria-pressed": row\.isDefault/, "dsh-qiao-settings: the selected card is the one whose main button is aria-pressed"],
  // dsh-qiao-settings 外观页自己画主题模式、文字大小、字体几行，代替 ui-theme 登记的 appearance / font-size 两格（不画它们），
  // 读写都走 ui-theme 提供的 theme 服务；字号档位按 dsh 的范围定。
  ["@deepseek-ai/dsh-client-ui-theme", 'ctx.provide("theme", theme)', "dsh-qiao-settings reads and writes the theme through ctx.theme"],
  ["@deepseek-ai/dsh-client-ui-theme", /getTheme\(\) \{\s*return this\.snapshot;?\s*\}/, "dsh-qiao-settings: theme.getTheme() is a stable snapshot (useSyncExternalStore)"],
  ["@deepseek-ai/dsh-client-ui-theme", /setTheme\(id\) \{/, "dsh-qiao-settings 主题模式 calls theme.setTheme(light | dark | system)"],
  ["@deepseek-ai/dsh-client-ui-theme", /setFontSize\(role, px\) \{/, "dsh-qiao-settings 文字大小 / 代码字号 / 终端字号 call theme.setFontSize(role, px)"],
  ["@deepseek-ai/dsh-client-ui-theme", /setFontFamily\(role, value\) \{/, "dsh-qiao-settings 正文 / 代码 / 终端字体 call theme.setFontFamily(role, value)"],
  ["@deepseek-ai/dsh-client-ui-theme", /this\.ctx\.emit\("theme\/change", this\.snapshot\)/, "dsh-qiao-settings re-renders on theme/change"],
  ["@deepseek-ai/dsh-client-ui-theme", /text: \{ field: FONT_SIZE_FIELD, variable: "--dsh-content-font-size", min: (?:FONT_SIZE_MIN|10), max: (?:FONT_SIZE_MAX|22), default: (?:DEFAULT_FONT_SIZE|14) \}/, "dsh-qiao-settings FONT_SPECS.text (10–22, default 14)"],
  ["@deepseek-ai/dsh-client-ui-theme", /code: \{ field: "codeFontSize", variable: "--dsh-code-font-size", min: 10, max: 16, default: 11 \}/, "dsh-qiao-settings FONT_SPECS.code"],
  ["@deepseek-ai/dsh-client-ui-theme", /terminal: \{ field: "terminalFontSize", variable: "--dsh-terminal-font-size", min: 10, max: 20, default: 13 \}/, "dsh-qiao-settings FONT_SPECS.terminal"],
  ["@deepseek-ai/dsh-client-ui-theme", /name: "settings\.general\.item",\s*id: "appearance",/, "dsh-qiao-settings REPLACED_ITEMS: ui-theme's appearance cell (not drawn)"],
  ["@deepseek-ai/dsh-client-ui-theme", /name: "settings\.general\.item",\s*id: "font-size",/, "dsh-qiao-settings REPLACED_ITEMS: ui-theme's font-size cell (not drawn)"],
  ["@deepseek-ai/dsh-llm", "async prepareCall(config, signal, configure) {", "dsh-qiao-suggest calls the light model through llm.prepareCall"],
  ["@deepseek-ai/dsh-llm", 'case "text-delta":', "dsh-qiao-suggest reads text-delta chunks"],
  ["@deepseek-ai/dsh-api-session-controller", "async resolveAgent(sessionId) {", "dsh-qiao-suggest reads an Agent session's messages"],
  // dsh-qiao-move: finds the default workspace by its folder name, reads chat logs next to locate()'s path, registers the
  // new project, opens a session in it and renames it; carries the old chat as runtime context; the page opens the
  // new session and archives the old one, and draws its cards in conversation.input.dock.
  ["@deepseek-ai/dsh-api-workspace-controller", 'DEFAULT_WORKSPACE_DIRECTORY = "default-workspace"', "dsh-qiao-move recognises the default workspace by its folder / title"],
  ["@deepseek-ai/dsh-session-persistence-jsonl", /locate\(meta\) \{\s*return \{\s*kind: "jsonl",\s*path: logPath\(this\.root, meta\.cwd, meta\.id, this\.compression\)/, "dsh-qiao-move reads a chat's log in locate()'s folder"],
  ["@deepseek-ai/dsh-workspace", "async create(path, title) {", "dsh-qiao-move registers the new project folder"],
  ["@deepseek-ai/dsh-workspace", /\bdelete\(id\) \{\s*return this\.enqueueOperation\(\(\) => this\.deleteKnown\(id\)\)/, "dsh-qiao-move removes the project again when a move fails"],
  ["@deepseek-ai/dsh-api-session-controller", "session.create accepts workspaceId or cwd, not both", "dsh-qiao-move opens the new session with sessionController.create({ workspaceId })"],
  ["@deepseek-ai/dsh-api-session-controller", "async rename(request) {", "dsh-qiao-move gives the new session the old chat's title"],
  ["@deepseek-ai/dsh-system-prompt", "context(context) {", "dsh-qiao-move adds the old chat as systemPrompt context of the new session"],
  ["@deepseek-ai/dsh-client-ui-workspace", /async archiveSession\(sessionId,\s*options/, "dsh-qiao-move archives the old chat through uiWorkspace.archiveSession"],
  ["@deepseek-ai/dsh-client-ui-conversation", /renderSlot\(`conversation\.input\.dock`/, "dsh-qiao-move draws its cards in conversation.input.dock"],
  // dsh-qiao-move: dragging a session row onto another project's row moves it there (dsh only reorders within one project).
  ["@deepseek-ai/dsh-client-ui-workspace", /"data-row-key":`workspace:\$\{group\.key\}`/, "dsh-qiao-move finds project rows by data-row-key workspace:<workspaceId>"],
  ["@deepseek-ai/dsh-client-ui-workspace", /"data-row-key":`session:\$\{node\.id\}`/, "dsh-qiao-move finds the dragged session row by data-row-key session:<id>"],
  ["@deepseek-ai/dsh-client-ui-workspace", /accountKey===``\?ungroupedSessionIds:workspaces\.find\(workspace=>workspace\.workspaceId===activeDrag\.accountKey\)/, "project row keys are workspace ids (group.key === workspaceId)"],
  // dsh-qiao-move carries the whole chat over the way dsh's own fork does, only with the target project as cwd.
  ["@deepseek-ai/dsh-session", /export \{[^}]*\bSessionLogOffset\b[^}]*\bbuildForkSeed\b/, "dsh-qiao-move builds the seed with dsh-session's buildForkSeed / SessionLogOffset"],
  ["@deepseek-ai/dsh-api-session-controller", /this\.agents = new ApiSessionAgentController\(ctx\)/, "dsh-qiao-move reads sessionController.agents"],
  ["@deepseek-ai/dsh-api-session-controller", /const composition = await this\.agents\.composeAgent\(this\.agents\.presetForObservation\(source\)\)/, "dsh-qiao-move composes the Agent like fork: agents.composeAgent(agents.presetForObservation(observed))"],
  ["@deepseek-ai/dsh-api-session-controller", /const child = await source\.data\.fork\(childId, \{\s*at: boundary,\s*meta: \{[\s\S]{0,400}?\}\s*\}\);\s*await agents\.createFromData\(child, \{\s*mode: "create",\s*agentOptions: \{\s*provider,\s*model\s*\},\s*setup: composition\.setup/, "dsh-qiao-move forks the copy the same way: observed.data.fork(childId, { at, meta: { cwd, agentPreset } }) then agents.createFromData(child, { mode: \"create\", agentOptions, setup })"],
  ["@deepseek-ai/dsh-session-data", /function buildForkCreation\(source, childId, options\)[\s\S]{0,600}?\.\.\.source\.header\.cwd === void 0 \? \{\} : \{ cwd: source\.header\.cwd \},\s*\.\.\.meta,/, "dsh-qiao-move: the fork's meta.cwd (the target project) wins over the source Session's cwd"],
  ["@deepseek-ai/dsh-session-data", /header: buildSessionHeader\(childId, \{[\s\S]{0,200}?isSeeded: true\s*\}\),\s*options: \{\s*seed: buildForkSeed\(events, at\),\s*inheritedEventCount: SessionLogOffset\(at \+ 1\),\s*parentSource: \{\s*sessionId: source\.header\.id,\s*endSeq\s*\}/, "fork.js forkRewritten (dsh-qiao-move: old file paths in the copy become the new ones) builds the child the way buildForkCreation does"],
  ["@deepseek-ai/dsh-session-data", /async create\(headerOrId, metaOrOptions, options\) \{/, "fork.js forkRewritten calls sessionData.create(header, { seed, inheritedEventCount, parentSource })"],
  ["@deepseek-ai/dsh-api-session-controller", /throw new Error\(`sessions\.retain: unknown session \$\{id\}`\)/, "dsh-qiao-move waits for the moved chat in sessions.list before uiWorkspace.openSession: an unlisted one throws"],
  ["@deepseek-ai/dsh-api-session-controller", /observed = await this\.ctx\.sessionQuery\.observeSession\(request\.sessionId\)/, "dsh-qiao-move observes the source with sessionQuery.observeSession"],
  ["@deepseek-ai/dsh-api-session-controller", /if \(next\.type === "turn\/start" \|\| next\.type === "user\/message" && next\.surfaceOp === "append" \|\| next\.type === "agent\/inbox\/spliced"\) break;/, "dsh-qiao-move latestCompletedPrefixBoundary copies fork's rule"],
  ["@deepseek-ai/dsh-working-directory", /\bset\(agent, path, signal\) \{/, "dsh-qiao-move puts the copied chat's working directory back to the target project (workingDirectory.set)"],
  ["@deepseek-ai/dsh-working-directory", /\bget\(session\) \{\s*return this\.workingDirectoryProjectionHandle\.stateOf\(session\) \?\? this\.defaultDirectory/, "dsh-qiao-move reads workingDirectory.get(session)"],
  ["@deepseek-ai/dsh-agent-loop", /return \{\s*agent,\s*dispose\s*\}/, "dsh-qiao-move hands the copied chat back to dsh by disposing the agents.create handle"],
  ["@deepseek-ai/dsh-tools", /restrict\(filter\) \{[\s\S]{0,1200}?const deny = filter\.deny;[\s\S]{0,2500}?visible\(scope\) \{[\s\S]{0,800}?if \(layers\.every\(\(layer\) => layer\.admits\(name\)\)\) visible\.set\(name, candidate\);/, "registerToolWhen (qiao-bot src/dsh/tool-when.js; dsh-qiao-search, dsh-qiao-move): an Agent's tools.restrict({ deny }) hides a global tool from it (0.3.0 dropped register's when)"],
  ["@deepseek-ai/dsh-attachment-local", /checkedInteger\(target\.maxImageBytes, "Image request maxImageBytes"\);\s*checkedInteger\(target\.imageTargetBytes, "Image request imageTargetBytes"\);/, "dsh-qiao-gateway lib/request.js imageTarget gives readImageRequest / imageRequestTarget maxImageBytes and imageTargetBytes"],
  ["@deepseek-ai/dsh-system-prompt", /function appendSection\(target, section, notice\) \{[\s\S]{0,200}?order: section\.order,[\s\S]*if \(section\.retire\) return \{\s*kind: "retired",/, "dsh-qiao-experts: its section has a number order (logged; undefined ends the turn) and is retired with retire: true when the expert goes"],
  ["@deepseek-ai/dsh-client-ui-action-cards", /ACTION_CARD_FENCE=`action-card`[\s\S]*slots\.register\(\{name:`conversation\.chat\.markdown\.fence`,key:ACTION_CARD_FENCE/, "dsh-qiao-chat's code-block layer hands the action-card fence (an answer's card data) to dsh's keyed layer, which hides it (DSH_FENCES)"],
  // dsh-qiao-workspaces' @ source for linked-folder files sits beside dsh's own.
  ["@deepseek-ai/dsh-client-ui-input-trigger", /registerSource\(src\)\{const\{live\}=this;if\(live\.sources\.some\(s=>s\.trigger===src\.trigger&&s\.name===src\.name\)\)/, "dsh-qiao-workspaces registers a second @ source (inputTriggers.registerSource keys sources by trigger and name)"],
  ["@deepseek-ai/dsh-client-ui-reference", /return\{insert:\{source:`reference`,ref:mention,label:[\s\S]{0,1200}?codec:\{clipboardText:ref=>ref,serialize:ref=>Promise\.resolve\(ref\)\}/, "dsh-qiao-workspaces' @ source inserts and serializes an absolute @path the way dsh's file reference does"],
  ["@deepseek-ai/dsh-file-reference", /absolute paths identify files/, "a linked-folder file goes into the message as an absolute @path, which dsh's file-reference prompt tells the model about"],
  // qiao-bot src/dsh/writable-root.js (dsh-qiao-workspaces' linked folders).
  ["@deepseek-ai/dsh-sandbox-policy", /registerWritableRoot\(session, directory\) \{[\s\S]{0,600}?registrations\.set\(key, directory\);/, "writable-root.js grants a linked folder with sandboxPolicy.registerWritableRoot(session, directory), which returns the disposer"],
  ["@deepseek-ai/dsh-sandbox-policy", /resolve\(request = \{\}\) \{[\s\S]{0,400}?this\.writableRootRegistrations\.get\(session\)[\s\S]{0,800}?workspaceRoot: this\.sessionWorkspaceRoot\(session\)/, "a Session's grants travel with sandboxPolicy.resolve(), whose workspaceRoot is the sandbox root writable-root.js's sandboxRoot reads"],
  ["@deepseek-ai/dsh-sandbox-local", /"--write-sid",\s*workspaceWriteSid\(policy\.workspaceRoot\)/, "writable-root.js windowsWriteGrant: on Windows a sandboxed process carries workspaceWriteSid(policy.workspaceRoot), so an ACE for it on a linked folder lets commands write there"],
  ["@deepseek-ai/dsh-sandbox-windows-acl", /export \{[^}]*\bAclWriteGrant\b[^}]*\bworkspaceWriteSid\b[^}]*\}/, "writable-root.js imports AclWriteGrant and workspaceWriteSid from the package"],
  ["@deepseek-ai/dsh-sandbox-windows-acl", /add\(path, standing = false\) \{/, "writable-root.js windowsWriteGrant: AclWriteGrant.add(path, standing); dispose() revokes the non-standing ones"],
  ["@deepseek-ai/dsh-tools", /names\(scope\) \{[\s\S]{0,600}?return \{\s*restrictable,\s*known: new Set\(\[\.\.\.restrictable, \.\.\.own\?\.names\(\) \?\? \[\]\]\)/, "qiao-bot src/dsh/tool-names.js reads the tool names an Agent sees through tools.names(agent).known (0.3.0 dropped tools.schemas())"],
  ["@deepseek-ai/dsh-client-connection", /admit\(request\) \{\s*if \(!this\.isTrustedRequest\(request\)\) return \{ rejection: 403 \};[\s\S]{0,120}return this\.authentication\.authenticate\(request\);[\s\S]*super\(ctx, "connection\.authentication"\);[\s\S]{0,1500}authenticate\(request\) \{/, "qiao-bot src/dsh/connection.js requestRejection does connection.admit's two steps: connection.isTrustedRequest(facts), then ctx.get('connection.authentication').authenticate(facts) (0.3.0 dropped connection.requestRejection)"],
  // dsh commits the last hovered row on dragend; hovering the dragged row itself makes that a no-op, so a drop on another project leaves the source order alone.
  ["@deepseek-ai/dsh-client-ui-workspace", /end:(?:\(\)|claimed)=>\{if\((?:!claimed&&)?drag\?\.over!==null&&drag\?\.over!==void 0\)commitSessionDrag\(drag,drag\.over\)/, "dsh-qiao-move: dsh reorders by the last hovered row on dragend"],
  // Dropped on another project's session: dsh's sidebar store places the moved one there (same entry as dsh's own drag reorder).
  ["@deepseek-ai/dsh-client-ui-workspace", /new UiWorkspaceService\(ctx,ctx\.remote\.directoryPicker,workspaces,sessions,viewInstance\.actions,notify(?:,config\.recentViewLimit)?\)/, "dsh-qiao-move: uiWorkspace.view is the sidebar view store's actions"],
  ["@deepseek-ai/dsh-client-ui-workspace", "persist:`dsh.workspace.view.v5`", "dsh-qiao-move reads orderBy / sessionOrderByAccount from localStorage dsh.workspace.view.v5"],
  ["@deepseek-ai/dsh-client-ui-workspace", /setSessionOrder:\(d,accountKey,order,initialOrders\)=>\{if\(d\.orderBy===`updated`\)d\.sessionOrderByAccount=copySessionOrders\(initialOrders\);else Object\.assign\(d\.sessionOrderByAccount,copySessionOrders\(initialOrders\)\);d\.orderBy=`manual`;d\.sessionOrderByAccount\[accountKey\]=\[\.\.\.order\]\}/, "dsh-qiao-move calls view.setSessionOrder(workspaceId, order, initialOrders)"],
  ["@deepseek-ai/dsh-client-ui-workspace", /activeSessionOrders=\(0,react\.useMemo\)\(\(\)=>Object\.fromEntries\(\[\.\.\.orderedWorkspaces\.map\(workspace=>\[workspace\.workspaceId,workspace\.sessionIds\]\),\[``,orderedUngroupedSessionIds\],\[FLAT_SESSION_ORDER_KEY,orderedFlatSessionIds\]\]\)/, "dsh-qiao-move recencyOrders mirrors activeSessionOrders (each project, \"\", flat)"],
  ["@deepseek-ai/dsh-client-ui-workspace", /function orderByRecency\(sessionIds,summaries\)\{return sessionIds\.flatMap\(id=>\{const summary=summaries\[id\];if\(summary===void 0\)return\[\];return\[\{id,rank:summary\.updatedAt\}\]\}\)\.sort\(\(a,b\)=>\{if\(a\.rank!==b\.rank\)return b\.rank-a\.rank;return a\.id<b\.id\?-1:1\}\)/, "dsh-qiao-move recencyOrders: updatedAt desc, then id"],
  ["@deepseek-ai/dsh-client-ui-workspace", /function pinCurrentBlank\(order,currentBlank\)\{if\(currentBlank===void 0\)return\[\.\.\.order\];return\[currentBlank,\.\.\.order\.filter\(id=>id!==currentBlank\)\]\}/, "dsh-qiao-move recencyOrders pins the current blank first like pinCurrentBlank"],
  ["@deepseek-ai/dsh-client-ui-workspace", /function sessionVisible\(session,current,archived,archivedFilter\)\{if\(session\.origin===`subagent`\|\|session\.origin===`side`\)return false;if\(session\.blank&&session\.id!==current\)return false;/, "dsh-qiao-move recencyOrders: flat members = no subagents, blank only when current"],
  ["@deepseek-ai/dsh-client-ui-workspace", /function currentRowSessionId\(list\)\{let session=Object\.values\(list\.byId\)\.find\(row=>\(row\.retainedBy\.mainView\?\?0\)>0\);const seen=new Set;while\(\(session\?\.origin===`subagent`\|\|session\?\.origin===`side`\)&&session\.parentId!==void 0&&!seen\.has\(session\.id\)\)\{seen\.add\(session\.id\);const parent=list\.byId\[session\.parentId\];if\(parent===void 0\)break;session=parent\}[\s\S]*const currentRowId=currentRowSessionId\(list\);const currentBlank=currentRowId!==void 0&&list\.byId\[currentRowId\]\?\.blank===true/, "dsh-qiao-move recencyOrders finds the current blank the same way"],
  ["@deepseek-ai/dsh-client-ui-workspace", "__flat_session_order__", "dsh-qiao-move: the flat list's order key"],
  ["@deepseek-ai/dsh-client-ui-workspace", /groupBy===`flat`\?\(0,react_jsx_runtime\.jsx\)\(FlatList/, "dsh-qiao-move takes no session-row drops in the flat list (groupBy flat), where dsh reorders across projects"],
  ["@deepseek-ai/dsh-client-ui-workspace", /savedOrder\?\?\[\]\)\{const id=members\.get\(key\)/, "manual order: saved ids first, the rest by recency (reconcileManualOrder)"],
  ["@deepseek-ai/dsh-client-ui-workspace", /if\(over\.id===activeDrag\.sessionId\)return/, "dsh-qiao-move: hovering the dragged row itself makes the commit a no-op"],
  ["@deepseek-ai/dsh-client-ui-workspace", /onDragOver:drag===void 0\?void 0:e=>\{if\(!drag\.active\)return;e\.preventDefault\(\);e\.dataTransfer\.dropEffect=`move`;drag\.hover\(rowHalf\(e\)\)\}/, "dsh-qiao-move's synthetic dragover on the source row reaches drag.hover (it needs a dataTransfer)"],
  // entry-customization (on in qiao.patch.yml): "Create your plugin" opens a Creator mode draft whose prompt
  // dsh-qiao-brand rebrands ("DSH" → "Qiao"); in Bot mode the sidebar's More row is hidden with the panel list.
  ["@deepseek-ai/dsh-client-ui-entry-customization", /agentPreset: "cordis", prompt: t\("createPrompt\.\$\{region\}"\)/, "entry-customization: Create your plugin starts a Creator mode (cordis) draft with the region's prompt"],
  ["@deepseek-ai/dsh-client-ui-entry-customization", /"createPrompt\.sidebar": "[^"]*DSH /, "dsh-qiao-brand turns the prompt's DSH into Qiao"],
  ["@deepseek-ai/dsh-client-ui-entry-customization", /hooks: \{ pluginNavigation \}/, "dsh-qiao-extensions shadows the More menus with an always-false hooks.pluginNavigation"],
  ["@deepseek-ai/dsh-client-ui-entry-customization", /const browsable = usePluginNavigation\([\s\S]{0,3000}browsePlugins\(\)[\s\S]{0,3000}browsable && \(0, react_jsx_runtime\.jsx\)\(_deepseek_ai_dsh_client_ui_primitives\w*\.MenuItemButton/, "dsh-qiao-extensions: Browse more plugins draws only while usePluginNavigation is true"],
  ["@deepseek-ai/dsh-client-ui-entry-customization", /id: "entry-customization", locale: "entryCustomization"/, "dsh-qiao-extensions shadows the cell id entry-customization in each More menu slot"],
  ["@deepseek-ai/dsh-client-ui-sidebar", /\.panelList, "aria-label": t\("panels\.label"\), children: \[[\s\S]{0,800}hasEntryActions && [\s\S]{0,40}PanelMoreMenu/, "dsh-qiao-bot hides [class*='_panelList'] in Bot mode, which hides the sidebar's More menu with it"],
  // dsh-qiao-ui follows dsh's light/dark by watching <body data-ds-dark-theme> (set by the layout's theme apply),
  // and Qiao's pages reach it through dsh.client.external, which orders its bundle before theirs.
  ["@deepseek-ai/dsh-client-ui-layout", /DARK_ATTRIBUTE=`data-ds-dark-theme`[\s\S]{0,4000}if\(scheme===`dark`\)body\.setAttribute\(DARK_ATTRIBUTE,/, "dsh-qiao-ui reads body[data-ds-dark-theme] for dark mode"],
  ["@deepseek-ai/dsh-client-modules", 'optionalStringArray(pkgName, "dsh.client.external", decl.external)', "Qiao plugins declare dsh-qiao-ui in dsh.client.external"],
  // dsh-qiao-theme: one override layer per source, disposed by the function it returns; the layout's presenter
  // writes the active scheme's values on <body>'s inline style, above design-platform.css's body rules.
  // dsh-qiao-model 自己画「启用智能体团队协作」开关（不再声明 ModelSelect 已声明的 conversation.input.model.options）：
  // 依赖 agent-team 的服务、投影字段、停用确认规则和文案键。
  ["@deepseek-ai/dsh-client-ui-agent-team", /scope\.remote\.agentTeams\.setEnabled\(sessionId,\s*enabled\);\s*return response\.ok\s*\?\s*null\s*:\s*response\.error\.message/, "dsh-qiao-model team toggle: remote.agentTeams.setEnabled(sessionId, enabled) → { ok, error.message }"],
  ["@deepseek-ai/dsh-client-ui-agent-team", /useProjection\(`agentTeam`\)[\s\S]{0,200}useProjection\(`modelSelection`\)[\s\S]{0,400}!enabled&&modelSelection!==void 0&&modelSelection\.lastUsed!==null/, "dsh-qiao-model team toggle: confirm before disabling once modelSelection.lastUsed is set; checked = agentTeam.enabled"],
  ["@deepseek-ai/dsh-client-ui-agent-team", /"mode\.label":[\s\S]{0,600}"mode\.failed":[\s\S]{0,300}"disable\.title":[\s\S]{0,400}"disable\.confirm":/, "dsh-qiao-model team toggle uses agent-team's mode.* / disable.* strings"],
  ["@deepseek-ai/dsh-client-ui-model-selection", /children:\{"conversation\.input\.model\.label":\{kind:`single`,scope:`session`,inline:true\},"conversation\.input\.model\.options":\{kind:`list`,scope:`session`\}(?:,"conversation\.input\.model\.pane":\{kind:`keyed`,scope:`session`\})?\}/, "ModelSelect still declares conversation.input.model.options (dsh-qiao-model must not re-declare it)"],
  ["@deepseek-ai/dsh-client-ui-theme", 'provide("theme", theme)', "dsh-qiao-theme injects the theme service"],
  // dsh-qiao-theme 的 ELEVATION_CSS 用 `:root body,:root body *` 重新声明投影：dsh 还是在 body, body * 上声明它们
  ["@deepseek-ai/dsh-client-ui-theme", /body,\s*body \*\s*\{[^}]*--dsw-elevation-soft:/, "dsh declares --dsw-elevation-* on body, body * (dsh-qiao-theme's ELEVATION_CSS overrides there)"],
  ["@deepseek-ai/dsh-client-ui-theme", /overrideTokens\(source, tokens\) \{\s*const layer = \{ seq: this\.overrideSeq\+\+, tokens: validateOverrides\(source, tokens\) \};\s*this\.overrides\.set\(source, layer\);/, "dsh-qiao-theme hands its { light, dark } map to overrideTokens"],
  ["@deepseek-ai/dsh-client-ui-layout", /for \(const \[name, value\] of Object\.entries\(snapshot\.active\.tokens\)\) \{\s*body\.style\.setProperty\(name, value\);/, "dsh-qiao-theme's values land on body's inline style"],
  ["@deepseek-ai/dsh-client-modules", /for \(const name of entry\.external \?\? \[\]\) \{[\s\S]{0,400}visit\(dependency\)/, "dsh orders a requested package's bundle (dsh-qiao-ui) before its consumers"],
  // dsh-qiao-heatmap: the new-session page gets only the hero.frame layer; composer.dock is not drawn there, so the
  // heatmap is portaled to the end of the composer seat, under the card. Counts are re-read after session/created.
  ["@deepseek-ai/dsh-client-ui-conversation", /renderSlot\(`conversation\.hero\.frame`,\{hero:hero&&props\.variant!==`embedded`\},\{children:/, "dsh-qiao-heatmap wraps the new-session page through conversation.hero.frame"],
  ["@deepseek-ai/dsh-client-ui-conversation", '"data-composer-seat":``', "dsh-qiao-heatmap finds the composer seat to sit under the card"],
  ["@deepseek-ai/dsh-client-ui-conversation", /variant===`composer`&&input!==void 0&&sessionId!==void 0\?renderSlot\(`conversation\.composer\.dock`/, "dsh-qiao-heatmap: composer.dock still skips the new-session page (else use it instead of the seat portal)"],
  ["@deepseek-ai/dsh-api-session-controller", 'ctx.on("session/created", (session) => {', "dsh-qiao-heatmap drops its counts when a session is created"],
  // qiao-bot src/host/session-events.js: the daily review, the start's check of work nobody runs and the
  // settling of a turn that ended unwatched read a Session's log this way. 0.2.2 moved it off the session
  // controller's inspect without Qiao noticing (2026-11-18: the review had reported 0 tasks since 0.1.51).
  ["@deepseek-ai/dsh-session-query", /const \{ signal, projectionMode = "all" \} = options;[\s\S]*observeSession\(sessionId, options = \{\}\) \{\s*return this\._observations\.read\(sessionId, options\);/, "qiao-bot (session-events.js inspectLog) and dsh-qiao-search read a Session's log through sessionQuery.observeSession(id, { signal, projectionMode: 'none' })"],
  ["@deepseek-ai/dsh-session-query", /source: "prepared",\s*header: entry\.data\.header,[\s\S]{0,200}events: entry\.events,[\s\S]*source: "live",\s*header: session\.header,[\s\S]{0,120}get events\(\) \{\s*materialized \?\?= session\.snapshotEvents\(SessionLogOffset\(0\), seq\);[\s\S]{0,800}\[Symbol\.dispose\]/, "an observation has header and events from seq 0 (index = seq), and is disposed after the read"],
  // dsh-qiao-chat (Qiao's conversation page, cards and error card; spec 2026-12-02-qiao-agent-chat-design.md §8.1, §11).
  // Approval card: conversation.composer is a chain, dsh's approval entry sits at priority 1 and answers through
  // PendingApproval.answer with exactly 'allowed-once' / 'rejected' (no "always" for tool approvals).
  ["@deepseek-ai/dsh-client-ui-conversation", /"conversation\.composer":\{kind:"chain"/, "dsh-qiao-chat takes the composer chain ahead of dsh's cards"],
  ["@deepseek-ai/dsh-client-ui-approval", /name:"conversation\.composer",priority:1,select:/, "dsh-qiao-chat's approval card (priority -2) is picked before dsh's (1)"],
  ["@deepseek-ai/dsh-client-ui-approval", /this\.kind="approval"/, "dsh-qiao-chat selects approvals by kind"],
  ["@deepseek-ai/dsh-client-ui-approval", /onAllow:\(\)=>approval\.answer\("allowed-once"\),onReject:\(\)=>approval\.answer\("rejected"\)/, "dsh-qiao-chat offers the same two answers as dsh's tool approval card"],
  ["@deepseek-ai/dsh-client-ui-approval", /get answerable\(\)\{/, "dsh-qiao-chat reads PendingApproval.answerable"],
  // Approval detail: the command comes from the tool-call node of the same callId, phase start, args.command.
  ["@deepseek-ai/dsh-client-ui-chat", /name==="terminal_send"\?args\.text:args\.command/, "dsh-qiao-chat's approval card shows the command the way chat's ApprovalCommand does"],
  // Question card: PendingQuestion kind 'question' | 'plan-review', answer / dismiss / getSnapshot / takeTime / engage / holdFocus / releaseFocus;
  // the answer shape { answers: [{ id, selected, custom? }] } is what dsh-qiao-guard reads back.
  ["@deepseek-ai/dsh-client-ui-user-questions", /this\.kind=planReviewOf\(questions\)===void 0\?"question":"plan-review"/, "dsh-qiao-chat takes only kind question (plan reviews stay dsh's)"],
  ["@deepseek-ai/dsh-client-ui-user-questions", /answer\(answer\)\{const waterfall=this\.#waterfall/, "dsh-qiao-chat submits through PendingQuestion.answer"],
  ["@deepseek-ai/dsh-client-ui-user-questions", /dismiss\(\)\{if\(this\.dismissal==="hide"\)/, "dsh-qiao-chat closes through PendingQuestion.dismiss (hide / cancel)"],
  ["@deepseek-ai/dsh-client-ui-user-questions", /getSnapshot=this\.snapshot/, "dsh-qiao-chat reads the card state with useSyncExternalStore(subscribe, getSnapshot)"],
  ["@deepseek-ai/dsh-client-ui-user-questions", /takeTime\(\)\{[\s\S]{0,40}engage\(now=Date\.now\(\)\)|engage\(now=Date\.now\(\)\)\{/, "dsh-qiao-chat freezes the countdown like dsh's card (engage / takeTime)"],
  ["@deepseek-ai/dsh-client-ui-user-questions", /function submittedLabel\(question,label\)\{const stripped=parseRecommendedLabel\(label\)\.label;return\(question\.options\?\?\[\]\)\.some\(option=>option\.label===stripped\)\?label:stripped\}[\s\S]*selected:custom===""\|\|question\.multiSelect===true\?draft\.selected\.map\(label=>submittedLabel\(question,label\)\):\[\]/, "dsh-qiao-chat builds the same answer shape as dsh's submitDrafts (0.3.0 submittedAnswer: an option's own label is kept as is, which is what Qiao's drafts hold)"],
  // Error card: conversation.input.dock is drawn right above the input card; the turn's failure is the chat node
  // turn-error ({ seq, turn, message, code }) or turn-max-tokens; retry is InputBar's own "继续生成", shown while
  // the conversationContinuation projection is not null (only for these failure codes).
  ["@deepseek-ai/dsh-client-ui-conversation", /renderSlot\(`conversation\.input\.dock`/, "dsh-qiao-chat's error card sits in conversation.input.dock"],
  ["@deepseek-ai/dsh-client-ui-conversation", /useProjection\(`conversationContinuation`\)/, "dsh-qiao-chat: InputBar shows 继续生成 from conversationContinuation"],
  ["@deepseek-ai/dsh-client-ui-conversation", /"input\.continue":"继续生成"/, "dsh-qiao-chat's copy points at 继续生成"],
  ["@deepseek-ai/dsh-api-session-controller", /new Set\(\["RATE_LIMIT","SERVER","TIMEOUT","TRANSPORT","EMPTY_RESPONSE","STREAM_CLOSED"(?:,"INVALID_TOOL_ARGUMENTS")?\]\)/, "dsh-qiao-chat says 继续生成 only for service / network failures"],
  ["@deepseek-ai/dsh-client-ui-chat", /kind:"turn-error",seq:failure\.seq,time:failure\.time,turn:state\.turn/, "dsh-qiao-chat reads turn-error nodes"],
  ["@deepseek-ai/dsh-client-ui-chat", /kind:"turn-max-tokens",seq:state\.seq/, "dsh-qiao-chat reads turn-max-tokens nodes"],
  ["@deepseek-ai/dsh-client-ui-chat", /key:"turn-error",locale:/, "dsh-qiao-chat replaces dsh's turn-error row (same key, priority -1)"],
  ["@deepseek-ai/dsh-client-ui-chat", /key:"turn-max-tokens",locale:/, "dsh-qiao-chat replaces dsh's turn-max-tokens row (same key, priority -1)"],
  ["@deepseek-ai/dsh-llm", /QUOTA:\{retryChoice:true\}/, "dsh-qiao-chat classifies failures by dsh-llm's codes"],
  // 输入框右边的「继续」（停止、截断、中断、dsh 不能重试的出错之后）：dsh 的主按钮不收外部动作、空输入时 disabled，
  // 所以 dsh-qiao-chat 在 conversation.input.right（standardControls 里、模型按钮前）放自己的一颗，CSS 摊平那一栏、
  // 排到最后并藏掉 dsh 那颗（认 aria-busy）；出现条件照 primaryRetries。
  ["@deepseek-ai/dsh-client-ui-conversation", /"conversation\.input\.right":\{kind:`list`,scope:`session`\}/, "dsh-qiao-chat's 继续 registers in the conversation.input.right list"],
  ["@deepseek-ai/dsh-client-ui-conversation", /className:InputBar_module_css_default\.standardControls,hidden:activity,children:\[input===void 0\|\|sessionId===void 0\?null:renderSlot\(`conversation\.input\.right`,\{\}\)/, "dsh-qiao-chat flattens standardControls (not while [hidden]) to seat 继续 where the main button is"],
  ["@deepseek-ai/dsh-client-ui-conversation", /"aria-busy":sending,"data-sending":sending\?``:void 0,disabled:primaryDisabled/, "dsh-qiao-chat hides dsh's main button (button[aria-busy]) while its 继续 shows"],
  ["@deepseek-ai/dsh-client-ui-conversation", /const primaryRetries=!running&&subagent===null&&empty&&retryableFailure!==void 0&&!pendingHumanInput&&historyOpen&&!submissionPending&&!disabled&&input\.queue\.length===0&&input\.phase===`plain`/, "dsh-qiao-chat offers 继续 under the same conditions as dsh's 继续生成"],
  ["@deepseek-ai/dsh-client-ui-conversation", /const promptDenied=useAccess\(`session\/prompt`\)===false/, "dsh-qiao-chat hides 继续 where the page may not prompt (useAccess session/prompt)"],
  // dsh-qiao-chat, message list (P1; spec §2.3, §6, §8.1, §11).
  // Activity rows: tool.call.toolview is keyed by tool name, so each common tool is replaced by name (priority -1)
  // and every other tool keeps dsh's row. These are the names Qiao takes over, and dsh still registers a view for them
  // (pwsh has no own view in dsh; it is dsh-tool-pwsh's name and falls to GenericToolCard there).
  ["@deepseek-ai/dsh-client-ui-tool", /"tool\.call\.toolview":\{kind:"keyed",scope:"session"\}/, "dsh-qiao-chat replaces tool rows by key in tool.call.toolview"],
  ...["read", "read_image", "grep", "glob", "edit", "write", "apply_patch", "bash", "web_search", "web_fetch", "subagent", "subagent_fork"].map((key) =>
    ["@deepseek-ai/dsh-client-ui-tool", `name:"tool.call.toolview",key:"${key}",`, `dsh-qiao-chat's activity row for ${key}`]),
  ["@deepseek-ai/dsh-tool-pwsh", "name: 'pwsh'", "dsh-qiao-chat's activity row for pwsh"],
  ["@deepseek-ai/dsh-client-ui-tool", "({callId,toolName,...call,openFile,cwd,home,loadImage,useDisclosure,inspect:", "dsh-qiao-chat's tool row reads phase / block / cwd / home / openFile / loadImage / useDisclosure / inspect from the owner"],
  ["@deepseek-ai/dsh-client-ui-tool", 'block.args.text("description")', "dsh-qiao-chat reads string arguments with args.text (args.value skips strings)"],
  ["@deepseek-ai/dsh-client-ui-tool", 'block.error?.code==="interrupted"?"stopped"', "dsh-qiao-chat: an interrupted call is stopped, not failed"],
  ["@deepseek-ai/dsh-client-ui-tool", "const{path,offset,lines,totalLines,lang}=meta", "dsh-qiao-chat: read's result meta (lines shown in the details)"],
  ["@deepseek-ai/dsh-client-ui-tool", 'if(meta.shape!=="matches")returnnull;constfiles=searchFiles(meta.files)', "dsh-qiao-chat: grep's result meta (matches per file, total)"],
  ["@deepseek-ai/dsh-client-ui-tool", 'if(meta.shape!=="paths"||!Array.isArray(meta.paths))', "dsh-qiao-chat: glob's result meta (paths, total)"],
  ["@deepseek-ai/dsh-client-ui-tool", "constdiffs=meta.diffs;if(!Array.isArray(diffs))", "dsh-qiao-chat: edit / write's applied diffs ({ path, oldText, newText })"],
  ["@deepseek-ai/dsh-client-ui-tool", "const{path,matches}=file", "dsh-qiao-chat: grep match shape { path, matches: [{ lineNumber, line }] }"],
  ["@deepseek-ai/dsh-client-ui-tool", "webSources(meta.sources)", "dsh-qiao-chat: web_search's sources"],
  ["@deepseek-ai/dsh-client-ui-tool", "\\[exit code: (-?\\d+|null)\\]$", "dsh-qiao-chat reads a shell's exit code from the [exit code: N] trailer"],
  ["@deepseek-ai/dsh-client-ui-tool", 'const{type,attachment}=part;if(type!=="image")continue', "dsh-qiao-chat: read_image's result carries image attachments for loadImage"],
  ["@deepseek-ai/dsh-client-ui-chat", "callTime:previous?.time??null", "dsh-qiao-chat times a call from callTime to the result's time"],
  // User bubbles: same key, priority -1; the body is still dsh's factory, which draws [data-message-bubble].
  // Replacing user leaves conversation.chat.user.before unrendered (only the experimental liveshare fills it).
  ["@deepseek-ai/dsh-client-ui-chat", /key:"user",locale:NS,children:\{"conversation\.chat\.user\.before":\{kind:"chain"/, "dsh-qiao-chat replaces the user node renderer"],
  ["@deepseek-ai/dsh-client-ui-chat", 'key:"steering",locale:NS', "dsh-qiao-chat replaces the steering node renderer"],
  ["@deepseek-ai/dsh-client-ui-chat", 'registerFactory({name:"conversation.chat.user.content",scope:"session"', "dsh-qiao-chat renders user text through the user.content factory"],
  ["@deepseek-ai/dsh-client-ui-chat", 'renderFactorySlot("conversation.chat.user.content",{content:prepared,loadImage,facts,interactive})', "dsh-qiao-chat passes the factory the same props as dsh's bubble"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-message-bubble":""', "dsh-qiao-chat restyles the bubble through [data-message-bubble]"],
  ["@deepseek-ai/dsh-client-ui-chat", "[data-submission-echo],[data-pending-steering]", "dsh-qiao-chat's bubble CSS also covers the local echo"],
  ["@deepseek-ai/dsh-client-ui-chat", "[data-chat-steering-batch]", "dsh-qiao-chat keeps data-chat-steering-batch on its steering row"],
  // Thinking: reasoning.body is single, dsh's own at priority 100 (Qiao 50); owner { rawText, text, running }.
  ["@deepseek-ai/dsh-client-ui-chat", 'name:"conversation.chat.reasoning.body",priority:100', "dsh-qiao-chat's thinking body (priority 50) is picked before dsh's (100)"],
  ["@deepseek-ai/dsh-client-ui-chat", 'renderSlot("conversation.chat.reasoning.body",{rawText,text,running})', "dsh-qiao-chat reads the reasoning body owner"],
  ["@deepseek-ai/dsh-client-ui-chat", 'registerFactory({name:"conversation.chat.reasoning.content",scope:"root"', "dsh-qiao-chat draws the thinking text with the reasoning.content factory"],
  // Code fences: a hoc declared by the chat view, dispatched by language; exact layers math / diff / patch.
  ["@deepseek-ai/dsh-client-ui-chat", '"conversation.chat.markdown.fence":{kind:"hoc",scope:"session"}', "dsh-qiao-chat's wildcard fence layers"],
  ["@deepseek-ai/dsh-client-ui-chat", 'renderSlot("conversation.chat.markdown.fence",fence,{entryKey:fence.lang,', "dsh-qiao-chat: the fence owner is { lang, code, streaming, meta }, keyed by lang"],
  ...["math", "diff", "patch"].map((key) => ["@deepseek-ai/dsh-client-ui-chat", `name:"conversation.chat.markdown.fence",key:"${key}",`, `dsh-qiao-chat leaves the ${key} layer to dsh (inner layer) or wraps it (outer layer)`]),
  ["@deepseek-ai/dsh-client-ui-primitives", "lineNumbers=false,showHeader=true", "dsh-qiao-chat draws fence bodies with primitives' CodeBlock (showHeader false, lineNumbers)"],
  ["@deepseek-ai/dsh-client-ui-primitives", '"data-diff":"","data-code-wrap"', "dsh-qiao-chat calms diff rows by overriding --dsw-alias-code-diff-* / state-*-primary inside [data-diff] (rows use those tokens for background, text and the inset bar)"],
  ["@deepseek-ai/dsh-client-ui-primitives", '"md-code-block"', "dsh-qiao-chat's frame CSS targets the code block's stable md-code-block class"],
  ["@deepseek-ai/dsh-client-ui-primitives", "if(raw.startsWith(`@@`)){inHunk=true", "dsh-qiao-chat's edit details are unified diff hunks dsh's diff view parses"],
  // Layout CSS only on data-* attributes (no hashed class names).
  ["@deepseek-ai/dsh-client-ui-chat", '"data-step-process":true', "dsh-qiao-chat: group (ChatGroupSeat) CSS"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-step-process-content"', "dsh-qiao-chat: the group's thin left line"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-process-activity":activity', "dsh-qiao-chat: the group header (grey text)"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-turn-process":node.data.turn', "dsh-qiao-chat: 已完成，用时 N 秒 as one grey line"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-chat-running":true', "dsh-qiao-chat: the running line"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-chat-flow-kind":routedNode.kind', "dsh-qiao-chat: assistant body paragraphs"],
  ["@deepseek-ai/dsh-client-ui-tool", '"data-tool":toolName,"data-state":state', "dsh-qiao-chat lines dsh's own tool rows up with its activity rows"],
  // 代码字体 / 代码字号: dsh's tool rows use the small code-block font; Qiao's rows take the same size variable.
  ["@deepseek-ai/dsh-client-ui-tool", "font:var(--dsw-font-markdown-code-block-small)", "dsh-qiao-chat sizes its monospace rows like dsh's tool rows"],
  ["@deepseek-ai/dsh-client-ui-theme", "--dsw-font-markdown-code-block-small-font-size:var(--dsh-code-font-size,11px)", "dsh-qiao-chat: --qac-code-size follows the 代码字号 setting"],
  ["@deepseek-ai/dsh-client-ui-theme", "--dsw-font-markdown-code-block-small-line-height:", "dsh-qiao-chat: --qac-code-lh"],
  ["@deepseek-ai/dsh-client-ui-theme", "--ds-font-family-code:", "dsh-qiao-chat: --qac-mono follows the 代码字体 setting"],
  // 网页链接默认打开方式: tool-row web links go through ChatView's MarkdownDelegateProvider like markdown links.
  ["@deepseek-ai/dsh-client-ui-primitives", "exports.useMarkdownDelegate=useMarkdownDelegate", "dsh-qiao-chat reads openExternalLink with primitives.useMarkdownDelegate"],
  ["@deepseek-ai/dsh-client-ui-primitives", /\w+\.button!==0\|\|\w+\.metaKey\|\|\w+\.ctrlKey\|\|\w+\.shiftKey\|\|\w+\.altKey\)return;\w+\.preventDefault\(\);\w+\(\w+\)/, "dsh-qiao-chat: same click rule as dsh's markdown links (plain left click → openExternalLink)"],
  ["@deepseek-ai/dsh-client-ui-chat", "openExternalLink:url=>{if(linkOpening.getSnapshot()===`sidebar`", "dsh-qiao-chat: ChatView's openExternalLink honours linkOpening"],

  // Group header copy: chat's message.stepProcess.* keys Qiao rewrites (lookup wrapped like dsh-qiao-brand does):
  // every running / preparing activity reads 正在执行中; closed thinking-only groups keep a rewritten done.* title.
  ...["thinking", "read", "readImage", "write", "search", "edit", "commands", "code", "webSearch", "webFetch", "subagents", "plan", "tools"].flatMap((key) => [
    ["@deepseek-ai/dsh-client-ui-chat", `"message.stepProcess.${key}":`, "dsh-qiao-chat: this running group header reads 正在执行中"],
    ...(key === "thinking" ? [] : [["@deepseek-ai/dsh-client-ui-chat", `"message.stepProcess.prepare.${key}":`, "dsh-qiao-chat: this preparing group header reads 正在执行中"]])]),
  ...["questions", "done.thinking", "done.readImage", "done.edit", "done.commands", "done.code", "done.webFetch", "done.subagents", "done.questions", "done.tools"].map((key) =>
    ["@deepseek-ai/dsh-client-ui-chat", `"message.stepProcess.${key}":`, "dsh-qiao-chat rewrites this group header text"]),
  ["@deepseek-ai/dsh-client-ui-chat", '"message.stepProcess.prepare.${live.activity==="thinking"?"tools":live.activity}"', "dsh-qiao-chat: preparing titles are message.stepProcess.prepare.<activity>"],
  ["@deepseek-ai/dsh-client-ui-chat", 'title:t("message.think")', "dsh-qiao-chat rewrites the thinking row's title (message.think) to 已思考"],
  // Group header 「正在执行中 · N秒」/「执行工具 N 次」 (ChatGroupSeat is not a slot; its title function gets no counts):
  // watchGroups reads these data-* hooks and writes data-qiao-title on the header button, drawn by CSS ::after.
  ["@deepseek-ai/dsh-client-ui-chat", '(0,react_jsx_runtime.jsx)("div",{ref:headerRef,children:(0,react_jsx_runtime.jsx)(ProcessGroupHeader,', "dsh-qiao-chat: the group header button sits in a div that is the group root's child (:scope > div > button[data-process-activity])"],
  ["@deepseek-ai/dsh-client-ui-chat", "TextShimmer,{active:!data.closed,", "dsh-qiao-chat: a running group's header label shimmers ([data-shimmer] inside the button means running)"],
  ["@deepseek-ai/dsh-client-ui-primitives", /"data-shimmer":\w+\|\|void 0/, "dsh-qiao-chat: TextShimmer marks itself data-shimmer only while active"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-chat-group-key":groupKey', "dsh-qiao-chat keys a running group's start time by data-chat-group-key"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-step-process-body":true', "dsh-qiao-chat: the group body (open / closed left to dsh's 工作步骤展示 mode)"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-step-process-content":true,"data-chat-flow":"",children:(0,react_jsx_runtime.jsx)(GroupMembers,', "dsh-qiao-chat counts a group's tool calls as the content's direct [data-chat-flow-kind=tool-call] seats"],
  ["@deepseek-ai/dsh-client-ui-chat", "until-found", "dsh-qiao-chat: a collapsed group body is hidden=until-found (dsh's own collapse, no Qiao override)"],
  // 工作步骤展示: standard / detailed put what is running after the label (liveProcessDetail); watchGroups takes it from
  // the text after the first " · " and appends it after the seconds. Compact adds nothing.
  ["@deepseek-ai/dsh-client-ui-chat", "title=detail===``?label:`${label}${t(`message.turnProcess.separator`)}${detail}`", "dsh-qiao-chat: a running header title is label + separator + detail"],
  ["@deepseek-ai/dsh-client-ui-chat", '"message.turnProcess.separator":` · `', "dsh-qiao-chat splits the running detail at \" · \" (DETAIL_SEPARATOR)"],
  ["@deepseek-ai/dsh-client-ui-chat", "compact:{mode:`compact`,foldCompletedTurns:true,stepGrouping:`collapsed`,liveProcessDetail:false", "dsh-qiao-chat: compact shows no running detail"],
  ["@deepseek-ai/dsh-client-ui-chat", "standard:{mode:`standard`,foldCompletedTurns:true,stepGrouping:`collapsed`,liveProcessDetail:true", "dsh-qiao-chat: standard shows the running detail and keeps groups collapsed"],
  // 工作步骤展示 in Qiao (dsh-qiao-settings): 详细 = standard + running groups opened by dsh-qiao-chat's CSS.
  ["@deepseek-ai/dsh-client-ui-chat", "detailed:{mode:`detailed`,foldCompletedTurns:true,stepGrouping:`history`", "dsh-qiao-settings migrates detailed (no running groups) to Qiao's 详细"],
  ["@deepseek-ai/dsh-client-ui-chat", "id:`transcript-view`", "dsh-qiao-settings replaces this settings item with its own (REPLACED_ITEMS)"],
  ["@deepseek-ai/dsh-client-ui-chat", "CHAT_SETTINGS_NAMESPACE=`ui-chat`", "dsh-qiao-settings writes ui-chat's form (transcriptView, collapseTiming, foldedReplies)"],
  ["@deepseek-ai/dsh-client-ui-chat", "TRANSCRIPT_VIEW_FIELD=`transcriptView`", "dsh-qiao-settings writes this field"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-step-process-icon":true', "dsh-qiao-chat hides the group's activity icon"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-step-process-chevron":true', "dsh-qiao-chat draws the group's chevron in a small bordered box"],
  // Step rows dsh still draws (thinking rows, tools Qiao does not take over): the leading icon becomes a status circle.
  ["@deepseek-ai/dsh-client-ui-chat", '"data-variant":"think","data-state":running?"running":"ok"', "dsh-qiao-chat: the thinking row's state (circle; 思考中 while running)"],
  ["@deepseek-ai/dsh-client-ui-chat", 'className:ReasoningRow_module_css_default.separator,"data-shimmer-decoration":true', "dsh-qiao-chat finds the thinking title as the element before its separator"],
  ["@deepseek-ai/dsh-client-ui-primitives", /"data-disclosure-row":true[\s\S]{0,500}?className:clsx\(DisclosureRow_module_css_default\.leading,leadingClassName\),children:leading\}\),\(0,react_jsx_runtime\.jsxs\)\(TextShimmer,\{active:running[\s\S]{0,120}?children:\[\(0,react_jsx_runtime\.jsx\)\(TextShimmer,\{className:clsx\(DisclosureRow_module_css_default\.title,titleClassName\),children:title\}\),\(keepContentWhenOpen\|\|!open\)&&collapsedContent\]/, "dsh-qiao-chat: DisclosureRow is [data-disclosure-row] > leading, then the title followed by the collapsed content (separator first)"],
  ["@deepseek-ai/dsh-client-ui-primitives", /"data-open":open\|\|void 0,children:\[\(0,react_jsx_runtime\.jsxs\)\(`div`,\{className:DisclosureRow_module_css_default\.header,"data-disclosure-header":true/, "dsh-qiao-chat: a DisclosureRow's header is its root's direct child (> * > [data-disclosure-header] > [data-disclosure-row])"],
  ["@deepseek-ai/dsh-client-ui-chat", /"data-variant":"think","data-state":running\?"running":"ok"[\s\S]{0,260}?visuallyHidden,children:t\("row\.running"\)\}\),\(0,react_jsx_runtime\.jsx\)\(_deepseek_ai_dsh_client_ui_primitives\w*\.DisclosureRow,/, "dsh-qiao-chat: the thinking row's DisclosureRow is a direct child of [data-variant=think]"],
  ["@deepseek-ai/dsh-client-ui-tool", '"data-variant":variant,"data-tool":toolName,"data-state":state,children:[status!==null&&(0,react_jsx_runtime.jsx)("span",{className:ToolRow_module_css_default.visuallyHidden,children:status}),(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.DisclosureRow,{rowClassName:ToolRow_module_css_default.row', "dsh-qiao-chat: dsh's own tool rows are a direct DisclosureRow under [data-tool][data-state] (status circle on the leading box)"],
  // The running line, the delivered-file card, prose file mentions, the reply's action row.
  ["@deepseek-ai/dsh-client-ui-chat", 'className:ChatView_module_css_default.runningDivider,"aria-hidden":"true"', "dsh-qiao-chat hides the running line's divider (its only aria-hidden span before the content)"],
  ["@deepseek-ai/dsh-client-ui-deliverables", '"data-presented-file":true', "dsh-qiao-chat: the delivered-file card's shape"],
  ["@deepseek-ai/dsh-client-ui-primitives", /if\(mention!==void 0\)return\(0,react_jsx_runtime\.jsx\)\(`code`,\{children:\(0,react_jsx_runtime\.jsxs\)\(`button`,\{type:`button`,className:MarkdownText_module_css_default\.fileMention/, "dsh-qiao-chat: a prose file mention is a lone button inside inline code"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-turn-tail":data.turn', "dsh-qiao-chat: the reply's action row lives in [data-turn-tail]"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-clock":clock', "dsh-qiao-chat: the action row is [data-clock=end] (MessageIconActions)"],
  ["@deepseek-ai/dsh-client-ui-chat", 'clock:"end"', "dsh-qiao-chat: the turn tail's action row passes clock end"],
  ["@deepseek-ai/dsh-client-locale", "lookup(ns,key,chain){", "dsh-qiao-chat wraps LocaleRuntime.lookup for the group header copy"],
  // dsh-qiao-composer (P2 input box; spec §2.4, §11). InputBar stays the host and declares every input.* child slot;
  // Qiao only registers into them (lower priority / same list id), never re-declares them.
  ["@deepseek-ai/dsh-client-ui-conversation", 'baseComposerChildren={"conversation.input.attachments":{kind:`single`,scope:`session-maybe`},"conversation.input.overlay":{kind:`list`,scope:`session`},"conversation.input.permission":{kind:`single`,scope:`session`},"conversation.input.left":{kind:`list`,scope:`session`},"conversation.input.plan":{kind:`single`,scope:`session`}', "dsh-qiao-composer: composer.bar still declares input.attachments / permission / left / plan (and their kinds)"],
  ["@deepseek-ai/dsh-client-ui-conversation", '"conversation.composer.dock":{kind:`list`,scope:`session`}};const inputBarChildren={...baseComposerChildren,', "dsh-qiao-composer: composer.bar still declares composer.dock (context meter)"],
  ["@deepseek-ai/dsh-client-ui-conversation", "renderSlot(`conversation.input.attachments`,{attachments,canAcceptDrop,onAddFiles:intakeFiles,onRemoveAttachment:", "dsh-qiao-composer: the attachment rail's owner props (attachments, canAcceptDrop, onAddFiles, onRemoveAttachment, uploads, onRetryFile, uploadFailureText, dropLimits)"],
  ["@deepseek-ai/dsh-client-ui-conversation", "renderSlot(`conversation.input.permission`,{locked})", "dsh-qiao-composer: the access-mode seat's owner is { locked }"],
  ["@deepseek-ai/dsh-client-ui-conversation", "renderSlot(`conversation.input.plan`,{locked})", "dsh-qiao-composer: the plan seat's owner is { locked }"],
  ["@deepseek-ai/dsh-client-ui-conversation", "renderSlot(`conversation.composer.dock`,{}):null,activity?null:(0,react_jsx_runtime.jsx)(ContextMeter,{useProjection,t,Portal}", "dsh-qiao-composer hides InputBar's own ContextMeter (not a slot) so only its meter shows"],
  ["@deepseek-ai/dsh-client-ui-conversation", '"aria-haspopup":`dialog`,"aria-expanded":open,onClick:()=>{setOpen(!open)}', "dsh-qiao-composer's CSS finds dsh's ContextMeter by its dialog button with two circles"],
  ["@deepseek-ai/dsh-client-ui-conversation", "contextOccupancy(pressure){const usedTokens=pressure?.projectedTokens??pressure?.pressureTokens;", "dsh-qiao-composer: context usage arithmetic (projectedTokens first, contextPressure projection)"],
  ["@deepseek-ai/dsh-client-ui-conversation", "name:`conversation.input.dock`,id:`queue`,order:20", "dsh-qiao-composer replaces QueueDock by the same list id"],
  ["@deepseek-ai/dsh-client-ui-conversation", "updateQueue(itemId,action)", "dsh-qiao-composer's queue strip: conversation.updateQueue"],
  ["@deepseek-ai/dsh-client-ui-conversation", "conversation.input.for(actx).notify(level,text)", "dsh-qiao-composer's queue strip: failures in the composer's notice"],
  ["@deepseek-ai/dsh-client-ui-conversation", "ctx.uiConversation.imageUrl(sessionId,attachment)", "dsh-qiao-composer's queue strip: queued images"],
  // The debug-script slash group: one more source in dsh's "/" menu, picks land as plain text (re-tracked after insert).
  ["@deepseek-ai/dsh-client-ui-input-trigger", "registerSource(src){", "dsh-qiao-composer registers its debug-script \"/\" source through ctx.inputTriggers"],
  ["@deepseek-ai/dsh-client-ui-input-trigger", "`text`in outcome)return actx.bail(actx,`slash/input-insert-text`,{text:outcome.text,span,", "dsh-qiao-composer's debug-script picks answer { text }"],
  // DOM anchors of the card CSS (data-* only).
  ["@deepseek-ai/dsh-client-ui-conversation", '"data-composer-card":true', "dsh-qiao-composer: card shape"],
  ["@deepseek-ai/dsh-client-ui-conversation", '"data-input-scroll":true', "dsh-qiao-composer: editor text colour"],
  ["@deepseek-ai/dsh-client-ui-conversation", '"data-composer-placeholder":true', "dsh-qiao-composer: placeholder colour"],
  ["@deepseek-ai/dsh-client-ui-conversation", '"data-composer-dock":true', "dsh-qiao-composer: hiding dsh's ContextMeter under the card"],
  ["@deepseek-ai/dsh-client-ui-conversation", "]})]})]}),(0,react_jsx_runtime.jsxs)(`div`,{className:InputBar_module_css_default.dock,\"data-composer-dock\":true", "dsh-qiao-composer: the stats row is the card's next sibling (fixed height keys on [data-composer-card]+[data-composer-dock])"],
  ["@deepseek-ai/dsh-client-ui-conversation", '"aria-busy":sending,"data-sending":sending?``:void 0', "dsh-qiao-composer: the send button is found by aria-busy (always set)"],
  ["@deepseek-ai/dsh-client-ui-chat", '"data-chat-turn-spacer":true,"aria-hidden":`true`})]})}),!scroll.followingTail&&(0,react_jsx_runtime.jsx)(`div`,{className:ChatView_module_css_default.toBottomSlot,children:(0,react_jsx_runtime.jsx)(`button`', "dsh-qiao-chat: the to-bottom button's slot follows the list root (which holds [data-chat-turn-spacer]); the button is its only child"],
  ["@deepseek-ai/dsh-tools", "tools.restrict() requires a scoped context", "dsh-qiao-kb: 本会话不用知识库 removes the knowledge-base document tools with agent.ctx.tools.restrict({ deny }) and lifts them with its disposer"],
  ["@deepseek-ai/dsh-client-ui-conversation", "const phase=settling?`settling`:hero?`hero`:`active`", "dsh-qiao-chat / dsh-qiao-composer: data-content-phase is settling | hero | active (2px floor under the seat only when active; no resize grip on hero)"],
  ["@deepseek-ai/dsh-client-ui-conversation", '"data-content-phase":phase', "the phase is published on the content element"],
  ["@deepseek-ai/dsh-client-ui-conversation", 'scrollBody,"data-conversation-scroll":``', "dsh-qiao-chat: the conversation scroller (always shows its bar so switching sessions does not shift the column)"],
  ["@deepseek-ai/dsh-client-ui-conversation", "showPlaceholder:draft===``&&attachments.length===0&&!claimActive}),(0,react_jsx_runtime.jsxs)(`div`,{ref:rowRef", "dsh-qiao-composer: the toolbar row is the div right after the editor's [data-input-scroll] (spacing CSS keys on [data-input-scroll]+div)"],
  ["@deepseek-ai/dsh-client-ui-conversation", "rx:`3`,fill:`currentColor`", "dsh-qiao-composer: the stop button is found by its rx=3 square"],
  // Access mode: same presets, labels, risk gate and command as dsh's PermissionSelect.
  ["@deepseek-ai/dsh-client-ui-permission-presets", "name:`conversation.input.permission`,locale:PERMISSION_ACCESS_NS,inject:", "dsh-qiao-composer's picker (priority -1) sits ahead of dsh's (default priority) and borrows its permission.access copy"],
  ["@deepseek-ai/dsh-client-ui-permission-presets", "FULL_ACCESS_PRESET=`danger-full-access`", "dsh-qiao-composer asks before Full access"],
  ["@deepseek-ai/dsh-client-ui-permission-presets", "AUTO_REVIEW_PRESET=`auto`", "dsh-qiao-composer asks before Auto review"],
  ["@deepseek-ai/dsh-client-ui-permission-presets", "live.command(`/permission ${preset}`)", "dsh-qiao-composer switches with the same /permission <preset> line"],
  ["@deepseek-ai/dsh-client-ui-permission-presets", "ctx.remote.permissionPresets.catalog()", "dsh-qiao-composer reads the same preset catalog"],
  ["@deepseek-ai/dsh-client-ui-permission-presets", "ctx.remote.$on(`permission-presets/catalog-changed`", "dsh-qiao-composer rereads the catalog on the same event"],
  // Plan: projection { active, pending }; /plan enters, /plan off leaves.
  ["@deepseek-ai/dsh-client-ui-plan", "name:`conversation.input.plan`,locale:NS,inject:", "dsh-qiao-composer's plan toggle (priority -1) sits ahead of dsh's PlanChip"],
  ["@deepseek-ai/dsh-client-ui-plan", "ctx.remote.commands.execute(sessionId,`/plan off`,[])", "dsh-qiao-composer leaves plan mode with the same call"],
  ["@deepseek-ai/dsh-plan-mode", 'name: "plan",', "dsh-qiao-composer enters plan mode with /plan"],
  ["@deepseek-ai/dsh-plan-mode", 'if (message === "off") switch', "dsh-qiao-composer leaves plan mode with /plan off"],
  ["@deepseek-ai/dsh-command-compact", 'name: "compact",', "dsh-qiao-composer's 现在压缩 sends /compact"],
  // Attachments: the rail dsh's attachment plugin registers (default priority), and the in-app file-drag token.
  ["@deepseek-ai/dsh-client-ui-attachment", "name:`conversation.input.attachments`,inject:()=>({readFileDrag:ctx.fileDrag.read}),locale:`conversation`", "dsh-qiao-composer's rail (priority -1) replaces dsh's ComposerAttachments and reads drags the same way"],
  ["@deepseek-ai/dsh-client-ui-attachment", "FILE_DRAG_TOKEN_TYPE=`application/x-dsh-file`", "dsh-qiao-composer's drop listener knows in-app file drags by this type"],
  ["@deepseek-ai/dsh-client-ui-conversation", /`button`,\{type:`button`,className:InputBar_module_css_default\.add,"aria-label":t\(`input\.commands`\),"aria-haspopup":`listbox`,"aria-expanded":commandMenuOpen/, "dsh-qiao-composer styles InputBar's ＋ (commands) button by button[aria-haspopup=listbox] + aria-expanded"],
  // The single-declaration rule behind route A: if it goes away, the spec's route C may be open (§2.2).
  ["@deepseek-ai/dsh-client-ui-slots", "is already declared (by ${", "spec route A: a child slot is declared by one entry only (SlotCore, dsh-client-ui-slots since 0.3.0)"],
  // dsh-qiao-devchat (dev builds, the 「调试剧本」 model): an LlmAdapter on its own provider route, streaming dsh's chunk protocol
  // and calling the tools by these names and arguments; no retries; auxiliary requests answered by purpose.
  ["@deepseek-ai/dsh-llm", "registerAdapter(providers, adapter) {", "dsh-qiao-devchat registers its adapter with llm.registerAdapter([provider], adapter)"],
  ["@deepseek-ai/dsh-llm", "var LlmAdapter = class {", "dsh-qiao-devchat extends dsh-llm's LlmAdapter"],
  ["@deepseek-ai/dsh-llm", "providerRetryPolicy(_provider) {}", "dsh-qiao-devchat's providerRetryPolicy (maxRetries 0: the error card comes at once)"],
  ["@deepseek-ai/dsh-llm", "function resolveRetryPolicy(config, path) {", "dsh-qiao-devchat builds its retry policy with resolveRetryPolicy"],
  ["@deepseek-ai/dsh-llm", "async prepareCall(provider, model, signal) {", "dsh-qiao-devchat inherits prepareCall (resolveModel + stream)"],
  ["@deepseek-ai/dsh-llm", /case "block-start":[\s\S]{0,800}case "text-delta":\s*case "reasoning-delta":[\s\S]{0,800}case "tool-call-delta":[\s\S]{0,800}case "block-end":[\s\S]{0,800}case "usage":[\s\S]{0,400}case "finish":/, "dsh-qiao-devchat's chunks are the ones BlockAssembler reads"],
  ["@deepseek-ai/dsh-llm", 'const kept = this.finish.kind === "max-tokens"', "dsh-qiao-devchat's 截断 ends with finish kind max-tokens"],
  ["@deepseek-ai/dsh-llm", 'reason: signal?.aborted || failure.code === "ABORTED" ? {', "dsh-qiao-devchat ends a stopped stream with an aborted finish (code ABORTED)"],
  ["@deepseek-ai/dsh-api-session-controller", "this.ctx.agentDefaultModel.saveSelection(selected).catch(", "dsh-qiao-devchat keeps 调试剧本 out of the default model (selectModel saves every pick)"],
  ["@deepseek-ai/dsh-agent-default-model", "async saveSelection(next) {", "dsh-qiao-devchat wraps agentDefaultModel.saveSelection"],
  ["@deepseek-ai/dsh-session-title-llm", 'purpose: "session-title"', "dsh-qiao-devchat answers title requests at once"],
  ["@deepseek-ai/dsh-compaction-basic", 'purpose: "compaction"', "dsh-qiao-devchat answers compaction requests at once"],
  ["@deepseek-ai/dsh-tool-fs", /name: "read",[\s\S]{0,800}?\n\s*description: [^\n]*\n\s*parameters: \{\s*file_path: \{[\s\S]{0,400}limit: \{/, "dsh-qiao-devchat calls read { file_path, limit }"],
  ["@deepseek-ai/dsh-tool-fs", /name: "write",[\s\S]{0,1000}file_path: \{[\s\S]{0,300}content: \{/, "dsh-qiao-devchat calls write { file_path, content }"],
  ["@deepseek-ai/dsh-tool-fs", /name: "edit",[\s\S]{0,1000}file_path: \{[\s\S]{0,300}old_string: \{[\s\S]{0,200}new_string: \{/, "dsh-qiao-devchat calls edit { file_path, old_string, new_string }"],
  ["@deepseek-ai/dsh-tool-fs-search", /name: "glob",[\s\S]{0,600}pattern: \{/, "dsh-qiao-devchat calls glob { pattern }"],
  ["@deepseek-ai/dsh-tool-fs-search", /name: "grep",[\s\S]{0,1000}pattern: \{[\s\S]{0,200}path: \{/, "dsh-qiao-devchat calls grep { pattern, path }"],
  ["@deepseek-ai/dsh-tool-fs-search", 'if (paths.length === 0) return "No files found";', "dsh-qiao-devchat reads glob's result one path per line"],
  ["@deepseek-ai/dsh-tool-bash", /name: "bash",[\s\S]{0,200}description: \{[\s\S]{0,600}command: \{/, "dsh-qiao-devchat calls bash { description, command }"],
  ["@deepseek-ai/dsh-tool-ask-user", /name: "ask_user_question",[\s\S]{0,200}questions: \{[\s\S]{0,1500}multi_select: \{/, "dsh-qiao-devchat calls ask_user_question { questions: [{ id, header, question, options, multi_select }] }"],
  ["@deepseek-ai/dsh-api-session-controller", /new Set\(\["RATE_LIMIT","SERVER","TIMEOUT","TRANSPORT","EMPTY_RESPONSE","STREAM_CLOSED"(?:,"INVALID_TOOL_ARGUMENTS")?\]\)/, "dsh-qiao-devchat's 出错 / 网络 (SERVER / TRANSPORT) offer 继续生成"],
  ["@deepseek-ai/dsh-tool-registry-ptc", 'exec.agent?.session.append("tool/ptc-dispatch-start", {', "dsh-qiao-desktop lib/turn-log.js drops the host's program sub-call records outside a turn at the session's append"],
  ["@deepseek-ai/dsh-tool-registry-ptc", 'agent.session.append("tool/ptc-dispatch", {', "dsh-qiao-desktop lib/turn-log.js pairs the settle record with its start"],
  ["@deepseek-ai/dsh-session-store", "append(type, data, ...opts) {", "dsh-qiao-desktop lib/turn-log.js shadows Session.append on each session object (a prototype method)"],
  ["@deepseek-ai/dsh-tool-registry-ptc", /session\.append\("tool\/ptc-dispatch-start", \{\s*rootCallId: exec\.rootCallId,\s*parentCallId: exec\.callId,\s*subCallId,/, "dsh-qiao-desktop lib/turn-log.js reads rootCallId and subCallId off the start record"],
  ["@deepseek-ai/dsh-tool-registry-ptc", /session\.append\("tool\/ptc-dispatch", \{\s*rootCallId: exec\.rootCallId,\s*parentCallId: exec\.callId,\s*subCallId,/, "dsh-qiao-desktop lib/turn-log.js reads rootCallId and subCallId off the settle record"],
  ["@deepseek-ai/dsh-tools", "const rootCallId = exec.rootCallId ?? callId;", "dsh-qiao-desktop lib/turn-log.js: a root call's own id is its sub-calls' rootCallId (ownCallId)"],
  ["@deepseek-ai/dsh-agent", "turnBoundaryOf(session) {", "dsh-qiao-desktop lib/turn-log.js asks whether a turn is open (openTurnStartSeq)"],
];

test("named runtime internals are still there", () => {
  const missing = [];
  for (const [pkg, anchor, why] of ANCHORS) {
    if (!hasPackage(pkg)) { missing.push(`${pkg}: package gone (${why})`); continue; }
    if (!packageHas(pkg, anchor)) missing.push(`${pkg}: ${anchor} (${why})`);
  }
  assert.deepEqual(missing, []);
});

test("only the experimental liveshare fills conversation.chat.user.before (dsh-qiao-chat's user bubble does not render it)", () => {
  // Spec §2.3 / §11: replacing the user node leaves this chain without a host. Fine while only the experimental
  // liveshare package uses it; any other occupant (dsh's, or a Qiao plugin's) means going back to dsh's user renderer.
  const scope = join(packageDir("@deepseek-ai/dsh"), "..");
  const fillers = readdirSync(scope)
    .filter((name) => name !== "dsh-client-ui-chat" && name !== "dsh-cordis-client-runner" && hasPackage(`@deepseek-ai/${name}`))
    .filter((name) => packageFlat(`@deepseek-ai/${name}`).includes('name:"conversation.chat.user.before"'));
  assert.deepEqual(fillers, ["dsh-experimental-liveshare"]);
  const qiao = qiaoPlugins().filter((name) => pluginFiles(name).some((path) => /conversation\.chat\.user\.before/.test(read(path))));
  assert.deepEqual(qiao, []);
});

test("Batch mode copy overrides keys dsh still has", () => {
  // dsh-qiao-brand replaces these settings.agentPreset keys whole.
  const brand = read(join(PLUGINS, "dsh-qiao-brand", "client.js"));
  const block = brand.match(/const BATCH_TEXT = \{([\s\S]*?)\n\t\t\};/);
  assert.ok(block, "BATCH_TEXT moved in dsh-qiao-brand/client.js; update this test");
  const keys = [...block[1].matchAll(/^\t\t\t(\w+):/gm)].map((m) => m[1]);
  assert.ok(keys.length > 0);
  const code = packageCode("@deepseek-ai/dsh-client-ui-agent-preset");
  assert.deepEqual(keys.filter((key) => !new RegExp(`["']?${key}["']?\\s*:`).test(code)), []);
});

// ── third-party plugins Qiao vendors ───────────────────────────────────────

test("vendored plugins' declared dsh versions", (t) => {
  // Informational: upstream authors list the dsh releases they tested. A
  // version outside the list is not an error, but the plugin needs its own
  // pass of the manual checklist.
  const version = readJSON(DSH_PACKAGE).version;
  for (const plugin of qiaoPlugins()) {
    const compat = readJSON(join(PLUGINS, plugin, "package.json")).dsh?.compatibility;
    if (!compat) continue;
    const listed = Object.keys(compat.dshReleases ?? {});
    t.diagnostic(`${plugin}: tested with ${listed.join(", ") || compat.dsh}${listed.includes(version) ? "" : ` — not ${version}`}`);
  }
});

test("runtime packages Qiao's patch disables still exist", (t) => {
  // Informational: a disabled row whose package is gone can be dropped.
  for (const row of overrides.filter((r) => r.disabled === true)) {
    const name = rows.rows.get(row.id)?.name;
    if (name?.startsWith("@deepseek-ai/") && !existsSync(packageDir(name))) t.diagnostic(`${row.id}: ${name} no longer ships`);
  }
});


