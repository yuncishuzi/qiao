/**
 * 浏览器的权限确认框（「你要允许“x.com”上的下载吗？」、「x 想要使用你的摄像头」）。
 * 允许不允许是用户的事：用户这一轮没提到这件事（下载、保存、导出、摄像头……）时，desktop 和 cua_run_code 都不替用户点，
 * 交回给用户（12-17 速写板：模型画完自己导出，又替用户点了「允许下载」）。
 */

const KINDS = [
  { kind: "下载", what: /下载|download/i, asked: /下载|保存|存到|存下|存一份|导出|download|save|export/i },
  { kind: "使用摄像头", what: /摄像头|相机|camera/i, asked: /摄像头|相机|拍照|拍摄|视频|camera/i },
  { kind: "使用麦克风", what: /麦克风|microphone/i, asked: /麦克风|录音|语音|说话|microphone/i },
  { kind: "获取位置", what: /位置|定位|location/i, asked: /位置|定位|附近|导航|location/i },
  { kind: "发通知", what: /通知|notification/i, asked: /通知|提醒|notification/i },
  { kind: "读剪贴板", what: /剪贴板|clipboard/i, asked: /剪贴板|粘贴|clipboard|paste/i },
];
const ASKING = /允许|想要|想使用|要使用|请求|allow|wants? to|would like to/i;
const BOX = /Dialog|Sheet|Alert/;

/** 一段文字是不是权限确认框在问：是的话回是哪一类，不是回 null。 */
export function permitKind(text) {
  const s = String(text ?? "");
  if (!ASKING.test(s)) return null;
  return KINDS.find((k) => k.what.test(s))?.kind ?? null;
}

/** 用户这一轮的话里提到了这件事（让下载、要拍照……）。 */
export function permitAsked(kind, asked) {
  const k = KINDS.find((x) => x.kind === kind);
  return Boolean(k && k.asked.test(String(asked ?? "")));
}

/**
 * 树里开着的权限确认框：一行文字在问权限，它自己或往上 4 层内是 Dialog / Sheet / Alert。
 * @returns {{ index: number, kind: string } | null} index 是那个框在 rows 里的下标。
 */
export function permitDialog(tree) {
  const rows = tree?.rows ?? [];
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    const kind = permitKind([r.name, r.value, r.description, r.help].filter((x) => typeof x === "string").join(" "));
    if (!kind) continue;
    for (let p = i, hops = 0; p >= 0 && hops <= 4; p = rows[p].parent, hops += 1) {
      if (BOX.test(`${rows[p].role} ${rows[p].subrole ?? ""}`)) return { index: p, kind };
    }
  }
  return null;
}

/** 这一行在那个框里（框本身也算）。 */
export function inPermitDialog(tree, row, dialog) {
  const rows = tree?.rows ?? [];
  let i = rows.indexOf(row);
  if (i < 0 && row?.id !== null && row?.id !== undefined) i = rows.findIndex((r) => r.id === row.id);
  for (let hops = 0; i >= 0 && hops < 60; i = rows[i].parent, hops += 1) if (i === dialog.index) return true;
  return false;
}

/** cua_run_code / desktop 结果的文字里有没有开着的权限确认框（一行里既是 Dialog/Sheet/Alert，又在问权限）。 */
export function permitInText(text) {
  for (const line of String(text ?? "").split(/\n|\\n/)) {
    if (BOX.test(line)) {
      const kind = permitKind(line);
      if (kind) return kind;
    }
  }
  return null;
}

export function permitReason(kind) {
  return `这是浏览器在问用户要不要允许这个网站${kind}（权限确认框）。用户这一轮没让你做这件事，不替用户点「允许」或「不允许」，也不按回车：停下来告诉用户框在那儿、要不要允许由用户自己点`;
}
