// 预设的远程 MCP（扩展 → 连接）：各家自己托管的 MCP 服务器，OAuth 登录。同 dsh 0.3.0 的官方连接器
// @deepseek-ai/dsh-tencent-docs、dsh-notion、dsh-linear（它们只是把这些 URL 注册给 dsh 的 MCP 管理器）；
// Qiao 用自己的 MCP 服务器（capabilities.js）连，于是也能只给选定的 Bot，并且按 Qiao 的方式显示状态。
// 连上就是 MCP 服务器列表里的一项（名字同 id），删掉它就是断开。
// description 是官方连接器页的原话；example 是点开卡片时「可以这样说」的一句（照官方功能预览图里的对话）。
export const MCP_PRESETS = [
  {
    id: 'tencent-docs',
    title: { zh: '腾讯文档', en: 'Tencent Docs' },
    description: { zh: '在对话中使用你有权限的腾讯文档内容。', en: 'Use the Tencent Docs content you can access in conversations.' },
    example: { zh: '帮我新建一份腾讯文档，整理这周的会议要点', en: 'Create a Tencent Docs document with this week\'s meeting notes' },
    url: 'https://docs.qq.com/openapi/mcp',
  },
  {
    id: 'notion',
    title: { zh: 'Notion', en: 'Notion' },
    description: { zh: '在对话中使用 Notion 页面、数据库及其他已授权的内容。', en: 'Use Notion pages, databases, and other authorized content in conversations.' },
    example: { zh: '在 Notion 里找一下第三季度的发布计划', en: 'Find the Q3 launch plan in Notion' },
    url: 'https://mcp.notion.com/mcp',
  },
  {
    id: 'linear',
    title: { zh: 'Linear', en: 'Linear' },
    description: { zh: '在对话中使用 Linear 的议题、项目与评论。', en: 'Use Linear issues, projects, and comments in conversations.' },
    example: { zh: '列出 Linear 里分配给我、还没完成的议题', en: 'List my open Linear issues' },
    url: 'https://mcp.linear.app/mcp',
  },
]

export const presetOf = id => MCP_PRESETS.find(preset => preset.id === id)
