// Recording side of the startup pack (record.mjs runs dsh with
// `node --import <this>`): every resolve and every file: load of one dsh start,
// written as JSON to QIAO_RECORD_OUT when the process exits. The key of a
// resolve must stay the one internal/app/startup-hook.mjs computes (keyOf).
import * as nodeModule from "node:module";
import { writeFileSync } from "node:fs";
import { isMainThread } from "node:worker_threads";

const out = process.env.QIAO_RECORD_OUT;
// Not into dsh's own child node processes.
delete process.env.QIAO_RECORD_OUT;

/** The resolve conditions and import type, as startup-hook.mjs keys them. */
const condsOf = (ctx) => (ctx.conditions || []).join(",") + (ctx.importAttributes?.type ? `|${ctx.importAttributes.type}` : "");

if (out && isMainThread) {
  const resolves = [];
  const loads = {};
  nodeModule.registerHooks({
    resolve(spec, ctx, next) {
      const r = next(spec, ctx);
      if (ctx.parentURL?.startsWith("file:") && r.url?.startsWith("file:")) {
        resolves.push([ctx.parentURL, spec, condsOf(ctx), r.url, r.format ?? null]);
      }
      return r;
    },
    load(url, ctx, next) {
      const r = next(url, ctx);
      if (url.startsWith("file:")) loads[url] = r.format ?? null;
      return r;
    },
  });
  process.on("exit", () => writeFileSync(out, JSON.stringify({ resolves, loads })));
}
