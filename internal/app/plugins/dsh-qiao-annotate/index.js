/**
 * dsh-qiao-annotate 的 node 半边：没有要做的事。插件全在网页半边（client.js）：右侧栏文档预览的页头放「标注」开关，
 * 输入框上方放待发送的标注条、聊天里把发出去的标注显示成卡片；读文件走 dsh 自己的 `remote.workspaceFiles`，不需要本插件提供接口。
 * 设计稿在知识库仓库 docs/superpowers/specs/2026-10-30-qiao-doc-annotation-design.md。
 */
export const name = "qiao-annotate";

export function apply() {}
