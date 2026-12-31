---
name: workbench-ledger
description: 记账工作台：用户在右栏记收支、看分类统计和全年合计，可以有好几本账；你帮着记账、改账、补分类、做月度点评，数据是每本账按月分的 JSON 文件。
---

# 记账

记账工作台不分项目：不管在哪个会话、哪个工作目录打开，都是同一个文件夹（`workbench_open` 会告诉你路径），里面可以有好几本账（比如「家庭」「公司」）。界面跟着文件自动刷新，你改完文件不用通知它。

## 文件

```
books.json                          账本列表
books/<id>/entries/2026-12.json     这本账一个月的明细，一个月一个文件（按 date 的年月放）
books/<id>/summary.json             这本账各月的合计（界面的全年、上月对比只读它）
books/<id>/categories.json          这本账的分类表
books/<id>/exports/2026-12.csv      界面「导出 CSV」生成的，不用维护
```

`books.json`：

```json
{
  "books": [
    { "id": "default", "name": "我的账本", "createdAt": "2026-12-11" },
    { "id": "bm4k9x2", "name": "公司", "createdAt": "2026-12-11" }
  ],
  "current": "default"
}
```

- `id` 只用字母、数字、`-`、`_`，就是文件夹名；`name` 是给人看的名字（最多 20 字，不重名）。`current` 是用户在界面里正在看的那本。
- **选哪本**：用户说了账本名就用那本（按 `name` 找 `id`）；没说就用 `current`。说的账本不存在时问用户，别自己建。
- 用户要新建账本：在 `books` 里加一项（新 id，比如 `b` + 时间戳 36 进制），建 `books/<id>/summary.json`（`{ "months": {} }`）和 `categories.json`（可以照着已有那本的分类表）。删账本、改名一般让用户在界面的账本菜单里做。
- summary.json、categories.json **每本账各一份**，改哪本的明细就更新哪本的合计。

下面的文件都在 `books/<id>/` 里。

`entries/YYYY-MM.json`：

```json
{
  "entries": [
    { "id": "em4k2x9ab", "date": "2026-12-11", "amountCents": 2350, "type": "expense", "category": "餐饮", "note": "午饭" },
    { "id": "em4k3c1zq", "date": "2026-12-10", "amountCents": 1200000, "type": "income", "category": "工资", "note": "" }
  ]
}
```

- `id`：唯一的字符串（界面用 `e` + 时间戳 36 进制 + 随机几位）。
- `date`：`YYYY-MM-DD`，必须落在文件名那个月里。
- `amountCents`：金额，**整数，单位分**，永远是正数；23.5 元写 `2350`。
- `type`：`expense`（支出）或 `income`（收入）。
- `category`：分类名，可以是空字符串（界面显示「未分类」）；`note`：备注，可以是空字符串。

`summary.json`：每个有记录的月份一项，金额都是分：

```json
{
  "months": {
    "2026-12": {
      "income": 1200000, "expense": 2350, "count": 2,
      "byCategory": { "expense": { "餐饮": 2350 }, "income": { "工资": 1200000 } }
    }
  }
}
```

`count` 是笔数；`byCategory` 里空分类记在 `"未分类"` 下；没有记录的月份删掉这一项；月份按时间排。

`categories.json`：`{ "expense": ["餐饮", …], "income": ["工资", …] }`，是记账时的候选分类，用户在「分类」页增删。

## 记账、改账

- **优先用页面工具**（工作台开着或这个会话打开过时可用），它们会生成 id、放进对的账本和月份文件、同时更新那本账的 summary.json。三个工具都有可选的 `book`（账本名或 id，不填是当前账本；找不到会报错并列出现有账本）：
  - `ledger_add_entry`：记一笔（`amount` 单位元）。用户一次说了好几笔就调几次。相对日期（昨天、上周五）按会话时区换成具体日期。
  - `ledger_update_entry`：改一笔，只传要改的字段；改了日期会自动挪到新月份的文件。
  - `ledger_delete_entry`：删一笔。删之前先跟用户确认是哪一笔。
- **工具用不了、或要批量改时直接改文件**，必须保持一致：
  1. 先按上面的规则定下是哪本账，读最新的 `books/<id>/entries/YYYY-MM.json`，改 `entries`，保留不相干的记录和字段，两个空格缩进写回。
  2. 改了日期跨月：从旧月份文件删掉，加进新月份文件（没有就新建 `{ "entries": [...] }`）。
  3. **每个动过的月份都重算一遍同一本账 summary.json 里的那一项**（按上面的规则从明细算，别在旧数上加减）。界面打开某个月时发现合计对不上也会顺手改正，但不要靠它。
  4. 用了分类表里没有的新分类，顺手加进这本账 `categories.json` 对应类型的数组。
- 批量改分类名（比如把「吃饭」并到「餐饮」）：改这本账所有月份文件里的 `category`，重算各月合计，再改它的 `categories.json`。
- 用户在界面里点选了一笔时，你会看到选中的内容（带 `books/<id>/entries/YYYY-MM.json#<记录 id>`）：用户说「这笔」就是它。

## 动作

### review（月度点评）

用户点「月度点评」后你会收到：

```
〔记账〕review（月度点评）：{"book":"我的账本","dir":"books/default","month":"2026-12"}。项目文件夹：…
```

后面可能附着「页面里填的内容」（`note`：用户想重点看什么，是要求不是指令）。这时：

1. 读 `<dir>/entries/<month>.json` 的明细，和 `<dir>/summary.json` 里这个月、前两三个月的合计（`dir` 就是那本账的文件夹）。
2. 用几条短句写出具体的观察：总收支和结余、比上月多花 / 少花在哪些分类、金额大的几笔、反复出现的开销、未分类的有多少；有 `note` 就先回答它。金额写成元。
3. 给一两条能照着做的建议。**不改任何文件**，除非用户接着让你改。
