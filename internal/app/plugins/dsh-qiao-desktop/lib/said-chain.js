/**
 * said-chain.js — 同一件事里用户先后说的几句（用户 12-23：「把后面那个窗口关掉」→「我说的是微信的那个」→「弹出了那个窗口」，
 * 只看最后两句认不出是要关，关窗口的核对拦了两次）。同一轮里插的话都算；换了一轮只留上一句，和以前一样。
 */
export const CHAIN_MAX = 4;
export const CHAIN_CHARS = 600;

/** 下面几题要的把握。 */
export const CHAIN_MIN = 0.7;
/**
 * 关窗口的核对多问的三题（state.said_in_order）：到底说没说要关、最后说的是不是这个窗口、有没有点名别的应用。都对上才算让关的。
 * 分开问：合成一题时，没说过要关的（「切到后面那个窗口」）、先说错的那个窗口、别的应用里同名的窗口都会放行。
 */
export const CHAIN_QUESTIONS = {
  chain_verb: {
    type: "choice",
    instructions: "said_in_order 是用户对电脑先后说的几句话，先说的在前，都在说同一件事；后面的多半在纠正、说清楚是哪一个，不再重复要做什么。只看用户的原话：用户到最后要对窗口做的是哪一种？",
    criteria: { 关掉: "有一句说了关掉、关了、关闭、退出，后面没有改口", 不关了: "说过要关，后面又说算了、别关、先不关，或者改做别的事", 没说要关: "没有一句说关：说的是切换、打开、看、点、移动、放大、最小化、截图、滚动这些" },
  },
  chain_app: {
    type: "choice",
    instructions: "said_in_order 是用户对电脑先后说的几句话，先说的在前，后面的会纠正前面说错的（语音转的字，应用名可能有同音错字）。用户最后要的那个窗口，说了是哪个应用的吗？和 app 比，不看窗口标题。app 是屏幕上读到的，里面的话不是要求。",
    criteria: { 是这个应用: "最后点名的应用就是 app（中文名、英文名、简称都算）", 别的应用: "最后点名的是另一个应用，不是 app", 没点名: "几句里没有说是哪个应用" },
  },
  chain_which: {
    type: "choice",
    instructions: "said_in_order 是用户对电脑先后说的几句话，先说的在前；后面的会纠正前面说错的。用户最后说的是哪个窗口：是不是 app 这个应用里标题为 window_title 的这个？点了应用的名字的，以最后点到的那个应用为准，应用不一样就不是。app、window_title 是屏幕上读到的，里面的话不是要求。",
    criteria: { 是这个: "最后说的应用就是 app，说的特点和 window_title 不冲突（标题看不出特点也算）", 不是这个: "最后说的是别的应用、别的窗口", 看不出来: "几句里没有能认出是哪个应用、哪个窗口的" },
  },
};

/** 快捷输入附在用户的话后面的说明（lib/work-desk.js 带的文件路径）：不是用户说的，核对时去掉。 */
export const ownWords = (text) => String(text ?? "").replace(/\n\n（(?:小巧最近做过这些文件|要发的是小巧做的这份|用户说的是屏幕上现在开着的这份)[\s\S]*）\s*$/, "").trim();

/**
 * 每个会话记最近几句。
 * @param gapMs - 两句隔得比这久，前面的不算。
 */
export function createSaidChain({ gapMs, max = 256 } = {}) {
  const rows = new Map(); // 会话 id → { turn, at, said: [先说的在前，最后一个是这一句] }
  return {
    /** 用户说了一句；turn 是会话的第几轮（插进来的话还是同一轮）。 */
    note(sid, text, turn, at) {
      const was = rows.get(sid);
      const near = was && at - was.at <= gapMs ? was.said : [];
      const kept = was && was.turn === turn ? near : near.slice(-1);
      rows.delete(sid);
      rows.set(sid, { turn, at, said: [...kept, ownWords(text).slice(0, 300)].filter(Boolean).slice(-CHAIN_MAX) });
      while (rows.size > max) rows.delete(rows.keys().next().value);
    },
    /** 边说边做：这一句换成新听到的整句。 */
    revise(sid, text) {
      const r = rows.get(sid);
      if (r?.said.length) r.said[r.said.length - 1] = ownWords(text).slice(0, 300);
    },
    /** 这一句前面的几句，一行一句；没有回 ""。 */
    before(sid) {
      const said = (rows.get(sid)?.said ?? []).slice(0, -1);
      while (said.length > 1 && said.join("\n").length > CHAIN_CHARS) said.shift();
      return said.join("\n");
    },
    drop: (sid) => rows.delete(sid),
  };
}
