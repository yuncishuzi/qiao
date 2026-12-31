/**
 * dsh-qiao-theme 的 node 半边：什么都不做。
 *
 * 主题桥在 client.js：按 qiao-ui 当前的主题色算出 dsh 的 --dsw-* 令牌，交给 dsh 的 theme.overrideTokens。
 * 插件要作为 dsh 的一行挂上（qiao.patch.yml 的 qiao-theme），它的 client.js 才会进模块图。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */

export const name = "qiao-theme";

export function apply() {}
