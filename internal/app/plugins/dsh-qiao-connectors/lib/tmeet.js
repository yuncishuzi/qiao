/**
 * 腾讯会议（`tmeet`）：连接流程要用的登录状态。业务命令由模型经 tmeet_cli 直接调，这里不包装。
 *
 * `auth login --no-browser` 打印 `authorize url: <链接>` 后等用户在浏览器里授权；`auth status` 没有机器可读的输出，
 * 不论登没登录都以 0 退出：`Not logged in.` / `Session has expired.` 是没登录；`Logged in` 之后要有 `UserName:` 行
 * 才算服务器认这次登录（CLI 先刷新 token 再取用户信息）；`RefreshToken: expired` 也算没登录
 * （tmeet 1.1.4 实测，同 dsh 0.3.0 官方 @deepseek-ai/dsh-tencent-meeting 的读法）。配置按工作区隔离（cli.js TMEET_CLI_*）。
 */
import { CliError } from "./cli.js";

export function parseTmeetLink(text) {
  const match = /^authorize url: (https:\/\/\S+)[ \t]*$/m.exec(String(text).replace(/\u001b\[[0-9;]*m/g, ""));
  return match === null ? undefined : match[1];
}

/** @returns { authenticated, userName? }，看不懂的输出 undefined。 */
export function parseTmeetStatus(stdout) {
  if (/^[ \t]*(?:Not logged in|Session has expired)\./m.test(stdout)) return { authenticated: false };
  if (!/^Logged in$/m.test(stdout)) return undefined;
  if (/^[ \t]*RefreshToken:[ \t]+expired\b/m.test(stdout)) return { authenticated: false };
  const userName = /^[ \t]*UserName:[ \t]+(\S.*?)[ \t]*$/m.exec(stdout)?.[1];
  return userName === undefined ? { authenticated: false, unverified: true } : { authenticated: true, userName };
}

export async function status(raw) {
  const result = await raw(["auth", "status"]);
  const parsed = result.exitCode === 0 ? parseTmeetStatus(result.stdout) : undefined;
  if (parsed === undefined) throw new CliError("upstream", `tmeet auth status 没有给出登录状态：${(result.stderr || result.stdout).trim().slice(0, 200)}`);
  return parsed;
}
