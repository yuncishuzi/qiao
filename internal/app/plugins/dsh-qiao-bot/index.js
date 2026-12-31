/**
 * dsh-qiao-bot 的 node 半边：没有要做的事。Bot 模式的后端是内置的 qiao-bot（plugins/qiao-bot，启动 patch 的行 id `bot`），
 * 它在 dsh 的 web 连接上提供 `POST api/bot` 与推送 `api/bot/feed`；本插件只有网页半边（client.js），直接调这两个接口。
 * 设计稿在知识库仓库 docs/superpowers/specs/2026-10-30-qiao-bot-mode-design.md。
 */
export const name = "qiao-bot";

export function apply() {}
