/**
 * 调试菜单「浏览器」用的测试页（Bot 页 → 调试剧本 → 浏览器，dsh-qiao-devchat 的 bot.js 打开它们）：
 * 不碰真的 Apple、华为账号，把浏览器标签里密码卡进跨域 frame、分格验证码、上传前的必选项挨个试一遍
 * （internal/browserhub/frames.go、credentials.go、hub.go upload）。
 *
 * 两个源：调试菜单的端口 P（127.0.0.1:P 和 localhost:P）放顶层页，P+1（只 127.0.0.1）放登录框 frame。
 * - 127.0.0.1:P 顶层 + 127.0.0.1:P+1 frame：同一网站（IP 相同）、不同的源 —— Qiao 应该自己弹密码卡、填进 frame；
 * - localhost:P 顶层 + 127.0.0.1:P+1 frame：不是同一网站 —— 不弹卡、不填（2026-12-07 复审堵上的那个洞）。
 *
 * 只在开发版里有（随 dsh-qiao-devmenu 装上）。页面里不存、不发任何东西，填的密码只显示长度。
 */

/** 顶层页的路径前缀。 */
export const FIXTURE_PREFIX = "/__qiao_dev/browser/";

const page = (title, body) => `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:14px -apple-system,"PingFang SC",sans-serif;margin:0;padding:24px;color:#222}h2{margin:0 0 8px}p.note{color:#666;margin:0 0 16px}
iframe{width:440px;height:330px;border:1px solid #ccc;border-radius:8px}.boxes input{width:40px;height:44px;font-size:22px;text-align:center;margin-right:8px}
#area{border:2px dashed #aaa;border-radius:8px;padding:28px;text-align:center;cursor:pointer;width:380px}.err{color:#e02020}</style></head><body>${body}</body></html>`;

/** 顶层页：同一网站的跨域登录框（模拟 App Store Connect 里 idmsa.apple.com 的登录框）。 */
export function loginTop(framePort) {
  return page("调试 · 跨域登录框", `<h2>模拟 App Store Connect</h2>
<p class="note">下面的登录框来自 127.0.0.1:${framePort}：和这一页同一网站、不同的源。Qiao 应该自己弹出密码卡，填进框里。</p>
<iframe src="http://127.0.0.1:${framePort}${FIXTURE_PREFIX}frame-login" title="登录"></iframe>`);
}

/** 顶层页：别的网站嵌进来的登录框（用 localhost 打开这一页，框还是 127.0.0.1 的）。 */
export function otherTop(framePort) {
  return page("调试 · 别的网站嵌入的登录框", `<h2>别的网站嵌入的登录框</h2>
<p class="note">这一页是 localhost，下面的登录框是 127.0.0.1:${framePort}：不是同一网站。Qiao 不应该弹密码卡，也不应该往框里填。</p>
<iframe src="http://127.0.0.1:${framePort}${FIXTURE_PREFIX}frame-login" title="登录"></iframe>`);
}

/** frame 里的登录框：账号、密码、登录；登录后只显示账号和密码长度。 */
export function frameLogin() {
  return page("登录", `<form id="f"><h2>登录</h2>
<p><input id="acct" name="username" autocomplete="username" placeholder="Apple ID" style="width:260px;height:30px"></p>
<p><input id="pw" type="password" autocomplete="current-password" placeholder="密码" style="width:260px;height:30px"></p>
<p><button type="submit">登录</button></p><p id="out"></p></form>
<script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault();
document.getElementById("out").textContent = "已登录：" + document.getElementById("acct").value + "（密码 " + document.getElementById("pw").value.length + " 位）"; });</script>`);
}

/** 分格验证码：六个单字格子，没有标签；advance 时打一个字跳到下一格（华为「需要验证您的身份」那样）。 */
export function otp(advance) {
  const boxes = Array.from({ length: 6 }, (_, i) => `<input id="b${i}" maxlength="1" inputmode="numeric">`).join("");
  return page("调试 · 分格验证码", `<h2>需要验证您的身份</h2>
<p class="note">${advance ? "打一个字自动跳到下一格。" : "不会自动跳格：Qiao 要逐格写进去。"}验证码随便填 6 位。</p>
<div class="boxes">${boxes}</div><p id="out">已输入：</p>
<script>const boxes = [...document.querySelectorAll(".boxes input")];
const show = () => { document.getElementById("out").textContent = "已输入：" + boxes.map((b) => b.value).join(""); };
boxes.forEach((b, i) => b.addEventListener("input", () => { show(); if (${advance ? "true" : "false"} && b.value && boxes[i + 1]) boxes[i + 1].focus(); }));</script>`);
}

/** 上传前要先选「使用场景」（AGC 的上传包弹窗那样）：没选就点上传区，只出红字，不打开选文件。 */
export function upload() {
  return page("调试 · 上传前的必选项", `<h2>上传包</h2>
<div id="area">点击上传<br><small>支持任意文件</small></div><input id="file" type="file" style="display:none">
<p>* 使用场景：<label><input type="radio" name="scene" value="all"> 测试和正式上架</label>
<label><input type="radio" name="scene" value="test"> 仅测试</label></p>
<p id="err" class="err"></p><p id="ok"></p>
<script>const err = document.getElementById("err"), file = document.getElementById("file");
document.getElementById("area").addEventListener("click", () => {
  if (!document.querySelector('input[name="scene"]:checked')) { err.textContent = "请先选择使用场景"; return; }
  err.textContent = ""; file.click(); });
file.addEventListener("change", () => { document.getElementById("ok").textContent = "已选：" + [...file.files].map((f) => f.name).join("、"); });</script>`);
}

/**
 * 顶层端口上的测试页：{ body } 或 null（不是测试页）。
 * @param url - 请求的 URL；framePort - 登录框 frame 的端口。
 */
export function topFixture(url, framePort) {
  if (!url.pathname.startsWith(FIXTURE_PREFIX)) return null;
  switch (url.pathname.slice(FIXTURE_PREFIX.length)) {
    case "login":
      return loginTop(framePort);
    case "other":
      return otherTop(framePort);
    case "otp":
      return otp(url.searchParams.get("advance") !== "0");
    case "upload":
      return upload();
    default:
      return null;
  }
}

/** frame 端口上的页面：只有登录框。 */
export function frameFixture(url) {
  return url.pathname === `${FIXTURE_PREFIX}frame-login` ? frameLogin() : null;
}

/** 测试页的响应头：能被嵌（登录框要进 iframe），不缓存。 */
export const FIXTURE_HEADERS = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
