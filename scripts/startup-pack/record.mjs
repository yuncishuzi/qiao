// Records internal/app/startup-manifest.json: which modules one dsh start with
// Qiao's patch and plugins loads, how each import resolved, and which nested
// copies of a package are the same bytes. The client builds startup.pack from
// it (internal/app/startuppack.go) and serves those modules from that one file
// (internal/app/startup-hook.mjs): on Windows, Defender scans every module file
// dsh opens, ~16 ms each when cold, and a start opened ~5,600 of them
// (2026-11-30, knowledge-base 2026-11-30-qiao-windows-fast-start-design.md).
//
// Run it on the Mac against vendor/dsh at release time, whenever dsh.version or
// the plugins change (release.sh refuses a manifest that does not match):
//   "$RT/node" scripts/startup-pack/record.mjs
// QIAO_RT / DSH_VENDOR_DIR pick another runtime, as in dsh-compat. -o <file>
// writes elsewhere (the container smoke test).
//
// Paths are kept relative: "rt:" under the runtime root, "pl:" under the
// plugins directory, URL-encoded as in a file: URL, so the client can rebase
// them onto its own directories (other drive, spaces, Chinese user names).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { DSH_PACKAGE, NM, PLUGINS, ROOT, RT, renderedPatch } from "../dsh-compat/runtime.mjs";
import { startGateway } from "../dsh-compat/stub-gateway.mjs";

const outIdx = process.argv.indexOf("-o");
const OUT = outIdx > 0 ? process.argv[outIdx + 1] : join(ROOT, "internal", "app", "startup-manifest.json");
const SETTLE_MS = 5000;
const READY_TIMEOUT_MS = 180000;

const rtRoot = realpathSync(RT);
const plRoot = realpathSync(PLUGINS);
const NODE = existsSync(join(rtRoot, "node")) ? join(rtRoot, "node") : existsSync(join(rtRoot, "node.exe")) ? join(rtRoot, "node.exe") : process.execPath;
const BIN = join(realpathSync(NM), "@deepseek-ai", "dsh", "lib", "bin.js");
const dshVersion = readFileSync(join(rtRoot, "VERSION"), "utf8").trim();

/** The dev-only plugins (devPluginNames, launchpatch.go): release builds do not embed them, so they are not hashed. */
const DEV_PLUGINS = ["dsh-qiao-devchat", "dsh-qiao-devmenu"];

/** Same as embeddedPluginsHash (startuppack.go): every file, sorted by its slash path as bytes, dev plugins left out. */
function pluginsHash(dir) {
  const files = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isDirectory() && d === dir && DEV_PLUGINS.includes(name)) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) files.push(relative(dir, p).split("\\").join("/"));
    }
  };
  walk(dir);
  files.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const h = createHash("sha256");
  for (const f of files) {
    const b = readFileSync(join(dir, f));
    h.update(`${f}\0${b.length}\0`);
    h.update(b);
  }
  return h.digest("hex");
}

async function recordStart() {
  const work = mkdtempSync(join(tmpdir(), "qiao-startup-record-"));
  const home = join(work, "dsh-home");
  const userHome = join(work, "home");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(userHome, "Documents"), { recursive: true });
  const patchPath = join(work, "qiao.patch.yml");
  writeFileSync(patchPath, renderedPatch(plRoot));
  const recordOut = join(work, "record.json");
  const gateway = await startGateway();
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(DSH_|QIAO_|KB_|NODE_OPTIONS$)/.test(key)) delete env[key];
  Object.assign(env, {
    HOME: userHome,
    USERPROFILE: userHome,
    DSH_HOME: home,
    KB_BASE_URL: gateway.url,
    KB_API_KEY: "kb_live_record",
    KB_MODELS: JSON.stringify([
      { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", contextWindow: 131072, maxTokens: 8192, input: ["text", "image"] },
      { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", contextWindow: 131072, maxTokens: 8192, input: ["text"] },
    ]),
    KB_AUTO_MODELS: JSON.stringify({ light: { model: "deepseek-v4.1-flash", effort: null }, strong: { model: "deepseek-v4-pro", effort: null } }),
    QIAO_ACCOUNT: JSON.stringify({ name: "Record", workspace: "Record", orgId: "org_record" }),
    QIAO_VERSION: "0.0.0-record",
    QIAO_DSH_PACKAGE: DSH_PACKAGE,
    QIAO_RECORD_OUT: recordOut,
  });
  const hook = pathToFileURL(join(import.meta.dirname, "record-hook.mjs")).href;
  const args = ["--import", hook, BIN, "--profile", "web", "--patch", patchPath, "--no-open", "--port", "0"];
  const child = spawn(NODE, args, { env, cwd: work });
  let log = "";
  const exited = new Promise((resolve) => child.on("exit", resolve));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`dsh did not come up in ${READY_TIMEOUT_MS} ms:\n${log.slice(-3000)}`)), READY_TIMEOUT_MS);
    const onData = (d) => {
      log += d;
      if (/dsh web: \S+/.test(log)) {
        clearTimeout(timer);
        setTimeout(resolve, SETTLE_MS);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => reject(new Error(`dsh exited (${code}) before it came up:\n${log.slice(-3000)}`)));
  });
  child.kill("SIGINT");
  const killer = setTimeout(() => child.kill("SIGKILL"), 15000);
  await exited;
  clearTimeout(killer);
  await gateway.close();
  if (!existsSync(recordOut)) throw new Error(`dsh exited without writing the record (killed?):\n${log.slice(-3000)}`);
  const rec = JSON.parse(readFileSync(recordOut, "utf8"));
  rmSync(work, { recursive: true, force: true });
  return rec;
}

const rtBase = pathToFileURL(rtRoot).href.replace(/\/?$/, "/");
const plBase = pathToFileURL(plRoot).href.replace(/\/?$/, "/");
const relOf = (url) => (url.startsWith(rtBase) ? `rt:${url.slice(rtBase.length)}` : url.startsWith(plBase) ? `pl:${url.slice(plBase.length)}` : null);
const diskOf = (rel) => join(rel.startsWith("rt:") ? rtRoot : plRoot, ...decodeURIComponent(rel.slice(3)).split("/"));

/** The package root a path is in (its last node_modules/<name>), with the name. */
function packageRoot(rel) {
  const i = rel.lastIndexOf("node_modules/");
  if (i < 0) return null;
  const rest = rel.slice(i + "node_modules/".length).split("/");
  const name = rest[0].startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0];
  if (!name || name.includes("%")) return null;
  return { root: rel.slice(0, i) + "node_modules/" + name, name };
}

/** Every file under a package root (nested node_modules included), relative, with a hash. */
function treeOf(rel) {
  const dir = diskOf(rel);
  const out = new Map();
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) out.set(relative(dir, p), "symlink");
      else if (st.isDirectory()) walk(p);
      else out.set(relative(dir, p).split("\\").join("/"), createHash("sha256").update(readFileSync(p)).digest("hex"));
    }
  };
  walk(dir);
  return out;
}

/**
 * Nested copies of one package@version that may be served as one: no
 * dependencies of their own (so what they import resolves the same from any
 * copy) and the same files byte for byte here. The client checks the bytes
 * again on its own runtime before it uses a group.
 */
function dedupeGroups(loadRels) {
  const byKey = new Map();
  for (const rel of loadRels) {
    const pkg = packageRoot(rel);
    if (!pkg || !pkg.root.startsWith("rt:")) continue;
    let meta;
    try {
      meta = JSON.parse(readFileSync(join(diskOf(pkg.root), "package.json"), "utf8"));
    } catch {
      continue;
    }
    const deps = { ...meta.dependencies, ...meta.peerDependencies, ...meta.optionalDependencies };
    if (Object.keys(deps).length > 0 || !meta.version) continue;
    const key = `${pkg.name}@${meta.version}`;
    if (!byKey.has(key)) byKey.set(key, new Set());
    byKey.get(key).add(pkg.root);
  }
  const groups = [];
  for (const [key, set] of byKey) {
    if (set.size < 2) continue;
    const roots = [...set].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
    const canon = treeOf(roots[0]);
    if ([...canon.values()].includes("symlink")) continue;
    const same = roots.filter((r) => {
      const t = treeOf(r);
      return t.size === canon.size && [...t].every(([k, v]) => canon.get(k) === v);
    });
    if (same.length >= 2) groups.push([key, ...same]);
  }
  return groups.sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

const rec = await recordStart();
const paths = [];
const pathIdx = new Map();
const idx = (rel) => {
  if (!pathIdx.has(rel)) {
    pathIdx.set(rel, paths.length);
    paths.push(rel);
  }
  return pathIdx.get(rel);
};
const conds = [];
const condIdx = new Map();
const cidx = (c) => {
  if (!condIdx.has(c)) {
    condIdx.set(c, conds.length);
    conds.push(c);
  }
  return condIdx.get(c);
};

const files = [];
let missed = 0;
for (const [url, format] of Object.entries(rec.loads)) {
  const rel = relOf(url);
  if (!rel) {
    missed++;
    continue;
  }
  files.push([idx(rel), format]);
}
const resolves = [];
const seen = new Set();
for (const [parent, spec, c, target, format] of rec.resolves) {
  // 按绝对路径（或 file: 地址）加载的不收：路径是这台电脑的，用户的电脑上永远对不上，只会把本机路径带进安装包；
  // node 解析绝对路径也不用查找，少了它不变慢。
  if (/^(?:file:|[\\/]|[A-Za-z]:[\\/])/i.test(spec)) continue;
  const p = relOf(parent);
  const t = relOf(target);
  if (!p || !t) continue;
  const key = `${p}\0${spec}\0${c}`;
  if (seen.has(key)) continue;
  seen.add(key);
  resolves.push([idx(p), spec, cidx(c), idx(t), format]);
}
const dedupe = dedupeGroups(files.map(([i]) => paths[i]));

const manifest = {
  format: 1,
  dshVersion,
  pluginsHash: pluginsHash(plRoot),
  recordedOn: `${process.platform}-${process.arch} node ${process.version}`,
  paths,
  conds,
  files,
  resolves,
  dedupe,
};
writeFileSync(OUT, JSON.stringify(manifest) + "\n");
const dupFiles = files.filter(([i]) => dedupe.some(([, , ...dups]) => dups.some((d) => paths[i].startsWith(d + "/")))).length;
console.log(
  `startup manifest: dsh ${dshVersion}, ${files.length} modules (${files.length - dupFiles} after dedupe, ${dedupe.length} packages), ` +
    `${resolves.length} resolves, ${missed} loads outside runtime/plugins -> ${relative(process.cwd(), OUT) || OUT}`,
);
