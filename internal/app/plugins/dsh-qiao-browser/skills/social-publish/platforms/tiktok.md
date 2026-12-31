# TikTok

> 还没在真实账号上实测：步骤按公开资料整理，以 observe 看到的页面为准，实测后会修正。
> 国内要代理：用户电脑上的网络能打开 TikTok，侧栏浏览器才打得开；打不开就告诉用户，这个平台跳过。
> 界面一般是英文。

- 上传：`https://www.tiktok.com/tiktokstudio/upload`
- 作品管理：`https://www.tiktok.com/tiktokstudio/content`

只做发视频。

## 登录

没登录时上传页会让选登录方式：`https://www.tiktok.com/login`。用手机 App 扫码、邮箱或手机号登录都可以：扫码交给用户（`browser_tab_handoff`）；验证码用 `browser_tab_credential` kind "code"；密码用 kind "password"。出现滑块等验证按 sidebar-browser 处理。

## 发视频

1. 上传页点「Select video」，用 `upload` 传视频（上传区可能在内嵌页里，按 observe 看到的目标点）。
2. **Description（说明）**：先清空编辑器里已有的文字（文件名会自动填进来），再写说明。话题写成 `#tag`，打完点候选。
3. **Cover**：选填，用户给了图就「Upload cover」→「Confirm」。
4. **Who can watch this video**：按用户说的选「Everyone」「Friends」「Only you」。用户要仅自己可见就选「Only you」。选完截图确认。
5. 评论、合拍、拼接等开关按用户说的，没说就不动。内容是 AI 生成的，按页面上的 AI 内容标注如实打开。
6. **定时**：选「Schedule」，弹出权限提示就点「Allow」，再选日期和时间（以页面给的范围为准）。
7. 等「Post」按钮从灰色变成能点（上传完成），用它的引用号点。出现「Select file」之类的上传失败提示，重传一次。

## 核对

发出后会跳到作品管理页（`/tiktokstudio/content`），在列表最上面找说明对得上的这条，看可见范围和状态。
