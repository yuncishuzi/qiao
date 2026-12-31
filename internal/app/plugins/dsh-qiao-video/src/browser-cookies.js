/**
 * browser-cookies.js — 用 Qiao 浏览器里的登录状态给 yt-dlp 取 cookies（链接要登录才有高清和字幕时）。
 *
 * 设计稿 §10.2：宿主（Go）从 Qiao 浏览器标签页的 cookie 存储里取**这个视频所在站点**的 cookies，
 * 写成临时 cookies.txt 交给这一次 yt-dlp 调用，用完删掉；每个站点第一次用时问用户一次。
 *
 * TODO（链接里程碑）：接 Qiao 外壳的本机接口。现在先返回 null，调用方按"没登录"处理。
 *
 * @param {string} url  视频页面地址
 * @returns {Promise<string|null>}  临时 cookies.txt 的路径；拿不到就是 null
 */
export async function qiaoBrowserCookies(url) { // eslint-disable-line no-unused-vars
  return null;
}
