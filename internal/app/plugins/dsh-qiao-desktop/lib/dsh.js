// Loads dsh packages from the runtime Qiao launched (same as dsh-qiao-devchat/dsh.js and
// qiao-bot/src/dsh/load.js): Qiao loads this plugin by absolute path, outside any node_modules
// tree, so a bare `import "@deepseek-ai/…"` would not resolve. QIAO_DSH_PACKAGE is that runtime's
// @deepseek-ai/dsh/package.json; without it, the runtime the current node belongs to, then the entry script.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

function pick(target) {
  if (typeof target === "string") return target;
  if (target && typeof target === "object") return pick(target.import ?? target.default);
  return undefined;
}

/** The ESM entry of a dsh package as dsh itself imports it (never the `require` condition). */
export function dshResolve(specifier) {
  const beside = join(dirname(process.execPath), "node_modules", "@deepseek-ai", "dsh", "package.json");
  const anchor = process.env.QIAO_DSH_PACKAGE || (existsSync(beside) ? beside : process.argv[1]);
  const dshRequire = createRequire(anchor);
  for (const dir of dshRequire.resolve.paths(specifier) ?? []) {
    const root = join(dir, ...specifier.split("/"));
    const manifest = join(root, "package.json");
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, "utf8"));
    const exported = pkg.exports && typeof pkg.exports === "object" && "." in pkg.exports ? pkg.exports["."] : pkg.exports;
    const entry = pick(exported) ?? pkg.module ?? pkg.main ?? "index.js";
    return pathToFileURL(join(root, entry)).href;
  }
  throw new Error(`dsh-qiao-remote: ${specifier} not found in the dsh runtime (resolved from ${anchor})`);
}

export function dshImport(specifier) {
  return import(dshResolve(specifier));
}
