/**
 * 识字小程序的进程（视觉层，仓库 cmd/qiao-see，Mac、Windows 同一份 Go 程序）：第一次要用时起一个常驻的子进程，
 * 一行 JSON 问、一行 JSON 答，空闲 5 分钟退出。出了任何问题（没 Go、编译失败、没模型、进程崩了、超时）都当这次没读到，
 * desktop 照旧用控件树和截图。
 *
 * 开发版：按源码的内容编译一次（go build），存在 `$DSH_HOME/qiao-desktop/bin/qiao-see-<源码指纹>`，源码改了才重编；
 * 给了 bin（QIAO_SEE_BIN，别处编好的）就直接用。正式版要随运行时组件带编译好的程序和模型（设计稿 §4.1）。
 *
 * 给了 decode（sharp 把截图解成 RGB）就由这边解码，像素跟在请求那一行后面从管道送过去：比小程序自己解 WebP 快一倍多
 * （1497×1120 的截图 10 ms 对 24 ms）。解不了就只给路径，小程序自己读。
 *
 * 截一块（region，12-19，用户：每步约 0.55 秒，截图约 200 ms 是最大的一块）：小程序自己按窗口号截窗口里的一块，就地认块、
 * 识字、算指纹，要了像素的话 JSON 那一行后面紧跟 bytes 个字节（RGB）。所以回复按字节读：读到一行，带 bytes 就再读这么多字节，
 * 才读下一行；没人要的（等太久不要了、id 对不上）也要读完尾巴再丢，不然后面全对不齐。
 */
import { spawn as spawnChild, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { delimiter, join } from "node:path";

/** 同一时间最多几个没回的请求（等不及不要了的也算，它还在做）：识字一张一张做，排太多说明它卡住了，后面的直接不问。 */
const MAX_INFLIGHT = 3;
/** 截一块最多等多久：小程序自己最多等 1.5 秒（超了回 timeout），这边多留一点往返。 */
export const REGION_TIMEOUT_MS = 2000;
/** 宿主不等了的 live 结尾行再等多久，还不来就从登记里删掉。 */
const LIVE_FORGET_MS = 10_000;
/** 同时最多几个 live 在跑（截图那一层一次只截一张，多了只会互相丢帧）。 */
const MAX_LIVES = 2;
const BUILD_TIMEOUT_MS = 300_000;
/** 从图形界面起的应用 PATH 里常常没有 Go：再找找常见的地方。 */
const GO_DIRS = ["/opt/homebrew/bin", "/usr/local/go/bin", "/usr/local/bin", "C:\\Program Files\\Go\\bin"];

/**
 * @param opts.source - 识字小程序的源码目录（Go 模块）。
 * @param opts.bin - 编好的程序（给了就不编）。
 * @param opts.binDir - 编译好的程序放哪。
 * @param opts.args - 启动参数（运行库、模型目录、线程数）。
 * @param opts.fs - node:fs/promises（测试换假的）。
 * @param opts.log - 出问题时记一句（只记一次）。
 * @param opts.idleMs - 空闲多久退出。
 * @param opts.decode - `async (path) => ({ data, width, height })`：解成 RGB（每个像素 3 个字节），解不了回 null；可选。
 * @param opts.spawn / opts.exec - 换成假的做测试。
 */
export function createSeer({ source, bin: prebuilt = null, binDir, args = [], fs, log = () => {}, idleMs = 300_000, decode = null, spawn = spawnChild, exec = execFile, platform = process.platform, env = process.env }) {
  let bin = prebuilt; // 编译好的程序路径
  let building = null; // 正在编译：Promise<string|null>
  let broken = null; // 用不了的原因（不再试）
  let child = null;
  let idle = null;
  let seq = 0;
  let inflight = 0; // 发出去、还没回的（包括等不及不要了的）
  let last = null; // 上一张解好的图 { path, px }（只留一张）
  const pending = new Map(); // id → resolve
  // 排在后面的请求（region 的 background）：小程序一次做一件，等手上没有别的请求了才发，不让前台的读字、截一块排在它后面。
  let quiet = [];
  const wakeQuiet = () => {
    const go = quiet.shift();
    go?.();
  };
  // 在跑的 live（id → { frame, finish, ended }）：每帧行交给 frame，结尾行交给 finish。不占 inflight（它在小程序自己的线程里跑，
  // 不挡识字、截一块）；等太久宿主先不等了（ended）的也留着，直到它的结尾行回来，免得迟到的帧、结尾被当成普通回复（多减 inflight）。
  const lives = new Map();
  // 删掉了的 live（结尾行一直没来）：之后再来的它的行静静丢掉，不当普通回复减 inflight。
  const forgotten = new Set();

  /** 有动静：空闲计时从头算。有 live 在跑时不退（seconds 最多 300，和空闲 5 分钟一样长）。 */
  function touch() {
    clearTimeout(idle);
    idle = setTimeout(() => (lives.size ? touch() : stop()), idleMs);
    idle.unref?.();
  }

  function fail(why) {
    if (!broken) log(`看屏用不了：${why}`);
    broken = why;
    return null;
  }

  /** 编译（已有就直接用）；回程序路径，不行回 null。 */
  function prepare() {
    if (bin || broken) return Promise.resolve(bin);
    building ??= (async () => {
      const hash = createHash("sha256");
      try {
        const names = (await fs.readdir(source)).filter((n) => /\.(go|mod|sum)$/.test(n) && !/_test\.go$/.test(n)).sort();
        if (!names.some((n) => n.endsWith(".go"))) return fail("找不到识字小程序的源码");
        for (const n of names) hash.update(n).update("\0").update(await fs.readFile(join(source, n))).update("\0");
      } catch {
        return fail("找不到识字小程序的源码");
      }
      const exe = platform === "win32" ? ".exe" : "";
      const out = join(binDir, `qiao-see-${hash.digest("hex").slice(0, 12)}${exe}`);
      try {
        await fs.access(out);
        bin = out;
        return bin;
      } catch {
        // 还没编译过这一版
      }
      try {
        await fs.mkdir(binDir, { recursive: true });
        const tmp = join(binDir, `qiao-see-${process.pid}-${Date.now()}.tmp${exe}`);
        const path = [env.PATH ?? "", ...GO_DIRS].filter(Boolean).join(delimiter);
        await new Promise((res, rej) => exec("go", ["build", "-trimpath", "-o", tmp, "."], { cwd: source, timeout: BUILD_TIMEOUT_MS, env: { ...env, PATH: path, CGO_ENABLED: "0" } }, (error) => (error ? rej(error) : res())));
        await fs.rename(tmp, out);
        bin = out;
        return bin;
      } catch {
        return fail("编译识字小程序失败（要装 Go）");
      }
    })().finally(() => { building = null; });
    return building;
  }

  function stop() {
    clearTimeout(idle);
    idle = null;
    last = null;
    const c = child;
    child = null;
    for (const done of pending.values()) done(null);
    pending.clear();
    inflight = 0;
    // 排着的后台请求放出去（进程没了，它们自己回 null）。
    const waiting = quiet;
    quiet = [];
    for (const go of waiting) go();
    // 进程没了：在跑的 live 都算没截成（宿主退回隔一会儿截一张）。
    const running = [...lives.values()];
    lives.clear();
    forgotten.clear();
    for (const l of running) l.finish({ ok: false, code: "error", error: "小程序退出了" });
    try {
      c?.kill();
    } catch {
      // 已经没了
    }
  }

  function start() {
    let c;
    try {
      c = spawn(bin, args, { stdio: ["pipe", "pipe", "ignore"] });
    } catch {
      return fail("识字小程序起不来");
    }
    child = c;
    c.unref?.();
    c.stdin?.unref?.();
    c.stdout?.unref?.();
    // 进程没了还往它的管道写会报 EPIPE：一定要接住（没人接的错误会让整个 dsh 退出），当它没了。
    const gone = () => { if (child === c) stop(); };
    c.on("error", gone);
    c.on("exit", gone);
    c.stdin?.on?.("error", gone);
    c.stdout?.on?.("error", gone);
    // 按字节读（不按行）：region 的回复那一行后面紧跟 bytes 个字节的像素，里面什么字节都有（包括换行）。
    let buf = Buffer.alloc(0);
    let tail = null; // 读到一行带尾巴的回复：{ msg, need, parts, have }，尾巴读完才交出去、才读下一行
    const reply = (msg, bytes) => {
      // live 的行（协议 FORMAT.md「怎么分每帧行和结尾行」）：同一个 id 里有 ok 的是结尾，没有 ok、有 seq 的是每帧行。
      // 和普通回复交错着来，按 id 分；不动 inflight。
      const l = lives.get(msg?.id);
      if (l) {
        if (Object.hasOwn(msg, "ok")) {
          lives.delete(msg.id);
          l.finish(msg);
        } else if (typeof msg.seq === "number") l.frame(msg);
        return;
      }
      if (forgotten.has(msg?.id)) {
        if (Object.hasOwn(msg, "ok")) forgotten.delete(msg.id);
        return;
      }
      inflight = Math.max(0, inflight - 1);
      if (inflight === 0) wakeQuiet();
      const done = pending.get(msg?.id);
      if (!done) return; // 等太久已经不要了（尾巴已经读完，丢掉）
      pending.delete(msg.id);
      done(msg, bytes);
    };
    c.stdout?.on?.("data", (chunk) => {
      if (child !== c) return;
      let rest = chunk;
      while (rest.length) {
        if (tail) {
          const take = Math.min(rest.length, tail.need - tail.have);
          tail.parts.push(rest.subarray(0, take));
          tail.have += take;
          rest = rest.subarray(take);
          if (tail.have < tail.need) return;
          const { msg, parts, need } = tail;
          tail = null;
          reply(msg, Buffer.concat(parts, need));
          continue;
        }
        buf = buf.length ? Buffer.concat([buf, rest]) : rest;
        rest = Buffer.alloc(0);
        for (;;) {
          const nl = buf.indexOf(10);
          if (nl < 0) break;
          const line = buf.subarray(0, nl).toString("utf8");
          buf = buf.subarray(nl + 1);
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          // 起不来（运行库、模型不对）：不再试。
          if (typeof msg?.fatal === "string") {
            fail(msg.fatal);
            if (child === c) stop();
            return;
          }
          const need = Number.isSafeInteger(msg?.bytes) && msg.bytes > 0 ? msg.bytes : 0;
          if (!need) {
            reply(msg, null);
            continue;
          }
          // 这一行后面是像素：剩下的字节先当尾巴读。
          tail = { msg, need, parts: [], have: 0 };
          rest = buf;
          buf = Buffer.alloc(0);
          break;
        }
      }
    });
    return c;
  }

  const self = {
    /** 先编译好（插件加载时调，不等）。 */
    warm() {
      void prepare();
    },
    /** 用不了的原因；能用（或还没试）回 null。 */
    get broken() {
      return broken;
    },
    /**
     * 读一张截图里的字。
     * @param path - 截图文件。
     * @param opts.region - 只读这一片（截图像素 `[x, y, w, h]`），可选。
     * @param opts.size - 用哪种模型（tiny / small），不给按启动参数。
     * @param opts.timeoutMs - 最多等多久；过了这次就当没读到（它做完回来的丢掉）。
     * @param opts.icons - 顺便找没有字的图标（回包多 icons，截图像素）；opts.pt 每点几个像素，可选。只读一片时不找。
     * @returns 识字小程序的回复（ok 的那种），读不了回 null。不会抛错。
     */
    /** 开发版排查：在途几个、坏没坏。 */
    busy() { return `在途 ${inflight}${broken ? "，坏了" : ""}${child ? "" : "，没起"}`; },
    async read(path, { region, size, op, priorUnit, playing = false, icons = false, shapes = false, pt, timeoutMs = 2500 } = {}) {
      if (broken || !path) return null;
      if (!bin && !(await prepare())) return null;
      if (broken) return null;
      if (!child && !start()) return null;
      if (inflight >= MAX_INFLIGHT) return null;
      touch();
      const id = ++seq;
      return new Promise((resolve) => {
        // 这个计时器不 unref：等回复的这一会儿 node 不退（子进程和管道是 unref 的，空闲时不拦着宿主退出）。
        // 从这里算起：解码的时间也在里面。
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve(null);
        }, timeoutMs);
        pending.set(id, (v) => {
          clearTimeout(timer);
          resolve(v?.ok ? v : null);
        });
        const send = (px) => {
          const c = child;
          if (!pending.has(id)) return; // 等不及已经不要了
          if (!c) {
            pending.get(id)(null);
            pending.delete(id);
            return;
          }
          // op：不给是识字；"tiles" 认图块（cmd/qiao-see/tiles.go）。
          // icons：识字时顺便找没有字的图标；shapes：顺便找勾选框、单选、开关、输入框、按钮（cmd/qiao-see/shapes.go）。
          // 两样都只在要给模型看的那次带；pt 是每点几个像素，可以不给。
          const head = { id, ...(op ? { op } : {}), ...(op === "tiles" && playing === true ? { playing, priorUnit } : {}), ...(region ? { region } : {}), ...(size ? { size } : {}), ...(!op && !region && icons === true ? { icons: true } : {}), ...(!op && !region && shapes === true ? { shapes: true } : {}), ...(!op && !region && (icons === true || shapes === true) && pt > 0 ? { pt } : {}) };
          try {
            if (px) {
              c.stdin.write(`${JSON.stringify({ ...head, w: px.width, h: px.height, bytes: px.data.length })}\n`);
              c.stdin.write(px.data);
            } else {
              c.stdin.write(`${JSON.stringify({ ...head, path })}\n`);
            }
            inflight += 1;
          } catch {
            pending.get(id)?.(null);
            pending.delete(id);
          }
        };
        if (!decode) return send(null);
        // 同一张图再读（没对上时换模型重读那一行）：用上次解好的像素。
        if (last?.path === path) return send(last.px);
        inflight += 1; // 解码的时候也占一个名额（不然一下子解很多张）
        Promise.resolve()
          .then(() => decode(path))
          .then((px) => (px?.data?.length === px?.width * px?.height * 3 && px.width > 0 ? px : null), () => null)
          .then((px) => {
            inflight = Math.max(0, inflight - 1);
            if (px) last = { path, px };
            send(px);
          });
      });
    },
    /**
     * 截一块（op "region"，cmd/qiao-see/main.go 开头）：小程序按窗口号截窗口里的一块，就地认块、识字、算指纹。
     * @param req - `{ window, rect, tiles, text, pixels, minUnit }`（不带 id、op）。
     * @param opts.timeoutMs - 最多等多久；过了回 `{ ok: false, code: "timeout" }`（它做完回来的读完尾巴丢掉）。
     * @returns 小程序的回复：print 解成 `{ data, width, height, channels: 1 }`，要了像素的 pixels 是
     *   `{ data, width, height, channels: 3 }`（data 是跟在后面的那些字节）。截不到是 `{ ok: false, code, error }`
     *   （尾巴大小对不上也算 format）；用不了（没 Go、进程起不来、排太多）回 null。不会抛错。
     */
    async region(req, { timeoutMs = REGION_TIMEOUT_MS, background = false, signal } = {}) {
      if (broken) return null;
      if (!bin && !(await prepare())) return null;
      if (broken) return null;
      if (!child && !start()) return null;
      if (inflight >= MAX_INFLIGHT) return null;
      const cancelled = { ok: false, code: "cancelled", error: "不要了" };
      // background：等小程序手上空了才发（前台的先做）；发之前不要了（signal）就不发。
      if (background && inflight > 0) {
        const go = await new Promise((resolve) => {
          const ready = () => resolve(true);
          quiet.push(ready);
          signal?.addEventListener?.("abort", () => { quiet = quiet.filter((q) => q !== ready); resolve(false); }, { once: true });
        });
        if (!go) return cancelled;
      }
      if (signal?.aborted) return cancelled;
      if (!child || broken) return null;
      touch();
      const id = ++seq;
      const c = child;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ ok: false, code: "timeout", error: "等太久" });
        }, timeoutMs);
        pending.set(id, (msg, bytes) => {
          clearTimeout(timer);
          resolve(msg ? regionReply(msg, bytes) : null);
        });
        // 发出去以后不要了：不等它（回来的丢掉）。小程序那边照样做完这一件。
        signal?.addEventListener?.("abort", () => {
          if (!pending.has(id)) return;
          clearTimeout(timer);
          pending.delete(id);
          resolve(cancelled);
        }, { once: true });
        try {
          c.stdin.write(`${JSON.stringify({ ...req, id, op: "region" })}\n`);
          inflight += 1;
        } catch {
          pending.get(id)?.(null);
          pending.delete(id);
        }
      });
    },
    /**
     * 屏幕上开着的普通窗口（op "windows"，从前到后）：`[{ id, owner, pid, bundleId?, title, bounds, front? }]`；
     * 用不了、出错、超时回 null。不截图。12-19：模型不知道小游戏开在哪个应用里，猜了 5 轮。
     */
    /**
     * 申请录屏权限（op "ask-capture"）：没有权限时系统弹窗、把 Qiao 加进「屏幕与系统录音」列表（开关要用户自己开，
     * 开了要重启 Qiao 才生效）；已经有了不弹。回 `{ granted }`，用不了、出错、超时回 null。
     * 12-19 用户：截一块没权限时安静地退回整窗，用户不会被问到。宿主每次启动最多问一次（index.js）。
     */
    async askCapture({ timeoutMs = 5000 } = {}) {
      if (broken) return null;
      if (!bin && !(await prepare())) return null;
      if (broken) return null;
      if (!child && !start()) return null;
      if (inflight >= MAX_INFLIGHT) return null;
      touch();
      const id = ++seq;
      const c = child;
      return new Promise((resolve) => {
        const timer = setTimeout(() => { pending.delete(id); resolve(null); }, timeoutMs);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg?.ok ? { granted: Boolean(msg.granted) } : null);
        });
        try {
          c.stdin.write(`${JSON.stringify({ id, op: "ask-capture" })}\n`);
          inflight += 1;
        } catch {
          pending.get(id)?.(null);
          pending.delete(id);
        }
      });
    },
    async windows({ timeoutMs = 2000 } = {}) {
      if (broken) return null;
      if (!bin && !(await prepare())) return null;
      if (broken) return null;
      if (!child && !start()) return null;
      if (inflight >= MAX_INFLIGHT) return null;
      touch();
      const id = ++seq;
      const c = child;
      return new Promise((resolve) => {
        const timer = setTimeout(() => { pending.delete(id); resolve(null); }, timeoutMs);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          // 浮在普通窗口上面的（系统替别的进程弹的确认框在这一层，lib/sysask.js）挂在数组的 raised 上（不列举），别的地方照旧只看普通窗口。
          if (!(msg?.ok && Array.isArray(msg.windows))) return resolve(null);
          const list = msg.windows;
          Object.defineProperty(list, "raised", { value: Array.isArray(msg.raised) ? msg.raised : [], enumerable: false });
          resolve(list);
        });
        try {
          c.stdin.write(`${JSON.stringify({ id, op: "windows" })}\n`);
          inflight += 1;
        } catch {
          pending.get(id)?.(null);
          pending.delete(id);
        }
      });
    },
    /**
     * 连续盯一块画面（op "live"，协议见 cmd/qiao-see/live.go 开头）：小程序按窗口号每秒截几十张，逐帧算各区域变了多少，
     * 一帧一行回来，最后一行是结尾。只在 Mac 上：别的系统回 code unsupported。
     * @param req - `{ source: { window, rect, fps }, seconds, areas?, grid? }`（不带 id、op）。
     * @param onFrame - 每帧行（`{ id, seq, t, drop, areas, grid, … }`，第一帧多 scale、size、rect）交给它；回 true 就叫停
     *   （之后的帧不再给它）。它抛错也当叫停。
     * @param opts.signal - 用户停下：叫停。
     * @param opts.graceMs - seconds 到了以后最多再等结尾多久；过了不等了，回 `{ ok: false, code: "timeout" }`。
     * @returns 结尾行：`{ ok: true, done: "seconds"|"stop"|"lost"|"eof", frames, dropped, … }`，或
     *   `{ ok: false, code, error }`（permission、timeout、toolarge、window、rect…，进程没了是 error）；用不了（没 Go、起不来、
     *   同时在跑的太多）回 null。不会抛错。
     */
    async live(req, onFrame, { signal, graceMs = 3000 } = {}) {
      if (platform !== "darwin") return { ok: false, code: "unsupported", error: "这台电脑还不支持" };
      if (broken) return null;
      if (!bin && !(await prepare())) return null;
      if (broken) return null;
      // 先看名额、按停了没有，再起进程（复审：起了进程又不用，没有空闲计时，一直常驻）。
      if (signal?.aborted) return null;
      // 名额满了：和「用不了」分开说（后台盯着的不当成出错，排着等，lib/run.js watchLong）。
      if (lives.size >= MAX_LIVES) return { ok: false, code: "busy", error: "同时盯着的太多了" };
      if (!child && !start()) return null;
      const id = ++seq;
      const c = child;
      return new Promise((resolve) => {
        let ended = false;
        let halted = false;
        const halt = () => {
          if (halted) return;
          halted = true;
          void self.stop(id);
        };
        const onAbort = () => halt();
        const seconds = Number(req?.seconds) > 0 ? Math.min(300, Number(req.seconds)) : 300;
        const timer = setTimeout(() => {
          halt();
          entry.finish({ ok: false, code: "timeout", error: "等太久" });
          // 结尾行一直不来（小程序没守约）：再等 10 秒还没有就删掉，不永远占名额、挡空闲退出（复审）。
          setTimeout(() => { if (lives.get(id) === entry) { lives.delete(id); forgotten.add(id); } }, LIVE_FORGET_MS).unref?.();
        }, seconds * 1000 + graceMs);
        const entry = {
          frame(msg) {
            if (halted || ended) return;
            let want;
            try {
              want = onFrame?.(msg);
            } catch {
              want = true;
            }
            if (want === true) halt();
          },
          finish(msg) {
            if (ended) return;
            ended = true;
            clearTimeout(timer);
            signal?.removeEventListener?.("abort", onAbort);
            if (child) touch();
            resolve(msg);
          },
        };
        lives.set(id, entry);
        signal?.addEventListener?.("abort", onAbort, { once: true });
        touch();
        try {
          c.stdin.write(`${JSON.stringify({ ...req, id, op: "live" })}\n`);
        } catch {
          lives.delete(id);
          entry.finish(null);
        }
      });
    },
    /**
     * 叫停一个在跑的 live（op "stop"）：它随后回 done 为 stop 的结尾（live 那边收）。回小程序认没认（true / false）；
     * 不在跑、进程没了、超时回 false。不占 inflight 的名额（叫停总要发出去），回执照常记账。
     */
    async stop(of, { timeoutMs = 2000 } = {}) {
      const c = child;
      if (!c || !lives.has(of)) return false;
      const id = ++seq;
      return new Promise((resolve) => {
        const timer = setTimeout(() => { pending.delete(id); resolve(false); }, timeoutMs);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg?.ok === true);
        });
        try {
          c.stdin.write(`${JSON.stringify({ id, op: "stop", of })}\n`);
          inflight += 1;
        } catch {
          pending.get(id)?.(null);
          pending.delete(id);
        }
      });
    },
    close: stop,
  };
  return self;
}

/** region 的回复 → 宿主用的样子：指纹解 base64，像素接上尾巴；大小对不上的不用（当 format）。 */
function regionReply(msg, bytes) {
  if (!msg?.ok) return { ...msg, ok: false, code: typeof msg?.code === "string" ? msg.code : "error" };
  const out = { ...msg, print: null, pixels: null };
  const p = msg.print;
  if (p && typeof p.data === "string" && p.width > 0 && p.height > 0) {
    const data = Buffer.from(p.data, "base64");
    if (data.length === p.width * p.height) out.print = { data, width: p.width, height: p.height, channels: 1 };
  }
  const px = msg.pixels;
  if (msg.bytes > 0 || px) {
    if (!bytes || !(px?.width > 0) || !(px?.height > 0) || bytes.length !== px.width * px.height * 3) return { ok: false, code: "format", error: "像素大小对不上" };
    out.pixels = { data: bytes, width: px.width, height: px.height, channels: 3 };
  }
  return out;
}
