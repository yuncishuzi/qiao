/**
 * 电脑操作的指针和气泡（Qiao 自己画，壳里的 pointer_overlay.go）。
 *
 * 这里只管把事件送到壳：
 * - op：dsh-cua 的 cua/operation-prepare（一个输入马上要发出去：哪个窗口、窗口里哪个点、点击还是移动还是拖动）。
 *   不等任何东西，送完就走，输入不会因为指针慢一拍。
 * - say：desktop 每一步之前的一句话（点「发送」、输入「谢谢」、画第 2 条）。
 *   这个会话还没在这个窗口里指过位置时（纯键盘的流程），带上窗口中间偏上的一点，指针才有地方出现。
 * - think：模型开始新的一步（这一轮里动过电脑才发）。
 * - done：这一轮结束。
 *
 * 指针按 Agent 的 id 区分（dsh-cua 的 sessionId 就是 execution.agent.id）；think / done 来自会话事件，
 * 带的是会话 id，经 link（每次工具调用时记下 Agent ↔ 会话）对过去。
 *
 * 壳没给地址（正式版、Windows）就什么都不做。送不出去也不报错：指针只是给人看的。
 */

import { windowNarration } from "./window.js";

const MAX_TEXT = 60;
// 做完时气泡里放模型回复的开头（壳那边最多显示三行）。
const DONE_TEXT = 72;

/** 一句话里的用户内容截短，气泡一行放得下。 */
export function clipText(text, max = MAX_TEXT) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

const KEY_NAMES = { return: "回车", enter: "回车", escape: "Esc", esc: "Esc", tab: "Tab", space: "空格", delete: "删除", backspace: "删除", up: "↑", down: "↓", left: "←", right: "→", pageup: "PageUp", pagedown: "PageDown", home: "Home", end: "End" };
const MOD_NAMES = { cmd: "⌘", command: "⌘", ctrl: "⌃", control: "⌃", alt: "⌥", option: "⌥", shift: "⇧", fn: "fn " };

/** 快捷键念出来：⌘L、⇧⌘S、回车。 */
export function keyLabel(key, modifiers = []) {
  const k = String(key ?? "");
  const name = KEY_NAMES[k.toLowerCase()] ?? (k.length === 1 ? k.toUpperCase() : k);
  const order = ["⌃", "⌥", "⇧", "⌘", "fn "];
  const mods = [...new Set(modifiers.map((m) => MOD_NAMES[String(m).toLowerCase()] ?? ""))].filter(Boolean).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return `${mods.join("")}${name}`;
}

/**
 * desktop 一条指令念成一句话。
 * @param c - commands.js 解析出的指令
 * @param nameOf - 编号（#37）换成控件名字；没有名字时回 null
 * @param draw - 这一批里第几条 draw、一共几条（只对 draw 有用）
 */
export function narrate(c, nameOf = () => null, draw = null) {
  const target = (t) => {
    if (!t) return "";
    // 没有名字的（编号点的、游戏里的块）只说动作，不说「这个控件」（12-19 用户：指针上不用显示）。
    if (t.ref !== undefined) return nameOf(t.ref) ?? "";
    // 点坐标（click @x,y、@x,y 放大图）：坐标不给用户看（12-19 用户），只说「点」。
    if (/^@\s*-?\d/.test(String(t.name ?? ""))) return "";
    return t.name ?? t.text ?? "";
  };
  const q = (s) => (String(s ?? "").trim() ? `「${clipText(s, 24)}」` : "");
  switch (c?.verb) {
    case "find":
    case "click":
      // 没有具体目标（点坐标、点块）：不说话，不出气泡（用户 12-19：只显示一个「点」字没用）。
      return q(target(c.target)) ? `点${q(target(c.target))}` : "";
    case "submit":
      return `点${q(target(c.target))}提交`;
    case "fill":
      return target(c.target) ? `在${q(target(c.target))}里填${q(c.value)}` : `填${q(c.value)}`;
    case "check":
      return `勾上${q(target(c.target))}`;
    case "uncheck":
      return `取消勾选${q(target(c.target))}`;
    case "menu":
      return `菜单：${clipText((c.path ?? []).join(" › "), 40)}`;
    case "key":
      return `按 ${keyLabel(c.key, c.modifiers)}`;
    case "type":
    case "paste":
      return `输入${q(c.text)}`;
    case "expect":
    case "wait":
      // 等待不出字，气泡留着上一句（12-21 用户：等多久、等哪几个字，用户不需要知道）。
      return "";
    case "refresh":
      return "看一眼界面";
    case "canvas":
      return "找画布";
    case "draw":
      return draw && draw.total > 1 ? `画画（第 ${draw.index} 笔，共 ${draw.total} 笔）` : "画画";
    case "repeat":
      return `反复${clipText((c.steps ?? []).map((s) => (s.verb === "key" ? `按 ${keyLabel(s.key, s.modifiers)}` : `点${q(target(s.target))}`)).join(" / "), 36)}`;
    case "window":
      return windowNarration(c.action);
    default:
      return "";
  }
}

/** 气泡开头的小图标（壳的页面里的名字）：点、键盘、画、看。 */
export function iconOf(c) {
  switch (c?.verb) {
    case "fill":
    case "type":
    case "paste":
    case "key":
    case "repeat":
      return "key";
    case "draw":
    case "canvas":
      return "pen";
    case "expect":
    case "wait":
    case "refresh":
      return "look";
    default:
      return "click";
  }
}

/** dsh-cua 的键盘输入（不经 desktop 时）念成一句话。 */
/**
 * 做完时气泡里那句：模型最后回复的开头，去掉 Markdown 的记号（代码块、图片、链接地址、强调、标题、引用、表格线、列表头），
 * 空白并成一个空格（12-18 用户：完成了直接在指针气泡里显示）。
 */
export function doneText(reply) {
  const t = String(reply ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-+*]|\d+[.)])\s+/gm, "")
    .replace(/[*_`|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return t ? clipText(t, DONE_TEXT) : "";
}

export function narrateInput(input) {
  if (input?.type === "text") return `输入「${clipText(input.text, 24)}」`;
  if (input?.type === "key" && input.direction !== "up") return `按 ${keyLabel(input.key, input.modifiers ?? [])}`;
  return "";
}

/**
 * @param options.api - 壳给的地址（QIAO_POINTER_API）；没有就返回什么都不做的对象
 * @param options.token - QIAO_POINTER_TOKEN
 * @param options.fetchImpl - 测试换掉
 */
export function createPointer({ api, token, fetchImpl = globalThis.fetch, log = () => {}, openingMs = 25_000 } = {}) {
  const on = Boolean(api && token && typeof fetchImpl === "function");
  const queue = [];
  let flushing = false;
  let failures = 0;
  let sentOnce = false;
  const placed = new Map(); // session → 最近一次指过位置的窗口
  const active = new Set(); // 这一轮动过电脑的 Agent
  const agentsOf = new Map(); // 会话 id → 这个会话里的 Agent id
  const sessionOf = new Map(); // Agent id → 会话 id
  // 消息一到先打开应用时先出来的指针（index.js，按会话 id）：desktop 动手（这个会话的 Agent 发了第一个指针事件）就交给它，
  // 不再动；没人接手的，这一轮结束或 openingMs 后收起来（不说「做完了」：什么都还没做）。
  const openings = new Map(); // 会话 id → { handed, timer }

  async function flush() {
    if (flushing) return;
    flushing = true;
    try {
      while (queue.length && failures < 5) {
        // 一次送完攒下的；画画时一串移动只留最后几个也行，但壳那边自己会丢旧的，这里原样送。
        const batch = queue.splice(0, 200);
        try {
          const res = await fetchImpl(api, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(batch) });
          if (res && res.ok) {
            if (!sentOnce) { sentOnce = true; log(`pointer: first ${batch.length} event(s) reached the app (${batch.map((e) => e.kind).join(",")})`); }
            failures = 0;
          } else {
            failures += 1;
            log(`pointer: the app answered ${res?.status}`);
          }
        } catch (error) {
          failures += 1;
          if (failures === 1) log(`pointer: cannot reach the app: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      // 壳连不上（重启中）：丢掉攒下的，过一会儿再试。
      if (failures >= 5) {
        queue.length = 0;
        setTimeout(() => { failures = 0; }, 10_000).unref?.();
      }
    } finally {
      flushing = false;
    }
  }
  const lastSay = new Map(); // Agent → 最近一句话和时间：desktop 说过「输入「谢谢」」，dsh-cua 的键盘事件不再说一遍
  function send(event) {
    if (!on) return;
    if (event.kind === "say" && event.x === undefined) {
      const last = lastSay.get(event.session);
      if (last && last.text === event.text && Date.now() - last.at < 3000) return;
    }
    if (event.kind === "say") lastSay.set(event.session, { text: event.text, at: Date.now() });
    queue.push(event);
    if (queue.length > 400) queue.splice(0, queue.length - 400);
    queueMicrotask(() => { void flush(); });
  }

  const handOver = (agentId) => {
    const s = sessionOf.get(agentId);
    const o = s === undefined ? undefined : openings.get(s);
    if (!o || o.handed) return;
    o.handed = true;
    clearTimeout(o.timer);
    active.delete(s);
  };
  // 快捷输入说到一半先出的「正在打开」（opening 的 yields）：别的会话的提前打开直接接过去，不当作「别的会话正在用电脑」。
  const yielding = (id) => {
    const o = openings.get(id);
    return Boolean(o?.yields && !o.handed);
  };
  // 接过去时不发 hide：壳认谁发的 op 就跟谁，指针原地换主人，不闪一下。
  const dropOpening = (id) => {
    const o = openings.get(id);
    if (o) clearTimeout(o.timer);
    openings.delete(id);
    active.delete(id);
  };
  // seq：哪条消息的（index.js 的第几条）。给了就只收那条的：消息 A 在停顿时被 B 取代，A 收尾时别把 B 刚出来的指针收掉（12-18 审查）。
  const closeOpening = (sessionId, seq) => {
    const o = openings.get(sessionId);
    if (!o || (seq !== undefined && o.seq !== seq)) return;
    clearTimeout(o.timer);
    openings.delete(sessionId);
    if (o.handed || !active.has(sessionId)) return;
    active.delete(sessionId);
    send({ kind: "hide", session: sessionId });
  };

  return {
    on,
    /** cua/operation-prepare */
    prepare({ sessionId, windowId, input }) {
      if (!on || !sessionId) return;
      handOver(sessionId);
      active.add(sessionId);
      if (input?.type === "pointer" && windowId !== undefined && Number.isFinite(input.x) && Number.isFinite(input.y)) {
        const g = input.gesture ?? {};
        placed.set(sessionId, String(windowId));
        send({
          kind: "op", session: sessionId, window: String(windowId), x: input.x, y: input.y, gesture: g.kind ?? "move",
          ...(g.kind === "drag" && Number.isFinite(g.toX) && Number.isFinite(g.toY) ? { toX: g.toX, toY: g.toY } : {}),
        });
        return;
      }
      const phase = lastSay.get(sessionId);
      if (input?.type === "key" && phase && ["先试一下","准备好了"].includes(phase.text) && Date.now()-phase.at<900) return;
      const text = narrateInput(input);
      if (text) send({ kind: "say", session: sessionId, text, icon: "key" });
    },
    /**
     * desktop 的一句话。where：{ window, w, h }（窗口 id 和大小）；这个会话还没在这个窗口指过位置时，指针先到窗口中间偏上。
     */
    say(sessionId, text, where = null, icon = "click") {
      if (!on || !sessionId || !text) return;
      handOver(sessionId);
      active.add(sessionId);
      const event = { kind: "say", session: sessionId, text: clipText(text), icon };
      if (where?.window && where.w > 0 && where.h > 0 && placed.get(sessionId) !== String(where.window)) {
        placed.set(sessionId, String(where.window));
        Object.assign(event, { window: String(where.window), x: Math.round(where.w / 2), y: Math.round(where.h * 0.42), gesture: "move" });
      }
      send(event);
    },
    /**
     * desktop 按控件（AXPress，不经过坐标，dsh 不发 prepare）之前，用控件的位置指一下。
     * where：{ window }；x, y：窗口里的位置（点）。
     */
    point(sessionId, where, x, y, gesture = "click") {
      if (!on || !sessionId || !where?.window || !Number.isFinite(x) || !Number.isFinite(y)) return;
      handOver(sessionId);
      active.add(sessionId);
      placed.set(sessionId, String(where.window));
      send({ kind: "op", session: sessionId, window: String(where.window), x: Math.round(x), y: Math.round(y), gesture });
    },
    /** 工具调用时记下这个 Agent 属于哪个会话。 */
    link(agentId, sessionId) {
      if (!on || !agentId || !sessionId) return;
      sessionOf.set(agentId, sessionId);
      let set = agentsOf.get(sessionId);
      if (!set) agentsOf.set(sessionId, (set = new Set()));
      set.add(agentId);
    },
    /** 模型开始新的一步（会话 id）：这一轮动过电脑的 Agent 显示「在想下一步」。 */
    think(sessionId) {
      if (!on) return;
      for (const id of new Set([sessionId, ...(agentsOf.get(sessionId) ?? [])])) if (active.has(id)) send({ kind: "think", session: id });
    },
    /**
     * 消息一到先打开应用（index.js）：指针到 where 窗口（{ window, w, h }）中间偏上（给了 at 就到 at：窗口里的坐标，可以在窗口外，
     * 比如快捷输入框上方），气泡写 text（带转圈的点；不给是「在看」）。
     * 先在用户正看着的窗口里「正在打开 X」，开好了再到 X 的窗口里。desktop 动手以后不再动它。
     * seq：第几条消息（closeOpening 用）。回 true：指针真出来了。
     * yields：快捷输入说到一半先出的（会话还没建，sessionId 是 quick:<请求 id>）：之后别的会话的提前打开可以直接接过去。
     */
    opening(sessionId, where, text = "", seq, { yields = false } = {}) {
      if (!on || !sessionId || !where?.window || !(where.w > 0) || !(where.h > 0)) return false;
      let o = openings.get(sessionId);
      if (o?.handed) return false; // 先看这个：不出的话别把别人的丢了（12-18 复审）
      // 别的会话（子 Agent 也有自己的会话）正在用电脑：不出（壳认任何会话的 op 接管，指针会从它正点着的地方被抢走，12-18 审查）。
      // 快捷输入说到一半先出的「正在打开」不算：接过来（这句话的会话建好了，或者又说了一句）。
      const others = [...active].filter((id) => id !== sessionId && sessionOf.get(id) !== sessionId);
      if (others.some((id) => !yielding(id))) return false;
      for (const id of others) dropOpening(id);
      if (!o) openings.set(sessionId, (o = { handed: false, timer: null }));
      o.seq = seq;
      o.yields = yields;
      clearTimeout(o.timer);
      o.timer = setTimeout(() => closeOpening(sessionId, seq), openingMs);
      o.timer.unref?.();
      active.add(sessionId);
      const x = Number.isFinite(where.at?.x) ? where.at.x : where.w / 2;
      const y = Number.isFinite(where.at?.y) ? where.at.y : where.h * 0.42;
      send({ kind: "op", session: sessionId, window: String(where.window), x: Math.round(x), y: Math.round(y), gesture: "move" });
      send({ kind: "think", session: sessionId, ...(text ? { text: clipText(text) } : {}) });
      return true;
    },
    /** 提前打开最后没开（答案晚到、用户又发了一条）：先出来的指针收起来。 */
    closeOpening,
    /** 一轮结束（会话 id）。text：怎么结束的（「停下了」「没做成」），不给就是「做完了」；icon：stopped / failed。 */
    done(sessionId, text = "", icon = "") {
      if (!on) return;
      closeOpening(sessionId);
      for (const id of new Set([sessionId, ...(agentsOf.get(sessionId) ?? [])])) {
        if (!active.has(id)) continue;
        lastSay.delete(id);
        active.delete(id);
        placed.delete(id);
        send({ kind: "done", session: id, ...(text ? { text } : {}), ...(icon ? { icon } : {}) });
      }
    },
  };
}
