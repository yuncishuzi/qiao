/**
 * 把指令里的控件名（或 #编号）对到当前窗口树的一行（设计稿 §5、§6）。
 *
 * 先严后松：名字完全一样 → 标签后面紧跟的输入框 → 包含关系。同一档里按指令要的角色挑（fill 要能填的，check 要
 * 勾选框）。还剩不止一个：给了 [n] 就取第 n 个，没给就报「有几个」并列出来（find / click 由 run.js 接着问决策模型，见 find.js）。
 * 纯函数。
 */
import { compactLine, norm, shortRole } from "./tree.js";

const VALUE_ROLES = /^(TextField|TextArea|SearchField|ComboBox|SecureTextField|Slider|Incrementor|DateField|ColorWell|Cell)$/;
const TOGGLE_ROLES = /^(CheckBox|Switch|Toggle|RadioButton|MenuItem|Cell)$/;
const PRESS_ROLES = /^(Button|PopUpButton|MenuButton|MenuItem|MenuBarItem|Link|Tab|TabButton|RadioButton|CheckBox|Switch|Cell|Row|DisclosureTriangle|Image|StaticText|Group)$/;

/** 指令要的角色：fill → 能填的，check → 能勾的，其余 → 能按的。 */
function roleFits(verb, row) {
  const role = shortRole(row);
  if (verb === "fill") return VALUE_ROLES.test(role) || row.writable === true;
  if (verb === "check" || verb === "uncheck") return TOGGLE_ROLES.test(role);
  return PRESS_ROLES.test(role) && !/^(TextField|TextArea|SearchField)$/.test(role);
}

function labels(row) {
  return [row.name, row.description, row.placeholder, row.help, row.ident].filter(Boolean);
}

/**
 * @param parsed - parseTree 的结果（当前的树）。
 * @param target - parseTarget 的结果：`{ ref }` 或 `{ name, nth }`。
 * @param verb - 指令。
 * @param seen - 模型上次看到的界面里 #id → 那一行（核对编号还指着同一个控件）。
 * @returns {{ row } | { error, candidates?: string[] }}
 */
export function resolve(parsed, target, given, seen = new Map()) {
  const twice = given === "doubleclick"; // 双击按单击找，只多一条同名时的规则（下面）
  const verb = twice ? "click" : given;
  const rows = parsed.rows.filter((r) => r.id !== null);
  if (target.ref !== undefined) return resolveRef(rows, target.ref, seen);

  const want = norm(target.name);
  if (!want) return { error: "控件名是空的" };
  const explicit = target.nth != null;
  const n = target.nth ?? 1;

  const tiers = [];
  // 1. 名字完全一样（文字行的值也算名字：飞书会话列表的行是 StaticText = "文件传输助手"）。
  const named = (r) => (shortRole(r) === "StaticText" && typeof r.value === "string" ? [...labels(r), r.value] : labels(r));
  tiers.push(rows.filter((r) => named(r).some((l) => norm(l) === want)));
  // 2. 标签：一段字（静态文本等）正好是这个名字，后面紧跟一个能填/能按的控件（表单里常见：输入框自己没名字）。
  // 只给 fill / check：find 一段字就是点这段字本身，不能改点它后面的控件。
  const labelled = [];
  if (verb === "fill" || verb === "check" || verb === "uncheck") parsed.rows.forEach((r, i) => {
    if (norm(r.name || r.description || (typeof r.value === "string" ? r.value : "")) !== want) return;
    if (shortRole(r) !== "StaticText") return;
    for (let j = i + 1; j < Math.min(parsed.rows.length, i + 4); j += 1) {
      const next = parsed.rows[j];
      if (next.id !== null && roleFits(verb, next)) {
        labelled.push(next);
        break;
      }
    }
  });
  tiers.push(labelled);
  // fill 还认输入框里现在的内容（存储对话框里没名字的「未命名2」这种）。
  if (verb === "fill") tiers.push(rows.filter((r) => typeof r.value === "string" && norm(r.value) === want && roleFits(verb, r)));
  // 宿主按截图叫出的色块颜色（lib/icons.js）：名字都没对上时，find 橙色 对上橙色的色块（不参加「包含」那一档）。
  if (verb === "find" || verb === "click") tiers.push(rows.filter((r) => typeof r.looks === "string" && /^色块：(\S+)/.exec(r.looks)?.[1] === want));
  // 没有编号的文字行（Qt、Electron 应用的列表行常这样：微信、飞书的会话列表）：名字或名字的第一行正好是要找的字。
  // 只给 find / click：宿主按它的位置点。
  if (verb === "find" || verb === "click") {
    tiers.push(parsed.rows.filter((r) => r.id === null && /^AX(StaticText|Cell|Row|Group|Unknown)$/.test(r.role)
      && [r.name, r.description, typeof r.value === "string" ? r.value : ""].some((l) => l && (norm(l) === want || norm(String(l).split("\n")[0]) === want))));
  }
  // 3. 包含：名字里含要找的字，或者要找的字里含名字（名字至少占要找的字的六成：「文件」不能顶替「文件传输助手」）。
  // 菜单栏项不算（走 menu 指令）。只有 find / click 认这一档，结果里写明实际是哪个；fill、submit、check 不认（填错框、提交错、勾错代价大）。
  const looseTier = tiers.length;
  if (verb === "find" || verb === "click") tiers.push(rows.filter((r) => !/^AXMenuBarItem$/.test(r.role) && labels(r).some((l) => {
    const n = norm(l);
    return n.length > 0 && (n.includes(want) || (n.length >= Math.max(2, Math.ceil(want.length * 0.6)) && want.includes(n)));
  })));

  // fill / check 只认能填、能勾的：这一档里没有就看下一档（标签本身也可能有编号）。
  const strict = verb === "fill" || verb === "check" || verb === "uncheck";
  let wrongRole = null;
  for (const [ti, tier] of tiers.entries()) {
    if (!tier.length) continue;
    const pick = (row) => (ti === looseTier ? { row, loose: true } : { row });
    // 按钮和它里面的那段字同名（网页按钮 → 里面的 StaticText）：是同一个东西，留外面那个。
    // 12-17 速写板「开始创作有 2 个」、找目标实验里「保存」都是这样被当成两个。
    const unique = nestedOnce([...new Set(tier)], parsed.rows);
    const fitting = unique.filter((r) => roleFits(verb, r));
    if (strict && !fitting.length) {
      wrongRole ??= unique[0];
      continue;
    }
    let pool = fitting.length ? fitting : unique;
    const enabled = pool.filter((r) => !r.flags.has("disabled"));
    if (enabled.length) pool = enabled;
    else if (n === 1 && pool.length === 1) return { error: `「${target.name}」现在是灰的（不能用）：${compactLine(pool[0], false)}` };
    // 双击：同名的里面只有一个是标签、按钮，别的都只是一段字（飞书左边栏的「消息」和标题「消息」），双击的就是那个控件。
    // 单击不用这条：有几个时由 run.js 问决策模型。
    if (twice && !explicit && pool.length > 1) {
      const controls = pool.filter((r) => !/^StaticText$/.test(shortRole(r)));
      if (controls.length === 1 && /^(TabButton|Tab|Button|RadioButton)$/.test(shortRole(controls[0]))) return pick(controls[0]);
    }
    if (pool.length === 1 && n === 1) return pick(pool[0]);
    if (explicit || pool.length === 1) {
      if (n <= pool.length) return pick(pool[n - 1]);
      return { error: `「${target.name}」只有 ${pool.length} 个，没有第 ${n} 个`, candidates: pool.map((r) => compactLine(r, false)) };
    }
    return {
      error: `「${target.name}」有 ${pool.length} 个，不知道是哪个；写 [n] 选第几个，或者用 #编号`,
      candidates: pool.slice(0, 12).map((r) => `${compactLine(r, false)}${where(parsed.rows, r)}`),
    };
  }
  if (wrongRole) return { error: `「${target.name}」不是${verb === "fill" ? "能填写的框" : "勾选框或开关"}：${compactLine(wrongRole, false)}` };
  return { error: `窗口里没找到「${target.name}」${verb === "find" || verb === "click" ? "" : "（名字要完全对上）"}`, candidates: nearMisses(rows, want) };
}

/** 去掉被同一档里另一行包着的行（往上看 3 层）。 */
function nestedOnce(rows, all) {
  if (rows.length < 2) return rows;
  const set = new Set(rows);
  return rows.filter((r) => {
    for (let p = r.parent, hops = 0; p >= 0 && hops < 3; p = all[p].parent, hops += 1) if (set.has(all[p])) return false;
    return true;
  });
}

/** 一行在哪儿：往上找最近的有名字的容器（列表、分组、标签页），同名的几个才分得清。 */
function where(all, row) {
  for (let p = row.parent, hops = 0; p >= 0 && hops < 8; p = all[p].parent, hops += 1) {
    const up = all[p];
    const label = up.name || up.description || up.ident;
    if (label && !/^AX(StaticText|Window)$/.test(up.role)) return `（在 ${shortRole(up)} "${String(label).slice(0, 20)}" 里）`;
  }
  return "";
}

function resolveRef(rows, ref, seen) {
  const was = seen.get(ref);
  const now = rows.find((r) => r.id === ref);
  const same = (a, b) => a && b && shortRole(a) === shortRole(b) && norm(a.name || a.description) === norm(b.name || b.description);
  if (now && (!was || same(was, now))) return { row: now };
  if (was) {
    // 编号变了（界面重读过），按原来的内容找；只认唯一的一个。
    const moved = rows.filter((r) => same(was, r));
    if (moved.length === 1) return { row: moved[0] };
    return { error: `#${ref}（${compactLine(was, false)}）已经不在当前界面了；先 refresh 再按新编号写` };
  }
  return { error: `没有 #${ref}；编号只在最近一次看到的界面里有效，先 refresh` };
}

/** 没找到时给几个像的（有共同的字），帮模型改。 */
function nearMisses(rows, want) {
  const chars = new Set(Array.from(want));
  const scored = rows
    .map((r) => {
      const n = norm(labels(r).join(" "));
      let hits = 0;
      for (const c of chars) if (n.includes(c)) hits += 1;
      return { r, hits };
    })
    .filter((x) => x.hits > 0 && x.hits >= Math.min(2, chars.size))
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 6);
  return scored.map((x) => compactLine(x.r, false));
}

/** 不算能按编号点的控件：没编号的按钮这类（dsh-cua 不给它们编号和位置）。 */
const CONTROL = /^AX(Button|PopUpButton|MenuButton|CheckBox|RadioButton|Link|Slider|Tab|DisclosureTriangle|ComboBox|ColorWell|Incrementor)$/;

/**
 * 没编号、读不到位置的控件在哪（dsh-cua 只给有编号的行位置）：按同一个父节点下、紧挨着它、排成一横行的兄弟估
 * （12-18 无边记底部工具栏「选取颜色」：模型看截图估的坐标偏上约 28 点，点了三次都落在画布上）。
 * 只用紧挨着它、连着的有位置的兄弟（中间夹着别的兄弟就停，12-18 审查：跨过没编号的「删除所选项」估到了它上面）。
 * 前后各有一个：放在两者中间（中间的空最多 2.5 个宽度）；只有一边：至少要那一边有两个（量出间隔和宽度），接着往外排一格。
 * 兄弟们中心高度差超过最矮那个的一半（不是一横行）、宽窄差三倍以上（混着分组）、估出来的点落在别的有编号的小控件里
 * （它自己所在的工具栏、分组不算），都不估。
 * @returns `[x, y, w, h]`（和 bounds 同一个坐标系）或 null
 */
export function rowGuess(rows, i) {
  const me = rows?.[i];
  if (!me) return null;
  const has = (r) => Array.isArray(r?.bounds) && r.bounds[2] > 0 && r.bounds[3] > 0;
  const sibs = [];
  for (let k = 0; k < rows.length; k += 1) if (rows[k].parent === me.parent && rows[k].depth === me.depth) sibs.push(k);
  // 只用紧挨着的、连着的兄弟（中间夹着别的兄弟——没位置的按钮、分隔——就停）。
  const at = sibs.indexOf(i);
  const run = (step) => { const out = []; for (let p = at + step; p >= 0 && p < sibs.length && out.length < 3 && has(rows[sibs[p]]); p += step) out.push(sibs[p]); return out; };
  const before = run(-1);
  const after = run(1);
  if (!(before.length && after.length) && before.length < 2 && after.length < 2) return null;
  const near = [...before, ...after].map((k) => rows[k].bounds);
  // 宽窄差太多（分组、空白占位混在里面）不估。
  const ws = near.map((b) => b[2]);
  if (Math.max(...ws) > 3 * Math.min(...ws)) return null;
  const cy = (b) => b[1] + b[3] / 2;
  const ys = near.map(cy);
  if (Math.max(...ys) - Math.min(...ys) > Math.min(...near.map((b) => b[3])) / 2) return null;
  const mid = (xs) => { const v = [...xs].sort((p, q) => p - q); return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2; };
  const w = mid(near.map((b) => b[2]));
  const h = mid(near.map((b) => b[3]));
  const y = mid(ys);
  // 一边的几个按树里的先后要从左往右排（不是的话不估），间隔是相邻两个之间的空。
  const spacing = (list) => {
    const bs = list.map((k) => rows[k].bounds);
    for (let j = 1; j < bs.length; j += 1) if (bs[j][0] <= bs[j - 1][0]) return null;
    const gaps = [];
    for (let j = 1; j < bs.length; j += 1) gaps.push(Math.max(0, bs[j][0] - (bs[j - 1][0] + bs[j - 1][2])));
    return gaps.length ? mid(gaps) : null;
  };
  let x;
  if (before.length && after.length) {
    const a = rows[before[0]].bounds;
    const b = rows[after[0]].bounds;
    const left = a[0] + a[2];
    if (b[0] - left < 4) return null;
    // 中间的空正好放得下一个（不是隔着一大段）。
    if (b[0] - left > 2.5 * mid(ws)) return null;
    x = (left + b[0]) / 2;
  } else if (before.length) {
    const gap = spacing([...before].reverse());
    if (gap === null) return null;
    const a = rows[before[0]].bounds;
    // 只贴着已知的邻居往外放一小段：目标比邻居窄时，按邻居的宽度往外放会落到再过去的那个上（12-18 审查）。
    x = a[0] + a[2] + gap + Math.min(w / 2, 8);
  } else {
    const gap = spacing(after);
    if (gap === null) return null;
    x = rows[after[0]].bounds[0] - gap - Math.min(w / 2, 8);
  }
  // 估出来的点落在别的有编号、不太大的控件里（大的是画布、滚动区这类底子）：不估，免得点到别的东西。
  const ancestors = new Set();
  for (let p = me.parent, hops = 0; p >= 0 && rows[p] && hops < 50; p = rows[p].parent, hops += 1) ancestors.add(p);
  const inside = rows.some((r, k) => k !== i && !ancestors.has(k) && r.id !== null && has(r) && r.bounds[2] * r.bounds[3] < 200 * 200
    && x >= r.bounds[0] && x <= r.bounds[0] + r.bounds[2] && y >= r.bounds[1] && y <= r.bounds[1] + r.bounds[3]);
  return inside ? null : [x - w / 2, y - h / 2, w, h];
}

/**
 * 名字对上了、但没有编号的控件（12-17 无边记：底栏「选取颜色」、看板格子「看板：未命名, 今天 22:48」）。
 * dsh-cua 不给这种行编号，也不给位置：名字正好对上、不是灰的，desktop 按同一排的兄弟估位置点（rowGuess）；
 * 别的告诉模型看截图点坐标。
 */
export function idlessControl(parsed, target) {
  const want = norm(target?.name ?? "");
  if (!want || target.ref !== undefined) return null;
  // 正好叫这个名字的先（12-18 复审：「发送收藏」在前、「发送」在后，以前拿到的是前一个）。
  const rows = parsed.rows.filter((r) => r.id === null && CONTROL.test(r.role));
  const labels = (r) => [r.name, r.description, r.help].filter(Boolean).map((l) => norm(l));
  return rows.find((r) => labels(r).some((l) => l === want))
    ?? (want.length >= 2 ? rows.find((r) => labels(r).some((l) => l.startsWith(want))) : null) ?? null;
}
