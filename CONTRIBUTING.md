# 参与贡献

- 改动前先开 Issue 说清楚要解决的问题。
- 提交前跑一遍相关测试，见 README「测试」。改了 `internal/app/plugins` 或 `dsh.version`，要重录启动清单：`vendor/dsh/node scripts/startup-pack/record.mjs`。
- 不能让断网时能用的功能变成要联网：跑 `vendor/dsh/node --test scripts/offline/offline.test.mjs`。新增能离线用的功能，在那里补一条。
- 商业版的新内容会定期合并到这里；这里合并的改动在每次更新时都会保留。
- 注释和测试数据里不要出现真实的人名、公司名、手机号、密钥。
- 提交代码即表示：这是你有权提交的内容；它按本仓库的 LICENSE（AGPL-3.0）发布；并且你允许版权方（iyunci）在其他许可下（包括商业授权）使用它。不同意最后一条，请先在 Issue 里说明，不要提交。
- 发现安全问题，请不要公开贴细节，先开一个只写「安全问题，请联系」的 Issue。
