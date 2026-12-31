---
name: workbench-clients
description: 客户跟进工作台：用户在右栏记客户、排下次跟进、按阶段拖看板；你读写共用文件夹里的 clients/<id>.json 和 index.json，帮着记跟进、写跟进建议。
---

# 客户跟进

数据都在这个工作台的共用文件夹里（不分项目，在哪个会话打开都是同一份；`workbench_open` 回的文件夹就是它），界面会自动跟着文件刷新。

## 文件

```
index.json            摘要：列表、看板、筛选只读它
clients/<id>.json     每位客户一个文件：资料 + 全部跟进记录
imports/              用户导入时选的 CSV（拷进来的原件）
exports/              界面「导出」写的 CSV
```

### clients/<id>.json

```json
{
  "id": "kmf3x2a9q",
  "name": "王莉",
  "company": "青禾设计",
  "contact": "微信 wangli_88",
  "stage": "报价",
  "next": "2026-12-15",
  "amount": 18000,
  "closeDate": "2026-12-31",
  "tags": ["老客户", "品牌设计"],
  "note": "预算卡得紧，决策人是她老板",
  "createdAt": "2026-12-01T09:12:00.000Z",
  "updatedAt": "2026-12-11T06:30:00.000Z",
  "logs": [
    { "date": "2026-12-11", "method": "微信", "content": "发了报价单，她说周一和老板过一下" }
  ]
}
```

- `stage`：只能是 `线索` / `沟通中` / `报价` / `成交` / `流失`。成交、流失算结束，不再提醒跟进。
- `next`：下次跟进日期，`YYYY-MM-DD`，没有就空字符串。界面按它标「今天跟进」「过期 N 天」「本周」。
- `amount`：预计（或成交）金额，元，数字；没有写 `null`。`closeDate`：预计成交日期。
- `tags`：字符串数组。`contact`、`company`、`note` 都是随便写的文字，可以空。
- `logs`：跟进记录，新的**追加在最后**；`method` 只能是 `电话` / `微信` / `邮件` / `见面` / `其他`。
- `updatedAt`：每次改都换成当前时间（ISO 格式）。
- `id`：`k` 开头的小写字母数字，文件名就是 `<id>.json`，建了不改。

### index.json

```json
{
  "clients": [
    { "id": "kmf3x2a9q", "name": "王莉", "company": "青禾设计", "contact": "微信 wangli_88", "stage": "报价", "next": "2026-12-15", "amount": 18000, "closeDate": "2026-12-31", "tags": ["老客户", "品牌设计"], "lastLog": "2026-12-11", "updatedAt": "2026-12-11T06:30:00.000Z" }
  ]
}
```

每位客户一条，字段是客户文件里除了 `note`、`logs`、`createdAt` 以外的那些，外加 `lastLog`（最近一条跟进的日期）。

## 改数据

- **记跟进用 `clients_log_followup`**（client 填名字或 id），**新建客户用 `clients_add_client`**：它们会生成 id、更新 `updatedAt`、同步 index.json。工作台没开着时它们会在后台打开，照常能用。
- 其他修改（改阶段、改下次跟进、改资料、删跟进记录）直接改 `clients/<id>.json`，**然后把 index.json 里同一个 id 的那条一起改成一样的**，`updatedAt` 两边写同一个时间。漏改了界面会自己补（发现客户文件比摘要新就重读），但别依赖它。
- 删客户：删掉 `clients/<id>.json`，再从 index.json 里去掉那条。
- 找客户先看 index.json，再只读需要的那几个客户文件，别把 clients/ 全读一遍。
- 有同名客户时（同名不同公司很常见），用户说名字对上好几位就问清楚，或者用公司区分。
- 保持合法 JSON，两个空格缩进。

## 动作

- **「〔客户跟进〕suggest（写跟进建议）：{"id":"…"}」**：读 `clients/<id>.json`，看阶段、备注和全部跟进记录，在聊天里给出：
  1. 下一条可以直接发给客户的话（按上次用的方式的口吻，微信就短一点）；
  2. 接下来两三步该做什么、建议的下次跟进日期。
  只回在聊天里，不要改文件；用户说「就这么办」「记一下」时再用 `clients_log_followup` 记、改 `next`。

## 选中

用户在列表或看板上点开一位客户时，你会看到「用户在「客户跟进」工作台里现在选中了 客户「…」」，带着文件路径 `clients/<id>.json`：用户说「这个客户」「他」就是指它。
