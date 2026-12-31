# YouTube

> 还没在真实账号上实测：步骤按公开资料整理，以 observe 看到的页面为准，实测后会修正。
> 国内要代理：用户电脑上的网络能打开 YouTube，侧栏浏览器才打得开；打不开就告诉用户，这个平台跳过（Qiao 不替用户配代理）。
> 界面跟着账号语言走，下面按钮名中英文都写了。

- 上传：`https://www.youtube.com/upload`（会进 YouTube Studio 的上传弹窗）
- YouTube Studio（内容管理在左侧「内容 / Content」）：`https://studio.youtube.com/`

## 登录

没登录会跳到 `accounts.google.com`。Google 登录常有两步验证、「这是你本人吗」确认、新设备提醒：**整个登录交给用户**（`browser_tab_handoff`），不要替用户输 Google 密码。登录好后网址里有 `/channel/`。一个 Google 账号有几个频道时，确认是要发的那个频道（右上角头像）。

## 发视频

1. 打开上传页，点「选择文件 / Select files」，用 `upload` 传视频。上传弹窗会停在「详细信息 / Details」。
2. **标题**：100 字以内，必填。用 `fill` 一次写入（逐字打 `#` 会弹话题补全）。
3. **说明 / Description**：同样 `fill` 一次写入。
4. **缩略图**：选填，用户给了图就上传。
5. **播放列表**：用户说了才选。
6. **观众 / Audience**：必选「是否为儿童打造 / Made for kids」。普通内容选「否，不是面向儿童 / No, it's not made for kids」；内容确实面向儿童的问用户。
7. 「显示更多 / Show more」里可加标签，用户给了才加。
8. 点「下一步 / Next」几次（视频元素、检查），直到「公开范围 / Visibility」。
9. **公开范围**：「公开 / Public」「不公开列出 / Unlisted」「私享 / Private」。用户要仅自己可见就选「私享」；要有链接的人能看选「不公开列出」。
   **定时**：在同一步选「安排时间 / Schedule」，填日期和时间。
10. 等上传和处理：弹窗底部的进度文字到「检查完毕 / Checks complete」或「已上传 / Upload complete」再点「发布 / Publish」（定时的是「安排 / Schedule」，私享的是「保存 / Save」）。
11. 弹窗里会给出视频链接（`youtu.be/…`），记下来，点「关闭 / Close」。

## 核对

到 YouTube Studio「内容 / Content」找标题对得上的这条，看公开范围（私享 / 不公开 / 公开 / 已安排）对不对。
