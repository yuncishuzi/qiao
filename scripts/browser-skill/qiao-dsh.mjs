// Qiao loads browser-skill from its own plugins directory, outside any
// node_modules tree, so the plugin's peer imports of dsh packages cannot
// resolve by walking up from here. scripts/browser-skill/patch.py turns them
// into dshImport calls, which load the copies of the dsh runtime Qiao
// launched: QIAO_DSH_PACKAGE is that runtime's @deepseek-ai/dsh/package.json
// (bsk.go), and a dsh started any other way falls back to its entry script.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const anchor = process.env.QIAO_DSH_PACKAGE || process.argv[1];
const dshRequire = createRequire(anchor);

function pick(target) {
	if (typeof target === "string") return target;
	if (target && typeof target === "object") return pick(target.import ?? target.default);
	return undefined;
}

// The ESM entry of the package as dsh would import it: the `import` or
// `default` condition, never `require`, so the plugin shares dsh's instance.
function entryOf(specifier) {
	for (const dir of dshRequire.resolve.paths(specifier) ?? []) {
		const root = join(dir, ...specifier.split("/"));
		const manifest = join(root, "package.json");
		if (!existsSync(manifest)) continue;
		const pkg = JSON.parse(readFileSync(manifest, "utf8"));
		const exported = pkg.exports && typeof pkg.exports === "object" && "." in pkg.exports ? pkg.exports["."] : pkg.exports;
		const entry = pick(exported) ?? pkg.module ?? pkg.main ?? "index.js";
		return pathToFileURL(join(root, entry)).href;
	}
	throw new Error(`browser-skill: ${specifier} not found in the dsh runtime (resolved from ${anchor})`);
}

export function dshImport(specifier) {
	return import(entryOf(specifier));
}
