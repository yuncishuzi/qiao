/**
 * 每句话的用时记录里应用怎么写（stage-times.js）：只认下面这些常见应用，写成固定的代号；别的一律 other——
 * 装了什么小众软件、公司自己的软件看得出是谁，不记。按 bundle id（Mac）或进程名（Windows，去掉 .exe）认，不分大小写。
 */
const APPS = {
  wechat: ["com.tencent.xinWeChat", "WeChat", "Weixin"],
  wecom: ["com.tencent.WeWorkMac", "WXWork"],
  feishu: ["com.electron.lark", "com.bytedance.macos.feishu", "Feishu", "Lark"],
  dingtalk: ["com.alibaba.DingTalkMac", "DingTalk"],
  qq: ["com.tencent.qq", "QQ"],
  meeting: ["com.tencent.meeting", "wemeetapp"],
  wps: ["com.kingsoft.wpsoffice.mac", "wps", "et", "wpp"],
  word: ["com.microsoft.Word", "WINWORD"],
  excel: ["com.microsoft.Excel", "EXCEL"],
  powerpoint: ["com.microsoft.Powerpoint", "POWERPNT"],
  outlook: ["com.microsoft.Outlook", "OUTLOOK"],
  pages: ["com.apple.iWork.Pages"],
  numbers: ["com.apple.iWork.Numbers"],
  keynote: ["com.apple.iWork.Keynote"],
  safari: ["com.apple.Safari"],
  chrome: ["com.google.Chrome", "chrome"],
  edge: ["com.microsoft.edgemac", "msedge"],
  firefox: ["org.mozilla.firefox", "firefox"],
  finder: ["com.apple.finder", "explorer"],
  notes: ["com.apple.Notes"],
  mail: ["com.apple.mail"],
  calendar: ["com.apple.iCal"],
  reminders: ["com.apple.reminders"],
  preview: ["com.apple.Preview"],
  settings: ["com.apple.systempreferences", "SystemSettings"],
  terminal: ["com.apple.Terminal", "WindowsTerminal", "cmd", "powershell"],
  textedit: ["com.apple.TextEdit", "notepad"],
  music: ["com.apple.Music", "com.netease.163music", "com.tencent.QQMusicMac", "cloudmusic", "QQMusic"],
  vscode: ["com.microsoft.VSCode", "Code"],
};
const CODES = new Map(Object.entries(APPS).flatMap(([code, ids]) => ids.map((id) => [id.toLowerCase(), code])));

/** 应用的 bundle id / 进程名 → 代号；不认识的回 other。 */
export function appCode(id) {
  const s = String(id ?? "").trim().toLowerCase().split(/[\\/]/).at(-1).replace(/\.exe$/, "");
  return CODES.get(s) ?? "other";
}
