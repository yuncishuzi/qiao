/**
 * 安卓手机：经 adb（Google 官方 platform-tools）。Manina 用 adb 连手机（视频流约 40 ms 一帧、手机里造一块触摸屏点按），
 * 所以要让它起服务时 PATH 里有 adb；连接、配对、列设备这里直接调 adb。
 *
 * adb 从哪来：QIAO_ADB_PATH → 用户装过的（Android Studio 的 ~/Library/Android/sdk、Homebrew、PATH）→ 自己下过的 →
 * 第一次加安卓手机时从 dl.google.com 下官方的 platform-tools（不转存，按钉住的 sha256 校验）。
 *
 * 只用 Node 标准库。
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

/** 钉住的 platform-tools（dl.google.com/android/repository/repository2-3.xml 里的 macosx 那一份）。 */
export const PLATFORM_TOOLS = {
  version: "37.0.4",
  url: "https://dl.google.com/android/repository/platform-tools_r37.0.4-darwin.zip",
  sha256: "afc79bd65189cd57bbd55ee86cecbf5ceac7df986eb44c089fe20b2797112045",
  size: 16602139,
};

const run = (file, args, { timeout = 30_000, execImpl = execFile } = {}) =>
  new Promise((resolve) => {
    execImpl(file, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => resolve({ ok: !error, out: `${stdout ?? ""}${stderr ?? ""}`.trim(), code: error?.code ?? 0 }));
  });

/** 已经有的 adb（不下载）。 */
export function locateAdb({ env = process.env, homeDir, home }) {
  const given = typeof env.QIAO_ADB_PATH === "string" ? env.QIAO_ADB_PATH.trim() : "";
  const candidates = [
    given,
    join(homeDir, "Library", "Android", "sdk", "platform-tools", "adb"),
    typeof env.ANDROID_HOME === "string" && env.ANDROID_HOME ? join(env.ANDROID_HOME, "platform-tools", "adb") : "",
    "/opt/homebrew/bin/adb",
    "/usr/local/bin/adb",
    ...String(env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, "adb")),
    join(home, "platform-tools", PLATFORM_TOOLS.version, "platform-tools", "adb"),
  ];
  return candidates.find((p) => p !== "" && existsSync(p)) ?? null;
}

/**
 * 下载官方 platform-tools 到 `<home>/platform-tools/<版本>/`（先解到临时目录再整体换上），回 adb 的路径。
 * @param onProgress - (已下字节, 总字节) 给面板显示进度。
 */
export async function downloadAdb({ home, fetchImpl = globalThis.fetch, unzip = "/usr/bin/unzip", execImpl = execFile, onProgress = () => {} }) {
  const root = join(home, "platform-tools", PLATFORM_TOOLS.version);
  const adb = join(root, "platform-tools", "adb");
  if (existsSync(adb)) return adb;
  const response = await fetchImpl(PLATFORM_TOOLS.url, { signal: AbortSignal.timeout(15 * 60_000) });
  if (!response.ok) throw new Error(`下载安卓组件失败：HTTP ${response.status}`);
  const chunks = [];
  let got = 0;
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      got += value.length;
      onProgress(got, PLATFORM_TOOLS.size);
    }
  } else {
    chunks.push(Buffer.from(await response.arrayBuffer()));
  }
  const bytes = Buffer.concat(chunks);
  if (createHash("sha256").update(bytes).digest("hex") !== PLATFORM_TOOLS.sha256) throw new Error("安卓组件校验失败");
  const tmp = `${root}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const zip = `${tmp}.zip`;
  try {
    writeFileSync(zip, bytes);
    const done = await run(unzip, ["-q", "-o", zip, "-d", tmp], { timeout: 120_000, execImpl });
    if (!done.ok || !existsSync(join(tmp, "platform-tools", "adb"))) throw new Error(`解开安卓组件失败：${done.out}`);
    rmSync(root, { recursive: true, force: true });
    renameSync(tmp, root);
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(zip, { force: true });
  }
  return adb;
}

/** `adb devices -l` 的结果：`[{ serial, state, model }]`（state：device / unauthorized / offline / no permissions）。 */
export function parseDevices(out) {
  const list = [];
  for (const line of String(out).split("\n")) {
    const m = /^(\S+)\s+(device|unauthorized|offline|no permissions)\b(.*)$/.exec(line.trim());
    if (!m) continue;
    list.push({ serial: m[1], state: m[2], model: /model:(\S+)/.exec(m[3])?.[1]?.replaceAll("_", " ") ?? "" });
  }
  return list;
}

export async function listAndroid(adb, options) {
  const done = await run(adb, ["devices", "-l"], options);
  if (!done.ok) throw new Error(`adb devices：${done.out}`);
  return parseDevices(done.out);
}

/** 「IP:端口」（不能以 - 开头：不会被 adb 当成选项）。 */
const ADDRESS = /^[\w[][\w.:[\]-]*:\d+$/;

/** 无线调试：先用配对码配对（手机「使用配对码配对设备」里的地址和码），再连手机「无线调试」页上的地址。adb 失败时退出码也可能是 0，按它说的话判断。 */
export async function adbPair(adb, address, code, options) {
  if (!ADDRESS.test(address) || !/^\d{6}$/.test(code)) throw new Error("地址要是「IP:端口」，配对码是 6 位数字");
  const done = await run(adb, ["pair", address, code], options);
  if (!done.ok || /fail|error|cannot|unable/i.test(done.out)) throw new Error(`配对没成功：${done.out}`);
  return done.out;
}

export async function adbConnect(adb, address, options) {
  if (!ADDRESS.test(address)) throw new Error("地址要是「IP:端口」");
  const done = await run(adb, ["connect", address], options);
  if (!done.ok || /fail|error|cannot|unable/i.test(done.out)) throw new Error(`连接没成功：${done.out}`);
  return done.out;
}

export async function adbDisconnect(adb, address, options) {
  await run(adb, ["disconnect", address], options);
}

/**
 * 加安卓手机的几步：adb 只看得到「有没有这部手机、允没允许」，前面几步看不到，一起算。
 * @param info - 这部手机（还没看到时 undefined）：`{ state, input?, help? }`。
 * @param adbState - "ready" | "downloading" | "missing" | 出错的话。
 */
export function androidSteps(info, adbState = "ready", progress = null) {
  const steps = [];
  if (adbState !== "ready") {
    steps.push({ key: "adb", where: "mac", text: "下载安卓组件（Google 官方的 adb）", mark: adbState === "downloading" ? "now" : "fail", ...(adbState === "downloading" ? (progress ? { aside: `${progress}%` } : {}) : { aside: adbState }) });
  }
  const seen = info !== undefined;
  steps.push({ key: "devmode", where: "android", text: "设置 → 关于手机 → 连点「版本号」7 次，打开开发者选项", mark: seen ? "done" : "todo" });
  steps.push({ key: "debug", where: "android", text: "设置 → 开发者选项 → 打开「USB 调试」", aside: "小米还要打开「USB 调试（安全设置）」", mark: seen ? "done" : "todo" });
  steps.push({ key: "cable", where: "android", text: "用数据线连到这台电脑", aside: "不想插线：开发者选项 → 无线调试 → 使用配对码配对，填在下面", mark: seen ? "done" : "todo" });
  steps.push({
    key: "allow",
    where: "android",
    text: "手机上弹出「允许 USB 调试吗？」→ 勾「一律允许」→ 点「允许」",
    mark: info?.state === "device" ? "done" : info?.state === "unauthorized" ? "now" : "todo",
    ...(info?.state === "offline" ? { aside: "连接断了：拔掉线重插，或者重新连无线调试" } : {}),
  });
  if (info?.state === "device" && info.input === false) {
    steps.push({ key: "input", where: "android", text: info.help || "手机不让这台电脑点按：开发者选项里打开「USB 调试（安全设置）」", mark: "fail" });
  }
  if (adbState === "ready" && !steps.some((s) => s.mark === "now" || s.mark === "fail")) {
    const next = steps.find((s) => s.mark === "todo");
    if (next) next.mark = "now";
  }
  return steps;
}

/** 安卓手机能不能用：adb 认了（device），也没说不让点。 */
export function androidReady(info) {
  return info?.state === "device" && info.input !== false;
}
