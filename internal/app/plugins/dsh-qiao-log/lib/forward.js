/**
 * 哪些 dsh logger 消息进 qiao.log，以及写成什么样。
 *
 * 每条写成一行 `[qiao-log] <logger> <级别>: <文字>` 到 stderr；Qiao 外壳（internal/app/dshd.go 的 qiaoLogTag）只认这个前缀，
 * 去重（同一条十分钟一次）、限量（每次启动 1000 条）、遮密钥、截断都在外壳里统一做，这里不管。
 *
 * 收哪些（都只收 warn 和 error：想留底的就用 warn 写）：
 *   - Qiao 自己的插件：logger 名字是插件导出的 `name`，都以 `qiao-` 开头（qiao-kb、qiao-remote、qiao-bot……）；
 *     名字取不到时按文字开头认（`qiao-kb: …`、`ds-bot: …`、`[qiao-remote] …`）。
 *   - qiao-im（上游 dsh-im）各渠道：`dsh-im-host`、`dsh-im:<部件>`、`dsh-feishu`、`dsh-dingtalk` 等。
 *   - dsh 自己的技能加载失败：skill-office 的 `skill "…" is unavailable`、dsh-skill 的 `skill provider "…" skipped`、
 *     skill-filesystem 的 `skill root "…" skipped`（2026-12：0.2.2-rc.3 的运行时缺 SKILL.md，Office 技能悄悄没了却没留痕迹）。
 *     同名技能被盖掉、用户自己的 SKILL.md 写错这类提示不收。
 *
 * 要加一类，往 SOURCES 里加一条。
 */

/** 外壳认的前缀，和 dshd.go 的 qiaoLogTag 一致。 */
export const TAG = "[qiao-log]";

export const QIAO_LOGGER = /^qiao-/;
export const QIAO_TEXT = /^(?:qiao-[a-z-]+: |ds-bot[: ]|\[qiao-[a-z-]+\] )/;
export const IM_LOGGER = /^(?:xmanrui-)?dsh-(?:im|feishu|dingtalk|weixin|wecom|qq|telegram|slack|discord|email|matrix|imessage|whatsapp)(?:$|[-:])/;
export const SKILL_LOAD_FAILURE = /skill-office: |skill "[^"]*" is unavailable|skill (?:provider|root) "[^"]*" skipped/;

/** 每类一条：`test(name, text)` 为真就收。 */
export const SOURCES = [
  { id: "qiao", test: (name, text) => QIAO_LOGGER.test(name) || QIAO_TEXT.test(text) },
  { id: "im", test: (name) => IM_LOGGER.test(name) },
  { id: "skills", test: (_name, text) => SKILL_LOAD_FAILURE.test(text) },
];

/** 把 logger 消息的参数拼成一行文字（够判断和排查就行，不追求和 cordis 的格式一模一样）。 */
export function messageText(args = []) {
  const parts = args.map((arg) => {
    if (arg instanceof Error) return arg.message;
    if (typeof arg === "string") return arg;
    try {
      return JSON.stringify(arg);
    } catch {
      return String(arg);
    }
  });
  // printf 式的占位符，cordis 也这样填。
  if (typeof args[0] === "string" && parts.length > 1) {
    const rest = parts.slice(1);
    parts.splice(0, parts.length, parts[0].replace(/%[sdifoOcj]/g, (match) => (rest.length > 0 ? rest.shift() : match)), ...rest);
  }
  return parts.join(" ").split(/\r?\n/)[0];
}

// QIAO_LOG_LEVEL（数字，实验室设 3）：插件的 info 行也收，排查宿主怎么判的（12-16：外发判了 asked 还出卡，日志里看不到）。
// 不设时照旧：只收 warn、error。
const LEVEL_SET = Number.parseInt(process.env.QIAO_LOG_LEVEL ?? "", 10);
export const LEVEL = Number.isInteger(LEVEL_SET) && LEVEL_SET >= 0 && LEVEL_SET <= 5 ? LEVEL_SET : 1;

/** 一条 logger 消息要写的那一行；不收时 null。 */
export function lineFor(message, level = LEVEL) {
  if (message?.type !== "warn" && message?.type !== "error" && !(level >= 2 && message?.type === "info")) return null;
  const name = typeof message.name === "string" ? message.name : "";
  const text = messageText(message.args);
  if (!SOURCES.some((source) => source.test(name, text))) return null;
  return `${TAG} ${name || "?"} ${message.type}: ${text}`;
}

/**
 * 给 `logger`（ctx.logger）挂出口，先补看 logger 缓冲里已有的消息。返回撤销函数（也随调用方的 fiber 撤掉）。
 * @param {*} logger cordis 的 logger 服务
 * @param {(line: string) => void} [write] 输出一行，默认写 stderr
 */
export function forwardLogs(logger, write = (line) => process.stderr.write(`${line}\n`)) {
  if (typeof logger?.exporter !== "function") return () => {};
  const onMessage = (message) => {
    const line = lineFor(message);
    if (line !== null) write(line);
  };
  for (const message of Array.isArray(logger.buffer) ? logger.buffer : []) onMessage(message);
  return logger.exporter({ levels: { default: LEVEL }, export: onMessage });
}
