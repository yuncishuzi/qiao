# 手机

右栏的一面设备墙：这台 Mac 连着的 iPhone 和安卓手机都显示实时画面，AI 能同时操作几部，用户能点进一部自己操作（「我来操作」/「交还给 AI」）。

- 手机这头用 [Manina](https://github.com/Manina-AI/manina)（BUSL-1.1）：Mac 当 AirPlay 投屏接收端看画面，当蓝牙键鼠点按、输入。不用 Manina 的账号和模型。
- 一台 Mac 建议最多 4 部 iPhone（Manina 的建议值）。第一部在 iPhone 上叫「Manina」，之后「Manina phone2」……
- 给 AI 的工具：`phone_list`、`phone_screen`、`phone_act`、`phone_wait`（kind.js，要宿主接口：只有签过名的包能注册工具）。
- 点「发送 / 删除 …」前先问用户（gate.js），付款类在「完全访问」下也不替点。
- Qiao 的 Info.plist 里要有蓝牙、本地网络的说明（Manina 由 Qiao 拉起，权限算在 Qiao 头上）：客户端 0cfb5a7e 起有。

设计稿：knowledge-base `design/qiao-workbench-phone/index.html`。

## 依赖

`manina`：官方 release 原样转存到 qiao-runtime（`node deps/manina/build.mjs`，再 `scripts/assets.mjs phone …`）。开发时依赖还没发布，kind 退回 `QIAO_MANINA_PATH`、Qiao 连接器装过的 `<Qiao 数据>/oa-cli/manina/<版本>/`、`~/.manina`。

## 测试

```sh
node --test workbenches/phone/test/*.test.mjs
```
