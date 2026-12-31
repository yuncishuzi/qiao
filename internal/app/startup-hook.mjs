// Qiao's startup pack hook, loaded by `node --import <this file>` in front of
// dsh's bin.js (startuppack.go withStartupPack). It serves the modules a dsh
// start loads from one file, startup.pack, instead of ~1,700 module files: on
// Windows, Defender scans each module file node opens, ~16 ms apiece when cold,
// and a start opened ~5,600 of them (2026-11-30).
//
// Rules (blocking ones from the spec, knowledge-base
// 2026-11-30-qiao-windows-fast-start-design.md):
// - anything not in the pack goes to next(), i.e. disk, unchanged;
// - any error reading the pack turns the hook off in this process, with one
//   line on stderr, and dsh carries on from disk;
// - a node without module.registerHooks gets nothing (namespace import: a named
//   import of a missing export would fail before this code runs);
// - only this process: the variables are taken out of process.env at once, so
//   dsh's own node children (fork() passes --import on) find nothing to do.
// Its lines go to stderr as "[qiao-log] qiao-startup-pack: …": the hook runs
// before any plugin, so not through dsh-qiao-log, but in the same form, which
// dshd.go keeps for qiao.log.
import * as nodeModule from "node:module";
import * as fs from "node:fs";
import * as url from "node:url";
import * as workers from "node:worker_threads";
import * as zlib from "node:zlib";

const TAG = "qiao-startup-pack:";
const MAGIC = "QIAOPACK";
const FORMAT = 1;
// The pack is dropped once no module has loaded for this long: dsh is up, and
// later modules (a feature opened much later) come from disk as before.
const QUIET_MS = 5000;

const say = (line) => {
  try {
    fs.writeSync(2, `[qiao-log] ${TAG} ${line}\n`);
  } catch {}
};

const packPath = process.env.QIAO_STARTUP_PACK;
const rtRoot = process.env.QIAO_STARTUP_RT;
const plRoot = process.env.QIAO_STARTUP_PL;
delete process.env.QIAO_STARTUP_PACK;
delete process.env.QIAO_STARTUP_RT;
delete process.env.QIAO_STARTUP_PL;

/** The resolve conditions and import type; scripts/startup-pack/record-hook.mjs keys the same way. */
const condsOf = (ctx) => (ctx.conditions || []).join(",") + (ctx.importAttributes?.type ? `|${ctx.importAttributes.type}` : "");

function baseURL(dir) {
  // fs.realpathSync (not .native): the one node's resolvers use, so the
  // spelling (drive letter, short names) matches the URLs they hand us.
  const href = url.pathToFileURL(fs.realpathSync(dir)).href;
  return href.endsWith("/") ? href : `${href}/`;
}

function openPack() {
  const started = performance.now();
  const buf = fs.readFileSync(packPath);
  if (buf.length < 16 || buf.toString("latin1", 0, 8) !== MAGIC) throw new Error("not a startup pack");
  if (buf.readUInt32LE(8) !== FORMAT) throw new Error(`pack format ${buf.readUInt32LE(8)}, want ${FORMAT}`);
  const headerLen = buf.readUInt32LE(12);
  const header = JSON.parse(buf.toString("utf8", 16, 16 + headerLen));
  const bodyStart = 16 + headerLen;
  if (buf.length - bodyStart !== header.bodyLen) throw new Error(`pack is ${buf.length} bytes, header says ${bodyStart + header.bodyLen}`);
  if (typeof zlib.crc32 !== "function") throw new Error("this node has no zlib.crc32");
  if (zlib.crc32(buf.subarray(bodyStart)) !== header.bodyCrc) throw new Error("pack checksum mismatch");
  const index = JSON.parse(buf.toString("utf8", bodyStart, bodyStart + header.indexLen));
  return { buf, index, dataStart: bodyStart + header.indexLen, ms: performance.now() - started };
}

function install() {
  if (!packPath || !rtRoot || !plRoot || !workers.isMainThread) return;
  if (typeof nodeModule.registerHooks !== "function") {
    say(`off: node ${process.version} has no module.registerHooks`);
    return;
  }
  const rtBase = baseURL(rtRoot);
  const plBase = baseURL(plRoot);
  let pack = openPack();
  const packMB = pack.buf.length / 1048576;
  const packMs = pack.ms;
  // The resolve table outlives the file bytes: it is small, and its targets
  // are real files on disk.
  const resolved = pack.index.r;
  const rel = (u) => (u.startsWith(rtBase) ? `rt:${u.slice(rtBase.length)}` : u.startsWith(plBase) ? `pl:${u.slice(plBase.length)}` : null);
  const abs = (r) => (r.startsWith("rt:") ? rtBase : plBase) + r.slice(3);
  const stats = { loads: 0, loadHits: 0, resolves: 0, resolveHits: 0 };
  let on = true;
  let reported = false;
  let lastLoad = performance.now();
  const report = () => {
    if (reported) return;
    reported = true;
    say(
      `loads ${stats.loadHits}/${stats.loads} hit, resolves ${stats.resolveHits}/${stats.resolves} hit, ` +
        `pack ${packMB.toFixed(1)} MB read in ${packMs.toFixed(0)} ms${on ? "" : ", turned off"}`,
    );
  };
  const off = (why) => {
    if (!on) return;
    on = false;
    pack = null;
    say(`off: ${why}`);
  };
  const timer = setInterval(() => {
    if (performance.now() - lastLoad < QUIET_MS) return;
    clearInterval(timer);
    report();
    pack = null;
  }, 1000);
  timer.unref();
  process.on("exit", report);

  nodeModule.registerHooks({
    resolve(spec, ctx, next) {
      if (on && ctx.parentURL) {
        try {
          const parent = rel(ctx.parentURL);
          if (parent) {
            stats.resolves++;
            const hit = resolved[`${parent}\0${spec}\0${condsOf(ctx)}`];
            if (hit) {
              stats.resolveHits++;
              return hit[1] ? { url: abs(hit[0]), format: hit[1], shortCircuit: true } : { url: abs(hit[0]), shortCircuit: true };
            }
          }
        } catch (e) {
          off(`resolve ${spec}: ${e?.message ?? e}`);
        }
      }
      return next(spec, ctx);
    },
    load(u, ctx, next) {
      if (on && pack) {
        try {
          const r = rel(u);
          if (r) {
            stats.loads++;
            lastLoad = performance.now();
            const f = pack.index.f[r];
            // f[2] "": require() loaded it with no format decided; served the
            // same way, only to a load that again has none.
            if (f && (f[2] ? !ctx.format || ctx.format === f[2] : ctx.format == null)) {
              const start = pack.dataStart + f[0];
              if (start + f[1] > pack.buf.length) throw new Error(`entry ${r} runs past the end`);
              stats.loadHits++;
              const source = pack.buf.toString("utf8", start, start + f[1]);
              return f[2] ? { format: f[2], source, shortCircuit: true } : { source, shortCircuit: true };
            }
          }
        } catch (e) {
          off(`load ${u}: ${e?.message ?? e}`);
        }
      }
      return next(u, ctx);
    },
  });
}

try {
  install();
} catch (e) {
  say(`off: ${e?.message ?? e}`);
}
