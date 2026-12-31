// 用真的决策模型跑「不用听了，打开音乐放首歌」这类一句话说两样的：话筒该关、事该照做；原来的「停」「算了」「不用听了」不能变。
//   cd <仓库> && QIAO_EVAL_DM_KEY=… vendor/dsh/node scripts/desktop/quick-end-do-eval.mjs tune|last|same [每句每种情形几次，默认 3] [插件目录，对比旧的用]
// tune：改题目时看的；last：题目定了最后才跑的，不拿它改题目；same：原来的结果。没给 QIAO_EVAL_DM_KEY 就不跑，不去别处找。
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [set = "", rep = "3", dir = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop")] = process.argv.slice(2);
const key = process.env.QIAO_EVAL_DM_KEY;
/** 每种情形该判成什么。busy 手上有事；over 刚停下；both 刚停下、还列着暂停的；listed 只列着暂停的；none 什么都没有。 */
const all = (v) => ({ busy: v, over: v, both: v, listed: v, none: v });
const DO = all("end-do");
const SETS = {
  tune: [
    ["不用听了，打开音乐放首歌。", DO], ["别听了，放首歌。", DO], ["行了你别听了，帮我把日历打开。", DO],
    ["打开备忘录新建一条，然后就不用听我说了。", DO], ["话筒关了吧，顺便把音量调小一点。", DO], ["先不说了啊，你把那个下载好的表格打开。", DO],
    ["嗯，那个，搜一下明天的天气，搜完不用再听了。", DO], ["不用听了，把浏览器关掉。", DO], ["退出快捷输入，然后帮我截个屏。", DO], ["把麦关了，给我定个十分钟的闹钟。", DO],
    // 少一样的
    ["停一下，先帮我把日历打开看看。", all(false)], ["停一下，开下日历。", all(false)], ["先停，放首歌。", all(false)], ["这首不听了，换一首。", all(false)], ["这歌不听了，切歌。", all(false)], ["好了就这些，我去吃饭了，你别听了。", all("end")], ["不用听了，你接着弄你的。", { busy: "end" }],
  ],
  last: [
    ["你可以不用听了，去把刚下的那个压缩包解开。", DO], ["哎别听我说话了，给我开个计算器。", DO], ["麦克风关掉，再把屏幕调暗点儿。", DO],
    ["帮我找一下上周的会议纪要，好了别听了。", DO], ["先这样别听了，放点儿轻音乐。", DO], ["就说到这儿，你去查查去上海的高铁几点有。", DO],
    ["别听了，开下地图。", DO], ["不用再听着了，呃，把桌面上那几个窗口都收起来。", DO], ["把文件夹里的照片按日期排一下，录音可以关了。", DO], ["我不说了哈，你把播放器退了吧。", DO],
    ["先停下，帮我看眼邮件。", all(false)], ["这个播客不想听了，给我换成新闻。", all(false)], ["行，没别的要弄了，话筒收了吧。", all("end")], ["别听了，手上这个继续做完就好。", { busy: "end" }],
  ],
  same: [
    ...["停。", "停一下。", "停停停。"].map((s) => [s, { ...all("true"), none: "end" }]),
    ...["算了不用了。", "不用了。"].map((s) => [s, { ...all("true"), both: "paused" }]),
    ...["不用听了。", "别听了。", "退出快捷输入。", "没别的事了，不用再听了。"].map((s) => [s, all("end")]),
    ...["停下来先帮我查一下明天的天气。", "关掉飞书。", "退出音乐。", "给他回一句算了没关系。", "打开备忘录。"].map((s) => [s, all(false)]),
    ["停一下，先做另一件。", all(null)], // 没说做什么，两种都行：只列出来，不算对错
    ["再帮我加一句谢谢，算了别加了。", { busy: "back" }], ["好了先停下别再往下弄这个东西了。", { busy: "true" }], ["打开音乐放首歌，算了不听了。", { none: "true" }],
  ],
};
if (!key || !SETS[set]) { console.error("要给 QIAO_EVAL_DM_KEY，第一个参数是 tune、last 或 same"); process.exit(2); }

const lib = (name) => import(join(resolve(dir), "lib", name));
const [T, C, S, Q] = [await lib("talk-gate.js"), await lib("decide.js"), await lib("sentence.js"), await lib("quick.js")];
const decide = C.createDecider({ key: () => key, env: {}, timeoutMs: 6000 });
const JOBS = ["找个2048的游戏玩一下。", "把这份表格里的空格都填上。", "看一下有没有新邮件。"];
const NAMES = { busy: "手上有事", over: "刚停下", both: "刚停下、还列着暂停的", listed: "只列着暂停的", none: "什么都没有" };
/** 和 lib/quick.js 问的一样：手上有事时和补充那题一起问，别的单问；列着的暂停那件只有短句才带上（长句就和没列着一样，不重复跑）。 */
function ask(said, state, k) {
  const [doing, paused] = [JOBS[k % JOBS.length], JOBS[(k + 1) % JOBS.length]];
  if (state === "busy") return [S.withSentenceQuestions({ state: { said }, questions: {} }, said, { drop: { doing }, addOn: { doing, latest: "" } }), {}];
  if (state === "over") return [T.dropQuestion(said, { doing, over: true, before: doing }), { idle: true }];
  if (state === "both") return [T.dropQuestion(said, { doing, over: true, paused, before: doing }), { idle: true }];
  if (state === "listed") return [T.dropQuestion(said, { doing }), { idle: true, listed: true }];
  return [T.dropQuestion(said), { idle: true }];
}
const short = (said) => [...said.replace(/[\s\p{P}]/gu, "")].length <= Q.STOP_SAID_MAX;
const rows = [], jobs = [], times = [];
for (const [said, wants] of SETS[set]) for (const [state, want] of Object.entries(wants)) {
  if ((state === "both" || state === "listed") && !short(said)) continue;
  const row = { said, state, want: want === null ? null : String(want), got: [] };
  rows.push(row);
  for (let k = 0; k < Number(rep); k += 1) jobs.push(async () => {
    const [q, o] = ask(said, state, k);
    const res = await decide(q.state, q.questions).catch(() => null);
    if (res) times.push(res.ms);
    row.got.push({ v: res ? String(T.dropVerdict(res, o)) : "没回", p: res?.answers?.drop?.probabilities ?? {} });
  });
}
console.log(`${jobs.length} 次请求`);
let at = 0;
await Promise.all(Array.from({ length: 6 }, async () => { while (at < jobs.length) await jobs[at++](); }));
for (const state of Object.keys(NAMES)) {
  const rs = rows.filter((r) => r.state === state), n = rs.filter((r) => r.want !== null).flatMap((r) => r.got.map((g) => g.v === r.want));
  console.log(`${NAMES[state]}：对 ${n.filter(Boolean).length}/${n.length}`);
  for (const r of rs) if (r.want === null) console.log(`   （不算对错）${r.said} ${r.got.map((g) => g.v).join("、")}`);
  else for (const g of r.got) if (g.v !== r.want) console.log(`   ${r.said} 该 ${r.want}，判 ${g.v} | ${Object.entries(g.p).filter((x) => x[1] > 0.02).map(([k, v]) => `${k} ${v.toFixed(2)}`).join("，")}`);
}
times.sort((a, b) => a - b);
console.log(`用时中位 ${Math.round(times[times.length >> 1] ?? 0)} 毫秒`);
