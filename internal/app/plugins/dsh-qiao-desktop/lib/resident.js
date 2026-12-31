/**
 * 解法常驻（用户 12-19：每步耗时里，每一步重新起进程、经 bash 跑程序要几十到一百毫秒）：
 * 装着的解法（lib/solvers.js，指纹核对过）起一个常驻的 node 进程，每一步只送一行局面过去、读一行回来。
 *
 * 进程带 node 的权限限制（--permission）：只读得到解法自己的目录、lib/solver-host.mjs 和 lib/patch.mjs，不能写文件、起子进程。
 * node 的权限限制管不到网络（node 24 没有限网络的开关，12-19 复审连上了 127.0.0.1:22），解法现在又拿得到屏幕像素：
 * Mac 上整个进程套在 sandbox-exec 里（sandboxProfile）：不许联网、不许执行别的程序（只许执行 node 本身）、不许 fork、
 * 不许写文件（只放行 /dev/null；管道是起进程时就开好的，照常收发）、不许找系统的打开应用服务。
 * Mac 上找不到 sandbox-exec 就不起常驻进程（不安全就不跑），不悄悄放开。
 * 进程不继承宿主的环境变量，只给最小的一份（minimalEnv）。
 * Windows 没有现成的同类办法（要另起受限令牌或防火墙规则，得装东西、要管理员），照旧不限网络。
 * 给装着的解法用，也给宿主让快模型当场写、试跑过的实时程序用（lib/live-draft.js，只在有沙箱时）；存过的实时程序
 * （lib/live-programs.js）、大模型自己写了配 live 声明交来的实时程序也一样用 strict 规则常驻跑（复制进草稿目录、核指纹）。
 * 大模型自己写的回合类程序照旧每一步经 dsh 的 bash 工具跑（审批、沙箱照旧）。
 * 一步超时、出错、进程退出：这一步回没跑成，进程关掉，下一步重新起（lib/policy.js 的调用方当程序出错处理）。
 * 一阵子不用自己关（IDLE_MS），不留在后台。
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HOST = fileURLToPath(new URL("./solver-host.mjs", import.meta.url));
/** 交给解法的取样和比对（lib/patch.mjs）：常驻进程要读得到。 */
const PATCH = fileURLToPath(new URL("./patch.mjs", import.meta.url));
/** Mac 自带的沙箱：套在常驻进程外面。 */
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** 这台电脑上有没有沙箱（Mac 上找得到 sandbox-exec）：模型当场写的实时程序只在有沙箱时才跑（lib/live-draft.js）。 */
export function sandboxReady(platform = process.platform) {
  return platform === "darwin" && existsSync(SANDBOX_EXEC);
}

/** 沙箱规则里的字符串字面量。 */
const sbString = (text) => `"${String(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/**
 * 常驻进程的沙箱规则（12-20 第四轮复审再收紧）：其余照旧（读解法目录、管道收发不受影响）。
 * 后面的规则盖过前面的：先整类不许，再单独放行 node 本身和 /dev/null。
 * @param nodes - 允许执行的 node（给的路径和真实路径都放上：sandbox-exec 自己要执行它）
 */
export function sandboxProfile(nodes) {
  const execs = [...new Set(nodes.filter(Boolean))].map((path) => `(literal ${sbString(path)})`).join(" ");
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(deny process-exec*)",
    ...(execs ? [`(allow process-exec ${execs})`] : []),
    "(deny process-fork)",
    "(deny file-write*)",
    '(allow file-write* (literal "/dev/null"))',
    '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd"))',
  ].join("\n");
}

/** 一个路径和它往上每一级目录（到 /）。 */
function ancestors(path) {
  const out = [];
  for (let d = path; d && d !== "/"; d = dirname(d)) out.push(d);
  out.push("/");
  return out;
}

/**
 * strict 规则放行读的系统目录（12-20 第二轮复审）：不放行整个 /System，免得连带用户数据卷 /System/Volumes/Data。
 * Mac 上实测（macOS 27）起 node 只要 /System/Library；/System/Cryptexes、/System/Volumes/Preboot/Cryptexes（别的版本放系统共享库缓存的地方）
 * 和 /usr/lib 一起放上，免得换个系统版本起不来。
 */
export const SYSTEM_READS = ["/System/Library", "/System/Cryptexes", "/System/Volumes/Preboot/Cryptexes", "/usr/lib"];

/**
 * 当场写的实时程序（lib/live-draft.js）用的更严的规则（12-20 复审）：在 sandboxProfile 上再默认不许读文件，
 * 只放行根目录本身、SYSTEM_READS、/dev 里几个、node 本身（给的路径和真实路径，只放这个文件，不放它所在的目录）、
 * 程序自己的目录和 solver-host.mjs、patch.mjs；这些路径往上每一级只许查属性（解析路径要用）；最后整个拒掉 /System/Volumes/Data。
 * 家目录、/Volumes 别处、/private/var/folders、/private/tmp 都读不到。Mac 上实测这些就够 node 起来、程序跑通。
 * 装好的包照旧用 sandboxProfile（它们的规则不动）。
 * @param nodes - 允许执行、读的 node（给的路径和真实路径）
 * @param dirs - 整个目录放行读的（程序目录）
 * @param files - 单个文件放行读的（solver-host.mjs、patch.mjs）
 */
export function strictSandboxProfile(nodes, dirs, files) {
  const lit = (p) => `(literal ${sbString(p)})`;
  const sub = (p) => `(subpath ${sbString(p)})`;
  const all = [...new Set([...nodes, ...dirs, ...files].filter(Boolean))];
  const meta = [...new Set(all.flatMap(ancestors))];
  return [
    sandboxProfile(nodes),
    "(deny file-read*)",
    `(allow file-read* (literal "/") ${SYSTEM_READS.map(sub).join(" ")} (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random"))`,
    `(allow file-read* ${[...new Set(dirs.filter(Boolean))].map(sub).join(" ")} ${[...new Set([...files, ...nodes].filter(Boolean))].map(lit).join(" ")})`,
    `(allow file-read-metadata ${meta.map(lit).join(" ")})`,
    // 用户数据卷（/Users 的真身）：上面放行的系统目录不该连带到它，最后再整个拒掉。
    '(deny file-read* (subpath "/System/Volumes/Data"))',
  ].join("\n");
}

/** 常驻进程的环境变量：不继承宿主的（钥匙、代理、NODE_OPTIONS 这些都不给），只留起得来要的几个。 */
export function minimalEnv(platform = process.platform, env = process.env) {
  if (platform === "win32") {
    const keep = {};
    for (const name of ["SystemRoot", "windir", "TEMP", "TMP"]) if (env[name]) keep[name] = env[name];
    return keep;
  }
  return { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" };
}
/** 多久没用就关掉。 */
export const IDLE_MS = 30_000;
/** 一行回话最长多少字（约 1 MB）：超过就关掉进程，这一步算没跑成（12-20 复审：原来不限行长，回一行很长的能把宿主内存撑大）。 */
export const MAX_LINE = 1 << 20;
/** 起进程、加载解法最多等多久。 */
const START_MS = 5_000;

/**
 * 一个解法的常驻进程（用的时候才起）。
 * 每次起进程之前（头一次，和闲了 IDLE_MS 关掉以后再起）都用 check 核一次程序文件的指纹，对不上不起（12-19 复审：
 * 原来只在头一次用之前核，闲了关掉以后文件被换了，重起的就是换过的）。程序在进程里只加载一次，起来以后不用每一步再核。
 * @param p - `{ file（解法的程序）, arg（参数，可空）, check（() → 指纹对不对，lib/solvers.js commandFor 的 check；不给不核）, node（默认这个进程的 node）, spawnFn（测试换）,
 *   sandbox（套在外面的 sandbox-exec，Mac 上默认 /usr/bin/sandbox-exec，找不到是 null：Mac 上 null 就不起；别的系统 null）,
 *   strict（当场写的程序：用 strictSandboxProfile，没有沙箱就不起，哪个系统都一样）}`
 * @returns `{ run(board, signal, ms) → { ok, stdout, stderr, exitCode, timedOut }, close() }`
 */
export function createResident({ file, arg = null, check = null, node = process.execPath, spawnFn = spawn, platform = process.platform, strict = false, sandbox = platform === "darwin" && existsSync(SANDBOX_EXEC) ? SANDBOX_EXEC : null }) {
  let child = null;
  let starting = null;
  let waiters = [];
  let idle = null;

  const close = () => {
    clearTimeout(idle);
    idle = null;
    const c = child;
    child = null;
    starting = null;
    for (const w of waiters.splice(0)) w({ err: "进程退出了" });
    try { c?.kill(); } catch { /* 已经退了 */ }
  };

  const start = async () => {
    if (check && !(await check().catch(() => false))) throw new Error("操作策略的程序文件被改过或不在了，没起");
    // Mac 上没有沙箱就不跑：解法拿得到屏幕像素，不能让它不受限地联网、起程序。
    if ((platform === "darwin" || strict) && !sandbox) throw new Error("这台电脑上没法安全地跑操作策略的程序，没起");
    const real = await realpath(file);
    const host = await realpath(HOST);
    const patch = await realpath(PATCH);
    const argv = ["--permission", `--allow-fs-read=${dirname(real)}${sep}*`, `--allow-fs-read=${host}`, `--allow-fs-read=${patch}`, host, real, ...(arg !== null && arg !== undefined ? [String(arg)] : [])];
    const options = { stdio: ["pipe", "pipe", "ignore"], env: minimalEnv(platform) };
    let c;
    if (sandbox) {
      const nodeReal = await realpath(node).catch(() => node);
      const profile = strict ? strictSandboxProfile([node, nodeReal], [dirname(real)], [host, patch]) : sandboxProfile([node, nodeReal]);
      c = spawnFn(sandbox, ["-p", profile, node, ...argv], options);
    } else c = spawnFn(node, argv, options);
    child = c;
    c.on("exit", () => { if (child === c) close(); });
    c.on("error", () => { if (child === c) close(); });
    c.stdin.on("error", () => {});
    // 自己切行：一行超过 MAX_LINE 就关掉进程，等着的这一步回没跑成。
    const tooLong = () => {
      if (child !== c) return;
      const w = waiters.shift();
      close();
      w?.({ err: "一行回话太长" });
    };
    let buf = "";
    c.stdout.setEncoding?.("utf8");
    c.stdout.on("data", (chunk) => {
      if (child !== c) return;
      buf += chunk;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.length > MAX_LINE) return tooLong();
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        waiters.shift()?.(msg);
      }
      if (buf.length > MAX_LINE) tooLong();
    });
    const first = await new Promise((resolve) => {
      waiters.push(resolve);
      setTimeout(() => resolve({ fatal: "起不来（超时）" }), START_MS).unref?.();
    });
    if (!first?.ready) { close(); throw new Error(first?.fatal ?? first?.err ?? "起不来"); }
  };

  return {
    async run(board, signal, ms) {
      clearTimeout(idle);
      try {
        if (!child) await (starting ??= start());
      } catch (error) {
        starting = null;
        return { ok: false, stdout: "", stderr: String(error?.message ?? error), exitCode: null, timedOut: false };
      }
      const c = child;
      let timer;
      let onAbort;
      const answer = await new Promise((resolve) => {
        waiters.push(resolve);
        timer = setTimeout(() => resolve({ timeout: true }), ms);
        onAbort = () => resolve({ aborted: true });
        signal?.addEventListener("abort", onAbort, { once: true });
        try { c.stdin.write(`${JSON.stringify(board)}\n`); } catch { resolve({ err: "写不进去" }); }
      });
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (answer.timeout || answer.aborted || answer.err || answer.fatal) {
        // 回不对的进程不再用：排着的回话会错位。
        close();
        if (answer.timeout) return { ok: false, stdout: "", stderr: `一步超过 ${Math.round(ms / 1000)} 秒没算完`, exitCode: null, timedOut: true };
        return { ok: false, stdout: "", stderr: answer.aborted ? "停下了" : (answer.err ?? answer.fatal), exitCode: null, timedOut: false };
      }
      idle = setTimeout(close, IDLE_MS);
      idle.unref?.();
      return { ok: true, stdout: `${answer.out ?? ""}\n`, stderr: "", exitCode: 0, timedOut: false };
    },
    close,
  };
}
