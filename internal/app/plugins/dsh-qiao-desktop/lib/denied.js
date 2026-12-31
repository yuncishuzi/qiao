/**
 * denied.js — 没有录屏权限时的说法和认法。
 *
 * 12-25 别的电脑上的测试：没开录屏权限，截图全报 PERMISSION_DENIED，模型只看到「截图没拿到」，让用户自己发截图，
 * 过了十来分钟才提到权限。宿主知道是权限，第一次就照实说、说清楚去哪里开。
 */
const APP = () => String(process.env.QIAO_APP_NAME ?? "").trim() || "Qiao";

/** 给模型转告用户的话。开好以后多半马上就能用（那次没重开就好了）；系统要求重开的再重开。 */
export const shotDenied = () => `${APP()} 没有录屏权限，看不到画面。现在就告诉用户：到「系统设置 → 隐私与安全性 → 录屏与系统录音」（有的系统叫「屏幕录制」）里打开「${APP()}」，回来说一声「继续」；开了还是看不到，就重开 ${APP()} 再试。不要请用户发截图，也不要换别的办法截`;

/** 截图报的是不是没有录屏权限（驱动的 PERMISSION_DENIED 也用在辅助功能上，要带着录屏的说法才算）。 */
export function isShotDenied(error) {
  const text = `${error?.code ?? ""} ${error?.message ?? error ?? ""}`;
  return /PERMISSION_DENIED/.test(text) && /Screen Recording/i.test(text);
}
