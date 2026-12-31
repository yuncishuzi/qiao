/**
 * 系统替别的进程弹的确认框（隐私授权：「想访问桌面文件夹」、通讯录、日历、屏幕录制……；输密码、指纹这类授权）。
 * 允不允许是用户的事：宿主认出来就不点、不按键（按回车就是点了默认的「允许」），在快捷输入框上请用户自己点，
 * 等用户点完、框没了再接着做（用户 12-21）。
 *
 * 只按结构认：框属于哪个进程（系统专门替别人弹框的那几个进程），不看框里写的字。12-21 真机：系统的通知框由
 * 系统的通知进程画、在第 8 层（模态面板那一层），输密码的授权框在第 1000 层，都不在普通窗口那一层——屏幕上的窗口列表（cmd/qiao-see op windows）
 * 把这些放在 raised 里。应用自己弹的对话框（存盘框、提示框）属于应用自己的进程，不算，照旧由 run.js 处理。
 *
 * 纯函数。
 */

/** 系统替别的进程弹确认框的进程（bundle id）：通知框（隐私授权在这里弹）、系统服务的提示、输密码和指纹的授权框、辅助功能授权提示。 */
const ASK_BUNDLES = new Set([
  "com.apple.UserNotificationCenter",
  "com.apple.coreservices.uiagent",
  "com.apple.SecurityAgent",
  "com.apple.accessibility.universalAccessAuthWarn",
]);
/** 拿不到 bundle id 时按进程名认（同上那几个进程）。 */
const ASK_OWNERS = new Set(["UserNotificationCenter", "CoreServicesUIAgent", "SecurityAgent", "universalAccessAuthWarn"]);
/** 框至少这么大（点）：同一个进程画的小提示、指示不算。 */
const MIN_W = 120;
const MIN_H = 60;

const sized = (w) => {
  const b = w?.bounds;
  const [bw, bh] = Array.isArray(b) ? [b[2], b[3]] : [b?.width, b?.height];
  return bw >= MIN_W && bh >= MIN_H;
};

/** 这个窗口是不是系统替别的进程弹的确认框（只看所属进程、在不在屏幕上、大小）。 */
export function systemAskWindow(w) {
  if (!w || w.onScreen === false || w.isOnScreen === false || !sized(w)) return false;
  if (typeof w.bundleId === "string" && w.bundleId) return ASK_BUNDLES.has(w.bundleId);
  return typeof w.owner === "string" && ASK_OWNERS.has(w.owner.trim());
}

/**
 * 屏幕上的窗口列表（deps.screenWindows：普通窗口的数组，浮在上面的在它的 raised 里）里开着的系统确认框：
 * 回 `{ id, owner, bundleId }`，确定没有回 null；没拿到列表（小程序忙、超时、重启、在编译）回 undefined——不知道，
 * 不能当成框已经关了。
 */
export function systemAsk(list) {
  if (!Array.isArray(list)) return undefined;
  const all = [...(Array.isArray(list.raised) ? list.raised : []), ...list];
  const w = all.find(systemAskWindow);
  return w ? { id: w.id ?? null, owner: w.owner ?? "", bundleId: w.bundleId ?? "" } : null;
}

/** 快捷输入框上给用户看的那一句。 */
export const SYSTEM_ASK_BOX = "需要你在弹窗里点一下「允许」";

/** 等不到用户点完时，结果里那一行的开头（后面接没做的几行）。 */
export const SYSTEM_ASK_STOP = "系统弹出了确认框（多半是隐私授权：要访问某个文件夹、通讯录、日历，或者屏幕录制这类），要用户自己点「允许」或「不允许」。宿主没点它、也没按键，已经请用户在弹窗里点一下。先停下，告诉用户在等他点，用户点完、说好了再接着做；不要自己去点它，也不要换别的办法绕过去";

/** 等到了用户点完：写在接着做的那一行前面。 */
export const SYSTEM_ASK_CLEARED = "（刚才系统弹出了确认框，等用户点完了才接着做）";
