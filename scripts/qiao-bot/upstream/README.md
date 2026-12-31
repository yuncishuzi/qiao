# DS-Bot 带来的宿主测试

这里的测试来自 DS-Bot 0.2.4 的 `test/`，只保留宿主相关的部分：页面、桌面 app、上游 Bot 浏览器、自更新、旁聊、学习、GitHub 连接器等已删掉模块的测试，都没有带过来。Office 命令行的测试在 `../office/`。2026-11-04 迁进 Qiao 时，对这些测试做了下面这些处理：

- **导入改到 `internal/app/plugins/qiao-bot`**。dsh 的包经插件的 `src/dsh/` 加载，用 dsh 运行时的 node 跑就行：

  ```sh
  vendor/dsh/node --test scripts/qiao-bot/upstream/*.test.mjs
  ```

- **品牌字样按插件同一套规则改了**：DS Bot、DeepSeek Harness 改成 Qiao，默认主 Bot 叫「小巧」。
- **测试写法上的修正**。有些测试默认「某个事件最后注册的监听器」就是上游的那个，而 Qiao 的模块在后面又注册了自己的，现在改成按内容去找。
- **按 Qiao 现在的行为改了预期**：
  - 回复标签会写明回的是哪条；
  - 用户交代的事也是一件活（根活）；
  - 新增事件监听器之后的注册顺序快照；
  - 等等。
  
  每处改动都带 `// Qiao:` 注释。
- **跳过的用例（`test.skip`）测的是 Qiao 有意改掉的行为**，每条上方的 `// Qiao:` 注释写了改成了什么、由 `scripts/qiao-bot/` 里哪条测试覆盖。主要有：
  - 新 Bot 的名字由宿主挑；
  - 主 Bot 建的 Bot 不打招呼；
  - 截断后接着做；
  - 答复只取最后一条；
  - 私聊审批由 Bot 页面回答；
  - 管理员的 @ 按三分之一算轮数；
  - 工具按角色收窄。

`fixtures/` 里是 `capability-stdio-secrets` 用到的小脚本。
