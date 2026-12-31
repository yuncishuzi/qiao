/**
 * task 交给程序走（policy）：规则定死、每一步要算的活（合并数字的格子这类），快模型不思考下不好，
 * 大模型每一步跑一次程序再按一个键又要 4～5 秒一步（用户 12-18）。
 * 大模型先用 bash 写好、试过一个「读局面、写下一步」的程序；task 写 policy: "那条命令"，
 * 宿主每一轮读出局面（看屏的格子和块），写成 JSON 交给它（标准输入），照它写的下一步做，再读局面。中间不经过模型。
 *
 * 程序经 dsh 的 bash 工具跑（沙箱、审批、qiao-desktop 的 gate 照旧）；只认这一轮已经用 bash 跑过的命令（或者它管道里的一段）。
 */

/** 一步最多等程序多久（毫秒）。 */
export const POLICY_STEP_MS = 10_000;

/** 程序一轮最多写几行（多了只做前面的：每一步做完都要重新看局面）。 */
export const POLICY_LINES = 6;

/**
 * 一条命令按管道、&&、||、; 拆成段（引号里的不拆）。
 * @returns 去掉首尾空白的各段
 */
export function segmentsOf(command) {
  const out = [];
  let cur = "";
  let quote = null;
  const s = String(command ?? "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === "\\" && quote === "\"" && i + 1 < s.length) cur += s[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === "\"") { quote = ch; cur += ch; continue; }
    if (ch === "\\" && i + 1 < s.length) { cur += ch + s[++i]; continue; }
    const two = s.slice(i, i + 2);
    if (two === "&&" || two === "||") { out.push(cur); cur = ""; i++; continue; }
    if (ch === "|" || ch === ";" || ch === "\n") { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/**
 * 一条命令里引号外面的字：引号里的每个字换成「_」（长度不变，位置对得上原文）。
 */
function unquoted(command) {
  const s = String(command ?? "");
  let out = "";
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === "\\" && quote === "\"" && i + 1 < s.length) { out += "__"; i++; continue; }
      if (ch === quote) { quote = null; out += ch; continue; }
      out += "_";
      continue;
    }
    if (ch === "'" || ch === "\"") { quote = ch; out += ch; continue; }
    if (ch === "\\" && i + 1 < s.length) { out += "__"; i++; continue; }
    out += ch;
  }
  return out;
}

/**
 * 只用 | 连起来的一条（引号外面没有换行、;、&、||、#、反引号、$(、<<、$'）：这样的命令每一段都真跑了。
 * 带 &&、||、;、换行的，后面那段不一定跑了；heredoc 的正文、注释里的字根本没跑（12-18 复审）。
 */
function plainPipe(command) {
  // 2>&1、>&2 这类只是把输出接到一起，不算后台 &。
  const u = unquoted(command).replace(/\d*>&\d+/g, "");
  return !/[\n;&#`]|\|\||\$\(|<<|\$'/.test(u);
}

/**
 * 末尾引号外面的重定向去掉：输入（`< file`，宿主自己接标准输入）和标准错误（`2>&1`、`2>/dev/null`，试跑时常带）。
 * 引号里的 `<`（awk '$1 < 3'）不动。
 */
function bare(command) {
  let s = String(command ?? "").trim();
  for (let n = 0; n < 3; n++) {
    const m = /\s+(?:<\s*\S+|2>&1|2>\s*\S+)\s*$/.exec(unquoted(s));
    if (!m) break;
    s = s.slice(0, m.index).trim();
  }
  return s;
}

/** 试跑时前面的计时（time、time -p）不算程序的一部分（12-18 实测：试的时候写了 time，退回一次）。 */
function core(command) {
  return bare(String(command ?? "").trim().replace(/^time(?:\s+-p)?\s+/, ""));
}

/**
 * 这条 policy 命令能不能跑：要是这个会话用 bash 跑过、正常跑完的一整条命令，
 * 或者只用 | 连起来的那种命令里的一段（比如 `printf … | python3 x.py` 里的 `python3 x.py`）。前面的 time 不算。
 * 不认的：policy 自己带 |、;、&、#、反引号、$(、<< 的（只跑一段程序）、空的。
 * @param command - task 的 policy
 * @param ran - 这个会话 bash 跑过、退出码 0 的命令
 */
export function policyAllowed(command, ran = []) {
  const want = core(command);
  if (!want || !plainPipe(want) || segmentsOf(want).length !== 1) return false;
  for (const c of ran) {
    if (core(c) === want) return true;
    if (plainPipe(c) && segmentsOf(c).some((seg) => core(seg) === want)) return true;
  }
  return false;
}

/**
 * policy 不认时，这个会话里有没有「差一点」的那条：里面有一段就是这条命令，但带了 ;、&&、换行这类别的命令
 * （12-20：跑的是 `node x.mjs; echo "exit=$?"`，退出码是 echo 的，分不出 node 那段跑没跑成）。
 * @returns 那条命令（最近的一条），没有是 null
 */
export function policyNearMiss(command, ran = []) {
  const want = core(command);
  if (!want) return null;
  for (const c of [...ran].reverse()) if (segmentsOf(c).some((seg) => core(seg) === want)) return c;
  return null;
}

/** 有差一点的那条时补一句：要单独、原样跑那一条。没有回空串。 */
export function nearMissText(command, ran = []) {
  const near = policyNearMiss(command, ran);
  if (!near) return "";
  const show = (s, n) => { const t = String(s).replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
  return `。这个会话跑过的是「${show(near, 120)}」，带了别的命令，分不出「${show(core(command), 120)}」自己跑没跑成：用 bash 单独、原样跑一次这一条（不带 ; echo、&& 这类），跑完再交`;
}

/** 交给 bash 跑的整条：局面文件接到标准输入。 */
export function policyCommand(command, file) {
  return `${core(command)} < '${String(file).replace(/'/g, "'\\''")}'`;
}

/** 格子里的字：空的 null，整数写成数，别的原样。 */
function cellValue(text) {
  const t = String(text ?? "").trim();
  if (!t) return null;
  // 读出来的数字中间可能夹着空格、千分位（12-19 格子盘面：「16」读成「1 6」，程序 int() 崩了，一连几把白跑）：去掉再当数。
  const n = t.replace(/(?<=\d)[\s,，](?=\d)/g, "");
  return /^-?\d+$/.test(n) ? Number(n) : t;
}

/**
 * 一轮的局面（交给程序的 JSON）。
 * @param p - `{ grid, tiles, stuck, round, goal, title }`；grid 是看屏的 `{ rows, cols, cells: [{ r, c, text }] }`（r、c 从 1 数），
 *   tiles 是认块的 `{ tiles: [{ id, type, top, box, under, z }], lattice: { rows, cols, cells: Map("r,c" → 块) } | null }`（lib/tiles.js）。
 * @returns `{ round, goal, window, seen, grid, blocks, tiles, slot, slotCap, stuck }`（seen：这一轮读到画面没有）：grid 二维数组（格子里的数，空的 null）；
 *   blocks 排成网格的块（二维数组，字母一样图案一样，空的 null；点写 click 块 行,列）；tiles 没排成网格的块（`{ id, type, top, box?, under, z? }`，点写 click #id；under 是它直接压着的块）；
 *   slot 收集槽里已有的块的字母（从左到右，对不准的是「?」，没有槽是 null）；slotCap 收集槽一共几格（看不出是 null）。
 */
export function boardOf({ grid = null, tiles = null, stuck = [], round = 1, goal = "", until = null, title = "", seen = true } = {}) {
  let rows = null;
  if (grid?.rows > 0 && grid?.cols > 0) {
    rows = Array.from({ length: grid.rows }, () => Array(grid.cols).fill(null));
    for (const c of grid.cells ?? []) {
      if (c.r >= 1 && c.r <= grid.rows && c.c >= 1 && c.c <= grid.cols) rows[c.r - 1][c.c - 1] = cellValue(c.text);
    }
  }
  let blocks = null;
  let loose = null;
  const lat = tiles?.lattice;
  if (lat?.rows > 0 && lat?.cols > 0 && lat.cells instanceof Map) {
    blocks = Array.from({ length: lat.rows }, (_, r) => Array.from({ length: lat.cols }, (_, c) => {
      const x = lat.cells.get(`${r},${c}`);
      return x ? x.type ?? "?" : null;
    }));
  } else if (tiles?.tiles?.length) {
    // 叠层的还带外框（窗口里的点）、它直接压着的块（under）、叠的高度（z，最下面 0）：解法规划下一层用。
    // 外框只用来算谁挨着谁、谁压着谁，点块一律写 click #id（12-19 复审：原来说和 click @x,y 一套，程序会按外框算位置去点）。
    // 压着关系是按边框和明暗推出来的，不保证全；能不能点以 top 为准。
    loose = tiles.tiles.map((t) => ({
      id: t.id, type: t.type ?? null, top: t.top !== false,
      ...(Array.isArray(t.box) && t.box.length === 4 ? { box: t.box.map((v) => Math.round(Number(v) || 0)) } : {}),
      under: Array.isArray(t.under) ? t.under.map(String) : [],
      ...(Number.isFinite(t.z) ? { z: t.z } : {}),
    }));
  }
  return { round, goal: String(goal ?? ""), until: until ? String(until) : null, window: String(title ?? ""), seen: Boolean(seen), grid: rows, blocks, tiles: loose, slot: tiles?.slot?.types ? [...tiles.slot.types] : null, slotCap: tiles?.slot?.types && tiles.slot.cap > 0 ? tiles.slot.cap : null, ...(tiles?.slot?.counted ? { slotCounted: true } : {}), stuck: [...(stuck ?? [])] };
}

/**
 * 程序写的下一步：标准输出里不空、不以 # 开头的行（调用的地方再去掉认不出的、取前 POLICY_LINES 行）。
 * `done` / `fail 原因` 照快模型的控制行认。
 */
export function policyLines(stdout) {
  return String(stdout ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

/** 程序出错的话压成一行（Traceback 好几行，fail 行只认一行：12-18 复审）：取最后两行不空的。 */
export function errLine(text) {
  return String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-2).join("｜");
}

/** 不认的 policy 的说法（告诉大模型怎么改）。 */
export const POLICY_NOT_RAN = "policy 只认这个会话用 bash 原样跑过、正常跑完的命令：先用 bash 跑一次 printf '{局面 JSON}' | 那条命令（比如 printf '{\"grid\":[[2,null],[null,4]]}' | python3 /tmp/play.py），policy 就写管道后面那段（python3 /tmp/play.py），不带管道、不带 < 文件";

/** 给模型看的用法（工具说明）。 */
/** op policy 却没有后台在做的 task。 */
export const POLICY_NO_BG = "现在没有后台在做的 task：先交给 task 带 background: true（goal、seconds、shot: true）开做，再用 op policy 把程序交给它；或者直接在 task 里写 policy";

export const POLICY_USE = "先打开、交给 task 后台开做：宿主读到局面就会说有没有匹配的操作策略，看到局面之前不用先想程序怎么写（12-19：想了一分多钟才动手）。结果里提了「匹配的操作策略」（policy 写 solver …）就直接用它，不用自己写程序；后台开做时附了快模型写的程序草稿，先确认它只读局面、只打印下一步（没有别的读写文件、起进程、联网），规则对就用 bash 原样试跑一次交上去，不对再自己写。都没有的："
  + "简单操作直接做。重复操作先核对规则和终点，固定动作优先用 repeat。连续三次操作模式相同且需要根据状态决定下一步时，优先复用或编写策略；状态不足时继续核对。每一步都要算的连续活：先交给 task 带 background: true（goal、seconds、shot: true）在后台开做，工具马上返回，快模型先看着做，用户不用干等；"
  + "同时用 bash 写一个程序：从标准输入读一个 JSON 局面 {round, goal, until（task 的 until：要做到的标志，比如要拼出的数；没有是 null）, window, controls（普通窗口可选，当前控件 id、role、focused、selected、disabled、checked、empty；编号只在本轮有效，缺失字段不要猜），seen（读到画面没有）, grid（格子里的数，二维数组，空格是 null）, blocks（排成网格的图案块，二维数组，字母一样图案一样；「?」是看不清的块，两个「?」不算一样）, tiles（没排成网格的块 {id, type, top（露在最上面、能点）, box（[x, y, w, h]）, under（它直接压着的块的 id，不保证全）, z（叠的高度，最下面 0）}）, slot（收集槽里已有的块的字母，从左到右，看不清的是「?」；没有槽是 null）, slotCap（收集槽一共几格，看不出是 null）, stuck（上一步按了局面没变的方向）}，"
  + "在标准输出写下一步（一行一条指令：key left、click 格 2,3、click 块 1,2、click #t3；tiles 的 box 只用来算谁挨着谁、谁压着谁，点块一律写 click #id；格和块的行、列从 1 数，grid[i][j] 是 click 格 i+1,j+1；做成了写 done，做不下去写 fail 原因；调试的字写到标准错误；文件用绝对路径）。"
  + "分两步交：先交一个能走的短程序（每步往后看一两步打个分），让它先走着；要更强的操作策略（往后搜几层、按时间截止，每步不超过半秒），在后台走着的时候再写、再用 op policy 换上去，换上去之前先在 bash 里试跑。"
  + "不在程序里存文件、记上一步（宿主每一步都给完整的局面），读到的局面不对就写 fail 原因，别在程序里猜。"
  + "用 bash 跑一次 printf '{局面}' | 那条命令，写得出下一步就用 desktop {\"op\":\"policy\",\"policy\":\"那条命令\"} 交给后台，下一轮起程序接手，不到 1 秒一步。不用先在模拟里跑整局：程序在真局面上边做边验证，出错会换回快模型接着做，原因在 job_output 里，改好再交。做完会通知你。"
  + "要做到几、做到哪一步从局面的 goal 里读，别写死在程序里：程序写 done 之后宿主会看一眼截图确认；确认做成了的程序宿主会存下来，以后结果里会提这个窗口存过的那条命令，同样的活直接写进 policy，不用再写。写程序、存程序是你和宿主之间的事：回复用户只说做成了什么，别提程序、存过这些。";
