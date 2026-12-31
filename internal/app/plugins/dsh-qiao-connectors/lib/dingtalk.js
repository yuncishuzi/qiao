/**
 * 钉钉（`dws`）：连接流程要用的登录状态。业务命令由模型经 dingtalk_cli 直接调，这里不包装。
 *
 * 判定以 `auth status` 的 `authenticated: true` 为准；退出码 0 或 `success: true` 不代表已登录（v1.0.66 实测）。
 * `run(args)` 由调用方绑好 CLI 路径与隔离环境。
 */

const withFormat = (args) => [...args, "--format", "json"];

/**
 * 登录状态与身份。
 * @returns { authenticated, profile?, corpId?, corpName?, userId?, userName? }
 */
export async function status(run) {
  const json = await run(withFormat(["auth", "status"]));
  if (json?.authenticated !== true) return { authenticated: false };
  const list = await run(withFormat(["profile", "list"])).catch(() => null);
  const profiles = Array.isArray(list?.profiles) ? list.profiles : [];
  const current = profiles.find((p) => p?.isCurrent) ?? profiles.find((p) => p?.userId === json.user_id) ?? profiles[0];
  return {
    authenticated: true,
    profile: current?.profile ?? (json.corp_id && json.user_id ? `${json.corp_id}:${json.user_id}` : undefined),
    corpId: json.corp_id,
    corpName: json.corp_name,
    userId: json.user_id,
    userName: json.user_name,
  };
}
