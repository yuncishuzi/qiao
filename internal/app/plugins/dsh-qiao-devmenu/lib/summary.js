/**
 * 一条调试记录一行字（网页上的时间线用）。记录的种类和手机开发版的记录器一样（mobile/web/src/app/debug/recorder.js），
 * 看标记的脚本（scripts/devmenu/debug-log.mjs）沿用手机那份 debug-log.mjs 的报告。
 */
export function summarize(event) {
  const e = event ?? {};
  switch (e.type) {
    case "start":
      return `页面加载 ${e.size} dpr ${e.dpr}`;
    case "page":
      return `进到「${e.page || "?"}」${e.from ? `（从「${e.from}」）` : ""}`;
    case "overlay":
      return e.open?.length ? `弹层：${e.open.join(" / ")}` : "弹层都关了";
    case "tap":
      return `点 ${e.what}`;
    case "input":
      return `输入 ${e.what}（${e.len} 字）`;
    case "viewport":
      return `尺寸 ${e.size}`;
    case "visible":
      return e.state === "visible" ? "回到前台" : "切到后台";
    case "error":
      return `出错 ${e.message}${e.where ? ` @${e.where}` : ""}`;
    case "console":
      return `console.${e.level} ${e.message}`;
    case "net":
      return `${e.failed ? "接口失败" : "接口"} ${e.method} ${e.url}${e.endpoint ? ` (${e.endpoint})` : ""} → ${e.failed ?? e.status} ${e.ms}ms${e.fake ? `（假：${e.fake}）` : ""}`;
    case "jank":
      return `卡了一帧 ${e.ms}ms（${e.page}）`;
    case "snap":
      return `快照（${e.reason}）「${e.page}」${e.overlays?.length ? ` 弹层 ${e.overlays.join(" / ")}` : ""} ${e.w}×${e.h}，${String(e.tree ?? "").split("\n").length} 行`;
    case "layout":
      return `布局：${(e.issues ?? []).map((issue) => `${issue.kind} ${issue.what}（${issue.detail}）`).join("；")}`;
    case "debug":
      return `调试菜单：${(e.path ?? []).join(" › ")}${e.from === "web" ? "（网页上点的）" : ""}`;
    case "mark":
      return `★ 标记 #${e.n}${e.text ? `：${e.text}` : ""}`;
    default:
      return JSON.stringify(e);
  }
}

/** 时间线上标红的几种。 */
export const isBad = (event) => ["error", "console", "layout", "jank"].includes(event?.type) || Boolean(event?.failed);
