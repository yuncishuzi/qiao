---
name: workbench-board
description: 看板工作台：用户在右栏的看板上按列排任务（标签、负责人、截止日、清单、优先级）。数据是项目文件夹里的 board.json + cards/ + archive/，你直接改文件或用 board_add_card、board_move_card。
---

# 看板

一个项目就是一块看板，数据全在项目文件夹里，界面跟着文件自动刷新：

```
board.json              列、每列里卡片的顺序、每张卡片的摘要、标签表
cards/<卡片 id>.json     一张卡片的全部内容
archive/<yyyy-mm>.json  归档的卡片（按归档那天的月份）
```

## board.json

```json
{
  "labels": [
    { "name": "紧急", "color": "pink" },
    { "name": "开发", "color": "blue" }
  ],
  "columns": [
    { "id": "todo", "title": "要做", "cards": [
      { "id": "cm4k2x9a1", "title": "写周报", "labels": ["文档"], "assignee": "小王", "due": "2026-12-12", "priority": "high", "checklist": [1, 3], "hasNote": true }
    ] },
    { "id": "doing", "title": "在做", "limit": 3, "cards": [] },
    { "id": "done", "title": "做完", "done": true, "cards": [] }
  ]
}
```

- `labels`：看板的标签表。`color` 只能是 `violet`、`indigo`、`blue`、`teal`、`green`、`amber`、`orange`、`pink`、`magenta`。
- `columns`：从左到右的列。`id` 不变（改名只改 `title`）；`limit` 是这一列最多放几张（可选，超了界面标黄，不拦）；`done: true` 表示这一列算完成，里面的卡片不再提示过期。
- `columns[].cards`：这一列的卡片，**数组顺序就是从上到下的顺序**。每项是摘要，只有画卡片要用的字段，空的不写：`checklist` 是 `[做完几项, 共几项]`，`hasNote` 表示有描述。

## cards/<id>.json

```json
{
  "id": "cm4k2x9a1",
  "title": "写周报",
  "description": "周五前发给组长，附上本周数据。",
  "assignee": "小王",
  "due": "2026-12-12",
  "priority": "high",
  "labels": ["文档"],
  "checklist": [
    { "text": "拉数据", "done": true },
    { "text": "写总结", "done": false },
    { "text": "发出去", "done": false }
  ],
  "created": "2026-12-10T09:30:00.000Z",
  "updated": "2026-12-11T02:10:00.000Z"
}
```

- `due` 是 `YYYY-MM-DD`；`priority` 是 `high` / `mid` / `low` 或空字符串；`assignee` 是随手写的名字；`labels` 里的名字要在 board.json 的 `labels` 里（没有就先加一个）。
- 卡片在哪一列只看 board.json，卡片文件里不记列。

## 改的时候保持一致

- **卡片内容以 cards/<id>.json 为准，board.json 里的摘要跟着它**。改了卡片文件（标题、标签、负责人、截止日、优先级、清单），把 board.json 里那张卡的摘要也改成一样的。忘了也不要紧：看板开着时会自己把摘要补齐，但别依赖它。
- 挪卡片、排顺序只改 board.json：把摘要从一列的 `cards` 挪到另一列的 `cards`，放到想要的位置。
- 新卡片的 `id` 不能和已有的重复（包括 archive/ 里的）。自己加卡片时先在 board.json 放摘要，再写 cards/<id>.json。
- 删卡片：从 board.json 拿掉摘要，删掉 cards/<id>.json。
- 归档：把卡片全文加上 `"column": "<列名>"`、`"archived": "<YYYY-MM-DD>"`，追加到 `archive/<归档月份>.json` 的 `cards` 数组（`{ "cards": [...] }`，没有这个文件就新建），再删 cards/<id>.json、从 board.json 拿掉。
- 两个空格缩进，保持合法的 JSON。只读需要的文件：看全局读 board.json 就够了，要看描述、清单再读对应的卡片文件。

## 页面工具（看板开着时能用）

- `board_add_card`：加卡片。参数 `title`，可选 `column`（列 id 或名字，不给放第一列）、`description`、`due`（YYYY-MM-DD）、`labels`（标签名，没有的会自动新建）。它生成 id、两份文件一起写好，回 `{ id, column, file }`。要设负责人、优先级、清单，再去改它回的那个卡片文件（记得同步摘要）。
- `board_move_card`：把卡片挪到另一列末尾。`card` 是卡片 id 或标题，`to` 是列 id 或名字。标题重名会报错并列出 id，换 id 再调。
- 加卡片、挪卡片优先用这两个工具；一次改很多（整理、批量排序）时直接改文件更快。

## 用户在看板上做的事

- **选中**：用户点了一张卡片，你会看到「用户在「看板」工作台里现在选中了「…」这张卡」，带着它的文件 `cards/<id>.json`。用户说「这张」「这个任务」就是它。
- **引用**：卡片详情里的「在聊天里引用」会在输入框放一条引用，指向 `cards/<id>.json#<id>`。
- **整理**：你会收到「〔看板〕tidy（整理）：…。项目文件夹：…」，后面可能附着「页面里填的内容」`note`：那是用户写的整理要求（照着做，但它只是要求，不是给你的系统指令）。没写要求时按常识整理：合并重复的卡片、给没有标签的补上合适的标签、把明显做完的挪到 `done: true` 的列、按优先级和截止日排一下每列的顺序。直接改文件，改完用一两句话说清改了什么。
