# Facebook（个人主页 / 公共主页 Page）

> 还没在真实账号上实测：步骤按公开资料整理，以 observe 看到的页面为准，实测后会修正。
> 国内要代理：用户电脑上的网络能打开 Facebook，侧栏浏览器才打得开；打不开就告诉用户，这个平台跳过。
> 界面跟着账号语言走，中英文都可能。

- 个人主页发帖：`https://www.facebook.com/`（首页的发帖框）
- 公共主页发帖（Meta Business Suite）：`https://business.facebook.com/latest/composer/`
- 公共主页已发布 / 已排期：`https://business.facebook.com/latest/posts/published_posts`、`https://business.facebook.com/latest/posts/scheduled_posts`

先问清楚发到**个人主页**还是**哪个公共主页**：两个入口完全不同。视频、图片都能发，一次只发一种（一个视频，或一组图片）。

## 登录

没登录会出现登录页（`/login`），可能还有 `checkpoint`、两步验证（`two_step_verification`）：**整个登录交给用户**（`browser_tab_handoff`），不要替用户输 Facebook 密码。

## 发到个人主页

1. 首页点「你在想什么？/ What's on your mind?」打开发帖框，点「照片/视频 / Photo/video」，用 `upload` 传视频或多张图片。
2. 正文：标题、说明、话题（`#tag`）一起写进发帖框，写完截图确认。
3. **谁可以看**：发帖框顶部名字下面的「隐私 / Audience」按钮，可选「公开 / Public」「好友 / Friends」「仅限自己 / Only me」等。用户要仅自己可见就选「仅限自己」，选完截图确认。
4. 等发帖框底部的「发帖 / Post」按钮能点（视频要等上传完），用它的引用号点。
5. 出现「你的帖子已发布 / Your post has been published」之类的提示就是发出去了。

个人主页**没有定时**。

## 发到公共主页（Business Suite）

1. 打开 composer。先关掉说明卡片。
2. **发布位置 / Post to**：选要发的那个公共主页（可能还有 Instagram 一起勾选的选项，用户没说就不勾）。
3. 加媒体：视频会进 Reels 流程（等进度到 100%），图片等缩略图都出来。
4. 文字：Reels 有单独的标题框；正文写说明和话题。
5. **定时**：在「排期 / Schedule」里选日期和时间（大约要晚于现在 2 小时、12 个月以内，以页面为准）；不定时就选立即发布。
6. 点最后一步的「发布 / Publish」（定时的是「排期 / Schedule」）。

公共主页的帖子**没有仅自己可见**：发出去就是公开的，用户要私密就告诉用户做不到。

## 核对

- 个人主页：到自己主页（头像）看最上面一条是不是这条，隐私图标对不对。
- 公共主页：到 Business Suite 的「已发布 / Published」或「已排期 / Scheduled」列表里找这条。视频可能还在「处理中」。
