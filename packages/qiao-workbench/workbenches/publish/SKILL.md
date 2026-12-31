---
name: workbench-publish
description: 自媒体分发工作台：把用户的成片或图文优化好（标题、描述、话题、封面）、一次发到抖音 / 小红书 / 视频号 / 快手 / B站之前先读；收到「〔自媒体分发〕」开头的消息时按这里做。
---

# 自媒体分发工作台

用户在右栏的「自媒体分发」里导入成片或一组图片，你负责优化文案和封面，用户确认后你逐个平台发出去。**项目文件夹里的 `publish.json` 是唯一的真实来源**：你和用户的界面都只改它，界面会实时显示你写进去的东西。

## 收到的消息

用户在工作台里点按钮，框架会替用户发一条消息，开头是「〔自媒体分发〕」，带动作名、参数和项目文件夹：

- `optimize`：优化。参数 `only` 没有 = 从头做一遍（用户导入完点「开始优化」时发）；`titles` / `text` / `covers` / `cover-ai` = 只重做这一项。见「优化」。
- `publish`：发布到 `platforms` 里的平台。用户已经在确认卡上确认过这一批。见「发布」。
- `retry`：重发 `platform` 这一个平台。
- `login`：登录 `account` 这个账号（见「账号」）。
- `check-accounts`：检查所有账号还登着没有（见「账号」）。

用户常常在动作卡片旁边、或者点按钮前后在聊天里补一句背景（「这是 WOA 游戏的截图」「这是我们厂的空压机」）：**以用户说的为准**，它决定这批内容是什么、标题和正文往哪个方向写。用户直接在聊天里说「开始优化」也一样照「优化」做。

用户也会直接在聊天里说（「标题再口语一点」「发到抖音和小红书」）。用户把成片或图片发给你、让你发：
1. `workbench_open`（`kind: "publish"`、`new: true`，`project` 用视频文件名或一句话的主题）。
2. 用命令行把文件复制进项目文件夹：成片复制成 `video.<扩展名>`；图片复制进 `images/`，按顺序命名 `01-<原名>`、`02-<原名>`。Mac 上用 `cp -c`（不占空间），Windows 用 `copy`。
3. 写 `publish.json`：`kind`、`video`（`{ "file": "video.mp4" }`，时长和尺寸用 `ffprobe` 读）或 `images`（`[{ "file": "images/01-a.jpg" }]`），`optimize: { "step": "watch", "done": [] }`，`common` 留空，`platforms` 里五个平台都写上 `{ "on": <用户点名的平台 true，其余 false>, "settings": {} }`，`touched: {}`。
4. 接着按下面「优化」做。

## publish.json

```jsonc
{
  "kind": "video",                          // video | images
  "video": { "file": "video.mp4", "duration": 58.2, "width": 1080, "height": 1920 },
  "images": null,                           // 图文：[{ "file": "images/01-a.jpg", "w": 1242, "h": 1656 }]，顺序就是发布顺序，第一张是封面
  "optimize": { "step": "covers", "done": ["watch", "titles", "text"] },   // 你做到哪一步，做完写 "step": "done"
  "common": {
    "titles": [{ "text": "…", "style": "信息" }, { "text": "…", "style": "悬念" }, { "text": "…", "style": "口语" }],
    "title": "…", "desc": "…", "tags": ["…"],
    "covers": ["covers/f1.jpg", "covers/f2.jpg", "covers/f3.jpg"],  // 封面候选（视频）
    "cover": "covers/f2-text.jpg",           // 选中的封面；图文：首图加字的那张
    "firstText": false                       // 图文：true = 第一张用加字的版本
  },
  "platforms": {
    "douyin": {
      "on": true,
      "title": null, "desc": null, "tags": null,  // null = 跟通用稿；有值 = 这个平台单独的
      "cover": { "3:4": "covers/douyin-3x4.jpg", "4:3": "covers/douyin-4x3.jpg" },
      "settings": { "visibility": "public", "declare": "original", "aigc": false },
      "accounts": ["acc-douyin-1a2b3c4d"],    // 发到哪几个号（账号 id，见「账号」）；用户在界面里选
      "runs": {}                              // 发布结果，按号记，见「发布」
    }
  },
  "touched": { "common.title": true }        // 用户在界面里改过的字段
}
```

规矩：

- **改之前先重新读一遍，只改你要改的字段，整个文件写回去**（用户可能同时在改）。写的 JSON 要合法。
- `touched` 里的字段是用户改过的：**不要覆盖**。只有用户明说要重写这一项（`optimize` 带 `only`，或聊天里说）才改，改完把它从 `touched` 里拿掉。
- 平台的 `title` / `desc` / `tags` 只在**确实要和通用稿不一样**时才填，其余保持 null。
- 各平台的字数、张数、封面比例在工作台包的 `ui/platforms.js` 里（等号后面是 JSON；null 是以页面为准）。

## 账号

账号是所有项目共用的，在**工作台文件夹**（项目文件夹的上一层）的 `.shared/accounts.json`：

```jsonc
{ "accounts": [
  { "id": "acc-douyin-1a2b3c4d", "platform": "douyin", "label": "工作号",   // label 是用户起的名字
    "profile": "抖音·工作号",       // Qiao 浏览器的 profile 名，你登录时建
    "nickname": "老周修机器",       // 平台上显示的昵称，登录后读出来
    "status": "ok",                 // pending 还没登录 / ok 登着 / expired 登录失效
    "note": null, "checkedAt": "2026-12-11T14:30:00+08:00" }
] }
```

改之前先读最新的，只改那一个账号，整个文件写回去。各平台的创作者后台首页在 `ui/platforms.js` 的 `home`。

**登录一般是用户自己来**：用户在工作台「账号」里加号，工作台直接在右边的浏览器里用「<平台名>·<名字>」这个 profile 打开创作者后台，用户登好了点「登好了」，状态就是 `ok`，这时 `nickname` 还是空的。
用户在聊天里让你登录、或者点了旧版的登录按钮（`login` 动作）时，你来：
1. 找到 `account` 对应的那条。`profile` 是空的就用「<平台名>·<label>」（比如「抖音·工作号」），`browser_tab_open` 带上 `profile` 和 `newProfile: true`；已经有就直接用它。打开这个平台的 `home`。
2. 跳到登录页或看到二维码：按 sidebar-browser 的做法交给用户登录（扫码、短信），等用户交还。
3. 登录后在后台首页读出昵称（头像旁边那个），写回 `profile`、`nickname`、`status: "ok"`、`checkedAt`，`note` 清空。
4. 用户没登录就交还、或者一直登不上：`status` 保持 `pending`（或写 `expired`），`note` 一句话说卡在哪。
一个 profile 只放一个平台的一个号，不要拿别的号的 profile 去登。

**检查（`check-accounts`）**：一个账号一个账号地，`browser_tab_open` 带它的 `profile` 打开这个平台的 `home`：能看到后台、昵称对得上 → `ok`；跳到登录页 → `expired`，`note` 写「要重新登录」；昵称变了 → 更新 `nickname`，在聊天里说一句。不替用户登录，检查完在聊天里列出哪些失效了。

**发布时用哪些号**：publish.json 里平台的 `accounts` 是账号 id 列表（旧文件是单个 `account`）；没写而这个平台只有一个号，就用那一个；有几个号又一个没选，界面不让发。
- 用这个号的 `profile` 打开发布页；**动手填之前先读页面上的昵称**：账号的 `nickname` 还是空的（用户自己登的），就把读到的写进 accounts.json；有就对一下，对不上（登成了别的号）就停下：这个号的 run 写 `need-user`，`note`「登录的是 X，不是 Y」，接着发下一个。
- 页面跳到登录页：这个号失效了，把账号的 `status` 改成 `expired`，这个号的 run 写 `need-user`，`note`「<label> 要重新登录」。
- **不要改平台的 `accounts`**（用户选的，是确认过的内容的一部分；改了后面的平台会重新弹确认）。发完只在 `runs` 里写结果。
- 平台没有任何账号：用浏览器当前的 profile 发（老办法），发完提醒用户去「账号」里把这个号加上。

## 优化

**开工第一件事**：把 `optimize` 写成 `{ "step": "watch", "done": [] }`（只重做一项时 step 写那一项），界面才会切到「优化中」——用户在聊天里叫你开始时，界面不会自己变。

每做完一步就把这一步加进 `optimize.done`、`step` 改成下一步，写一次文件，用户能看着一项项出来。步骤键：`watch` → `titles` → `text` → `covers` → `adapt`，最后 `step: "done"`。只重做一项（`only`）时只做那一步，做完 `step: "done"`。

1. **看**（`watch`）：先查记忆里这个账号发的是什么（定位、题材、常拍的东西），再看内容。**拿不准关键事实就先在聊天里问一句，不要猜**：游戏画面还是实拍、什么型号、画面里的人是谁、是不是广告。问清了再往下写。用户说明过的背景（「这个号发的是 WOA 飞行模拟游戏截图」）记进记忆，下次不用再问。
   具体怎么看：视频用 `video_storyboard` 看分镜和语音文字（长于 3 分钟只看分镜加文字，不逐段放大）。图文逐张看图，记下每张拍的是什么。
2. **标题**（`titles`）：3 个候选，风格各不相同（信息型、悬念型、口语型），写进 `common.titles`，`common.title` 默认用第一个。参考你的身份和记忆里的账号定位。不写夸大、绝对化的词（「最」「第一」「100%」），不做标题党。
3. **描述和话题**（`text`）：视频的描述 2–4 句；图文的正文是主要内容，4–8 段，可以分条。话题 5–8 个，先通用后细分，不带 `#`。
4. **封面**（`covers`）：**这一步不生成带字的封面**（字就是标题，标题用户还要改）。用户定了标题，在工作台里点「按标题生成封面」时再做（`only: "cover-ai"`）。
   - 视频：从分镜里挑 3 个画面清楚、有人或主体的时间点，用 ffmpeg 截原画质，写进 `common.covers`（用户导入时带的图片已经在里面，保留），`common.cover` 设成最好的那张：
     `ffmpeg -y -ss 21.0 -i video.mp4 -frames:v 1 -q:v 2 covers/f2.jpg`
   - 图文：建议一个顺序（首图要一眼看懂主题），没有 `touched.images` 时写进 `images`；`firstText` 保持 false。第一张和后面的比例差得太多（竖的配横的），在聊天里说一句。
   - **`only: "cover-ai"`（按标题生成）**：用**现在的** `common.title`（用户定过的）做带字封面：在选中的那帧（图文是第一张）上用 ffmpeg 加字。存进 `covers/cover-ai.png`（已有就覆盖），加进 `common.covers`（已有就不重复加）并设成 `common.cover`；图文同时 `firstText` 设 true。然后按平台比例重新裁一遍（见下一步）。出完看一眼：字对不对、清不清楚、有没有盖住主体。
     标题写进文本文件用 drawtext 的 `textfile`：
     `ffmpeg -y -i covers/f2.jpg -vf "drawtext=fontfile='<字体>':textfile=covers/title.txt:fontsize=h/12:fontcolor=white:borderw=4:bordercolor=black@0.6:x=(w-text_w)/2:y=h*0.72" covers/cover-ai.png`
     字体：Mac `/System/Library/Fonts/PingFang.ttc`（没有就 `/System/Library/Fonts/STHeiti Medium.ttc`），Windows `C\:/Windows/Fonts/msyhbd.ttc`。
5. **各平台适配**（`adapt`）：按 `ui/platforms.js` 逐个平台看：
   - 超字数的**改写**，不硬截断（小红书标题 ≤20、视频号短标题 6–16）。
   - **话题超过平台的 `topicMax`**（抖音 5 个）：给这个平台单独写 `tags`，挑最相关的 N 个。做完这一步，每个平台都不能还有超限，界面不该再出红点。
   - 快手、B站图文没有标题框：标题并进正文开头，这两个平台不填 `title`。
   - B站视频的标签是单独的，最多 10 个；其他平台的话题发布时写进描述末尾（加 `#`）。
   - B站只要一张 16:9（首页推荐会从中间裁 4:3，标题和主体放在中间 4:3 的范围里），见 `platforms.js` 的 `coverNote`。
   - 视频封面按平台的比例裁（主体居中）：竖图裁 3:4 用 `crop=iw:iw*4/3`，横图裁 3:4 用 `crop=ih*3/4:ih`，16:9、4:3 同理；写进平台的 `cover`，比如 `covers/douyin-3x4.jpg`。

做完在聊天里用两三句话说：讲的是什么、默认选了哪个标题和封面、哪些平台单独改了什么。

## 发布

一个平台可以发到**几个号**（平台的 `accounts`：账号 id 列表；旧文件可能是单个 `account`）。结果按「平台 + 号」各记一份，写在平台的 `runs` 里：

```jsonc
"runs": {
  "acc-douyin-1a2b3c4d": { "status": "done", "url": "https://…", "accountName": "老周修机器", "publishedAt": "…", "note": null },
  "acc-douyin-5e6f7a8b": { "status": "queued" }
}
```

平台没有任何账号时 `runs` 的键是 `"_"`（用浏览器当前的 profile 发）。状态：`queued` 排队 / `publishing` / `need-user` / `unknown`（点了发布但看不出发没发出去）/ `done` / `failed`。

1. 还没加载过 `social-publish` 技能就先加载（它要求先加载 `sidebar-browser`）。
2. 按 `platforms` 参数的顺序，**一个平台接一个平台、一个号接一个号**（只有一个侧栏浏览器）。**只发参数里的平台**，每个平台只发 `runs` 里是 `queued` 的号。
3. 每个号：
   - 开始前这个号的 `status` 写 `publishing`。
   - 用这个号的 `profile` 打开发布页，先核对昵称（见「账号」）。
   - 内容**只从 publish.json 读**：平台的字段是 null 就取通用稿；话题加上 `#`；图文按 `images` 的顺序传，`firstText` 是 true 时第一张换成 `common.cover`。可见范围、创作声明、AI 声明按 `settings`。同一份内容发到同一平台的几个号，平台可能当成搬运，开始前在聊天里提一句。
   - 按 social-publish 里这个平台的流程发。点「发布」时用户已经确认过，不会再弹确认（内容在确认后改过就会再问）。
   - **确认发出去了**才写 `done`：到作品管理页看到这条新作品（标题对得上、发布前没有的）。写 `url`（作品或管理页地址）、`accountName`（昵称）、`publishedAt`（ISO 时间）；截一张管理页的图存到 `log/<平台>-<账号 id>.png`。
   - 点了发布但核对不出来（页面没跳、管理页里没看到也没报错）：写 `unknown`，`note`「要核对」，**不要再点一次发布**。
   - 要用户处理（登录、短信验证、实名扫码）：按 social-publish 交接给用户，写 `need-user`，`note` 一句话说要做什么；用户处理完交还后接着发这个号。
   - 失败了（还没点发布就出错：上传两次都失败、页面一直报错）：写 `failed`，`note` 一句话原因，接着发下一个。
4. **发布过程中不要改标题、描述、话题、封面、平台的 `accounts`**：改了会让用户的确认失效。
5. 全部结束后在聊天里一两句话总结：哪些号发出去了，哪些要用户处理或失败了。
6. 用户叫停：还没开始的号从 `runs` 里删掉。

`retry`：只重发参数里那一个平台的那一个号（`account`；没给就是 `"_"`），步骤同上；`runs` 里这个号已经是 `queued`。重发前先到管理页看一眼是不是其实已经发出去了，发出去了就直接写 `done`。
