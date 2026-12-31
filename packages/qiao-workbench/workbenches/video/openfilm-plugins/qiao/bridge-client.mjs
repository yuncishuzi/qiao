// @ts-check
/**
 * 调 Qiao 的本机口子（../../qiao-bridge.mjs）。在 OpenFilm 的插件宿主（server.mjs）和 Studio 进程（studio-launch.mjs）里跑：
 * 只用 Node 自带的东西，地址和口令每次从 QIAO_WB_BRIDGE_FILE 读。
 */
import { readFileSync } from "node:fs";

/**
 * 用的人那边：读地址和口令，POST 一个接口。在 Studio 进程和 OpenFilm 的插件宿主里跑（拿不到 Qiao 的模块，复制同样的几行）。
 * @returns 回答的 JSON；不成功抛 Error（message 是给用户看的那句）。
 */
/** @param {string} path @param {unknown} body @param {{ file?: string, signal?: AbortSignal, contentType?: string }} [options] */
export async function callBridge(path, body, { file = process.env.QIAO_WB_BRIDGE_FILE, signal, contentType = "application/json" } = {}) {
  if (!file) throw new Error("Qiao 的 AI 没有接上（不是从 Qiao 里打开的剪辑）");
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("Qiao 的 AI 还没准备好，重新打开剪辑工作台再试");
  }
  if (typeof raw?.url !== "string" || !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(raw.url) || typeof raw?.token !== "string") throw new Error("Qiao 的 AI 地址不对，重新打开剪辑工作台再试");
  const res = await fetch(`${raw.url}${path}`, { method: "POST", headers: { "content-type": contentType, "x-qiao-bridge": raw.token }, body: contentType === "application/json" ? JSON.stringify(body) : body, signal });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof answer?.error === "string" ? answer.error : `Qiao 的 AI 出错了（HTTP ${res.status}）`);
  return answer;
}
