/**
 * 飞书（`lark-cli`）：连接流程要用的登录状态。业务命令由模型经 feishu_cli 直接调，这里不包装。
 *
 * `auth status --json --verify` 在没配置过应用时以 `not_configured` 失败；配置了但没有用户登录时 `identity` 是 bot。
 * `run(args)` 由调用方绑好 CLI 路径与隔离环境。
 */
import { CliError } from "./cli.js";

/**
 * 登录状态与身份。
 * @returns { configured, authenticated, appId?, openId?, userName? }
 */
export async function status(run) {
  let json;
  try {
    json = await run(["auth", "status", "--json", "--verify"]);
  } catch (error) {
    if (error instanceof CliError && error.code === "not_connected") return { configured: false, authenticated: false };
    throw error;
  }
  const user = json?.identities?.user;
  const ready = json?.identity === "user" || (user?.available === true && user?.verified !== false);
  if (!ready) return { configured: true, authenticated: false, appId: json?.appId };
  return { configured: true, authenticated: true, appId: json?.appId, openId: user?.openId, userName: user?.userName };
}
