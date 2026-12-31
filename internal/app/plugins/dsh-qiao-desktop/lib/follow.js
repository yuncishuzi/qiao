/**
 * 快捷输入的新一句话接着上一件事的会话做，还是新开一个会话（用户 12-18：同一个会话里上一件事的记录、截图会拖慢、带偏
 * 不相干的新任务；但「重新在 Safari 中实现一遍」这种话离了上一件事就看不懂）。
 *
 * 先问决策模型（lib/decide.js，约 0.2 秒）；没 key、超时、出错时按话里有没有指代、接续的词判断。
 * 判错成新开比判错成接着做糟（接着说的话离了上下文就做不对；多带上下文只是慢一点），所以拿不准偏向接着做。
 */

/** 上一件事做完超过这么久，新的一句一律新开，不问。 */
export const RELATE_MS = 30 * 60_000;
/**
 * 决策模型给「接着上一件」的概率到这个就接着做。离线对照（12-18，dm-follow-bench）：本机 Agent 会话里抽的 110 对真实的
 * 「上一件 → 下一句」（人工标：接着 55 / 新开 35 / 都行 20）+ 66 条合成（各种用户）+ 两批问法定下来以后才写的留出
 * 53 条：0.1 时该接着的 120 条漏 5 条（多是话里只说动作、要发要改的东西没说是哪个），新开的 86 条错接 0 条；新开里
 * 最高 0.043。0.05 少漏 1 条但离新开太近。判断 p50 190 ms、p90 210 ms。只按词判：漏 77 条、错接 5 条。
 */
export const FOLLOW_MIN = 0.1;
/** 问不到决策模型时：上一件做完不到这么久，话里又有指代、接续的词，才接着做。 */
export const FALLBACK_MS = 5 * 60_000;
/** 只记最近几句上一件事里的话（问决策模型时带上）。 */
export const ASKS_KEPT = 3;

/** 指代上一件事、让它重做 / 接着做 / 改一改的说法（问不到决策模型时用）。 */
const FOLLOW_WORDS = /它|这个|那个|这些|那些|这[几两三四五六]|那[几两三四五六]|这篇|那篇|这张|那张|这条|那条|这份|那份|这里|那里|刚才|刚刚|上面|上一|前面|重新|再来|再做|再试|再发|再弄|再搞|再找|再查|再搜|再画|再打开|再一遍|再.{0,4}一[遍次]|一遍|继续|接着|改成|换成|改为|换个|换一|撤销|撤回|算了|不对|不是这|同样|一样的|也这样|照这样|结果呢|好了没|做完了吗/;
/** 很短的话（「好」「发吧」「取消」「对」）多半是接着上一件说的。 */
const SHORT = 4;

/** 问不到决策模型时的判断。 */
export function followByWords(text) {
  const t = String(text ?? "").trim();
  if (!t) return false;
  if ([...t].length <= SHORT) return true;
  return FOLLOW_WORDS.test(t);
}

const clip = (s, n) => {
  const v = String(s ?? "").replace(/\s+/g, " ").trim();
  return [...v].length > n ? `${[...v].slice(0, n).join("")}…` : v;
};

/** 发给决策模型的问题。asks：上一件事里用户说过的话（旧 → 新）；reply：上一件事最后的回复。 */
export function followQuestion({ asks = [], reply = "", text = "", minutes = 0 }) {
  const state = {
    task: "用户用快捷输入框让电脑操作 Agent 在电脑上做事。上一件事已经做完，用户又说了一句新的。",
    previous_requests: asks.slice(-ASKS_KEPT).map((a) => clip(a, 300)),
    ...(reply ? { previous_result: clip(reply, 400) } : {}),
    minutes_since_previous: Math.max(0, Math.round(minutes)),
    new_request: clip(text, 600),
  };
  const instructions = [
    "新的这句话要不要接着上一件事做（同一个会话，Agent 看得到上一件事做了什么）？",
    "接着做：离了上一件事就看不懂或做不对——",
    "1. 指代上一件事里的东西（它、他、这个、那篇文章、刚才的文件、那个人）；",
    "2. 话里缺了在哪儿做、对谁做、对什么做（要发的、要改的、要处理的东西没说是哪个，只说了动作），要从上一件事补上（「在左侧画一条龙」是在同一块画布上，「帮我回一句」是回同一个群，「回到首页」是同一个网站，「订这个」「打开第一个」是上一件事找到的那个）；",
    "3. 省略的说法（「gpt 呢」「下午的呢」「deepseek呢？」是拿上一件事的问题换个对象再问一遍；「试试」「开始吧」「可以了」「好了吗」「发吧」是对上一件事说的）；",
    "4. 让上一件事重做、换个应用或方式再做一次、改一改、撤销、继续、补充、纠正，回答上一件事里 Agent 的提问，或者是同一个任务的下一步。",
    "新开：自己就说清楚了在哪个应用、对谁、做什么，不靠上一件事也能做好的另一件事，哪怕用的是同一个应用、同一个网站（又打开微信给另一个人发别的消息、换个话题查资料、打开别的应用）。",
    "拿不准就选接着做。",
  ].join("\n");
  return {
    state,
    questions: {
      follow: {
        type: "noul",
        instructions,
        criteria: { true: "接着上一件事做", false: "新的一件事，新开" },
      },
    },
  };
}

/**
 * @param decide - lib/decide.js 的 ask；没有就只按词判断。
 * @param yesOf - lib/decide.js 的 yesOf。
 * @returns `judge({ asks, reply, text, endedAt, now, signal }) → { follow, by, p? }`：
 *   by 是 "time"（太久了）、"dm"（决策模型）或 "words"（问不到决策模型）。
 */
export function createFollowJudge({ decide, yesOf, min = FOLLOW_MIN }) {
  return async function judge({ asks, reply, text, endedAt, now, signal }) {
    const since = now - endedAt;
    if (!(endedAt > 0) || since >= RELATE_MS) return { follow: false, by: "time" };
    if (decide) {
      const q = followQuestion({ asks, reply, text, minutes: since / 60_000 });
      const got = await decide(q.state, q.questions, signal).catch((error) => {
        if (signal?.aborted) throw error;
        return null;
      });
      const p = got ? yesOf(got.answers?.follow) : undefined;
      if (typeof p === "number") return { follow: p >= min, by: "dm", p };
    }
    return { follow: since < FALLBACK_MS && followByWords(text), by: "words" };
  };
}
