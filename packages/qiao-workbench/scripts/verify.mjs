#!/usr/bin/env node
// 验签：node scripts/verify.mjs <id> <version> <公钥 base64>
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBundle, verifyBundle } from "../lib/bundle.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [id, version, pub] = process.argv.slice(2);
const file = join(root, "dist", `${id}-${version}.json`);
const bundle = JSON.parse(readFileSync(file, "utf8"));
const problems = checkBundle(bundle);
const ok = verifyBundle(bundle, readFileSync(`${file}.sig`, "utf8").trim(), [pub]);
console.log(problems.length === 0 && ok ? "OK" : `不通过：${[...problems, ...(ok ? [] : ["签名不对"])].join("；")}`);
process.exit(problems.length === 0 && ok ? 0 : 1);
