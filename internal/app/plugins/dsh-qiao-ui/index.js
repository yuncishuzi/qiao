/**
 * dsh-qiao-ui 的 node 半边：什么都不做。
 *
 * 组件库在 client.js（由 qiao-ui 仓库构建，scripts/sync-qiao-ui.sh 同步过来，不要手改）。
 * 插件要作为 dsh 的一行挂上，它的 client.js 才会进模块图；用它的插件在 package.json 写
 * `dsh.client.external: ["dsh-qiao-ui"]`，dsh 会保证它先于使用方加载，之后 `require("dsh-qiao-ui")`。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */

export const name = "qiao-ui";

export function apply() {}
