/**
 * 企业微信（`wecom-cli`）：连接流程要用的授权状态。业务命令由模型经 wecom_cli 直接调，这里不包装。
 *
 * 企业微信 CLI 以「智能机器人」的身份办事：`auth init --noninteractive --no-browser` 打印一个扫码链接，用户用企业微信
 * 扫码后绑定一个机器人；`auth show` 打印 `Status: authorized` 或 `Status: unauthorized`，已授权时下一行 `Bot ID: <id>`
 * （wecom-cli 1.3.5，同 dsh 0.3.0 官方 @deepseek-ai/dsh-wecom 的读法）。配置按工作区隔离（cli.js WECOM_CLI_CONFIG_DIR）。
 * `raw(args)` 由调用方绑好 CLI 路径与隔离环境，返回 { exitCode, stdout, stderr }。
 */
import { CliError } from "./cli.js";

/** `auth init` 输出里单独一行的扫码链接。 */
export function parseWecomLink(text) {
  const match = /^\s*(https:\/\/\S+)\s*$/m.exec(String(text).replace(/\u001b\[[0-9;]*m/g, ""));
  return match === null ? undefined : match[1];
}

/** @returns { authenticated, botId? } */
export function parseWecomStatus(stdout) {
  const state = /^Status:[ \t]*(authorized|unauthorized)[ \t]*$/m.exec(stdout)?.[1];
  if (state === undefined) return undefined;
  const botId = /^Bot ID:[ \t]*(\S+)[ \t]*$/m.exec(stdout)?.[1];
  return state === "authorized" ? { authenticated: true, ...(botId ? { botId } : {}) } : { authenticated: false };
}

export async function status(raw) {
  const result = await raw(["auth", "show"]);
  const parsed = result.exitCode === 0 ? parseWecomStatus(result.stdout) : undefined;
  if (parsed === undefined) throw new CliError("upstream", `wecom-cli auth show 没有给出授权状态：${(result.stderr || result.stdout).trim().slice(0, 200)}`);
  return parsed;
}
