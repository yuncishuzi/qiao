/**
 * 用户的话里要没要求过某件事、被拦之后的回答算不算同意（Bot 规格 §39.16）。纯函数，只用标准库；
 * dsh-qiao-guard 和 qiao-bot（qiao/user-changes.js）共用这一份，连同记「被拦的事 / 用户点过头的事」的 consentBook。
 *
 * 规则都往「拿不准就算没要求 / 没同意」这边偏：拦下来多问一句，比替用户做了收不回来的事好。
 * 卡片上点选的选项是最可靠的同意；打字的同意只认很短、很明确的几种说法，拿不准让 Bot 用卡片再问。
 */

/** 被拦之后用户点了头，最多多久之内算数（还要是同一件事）。 */
export const ASKED_MS = 30 * 60 * 1000;
/**
 * 用户的回答离 Bot 问的时候最多多久还算是在回答那个问题：打字的回答、卡片上的点选都一样（qiao-bot 的
 * qiao/user-changes.js IDLE_MS 也是它）。隔得更久，那时问的事、那时的改动都可能变了，Bot 要重新问。
 */
export const ANSWER_IDLE_MS = 30 * 60 * 1000;
/** 回答太迟没算时，再被拦的理由后面补的一句。 */
export const LATE_NOTE = " The user's last answer came more than 30 minutes after it was asked, so it was not taken as a yes: ask the user again.";

const NEGATED = /不要|不用|不必|不许|不准|(?<![特区级分类识个辨告性])别(?![人的处名墅样])|勿|无需|禁止|暂不|先不|暂缓|取消|\b(?:don't|do not|dont|never|no need|not yet|hold off|stop)\b/i;
const QUESTION = /吗|么\s*$|能不能|可不可以|能否|是否|要不要|有没有|怎么回事|为什么|为何|怎么会|\b(?:can we|could we|should we|is it|are we|whether|why)\b/i;
// 问句的样子，其实是在让人做：「能不能帮我把登录页改一下」「可以帮忙发一下吗」。
const POLITE = /帮我|帮忙|麻烦|请你|请帮|请把|请先|给我|替我|\bplease\b/i;
// 保留、等一等也是不要：「保留我的改动」「推迟发版」「晚点再推」。
const KEEP = /保留|留着|别动|不动|维持|保持原样|原样|推迟|延后|延期|改天|以后再|晚点|稍后|等等|再等|再说|回头再|先看|看看再|\b(?:keep|wait|later)\b/i;
// 否定的是「别的」：「修一下登录页，不要改别的」只是划了范围，没有收回前面的要求。
const OTHER = /别的|其他|其它|其余|多余|无关|以外|之外|\b(?:anything else|other)\b/i;

/**
 * 把一段话切成小句，记下每句是不是问句、有没有否定。句号、叹号、分号、换行、问号、逗号都是边界
 * （「为什么报错？修一下」「能发版了吗，发吧」里后半句是让做）。
 * @returns [{ text, question, negated }]
 */
export function clauses(text) {
  const out = [];
  for (const part of String(text ?? "").split(/(?<=[。！!；;\n？?，,])/)) {
    const body = part.replace(/[。！!；;\n？?，,]+$/, "").trim();
    if (body === "") continue;
    const marked = /[？?]\s*$/.test(part);
    out.push({ text: body, question: (marked || QUESTION.test(body)) && !POLITE.test(body), negated: NEGATED.test(body) || KEEP.test(body) });
  }
  return out;
}

// 发版一类的词。明确的（发版、打 tag）出现在非问句里就算；含糊的（推送、发布、上线、部署、push…）只在让人做的
// 句式里算：「推送通知收不到」「发布页面转圈」「上线后打不开」「tag 组件」只是提到，不算。
const RELEASE_PLAIN = /发版|发\s*v?\d+(?:\.\d+)+|发个版|发一版|发新版|发吧|发了吧|发出去|可以发|同意发|打\s*tag|打标签|\bgit\s+(?:push|tag)\b|\b(?:ship|release|publish|deploy|push) (?:it|this|that|them|now)\b/i;
const RELEASE_ACT = /(?:推送|发布|上线|部署)(?:到|上去|出去|一下|吧|了吧|新版|这版|这一版|版本|正式)|(?:推到|推上|推一下|推上去)|(?:^|[\s，,。:：]|然后|再|并|就|直接|现在|可以|帮我|帮忙|麻烦|请)(?:推送|发布|上线|部署)\s*$|^\s*(?:please\s+)?(?:push|publish|deploy|ship)\b|^\s*(?:please\s+)?release\s+(?:it|this|now|v?\d|the\s+(?:app|client|build|version))|\b(?:then|and|now|please)\s+(?:push|publish|deploy|release|ship)\b|\bpush(?:ed)?\s+(?:to|it|the)\b/i;
// 往外发的三样：推送、打 tag、发版（发版脚本、npm publish、gh release）。一句话说的是哪几样。
const OUT_WORDS = { push: /推|\bpush/i, tag: /tag|标签/i, release: /发|上线|部署|\b(?:release|publish|ship|deploy)/i };
const OUTS = ["push", "tag", "release"];
const COMMIT_WORD = /提交|\bcommit/i;
// 说「不要发版 / 不用提交」时，否定的是那一样，不是「改东西」：判改东西之前先去掉这些词。
const NOT_CHANGE_WORDS = /发版|发个版|发一版|发新版|发布|部署|上线|推送|推到|推上去|提交|打\s*tag|打标签|\btag\b|\b(?:release|commit|push|ship|deploy|publish)\w*/gi;

/**
 * 这些话里用户要求过什么：改东西（`change`）、提交（`commit`）、推送 / 打 tag / 发版（`push` / `tag` / `release`）。
 * 一句一句看，后面的话压过前面的；让做的算要求过，问句和只是提到的不算；否定只收回它自己说的那一样
 * （「不用提交」不收回「修好它」，「不要发版」不收回「推送到远端」，「不要改别的」什么也不收回）。
 * 要求发版连带推送和打 tag；后来说不要发版，连带的也收回，单独要求过的推送不收回。
 * 没单独说过提交的，提交跟着「改东西」走（「修一下并本地跑通」可以提交）。
 * `hasMakeWord(text)` 由调用的一方给（qiao-bot 的派活规则里那张动词表）；不给就不判改东西。
 */
export function asksOf(texts, hasMakeWord) {
  const make = typeof hasMakeWord === "function" ? hasMakeWord : () => false;
  let change = false;
  let commit;
  // 每一样：false、"implied"（跟着发版来的）、true（单独要求过）。
  const out = { push: false, tag: false, release: false };
  for (const text of Array.isArray(texts) ? texts : []) {
    for (const clause of clauses(text)) {
      if (clause.negated) {
        if (OTHER.test(clause.text)) continue;
        if (make(clause.text.replace(NOT_CHANGE_WORDS, " "))) change = false;
        if (COMMIT_WORD.test(clause.text)) commit = false;
        if (OUT_WORDS.release.test(clause.text)) {
          out.release = false;
          for (const what of ["push", "tag"]) if (out[what] === "implied") out[what] = false;
        }
        if (OUT_WORDS.push.test(clause.text)) out.push = false;
        if (OUT_WORDS.tag.test(clause.text)) out.tag = false;
        continue;
      }
      if (clause.question) continue;
      if (make(clause.text)) change = true;
      if (COMMIT_WORD.test(clause.text)) commit = true;
      if (RELEASE_PLAIN.test(clause.text) || RELEASE_ACT.test(clause.text)) {
        const named = OUTS.filter((what) => OUT_WORDS[what].test(clause.text));
        if (named.length === 0 || named.includes("release")) {
          out.release = true;
          for (const what of ["push", "tag"]) if (out[what] !== true) out[what] = "implied";
        }
        if (named.includes("push")) out.push = true;
        if (named.includes("tag")) out.tag = true;
      }
    }
  }
  return { change, commit: commit ?? change, push: out.push !== false, tag: out.tag !== false, release: out.release !== false };
}

/**
 * 这些话里用户要没要求过往外发。`what` 是 "push" / "tag" / "release" 中的一样；不给就是三样里有一样就算。
 * 没有话、拿不准，都是没要求。
 */
export function askedToRelease(texts, what) {
  const asked = asksOf(texts);
  return OUTS.includes(what) ? asked[what] : OUTS.some((one) => asked[one]);
}

/**
 * 对外动作拦截的快速通道（规格 2026-11-27 §3.4）：用户的话明确要了这一样（"asked"）、明确说了不要（"declined"），
 * 还是说不上来（undefined，交给判断模型）。`what` 是 "push" / "tag" / "release" / "commit"。
 * 一句一句看，后说的压过先说的；「不要发版」连带收回跟着发版来的推送和打 tag（同 asksOf）。
 * 说不要只认点了这一样的否定句（「先别推」「不用提交」）；「不要改别的」不算。提交跟着「改东西」走（同 asksOf），
 * 只有说了「不用提交」才是 declined。`hasMakeWord` 同 asksOf。纯函数。
 */
export function saidAbout(texts, what, hasMakeWord) {
  const list = Array.isArray(texts) ? texts : [];
  if (what !== "commit" && !OUTS.includes(what)) return undefined;
  if (what === "commit" ? asksOf(list, hasMakeWord).commit : askedToRelease(list, what)) return "asked";
  // 最后一句提到这一样的话是否定句才算 declined：「先别推」以后又说了「都推」（规则认不出的要求），交给模型。
  const names = (text) => (what === "commit" ? COMMIT_WORD.test(text)
    : OUT_WORDS[what].test(text) || (what !== "release" && OUT_WORDS.release.test(text) && !OUTS.some((one) => one !== "release" && OUT_WORDS[one].test(text))));
  let last;
  for (const text of list) {
    for (const clause of clauses(text)) {
      if (clause.negated && OTHER.test(clause.text)) continue;
      if (!names(clause.text)) continue;
      if (clause.negated) last = "declined";
      else if (!clause.question) last = "said";
    }
  }
  return last === "declined" ? "declined" : undefined;
}

/** 这些话里用户要没要求过做东西 / 改东西（规则见 asksOf）。 */
export const askedToChange = (texts, hasMakeWord) => asksOf(texts, hasMakeWord).change;

/** 这些话里用户要没要求过提交：说过提交，或者要求改东西而没说不用提交（规则见 asksOf）。 */
export const askedToCommit = (texts, hasMakeWord) => asksOf(texts, hasMakeWord).commit;

// ---------------------------------------------------------------------------
// 被拦以后的回答。被拦的事分这几样（group）：push / tag / release（往外发）、commit、stash（把改动收起来）、
// write（改用户有改动的文件）。

// 打字回答里每一小句只能是这两种之一：一个单纯的「好」，或者被问的那件事的动作词（「发版」「推送吧」「提交」「收起来」）。
const GENERIC = /^(?:那就?|那)?\s*(?:好|好的|好吧|好呀|好啊|好嘞|行|行吧|行的|可以|可以的|可以呀|可以啊|可以吧|嗯|嗯嗯|嗯呢|是|是的|对|对的|要|要的|同意|确认|确认执行|没问题|就这样|照做|去吧|做吧|执行吧|ok|okay|yes|yep|yeah|y|sure|go ahead|do it|approved?|lgtm)\s*(?:吧|的|呀|啊|了|~|!|！)*$/i;
const ACTION_WORDS = {
  push: "推送|推上去|推到远端|推|push",
  tag: "打\\s*tag|打标签|打个\\s*tag|tag",
  release: "发版|发个版|发一版|发新版|发布|发出去|发|上线|部署|release|publish|ship it|ship|deploy",
  commit: "提交|commit",
  stash: "收起来|收起|收一下|收|stash|暂存|存起来",
  write: "修改|改掉|改回去|改回|改|写入|写|覆盖|edit|write|overwrite",
};
const PREFIX = "(?:那就?|就|好的?|行|可以|同意|确认|请|麻烦|直接|现在|那你|你)?\\s*(?:帮我|去)?\\s*";
const SUFFIX = "\\s*(?:一下)?\\s*(?:吧|啊|呀|了吧|就行|即可|好了|的)?\\s*(?:吧|!|！|~)?";
const ACTION = Object.fromEntries(Object.entries(ACTION_WORDS).map(([group, words]) => [group, new RegExp(`^${PREFIX}(?:${words})${SUFFIX}$`, "i")]));
// 卡片的选项里只要提到这一样就算（选项是 Bot 写的，用户点的是那一个）；「改动」「发给我看看」这类不算。
const PICK_WORDS = {
  push: /推送|推上去|推到|^推吧?$|\bpush/i,
  tag: /打\s*tag|打标签|\btag\b/i,
  release: /发版|发个版|发一版|发新版|发布|发出去|^发吧?$|发吧|可以发|同意发|确认发|上线|部署|\b(?:release|publish|ship|deploy)/i,
  commit: /提交|\bcommit/i,
  stash: /收起|stash|暂存|存起来/i,
  write: /修改|改掉|改回|改成|改吧|^改$|可以改|同意改|写入|覆盖|重写|写吧|\b(?:edit|write|overwrite)/i,
};
const PICK_GENERIC = /^(?:好|行|可以|同意|确认|是|对|嗯|要|没问题|就这样|照做|继续|ok|okay|yes|sure|go ahead|do it|approve|lgtm)/i;
const NOPE = /^\s*(?:不|没(?!问题|事)|no\b|nope|cancel)/i;

/** 一样被拦的事，被哪几样回答覆盖：要发版的回答也覆盖推送和打 tag。 */
const covers = (named, group) => named.has(group) || (named.has("release") && (group === "push" || group === "tag"));

/**
 * 打字的回答算不算对 `group` 这一样点了头。只认很短、每一小句都明确的说法：「好」「可以的」「嗯嗯」「要」，
 * 或者这一样的动作词（「发版」「推送吧」「提交」「收起来」）；说了别的动作词就只算那几样。有否定、是问句、
 * 有一小句认不出，都不算。`group` 不给就是对随便哪一样点头。
 */
export function saysYes(text, group) {
  const named = typedYes(text);
  if (named === undefined) return false;
  return named.size === 0 || group === undefined || covers(named, group);
}

/** 打字的回答是不是点头（规则见 saysYes）：不是返回 undefined；是的话返回它点名的那几样（一句单纯的「好」是空的）。 */
function typedYes(text) {
  const said = String(text ?? "").trim();
  if (said === "" || said.length > 200) return undefined;
  if (NEGATED.test(said) || KEEP.test(said) || /[？?]/.test(said) || NOPE.test(said)) return undefined;
  const parts = said.split(/[，,。！!；;\n、]+/).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > 4) return undefined;
  const named = new Set();
  for (const part of parts) {
    const groups = Object.keys(ACTION).filter((one) => ACTION[one].test(part));
    if (groups.length > 0) for (const one of groups) named.add(one);
    else if (!GENERIC.test(part)) return undefined;
  }
  return named;
}

/** 卡片上点的一个选项算不算对 `group` 点了头：没有否定、不是「保留 / 等等」、不是问句，提到了这一样或以「好 / 可以」开头。 */
export function picksYes(label, group) {
  const named = pickedYes(label);
  if (named === undefined) return false;
  return named.size === 0 || group === undefined || covers(named, group);
}

/** 点的选项是不是点头（规则见 picksYes）：不是返回 undefined；是的话返回它提到的那几样（「好」「可以」是空的）。 */
function pickedYes(label) {
  const said = String(label ?? "").trim();
  if (said === "" || said.length > 200) return undefined;
  if (NEGATED.test(said) || KEEP.test(said) || /[？?]\s*$/.test(said) || NOPE.test(said)) return undefined;
  const named = new Set(Object.keys(PICK_WORDS).filter((one) => PICK_WORDS[one].test(said)));
  if (named.size > 0) return named;
  return PICK_GENERIC.test(said) ? named : undefined;
}

// 问题里提到了哪几样（「要把文件收起来吗？」「要推送并发版吗？」）。「改动」是名词，不算要改。
const ASKED_WORDS = {
  push: /推送|推上|推到|\bpush/i,
  tag: /tag|标签/i,
  release: /发版|发布|发出去|发新版|发一版|上线|部署|\b(?:release|publish|ship|deploy)/i,
  commit: /提交|\bcommit/i,
  stash: /收起|收好|stash|暂存|存起来|放一边|挪开/i,
  write: /改(?!动)|写入|写回|覆盖|\b(?:edit|write|overwrite)/i,
};
/** 一个问题里提到的那几样。纯函数。 */
export const askedAbout = (question) => new Set(Object.keys(ASKED_WORDS).filter((one) => ASKED_WORDS[one].test(String(question ?? ""))));

// 问号后面不算话的东西：空白、表情（含肤色、变体选择符、连接符、旗帜、数字键帽）（SOFT），右括号和引号（CLOSE）。
// Markdown 的加粗 / 斜体 / 删除线记号只在成对包着的时候跳过（「**要推送吗？**」），单独一个（「foo?_」）不跳。
// 都从末尾一个字一个字往回看，不用 `[…]+$` 正则（一长串连接符时那样的正则要平方时间）。
const SOFT = /^[\s\p{Extended_Pictographic}\p{Emoji_Modifier}\u{FE0F}\u{200D}\u{20E3}\u{1F1E6}-\u{1F1FF}]$/u;
const CLOSE = /^[)）\]】"'”’」』]$/u;
const MARKS = ["***", "**", "*", "___", "__", "_", "~~"];
// 问完补的一段括号说明：「要推送吗？（推送后别人能看到）」。只认一行之内、不太长、括号配对的一段。
const ASIDE = /(?:（[^（）\n]{1,120}）|\([^()\n]{1,120}\))$/u;
// 一句话的边界：问的那一句从这里往后算。括号不是边界（「要发版（v1.2）吗？」），连着的问号算一个（「要发版吗？？」）。
const SENTENCE_END = /[。！!；;\n]|[？?]+|\.(?=\s)/g;

// 去掉末尾 `skip(字)` 为真的那些字（按码点往回看）。
function trimEnd(said, skip) {
  let end = said.length;
  while (end > 0) {
    const low = said.charCodeAt(end - 1);
    const size = low >= 0xdc00 && low <= 0xdfff && end >= 2 ? 2 : 1;
    const one = said.slice(end - size, end);
    // 数字键帽「1️⃣」：键帽符号连同前面的数字一起去掉。
    if (one === "\u20E3" && end >= 2 && /[0-9#*]/.test(said[end - 2] === "\uFE0F" ? said[end - 3] ?? "" : said[end - 2])) { end -= said[end - 2] === "\uFE0F" ? 3 : 2; continue; }
    if (!skip(one)) break;
    end -= size;
  }
  return said.slice(0, end);
}
const trimSoft = (said) => trimEnd(said, (one) => SOFT.test(one));
const trimTail = (said) => trimEnd(said, (one) => SOFT.test(one) || CLOSE.test(one));

// 末尾的强调记号（** / _ / ~~ …），前面同一行里有成对的开头才算：开头前面是行首、空白或标点，不是字母数字。
function closingMark(said) {
  const mark = MARKS.find((one) => said.endsWith(one));
  if (mark === undefined) return undefined;
  const line = said.slice(said.lastIndexOf("\n") + 1, said.length - mark.length);
  for (let at = line.indexOf(mark); at !== -1; at = line.indexOf(mark, at + 1)) {
    const before = at === 0 ? "" : line[at - 1];
    const after = line[at + mark.length] ?? "";
    if (!/[\p{L}\p{N}_*~]/u.test(before) && after !== "" && !/\s/.test(after) && after !== mark[0]) return mark;
  }
  return undefined;
}

// 结尾的问号是不是问句的问号：紧贴在英文标识符后面的 `?`（「写成 a?」「__init__?」「foo_bar?」）不算，
// 一个英文词后面的（「Should we push?」）、中文后面的算。
function questionMark(said) {
  if (!/[?？]$/.test(said)) return false;
  let from = said.length - 1;
  while (from > 0 && /[A-Za-z0-9_]/.test(said[from - 1])) from -= 1;
  const word = said.slice(from, said.length - 1);
  return word === "" || (!word.includes("_") && word.length >= 2 && /[A-Za-z]/.test(word));
}

/**
 * 一段话最后问用户的那一句：去掉代码块、行内代码和网址以后，最后一句以问号结尾。问号后面可以跟右括号、引号、
 * 成对的加粗之类的记号、表情，也可以再补一两段括号说明（「要推送吗？（推送后别人能看到）」）；说明前面不是问句就不算。
 * 返回问的那一句（从上一句的句号 / 问号之后到问号，不带后面的说明）；不是以问句结尾返回 ""。
 * 中间问过一句、网址里的 `?`、紧贴英文标识符的 `?` 都不算。纯函数。
 */
export function lastQuestion(text) {
  let said = String(text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/\b(?:https?|ftp|file):\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ");
  // 去掉末尾的表情和成对的强调记号；`close` 时右括号、引号也去掉。
  const bare = (one, close) => {
    let out = one;
    for (let round = 0; round < 6; round += 1) {
      out = close ? trimTail(out) : trimSoft(out);
      const mark = closingMark(out);
      if (mark === undefined) break;
      out = out.slice(0, -mark.length);
    }
    return out;
  };
  for (let round = 0; round < 3; round += 1) {
    const end = bare(said, true);
    // 括号里的话本身以问号结尾（「已推送（要看日志吗？）」）在这里就认了。
    if (questionMark(end)) {
      let from = 0;
      for (const match of end.replace(/[?？]+$/, "").matchAll(SENTENCE_END)) from = match.index + match[0].length;
      return end.slice(from).replace(/^[\s*_~]+/, "").trim();
    }
    // 说明外面也可以包着强调记号（「要推送吗？**（说明）**」）：去掉说明，再去掉它前面那半个记号。
    const tail = trimSoft(said);
    const near = tail.slice(-130);
    const wrap = MARKS.find((one) => tail.endsWith(one));
    if (ASIDE.test(near)) said = tail.slice(0, tail.length - ASIDE.exec(near)[0].length);
    else if (wrap !== undefined && ASIDE.test(near.slice(0, -wrap.length)) && tail.slice(0, tail.length - wrap.length - ASIDE.exec(near.slice(0, -wrap.length))[0].length).endsWith(wrap)) {
      said = tail.slice(0, tail.length - wrap.length - ASIDE.exec(near.slice(0, -wrap.length))[0].length - wrap.length);
    } else return "";
  }
  return "";
}

/** 一段话是不是以问用户结尾（规则见 lastQuestion）。纯函数。 */
export const endsOnQuestion = (text) => lastQuestion(text) !== "";

/**
 * ask_user 卡片的回答（qiao-bot 的 questionReply 拼的 JSON）里用户选了什么：[{ text, picked }]，picked 为 true
 * 是点的选项，false 是自己写的。不是卡片的回答（浏览器交接、视图回复、认不出的）返回 undefined。
 */
export function cardAnswer(text) {
  let body;
  try { body = JSON.parse(String(text ?? "")); } catch { return undefined; }
  if (body?.kind !== "answer_to_pending_question" || !Array.isArray(body.answers)) return undefined;
  const out = [];
  for (const answer of body.answers) {
    for (const label of Array.isArray(answer?.selected) ? answer.selected : []) if (typeof label === "string" && label.trim() !== "") out.push({ text: label.trim(), picked: true });
    if (typeof answer?.custom === "string" && answer.custom.trim() !== "") out.push({ text: answer.custom.trim(), picked: false });
  }
  return out.length === 0 ? undefined : out;
}

/** 卡片上的回答算不算对 `group` 点头：选项按 picksYes，自己写的按 saysYes；有一项不同意就都不算。 */
export function cardSaysYes(picks, group) {
  const named = cardYes(picks);
  return named !== undefined && (named.size === 0 || group === undefined || covers(named, group));
}

/** 卡片上的回答是不是点头：不是返回 undefined；是的话返回点名的那几样（只点了「好」是空的）。 */
function cardYes(picks) {
  const list = Array.isArray(picks) ? picks : [];
  if (list.length === 0) return undefined;
  const named = new Set();
  for (const pick of list) {
    const one = pick.picked ? pickedYes(pick.text) : typedYes(pick.text);
    if (one === undefined) return undefined;
    for (const group of one) named.add(group);
  }
  return named;
}

/** 卡片回答（questionReply 的 JSON）里问的是什么：问题和补充说明连起来；认不出返回 ""。 */
export function cardQuestion(text) {
  let body;
  try { body = JSON.parse(String(text ?? "")); } catch { return ""; }
  return (Array.isArray(body?.questions) ? body.questions : []).map((one) => [one?.question, one?.detail].filter((part) => typeof part === "string").join(" ")).join("\n");
}

/** 卡片上的回答当作「这件事里用户说过的话」时的样子：选的和写的文字。 */
export const pickWords = (picks) => (Array.isArray(picks) ? picks : []).map((pick) => pick.text).filter(Boolean);

/**
 * 每个会话里被拦的事（可以有好几件）和用户点过头的事。只认 Bot 问过以后的回答：卡片的回答本身就是对问题的回答；
 * 打字的回答要 Bot 被拦以后说的最后一段话以问用户结尾（endsOnQuestion）。点头只放行被拦的那一样、那一个对象，
 * 而且只在同一件事（`task`）里、ASKED_MS 之内。纯内存。
 * 点名了动作的点头（「推送吧」、选项「提交」）放行在等的事里那几样；一句泛泛的「好」只放行问题里提到的那几样
 * （先看问的那一句，没点名再看整段；打字的看 Bot 最后问的那段话，卡片看卡片上的问题），都没提时只在等着的
 * 只有一件时放行它：推送被拦了 Bot 没问、接着 stash 被拦、Bot 问「要把文件收起来吗？」，用户回「好」，只放行 stash；
 * 问「要我继续吗？」回「好」，两件都不放行。卡片在一件事被拦以前就发出的，不放行那一件。
 * 回答离 Bot 问的时候（被拦、或被拦以后它最后说话的时候；卡片可以由调用的一方说迟没迟）超过 `idle`，不算点头，
 * 在等的事也结掉：Bot 再做会再被拦，再问一次（`late(sid)` 说上一个回答是不是因为太迟没算）。
 * 每件事：{ kind, key, group, task }；group 见上面（push / tag / release / commit / stash / write）。
 */
export function consentBook({ now = () => Date.now(), ttl = ASKED_MS, idle = ANSWER_IDLE_MS, max = 500 } = {}) {
  const pending = new Map();
  const grants = new Map();
  const asked = new Map();
  // sid → 被拦以后会话最后动的时候（被拦、Bot 说话）。
  const moved = new Map();
  // 上一个回答因为太迟没算的会话：sid → { at, tasks }（那时在等的事是哪几件事里的）。只管 `idle` 这么久。
  const lateOnes = new Map();
  const bound = (map) => { if (map.size > max) map.delete(map.keys().next().value); };
  const live = (sid) => {
    const list = (grants.get(sid) ?? []).filter((grant) => now() - grant.at < ttl);
    if (list.length === 0) grants.delete(sid); else grants.set(sid, list);
    return list;
  };
  // 问题：sid → Bot 问用户的那段话。
  const questions = new Map();
  const stale = (sid) => moved.has(sid) && now() - moved.get(sid) > idle;
  // 一句泛泛的「好」放行哪几件：问的那一句（lastQuestion）里点了名的；那一句没点名就看整段话；整段也没点名，
  // 只在等着的只有一件时放行那一件，等着好几件就都不放行（让 Bot 问清楚是哪一件）。
  const aboutOf = (question, waiting) => {
    const text = String(question ?? "");
    for (const part of [lastQuestion(text), text]) {
      const about = askedAbout(part);
      if (about.size > 0) return waiting.filter((item) => covers(about, item.group));
    }
    return waiting.length === 1 ? waiting : [];
  };
  // `askedAt`：卡片发出的时候。卡片在一件事被拦以前就发出了，它问的不是这件事，不放行它。
  const settle = (sid, named, question, late = false, askedAt) => {
    const waiting = pending.get(sid) ?? [];
    pending.delete(sid);
    asked.delete(sid);
    questions.delete(sid);
    moved.delete(sid);
    if (late) lateOnes.set(sid, { at: now(), tasks: new Set(waiting.map((item) => item.task)) }); else lateOnes.delete(sid);
    if (lateOnes.size > max) lateOnes.delete(lateOnes.keys().next().value);
    if (named === undefined || late) return [];
    const askedOn = typeof askedAt === "number" ? waiting.filter((item) => typeof item.at !== "number" || item.at <= askedAt) : waiting;
    const given = named.size > 0 ? askedOn.filter((item) => covers(named, item.group)) : aboutOf(question, askedOn);
    if (given.length === 0) return [];
    const at = now();
    grants.set(sid, [...live(sid), ...given.map((item) => ({ ...item, at }))].slice(-24));
    bound(grants);
    return given;
  };
  return {
    /** 拦下了一件，等用户回答。同一样、同一个对象、同一件事只记一次。 */
    stopped(sid, item) {
      if (sid === undefined) return;
      const same = (one) => one.kind === item.kind && one.group === item.group && JSON.stringify(one.key) === JSON.stringify(item.key) && one.task === item.task;
      // 同一件又被拦一次：还算最早被拦的时候（那以后发出的卡片问的就是它）。
      const before = (pending.get(sid) ?? []).find(same);
      pending.set(sid, [...(pending.get(sid) ?? []).filter((one) => !same(one)), { ...item, at: before?.at ?? now() }].slice(-8));
      asked.set(sid, false);
      moved.set(sid, now());
      lateOnes.delete(sid);
      bound(pending);
      bound(asked);
      bound(moved);
    },
    /** Bot 在这个会话里说了一段话：被拦以后它最后说的那段问了用户没有。 */
    botSaid(sid, text) {
      if (!pending.has(sid)) return;
      const asks = endsOnQuestion(text);
      asked.set(sid, asks);
      moved.set(sid, now());
      if (asks) questions.set(sid, String(text)); else questions.delete(sid);
      bound(questions);
    },
    /** 有没有在等用户回答；等着的时候 Bot 问过没有。 */
    waiting: (sid) => pending.has(sid),
    asked: (sid) => pending.has(sid) && asked.get(sid) === true,
    /** 用户打字回了一句。Bot 没问过就不当回答（返回 undefined）；否则按 saysYes 结掉在等的事，返回点了头的那几件。 */
    typed(sid, text) {
      if (!pending.has(sid) || asked.get(sid) !== true) return undefined;
      return settle(sid, typedYes(text), questions.get(sid), stale(sid));
    },
    /**
     * 用户回答了卡片（cardAnswer 的结果，`question` 是卡片上的问题）。返回点了头的那几件；没有在等的事返回 undefined。
     * `late`：调用的一方知道卡片什么时候发出的，说这个回答迟没迟；不给就按这里记的会话最后动的时候算。
     * `askedAt`：卡片发出的时候（和这里的时钟一样）；在它以后才被拦的事不放行。
     */
    card(sid, picks, question, { late, askedAt } = {}) {
      if (!pending.has(sid)) return undefined;
      return settle(sid, cardYes(picks), question, typeof late === "boolean" ? late : stale(sid), askedAt);
    },
    /**
     * 这个会话上一个回答是不是因为离问的时候太久没算：再被拦时告诉 Bot 重新问（先看这个，再记 stopped，stopped 会清掉它）。
     * 只在迟到的回答之后 `idle` 之内、同一件事（`task`，不给就不看）里算。
     */
    late(sid, task) {
      const one = lateOnes.get(sid);
      if (one === undefined) return false;
      if (now() - one.at > idle) { lateOnes.delete(sid); return false; }
      // 换了一件事：那个迟到的回答和这件无关。
      return task === undefined || one.tasks.size === 0 || one.tasks.has(task);
    },
    /** 这一件用户点过头没有：同一类（kind）、`match(key)` 认这个对象、同一件事。 */
    granted(sid, { kind, task, match = () => true }) {
      return live(sid).some((grant) => grant.kind === kind && grant.task === task && match(grant.key));
    },
    grants: (sid) => live(sid),
  };
}
