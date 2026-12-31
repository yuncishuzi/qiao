import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop");
const { createScreenWords, wordsOf, MAX, KEEP_MS } = await import(join(PLUGIN, "lib/screen-words.js"));

test("screen words: 名字、按钮、文件名拆成照着念的短词，短的在前；长句拆成词组", () => {
  const w = wordsOf(["这批货的运费由对方承担我们只负责装车和清点数量", "青禾-华东读书会", "陆小满 16:51", "报价单_终版.xlsx", "budget-final.xlsx", "用 Figma 打开", "Export", "发送"]);
  assert.ok(!w.includes("Export"), "单独占一格的英文不传");
  for (const x of ["青禾", "华东读书会", "陆小满", "报价单", "终版", "budget", "final", "Figma", "发送"]) assert.ok(w.includes(x), `${x}: ${w}`);
  assert.ok(!w.some((x) => [...x].length > 15), "没有整句");
  assert.ok(w.some((x) => x.includes("运费")), "长句的词组");
  assert.ok(w.indexOf("陆小满") < w.findIndex((x) => x.includes("运费")));
  assert.ok(!w.some((x) => /\d/.test(x)));
  assert.equal(wordsOf(Array.from({ length: 3000 }, (_, i) => `${"甲乙丙丁戊己庚辛壬癸"[i % 10]}${String.fromCharCode(0x4e00 + i)}社`)).length, MAX);
});

const leaks = (lines) => wordsOf(lines).filter((x) => /[A-Za-z0-9]/.test(x));

test("screen words: 屏幕上有密码、验证码这类标签：整屏的英文和字母数字都不传，中文照传（识字先出标签、再出内容也一样）", () => {
  const form = wordsOf(["用户名", "登录密码", "确认内容", "备注", "青禾读书会", "Export", "chenguang", "correcthorse", "qwerty"]);
  assert.deepEqual(form.filter((x) => /[A-Za-z]/.test(x)), [], String(form));
  assert.ok(form.includes("青禾读书会") && form.includes("备注"), String(form));
  for (const label of ["密 码", "密碼", "驗證碼", "Password", "pass word", "PWD", "pass:", "PIN", "DB_PASS", "CVV", "授权码", "提取码", "激活码", "恢复码", "登录码", "动态码", "取件码", "App password", "AccessKey", "API Key", "token", "口令", "金鑰"]) {
    for (const lines of [[label, "请妥善保管", "correcthorse"], ["correcthorse", "说明文字", label], [`${label}: kxqw`]]) assert.deepEqual(leaks(lines), [], `${label}: ${lines}`);
  }
  assert.deepEqual(leaks(["密", "码", "说明文字", "correcthorse"]), [], "标签拆成两行");
  assert.ok(!wordsOf(["前面一行", "密码：青山绿水", "天王盖地虎", "晨光小分队"]).some((x) => /青山|天王|前面/.test(x)), "中文的密码：上下各一行");
  assert.ok(leaks(["用 Figma 打开"]).includes("Figma"), "没有标签、和中文同一行的照传");
  // 认得没把握的标签（壳带了记号）：照样算标签，自己不当热词
  assert.deepEqual(leaks(["\u0001密 码", "说明文字", "用 correcthorse 登录"]), []);
  assert.deepEqual(wordsOf(["\u0001青禾", "\u0001密", "晨光"]), ["晨光"]);
});

test("screen words: 没见过的叫法也不漏——英文单独占一格、整行小写英文词一律不传", () => {
  for (const label of ["WPA Key", "PW", "配对码", "登陆码", "app_key", "Sésame", "随便什么"]) assert.deepEqual(leaks([label, "correcthorse", "kqzm xhvb wtfa ldpe", "Harbor Puzzle"]), [], label);
  for (const l of ["入会码 kqzm-xhvb", "登陆码：kqzmxh", "工号是 kqzmxh", "第1个 ripple", "第 2 個 orchard", "备用 kqzm-xhvb", "备用 kqzm.xhvb", "钥匙.key", "笔记 secretplan.md"]) assert.deepEqual(leaks([l]), [], l);
  assert.ok(wordsOf(["协助记录", "晨光小分队", "共112 词"]).includes("晨光小分队"), "不是助记词");
  assert.deepEqual(leaks(["budget.xIsx", "plan.x1sx", "notes.md", "correcthorse.key", "correcthorse.ai"]).sort(), ["budget", "plan"], "识字把 .xlsx 认成 .xIsx");
  assert.deepEqual(leaks(["请抄好 ripple orchard velvet canyon harbor"]), []);
});

test("screen words: 助记词、私钥整屏都不传；没有标签的，带数字符号的一整串也不传", () => {
  for (const l of ["恢复短语", "Write down these 12 words", "请按顺序抄下 24 个单词", "钱包助记词", "Recovery Phrase", "Seed phrase:", "助記詞", "-----BEGIN PRIVATE KEY-----", "私 钥"]) assert.deepEqual(wordsOf([l, "请抄在纸上", "ripple orchard", "3. velvet", "天地玄黄"]), [], l);
  assert.deepEqual(leaks(["Hx7#kd92Lp", "sk-abcdef0123456789", "482913", "abcd/EFGHijkl+mnop==", "https://pan.example.com/s/abcDEFgh", "服务器qwertyuiop", "门禁kx9w2号", "后台8084店长", "6222 0202 0011 2345"]), []);
});

test("screen words: 只留到听完，过了时间也丢；字还在读时连接等它；换了一屏才叫", async () => {
  let t = 0;
  let fresh = 0;
  const timers = { setTimeout: () => 0, clearTimeout() {} };
  const s = createScreenWords({ onFresh: () => (fresh += 1), now: () => t, timers });
  assert.equal(s.ready(), null);
  assert.equal(s.frame({ op: "audio" }), false);
  s.frame({ op: "reading" });
  const wait = s.ready();
  assert.ok(wait);
  s.frame({ op: "screen", words: ["陆小满", "发送"] });
  await wait;
  assert.equal(s.ready(), null);
  s.listen(true);
  assert.deepEqual(s.take(), ["陆小满", "发送"]);
  s.frame({ op: "screen", words: ["陆小满", "发送", "取消"] });
  assert.equal(fresh, 0, "差不多的一屏");
  s.frame({ op: "screen", words: ["青禾", "晨光", "读书会", "通讯录", "收藏夹", "发送"] });
  assert.equal(fresh, 1);
  s.listen(false);
  assert.deepEqual(s.take(), []);
  s.frame({ op: "screen", words: ["陆小满"] });
  t += KEEP_MS + 1;
  assert.deepEqual(s.take(), [], "读到以后没说话");
});

test("screen words: 无痕时不留、不给、不等，换了一屏也不叫", () => {
  let hidden = true;
  let fresh = 0;
  const s = createScreenWords({ private: () => hidden, onFresh: () => (fresh += 1), timers: { setTimeout: () => 0, clearTimeout() {} } });
  s.frame({ op: "reading" });
  assert.equal(s.ready(), null);
  s.listen(true);
  s.frame({ op: "screen", words: ["陆小满", "青禾", "晨光", "读书会", "通讯录", "收藏夹"] });
  assert.deepEqual(s.take(), []);
  assert.equal(fresh, 0);
  hidden = false;
  assert.deepEqual(s.take(), [], "之前那屏没有留下");
  s.frame({ op: "screen", words: ["陆小满"] });
  hidden = true;
  assert.deepEqual(s.take(), [], "读完以后才进无痕");
});
