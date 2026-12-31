// Qiao 剪辑工作台启动 OpenFilm Studio 的进程（kind.js 用 dsh 自带的 node 跑它）。照 OpenFilm 的 studio/server/main.mjs，
// 但用 startStudio 的两个给应用用的选项：
//   editorDir - 我们自己的编辑器页面（index.html 里多了 Qiao 的宿主脚本 editor-host.js，assets 链回原包）；
//   keepKey   - Studio 本身的 key 只在这个进程的内存里，run.json 只写给智能体用的 key（Bot 的 openfilm 读到的就是它）；
//   askAgent  - 「应用里的智能体」：OpenFilm 桌面版是它聊天里连的那个，这里换成 Qiao 的模型（经 Qiao 的本机口子，
//               openfilm-plugins/qiao/bridge-client.mjs）。封面「让 AI 设计」、翻译字幕用它（用户 12-10）。
// 不要 main.mjs 的看门进程：工作台标签开着时 kind.js 每 15 秒看一次，Studio 不在了就重新拉起来。
//
// 参数：<OpenFilm 包目录> <编辑器目录>；Studio 本身的 key 从 stdin 读一行（不放进命令行和环境变量，ps 看不到）。
import { closeSync, fstatSync, openSync } from "node:fs";
import { devNull, setPriority } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

for (const fd of [0, 1, 2]) {
  try {
    fstatSync(fd);
  } catch {
    openSync(devNull, fd === 0 ? "r" : "a");
  }
}
try {
  setPriority(10);
} catch {}
for (const level of ["log", "warn", "error"]) {
  const write = console[level].bind(console);
  console[level] = (...args) => write(new Date().toISOString(), ...args);
}

const [pkg, editorDir] = process.argv.slice(2);
let key = "";
for await (const chunk of process.stdin) key += chunk;
key = key.trim();
try {
  closeSync(0);
  openSync(devNull, "r");
} catch {}
if (!pkg || !editorDir || !/^[0-9a-f]{48}$/.test(key)) {
  console.error("usage: studio-launch.mjs <openfilm package> <editor dir>, key on stdin");
  process.exit(2);
}

const { startStudio } = await import(pathToFileURL(join(pkg, "studio", "server", "server.mjs")).href);
const { closeBrowsers } = await import(pathToFileURL(join(pkg, "src", "browser.mjs")).href);
const { callBridge } = await import("./openfilm-plugins/qiao/bridge-client.mjs");

/**
 * OpenFilm 的 AskAgent（studio/server/get.mjs）：`(text, signal, model, images, onText, how) → 回答`。
 * `model`（OpenFilm 设置里选的智能体和模型）不用：Qiao 自己挑（能看图的、轻活用轻的）。不流式：答完一次给 onText。
 * 接不上 Qiao 时抛 code "no-agent"，OpenFilm 按「没有智能体」处理（翻译退回服务商，封面显示原因）。
 */
async function askQiao(text, signal, _model, images, onText, how) {
  let answer;
  try {
    answer = await callBridge("ask", {
      text: String(text ?? ""),
      images: (Array.isArray(images) ? images : []).map((i) => ({ data: i.data, mediaType: i.mimeType })),
      light: how?.light === true,
    }, { signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { code: /没有接上|没准备好|地址不对/.test(String(error?.message)) ? "no-agent" : undefined });
  }
  const said = String(answer?.text ?? "");
  onText?.(said);
  return said;
}

process.on("uncaughtException", (e) => {
  console.error("uncaught:", e);
  // 和 main.mjs 一样：Playwright 的管道断了只关掉浏览器，Studio 接着跑。
  if (/playwright-core/.test(String(e?.stack ?? ""))) {
    void closeBrowsers();
    return;
  }
  process.exit(1);
});
process.on("unhandledRejection", (e) => console.error("unhandled rejection:", e));

const given = Number(process.env.OPENFILM_STUDIO_PORT);
const port = Number.isInteger(given) && given > 0 ? given : 0;
let studio;
let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  // close 卡住或出错也要退出：不留没人管的进程。
  try {
    await Promise.race([studio?.close(), new Promise((r) => setTimeout(r, 10_000).unref())]);
  } catch (e) {
    console.error("close:", e);
  } finally {
    process.exit(0);
  }
};
const options = { advertise: true, onQuit: stop, indexMedia: true, editorDir, key, keepKey: true, ...(process.env.QIAO_WB_BRIDGE_FILE ? { askAgent: askQiao } : {}) };
try {
  studio = await startStudio({ port, ...options }).catch((e) => {
    if (!port || !["EADDRINUSE", "EACCES"].includes(e?.code)) throw e;
    console.error(`port ${port} is not free; Studio takes another`);
    return startStudio({ port: 0, ...options });
  });
} catch (e) {
  console.error(e);
  process.exit(1);
}
console.log(`OpenFilm Studio (Qiao) · ${studio.origin}`);
// Qiao（dsh 进程）没了就退出：Qiao 退出或崩溃后 Studio 不一直留着。
const parent = Number(process.env.QIAO_PARENT_PID);
if (Number.isInteger(parent) && parent > 0) {
  const timer = setInterval(() => {
    try {
      process.kill(parent, 0);
    } catch (e) {
      if (e?.code === "ESRCH") {
        clearInterval(timer);
        console.log("Qiao is gone; Studio stops");
        void stop();
      }
    }
  }, 5000);
  timer.unref();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
