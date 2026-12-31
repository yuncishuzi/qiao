/**
 * dsh-qiao-browser 的 node 半边：给 agent 的侧栏浏览器工具（lib/tools.js）、怎么用它们的 skill（skills/sidebar-browser），
 * 以及发到社交平台的 skill（skills/social-publish）。
 * 网页半边（client.js）在右侧栏注册「浏览器」标签，页面由 Qiao 的 Go 外壳放原生 WKWebView 显示（internal/app/browser_darwin.go）。
 * 工具经外壳的本机接口操作标签：QIAO_BROWSER_API / QIAO_BROWSER_TOKEN 由外壳在启动 dsh 时给出，只有 macOS 有，
 * 没有这两个变量就不注册工具和 skill。每一步之前还会把过期的页面内容换小（lib/stale-pages.js）。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { install as installStalePages } from "./lib/stale-pages.js";
import { createTools } from "./lib/tools.js";
import { createUnattended } from "./lib/unattended.js";

export const name = "qiao-browser";

const SKILLS_DIR = join(dirname(fileURLToPath(import.meta.url)), "skills");
// sidebar-browser 教工具怎么用；social-publish 是在它之上发到抖音、小红书等平台的流程（platforms/ 里一个平台一份）。
const SKILLS = ["sidebar-browser", "social-publish"].map((id) => join(SKILLS_DIR, id, "SKILL.md"));

/** 解析 SKILL.md 的 frontmatter（与 dsh-qiao-kb 同一写法）。 */
export function parseSkill(path) {
  const raw = readFileSync(path, "utf8");
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(raw);
  if (match === null) throw new Error(`${path}: missing frontmatter`);
  const meta = {};
  for (const line of match[1].split("\n")) {
    const pair = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (pair !== null) meta[pair[1]] = pair[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return {
    name: meta.name,
    description: meta.description,
    path,
    source: "bundled",
    resourceBase: { kind: "directory", path: dirname(path) },
    content: raw.slice(match[0].length).replace(/^\s+/, ""),
  };
}

export function apply(ctx) {
  const warn = (message) => ctx.logger?.warn?.(`qiao-browser: ${message}`);
  const api = process.env.QIAO_BROWSER_API;
  const token = process.env.QIAO_BROWSER_TOKEN;
  if (!api || !token) return;

  // 这一轮是不是定时任务开的：只有那时点发布 / 付款类按钮才不问（lib/unattended.js）。
  const unattended = createUnattended();
  ctx.on("session/event", (session, event) => unattended.note(session, event));
  ctx.inject(["tools"], (scope) => {
    for (const tool of createTools({ api, token, approval: () => ctx.get("approval"), unattended: (id) => unattended.is(id) })) {
      try {
        scope.effect(() => scope.tools.register(tool), `qiao-browser: ${tool.name}`);
      } catch (error) {
        warn(`register ${tool.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });
  // 过期的页面内容换小（lib/stale-pages.js）：没有 tokenMeter 的组合里什么也不做。
  installStalePages(ctx);
  ctx.inject(["skills"], (scope) => {
    for (const path of SKILLS) {
      try {
        scope.skills.register(parseSkill(path));
      } catch (error) {
        warn(`skill ${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });
}
