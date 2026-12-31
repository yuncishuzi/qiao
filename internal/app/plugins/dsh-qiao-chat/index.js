/**
 * dsh-qiao-chat 的 node 半边：空的。界面全在 client.js（Qiao 的 Agent 模式对话页）。
 *
 * 2026-12-02 以前这里存「新版对话界面（预览）」开关；用户决定不要开关、直接替换，接口和 stateFile 一起去掉了。
 * 留着这个入口是为了插件照旧由 qiao.patch.yml 装上（dsh 按 index.js 认插件，client.js 跟着加载）。
 */
export const name = "qiao-chat";

export function apply() {}
