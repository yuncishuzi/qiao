/**
 * voice-owner-worker.mjs — 认声音的子进程（voice-owner.js 用 fork 拉起）：算特征是同步的，不放在 dsh 主进程里。
 *   → { type: "init", sherpaEntry, model, vectors }   ← { type: "ready" } | { type: "error", message }
 *   → { type: "check", id, pcm }                      ← { type: "checked", id, secs, score, low } | { type: "failed", id, message }
 * 声音只在内存里，算完就丢，不写文件。
 */
import { createEmbedder, ownerOf, scoreOf } from "./voice-owner-core.mjs";

let embed = null;
let owner = null;
const send = (m) => process.send?.(m);

process.on("message", (m) => {
  if (m?.type === "init") {
    try {
      embed = createEmbedder(m);
      owner = ownerOf(m.vectors);
      send({ type: "ready" });
    } catch (error) {
      send({ type: "error", message: String(error?.message ?? error) });
    }
  } else if (m?.type === "check") {
    try {
      send({ type: "checked", id: m.id, ...scoreOf(embed, owner, Buffer.from(m.pcm)) });
    } catch (error) {
      send({ type: "failed", id: m.id, message: String(error?.message ?? error) });
    }
  }
});
process.on("disconnect", () => process.exit(0));
