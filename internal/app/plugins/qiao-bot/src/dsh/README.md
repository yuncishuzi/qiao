# dsh 适配层

Qiao 的插件（`internal/app/plugins/*`）调用 dsh 时，凡是跨版本变过、或者容易变的接口，都经过这里的模块，不直接调用
dsh。升级 dsh 运行时只改这一层，各插件不动。每个函数先看运行时有没有新接口，有就用，没有就退回老的写法，所以同一份
插件代码在新旧两版上都能跑（目前覆盖 0.2.2 和 0.3.0）。

`scripts/dsh-compat/compat.test.mjs` 的 `ADAPTED` 表列出了插件不许直接写的调用，以及应该改用这里的哪个模块，
违反就报错。确实需要例外的写在同一处的 `EXCEPTIONS`，并写明原因。

## 模块

| 模块 | 替代的 dsh 调用 | 变化 |
|---|---|---|
| `load.js` | `import '@deepseek-ai/…'` | 插件按绝对路径加载，从 Qiao 启动的运行时里载入 dsh 的包，和 dsh 共用同一份实例 |
| `dsh-llm.js` `dsh-tools.js` `dsh-compaction.js` `dsh-session-log-export.js` | 同名包的导出 | 载入时检查要用的名字都在，缺了就在启动时报错，而不是等 Bot 第一次用到 |
| `dsh-session-store.js` | `appendPluginRecord` / `pluginRecordOf` | 0.3.0 从 dsh-session 挪到了 dsh-session-store |
| `connection.js` | `connection.requestRejection(req)` | 0.3.0 删了。改为 `isTrustedRequest`，再调用 `ctx.get('connection.authentication').authenticate`（服务字段的问题见文件注释） |
| `tool-names.js` | `tools.schemas([agent])` | 0.3.0 改成 `tools.names(agent).known` |
| `tool-when.js` | `tools.register(tool, { when })` | 0.3.0 不再读 `when`，工具对所有 Agent 都可见。改为按 Agent 调用 `restrict({ deny })` |
| `session-log.js` | `sessionQuery.inspectSession(id, read)` | 0.3.0 换成 `observeSession` 租约（`header`、`events`，用完要 dispose） |
| `fork.js` | `buildForkSeed` + `agents.create({ seed })` | 0.3.0 在数据层复制会话：`data.fork` 加 `agents.createFromData` |
| `system-prompt.js` | assemble hook 里加段、撤段 | 0.3.0 的每段必须带数字 `order`，提示词按段记进会话日志，停用的段要发 `retire: true`。0.2.2 会把撤段当正文发出去，所以只在 0.3.0 上发 |
| `image-target.js` | 图片目标的字节上限 | 0.3.0 把 `maxBytes` 改成了 `maxImageBytes` 和 `imageTargetBytes`，三个都给 |
| `writable-root.js` | 给会话额外授权可写目录 | dsh 自带 `sandboxPolicy.registerWritableRoot`（0.2.2、0.3.0 都有），项目的关联文件夹用它。Windows 上它只管文件工具，沙箱进程还要文件夹上有 dsh 写 SID 的 ACE（`workspaceWriteSid` + `AclWriteGrant`）。替代了 multi-root 插件 |

## 不在这一层的

下面这些和 dsh 的内部实现或资源绑在一起，跨版本同时维护的成本比收益高，升级时由兼容测试指出：

- 网页端插件依赖的 dsh 前端内部写法，比如 DOM 类名、插槽、打包后的代码片段（兼容测试里的 `ANCHORS` 表），
  以及网页端服务（例如 0.3.0 的 `uiSession.sessionStatus`）；
- `qiao.patch.yml` 里的行 id、包名和配置项；
- Office 技能的内容和工具名（`dsh-office-skills`、`src/office/skills`、`qiao/lead.js` 里的工具名单）；
- dsh-qiao-bot 从 dsh 抄来的预览代码（`scripts/sync-dsh-preview.mjs`）；
- 不是 Qiao 自己写的代码：browser-skill、qiao-im。

## 升级时怎么用

1. 跑 `scripts/dsh-compat.sh <新版本>`。
2. 插件因为 dsh 接口改了而出错：在这里加一个模块（或者在已有模块里加一条分支），新旧写法都兼容，在文件开头写明哪一版改了什么；
   插件改成调用它；在 `ADAPTED` 里加一行，禁止插件直接写老的调用；在 `ANCHORS` 里写上新接口的锚点。
3. 老版本不再支持以后，删掉对应的旧分支。
