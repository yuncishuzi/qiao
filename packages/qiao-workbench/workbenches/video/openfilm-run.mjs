#!/usr/bin/env node
// Bot shell 里的 `openfilm`（kind.js 写的包装脚本交给它）。
// - `open` / `update` 拦下：打开工作台用 workbench_open（`/api/open` 会把所有开着的编辑器切走），版本由 Qiao 管。
// - `film watch [a-b]`（Qiao 加的）：快速渲染一份低清整片预览（1/4 分辨率、12 fps）到 .openfilm/cache/qiao-watch/，打出路径，
//   让 Bot 用 video_storyboard 像看一个视频那样从头看到尾（用户 12-10：只靠 look 截几帧太弱）。
// - `film look` / `film render` 要无头 Chromium：它是后台装的依赖，还没装好就等（打印进度），装好再跑。
// - 其余原样交给钉住的 OpenFilm（QIAO_OPENFILM_CLI），退出码原样带回；输出里的 `key=` 一律隐去（不进 Bot 的上下文）。
// - `film look` / `film render` / `cut` 之后看一眼 film.html：片段写到了素材结尾、却把结束点写成素材时长（`#t=5.424,7.232`）时
//   提醒改成只写开始（`#t=5.424`）：ffprobe 的容器时长和浏览器里的视频长度能差几毫秒，Studio 预览会说「结束点超出素材长度」
//   不画，命令行的 look 却照样画（用户 12-10）。
// 环境（kind.js applyEnv 设）：QIAO_OPENFILM_CLI、QIAO_WB_RENDER_DIR（无头 Chromium 装到的目录，有 .complete 就是装好了）、
// QIAO_WB_RENDER_STATUS（安装器写的进度文件）。
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { clipEndWarnings } from "./clip-ends.mjs";

const REFUSED = "在 Qiao 里不用 openfilm open / update：打开剪辑工作台用 workbench_open 工具（kind: video），它在右栏打开项目；OpenFilm 的版本由 Qiao 管。";
/** 最多等多久（后台下载通常几分钟）。 */
const WAIT_MS = Number(process.env.QIAO_WB_WAIT_MS) || 20 * 60 * 1000;
/** 失败的状态停在那里多久就放弃（安装器会退避重试，用户也可以点「重试」）。 */
const FAILED_GIVE_UP_MS = 90 * 1000;

let args = process.argv.slice(2);
// film watch → 一次低清渲染（不碰项目旁边的成片）。
let watchOut = null;
if (args[0] === "film" && args[1] === "watch") {
  const stretch = args[2] && /^[0-9.]+-[0-9.]+$/.test(args[2]) ? [args[2]] : [];
  watchOut = join(".openfilm", "cache", "qiao-watch", `watch-${new Date().toISOString().replace(/[:.]/g, "-")}${stretch.length ? `-${stretch[0]}` : ""}.mp4`);
  args = ["film", "render", ...stretch, "--out", watchOut, "--scale", "0.25", "--fps", "12"];
}
if (args[0] === "open" || args[0] === "update") {
  console.error(REFUSED);
  process.exit(2);
}

const needsBrowser = args[0] === "film" && (args[1] === "look" || args[1] === "render");
const dir = process.env.QIAO_WB_RENDER_DIR;
const ready = () => !dir || existsSync(join(dir, ".complete"));

function status() {
  try {
    return JSON.parse(readFileSync(process.env.QIAO_WB_RENDER_STATUS ?? "", "utf8"));
  } catch {
    return null;
  }
}

if (needsBrowser && !ready()) {
  const start = Date.now();
  let said = 0;
  let failedSince = null;
  while (!ready()) {
    const s = status();
    const pct = s?.total ? Math.floor(((s.done ?? 0) / s.total) * 100) : null;
    if (Date.now() - said > 5000) {
      said = Date.now();
      console.error(s?.state === "failed" ? `渲染组件下载出错，Qiao 会自动重试：${s.error ?? ""}` : `渲染组件还在下载${pct === null ? "" : `（${pct}%）`}，装好就接着跑……`);
    }
    if (s?.state === "failed") failedSince ??= Date.now();
    else failedSince = null;
    if (failedSince !== null && Date.now() - failedSince > FAILED_GIVE_UP_MS) {
      console.error("渲染组件一直没下载成功。告诉用户：在右栏剪辑工作台里点「重试」，或稍后再试；这次没截到帧。");
      process.exit(1);
    }
    if (Date.now() - start > WAIT_MS) {
      console.error("等渲染组件下载等太久了，这次没跑。稍后再试。");
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const cli = process.env.QIAO_OPENFILM_CLI;
if (!cli) {
  console.error("找不到 OpenFilm（QIAO_OPENFILM_CLI 没设）：剪辑工作台还没准备好。");
  process.exit(1);
}
// 输出里的 key 一律隐去：OpenFilm 有时会打印带 key 的 Studio 地址（比如 Qiao 的 Studio 刚好没在跑，它自己起一个时），
// 那把 key 不能进 Bot 的上下文。按行处理，其余原样。
const KEY = /([?&]key=)[A-Za-z0-9_-]+/g;
const redact = (from, to) => {
  let rest = "";
  from.setEncoding("utf8");
  from.on("data", (chunk) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    if (lines.length > 0) to.write(`${lines.map((l) => l.replace(KEY, "$1…")).join("\n")}\n`);
  });
  from.on("end", () => {
    if (rest) to.write(rest.replace(KEY, "$1…"));
  });
};
const child = spawn(process.execPath, [cli, ...args], { stdio: ["inherit", "pipe", "pipe"] });
redact(child.stdout, process.stdout);
redact(child.stderr, process.stderr);
const checksFilm = (args[0] === "film" && (args[1] === "look" || args[1] === "render")) || args[0] === "cut";
// 等输出都写完再退出（close 在 stdout/stderr 都结束之后）。
child.on("close", (code, signal) => {
  if (watchOut !== null && code === 0) {
    process.stdout.write(`\n整片预览（低清，只给你看）：${join(process.cwd(), watchOut)}\n用 video_storyboard 看这个文件（没有这个工具就先 load_tools 加载 video）；看完不用删。\n`);
  }
  if (checksFilm) {
    try {
      for (const line of clipEndWarnings(process.cwd())) process.stderr.write(`${line}\n`);
    } catch {}
  }
  process.exit(code ?? (signal ? 1 : 0));
});
child.on("error", (e) => {
  console.error(`OpenFilm 没能运行：${e.message}`);
  process.exit(1);
});

