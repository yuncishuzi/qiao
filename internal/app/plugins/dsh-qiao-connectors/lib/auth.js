/**
 * 连接（登录）流程。面板发起，插件在后台跑 CLI 的设备码登录，面板轮询进度、显示链接，用户扫码或在浏览器里确认。
 *
 * 钉钉：`dws auth login --device` 一条命令跑到底：输出授权链接与授权码 → 轮询 → 成功打印 JSON。
 *   组织没开「CLI 数据访问」时扫码也会成功，但随后报 `You do not yet have CLI data access permission`（exit 2），
 *   输出里带组织主管理员名单与设置入口，这里原样取出给面板。
 * 飞书：三步。
 *   1. 没配置过时 `lark-cli config init --new`：以用户本人名义在租户里建一个自建应用，输出一个配置链接，等用户在浏览器里确认；
 *   2. `auth login --recommend --no-wait --json`：按 CLI 推荐的常用权限拿授权链接与 device_code；
 *   3. `auth login --device-code … --json`：等用户授权完成。
 *   之后模型缺哪个权限，按 feishu_cli 报错里的提示自己发起补充授权（`auth login --scope … --no-wait`），把链接给用户。
 *
 * 企业微信：`wecom-cli auth init --noninteractive --no-browser` 打印扫码链接，等用户用企业微信扫码绑定机器人，跑完看 `auth show`。
 * 腾讯会议：`tmeet auth login --no-browser` 打印 `authorize url:`，等用户在浏览器里授权，跑完看 `auth status`（要有用户名）。
 *
 * 判定以真实结果为准：钉钉看 `auth status` 的 `authenticated: true`，飞书看 `auth status --verify` 的用户身份。
 * 飞书两步的退出码都不可信（lark-cli 1.0.100 源码）：
 *   - `config init --new` 存好配置后还要探一次新应用的凭证，刚建的应用常常探不过，以非零退出；
 *   - `auth login --device-code` 授权成功、token 已存，只要 `--recommend` 里有一项权限没批下来，就打印
 *     `"event":"authorization_complete"` 并以非零退出。
 *   所以每步跑完都按 `auth status` 看实际到了哪一步；刚建的应用、刚换的 token 校验可能要过一会儿才过，等几秒再下结论。
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";

import { CliError, classify, parseJsonOutput } from "./cli.js";
import * as dingtalk from "./dingtalk.js";
import * as feishu from "./feishu.js";
import * as tmeet from "./tmeet.js";
import * as wecom from "./wecom.js";

/** 一次登录最多等多久（两家的授权码都是 10–15 分钟过期）。 */
export const LOGIN_TIMEOUT_MS = 15 * 60_000;
/** 飞书每步跑完后看真实状态：最多看几次、间隔多久。 */
const SETTLE_TRIES = 4;
const SETTLE_DELAY_MS = 1500;

/**
 * 从钉钉设备码登录的输出里取授权链接、授权码、管理员信息。
 * 我们给 dws 固定 DWS_LANG=zh（cli.js 的 cliEnv），输出是中文（「授权码: XXXX」「授权链接（已填入授权码）：」换行跟链接）；
 * 英文写法也认。颜色转义码先去掉。
 * @returns { url?, code?, admins?, adminUrl? }
 */
export function parseDingtalkLogin(raw) {
  const text = String(raw).replace(/\u001b\[[0-9;]*m/g, "");
  const out = {};
  const code = /(?:authorization code|授权码)\s*[:：]\s*([A-Z0-9]+(?:-[A-Z0-9]+)*)/i.exec(text);
  if (code !== null) out.code = code[1];
  const link =
    /(?:Authorization link \(code included\)|授权链接（已填入授权码）)\s*[:：]\s*\n\s*(https:\/\/\S+)/i.exec(text) ??
    /(https:\/\/login\.dingtalk\.com\/\S*user_code=\S+)/.exec(text);
  if (link !== null) out.url = link[1];
  const admins = /组织主管理员[:：]\s*(.+)/.exec(text);
  if (admins !== null) out.admins = admins[1].trim();
  const adminUrl = /(?:Admin settings|管理员操作入口)\s*[:：]\s*(https:\/\/\S+)/i.exec(text);
  if (adminUrl !== null) out.adminUrl = adminUrl[1];
  return out;
}

/** 飞书 `config init --new` 输出里的配置链接。 */
export function parseFeishuConfigUrl(text) {
  const match = /(https:\/\/open\.(?:feishu\.cn|larksuite\.com)\/page\/cli\?\S+)/.exec(text);
  return match === null ? undefined : match[1];
}

/**
 * 跑一个会阻塞等待用户的 CLI 进程，输出逐段交给 onOutput。
 * @returns { promise, kill }；promise 以 { code, stdout, stderr } 兑现。
 */
function longRun(bin, args, env, onOutput) {
  const child = spawn(bin, args, { env: { ...process.env, ...env }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  const timer = setTimeout(() => child.kill(), LOGIN_TIMEOUT_MS);
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
    onOutput?.(stdout + stderr);
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
    onOutput?.(stdout + stderr);
  });
  const promise = new Promise((resolve, reject) => {
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error.code === "ENOENT" ? new CliError("not_installed", `找不到 ${bin}`) : error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
  return { promise, kill: () => child.kill() };
}

/**
 * 每家同时只有一个登录流程。状态给面板轮询：
 * { stage: connecting | installing | configuring | waiting | finishing | done | failed | cancelled, url?, code?, error? }
 */
export class LoginManager {
  /**
   * @param deps.ensureCli - (provider) => Promise<layout>，装好 CLI。
   * @param deps.envFor - (provider) => 隔离环境变量。
   * @param deps.runFor - (provider) => run(args)，普通调用（不带 --profile）。
   * @param deps.rawFor - (provider) => raw(args)，原样输出（企业微信、腾讯会议的状态是纯文本）。
   * @param deps.onConnected - (provider, account) => void，写状态。
   * @param deps.longRun - 测试替身，同 longRun。
   * @param deps.settleDelayMs - 测试用：看真实状态的间隔。
   */
  constructor(deps) {
    this.deps = deps;
    this.flows = new Map();
  }

  /** @returns 这一家当前（或最近一次）的登录进度，没有时 null。 */
  progress(provider) {
    const flow = this.flows.get(provider);
    if (flow === undefined) return null;
    const { stage, url, code, error } = flow;
    return { stage, ...(url ? { url } : {}), ...(code ? { code } : {}), ...(error ? { error } : {}) };
  }

  start(provider) {
    const current = this.flows.get(provider);
    if (current !== undefined && !["done", "failed", "cancelled"].includes(current.stage)) return;
    // 已装好的 CLI 直接进入「正在连接」，别让面板先闪一下下载提示。
    const flow = { stage: this.deps.isInstalled(provider) ? "connecting" : "installing", kill: undefined, cancelled: false };
    this.flows.set(provider, flow);
    const steps = provider === "dingtalk" ? this.dingtalk(flow) : provider === "wecom" ? this.wecom(flow) : provider === "tmeet" ? this.tmeet(flow) : this.feishu(flow);
    steps.catch((error) => {
      if (flow.cancelled) return;
      flow.stage = "failed";
      flow.url = undefined;
      flow.code = undefined;
      flow.error =
        error instanceof CliError
          ? { code: error.code, message: error.message, ...error.details }
          : { code: "upstream", message: error instanceof Error ? error.message : String(error) };
    });
  }

  cancel(provider) {
    const flow = this.flows.get(provider);
    if (flow === undefined || ["done", "failed", "cancelled"].includes(flow.stage)) return;
    flow.cancelled = true;
    flow.stage = "cancelled";
    flow.kill?.();
  }

  /** 装好 CLI；只有真的缺组件时才把进度写成「正在下载组件」。 */
  async ensureCli(flow, provider) {
    if (!this.deps.isInstalled(provider)) flow.stage = "installing";
    return this.deps.ensureCli(provider);
  }

  /** 跑一个等待用户的进程，取消时能杀掉。 */
  async wait(flow, provider, args, onOutput) {
    if (flow.cancelled) throw new CliError("aborted", "已取消");
    const layout = await this.ensureCli(flow, provider);
    const run = (this.deps.longRun ?? longRun)(layout.binary, args, this.deps.envFor(provider), onOutput);
    flow.kill = run.kill;
    const result = await run.promise;
    flow.kill = undefined;
    if (flow.cancelled) throw new CliError("aborted", "已取消");
    return result;
  }

  /** 企业微信：扫码绑定机器人。 */
  async wecom(flow) {
    await this.ensureCli(flow, "wecom");
    flow.stage = "waiting";
    const result = await this.wait(flow, "wecom", ["auth", "init", "--noninteractive", "--no-browser"], (text) => {
      const url = wecom.parseWecomLink(text);
      if (url) flow.url = url;
    });
    flow.stage = "finishing";
    flow.url = undefined;
    const account = await wecom.status(this.deps.rawFor("wecom"));
    if (!account.authenticated) {
      throw new CliError(result.code === 0 ? "not_connected" : "upstream", result.code === 0 ? "企业微信扫码后仍显示未授权" : `企业微信授权没有完成：${(result.stderr || result.stdout).trim().slice(0, 200)}`);
    }
    // 企业微信以机器人身份办事：账号记机器人 ID。
    this.deps.onConnected("wecom", { userId: account.botId ?? "bot", userName: account.botId ?? "", kind: "bot" });
    flow.stage = "done";
  }

  /** 腾讯会议：浏览器里授权。 */
  async tmeet(flow) {
    await this.ensureCli(flow, "tmeet");
    flow.stage = "waiting";
    const result = await this.wait(flow, "tmeet", ["auth", "login", "--no-browser"], (text) => {
      const url = tmeet.parseTmeetLink(text);
      if (url) flow.url = url;
    });
    flow.stage = "finishing";
    flow.url = undefined;
    const account = await tmeet.status(this.deps.rawFor("tmeet"));
    if (!account.authenticated) {
      throw new CliError(result.code === 0 ? "not_connected" : "upstream", result.code === 0 ? "腾讯会议授权后仍显示未登录" : `腾讯会议登录没有完成：${(result.stderr || result.stdout).trim().slice(0, 200)}`);
    }
    this.deps.onConnected("tmeet", { userId: account.userName, userName: account.userName });
    flow.stage = "done";
  }

  async dingtalk(flow) {
    await this.ensureCli(flow, "dingtalk");
    flow.stage = "waiting";
    const result = await this.wait(flow, "dingtalk", ["auth", "login", "--device", "--format", "json"], (text) => {
      const parsed = parseDingtalkLogin(text);
      if (parsed.url) flow.url = parsed.url;
      if (parsed.code) flow.code = parsed.code;
    });
    const text = `${result.stdout}\n${result.stderr}`;
    if (result.code !== 0) {
      const json = parseJsonOutput(result.stdout) ?? parseJsonOutput(result.stderr);
      const parsed = parseDingtalkLogin(text);
      const code = classify(text, json);
      throw new CliError(code, json?.error?.message ?? "钉钉登录没有完成", {
        ...(parsed.admins ? { admins: parsed.admins } : {}),
        ...(parsed.adminUrl ? { adminUrl: parsed.adminUrl } : {}),
      });
    }
    flow.stage = "finishing";
    flow.url = undefined;
    flow.code = undefined;
    const account = await dingtalk.status(this.deps.runFor("dingtalk"));
    if (!account.authenticated) throw new CliError("not_connected", "钉钉登录后仍显示未登录");
    this.deps.onConnected("dingtalk", {
      userId: account.userId,
      userName: account.userName,
      corpId: account.corpId,
      corpName: account.corpName,
      profile: account.profile,
    });
    flow.stage = "done";
  }

  /**
   * 飞书的真实状态，等到 ready 为止（最多 tries 次）。中途取消就停。
   * @returns 最后一次读到的状态；一次都没读到时抛最后那个错。
   */
  async settle(flow, run, ready, tries = SETTLE_TRIES) {
    let last;
    let failure;
    for (let i = 0; i < tries; i++) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, this.deps.settleDelayMs ?? SETTLE_DELAY_MS));
      if (flow.cancelled) throw new CliError("aborted", "已取消");
      try {
        last = await feishu.status(run);
        if (ready(last)) return last;
      } catch (error) {
        failure = error;
      }
    }
    if (last === undefined) throw failure;
    return last;
  }

  async feishu(flow) {
    await this.ensureCli(flow, "feishu");
    mkdirSync(this.deps.envFor("feishu").HOME, { recursive: true });
    const run = this.deps.runFor("feishu");
    let current = await feishu.status(run);

    if (!current.configured) {
      flow.stage = "configuring";
      const result = await this.wait(flow, "feishu", ["config", "init", "--new"], (text) => {
        const url = parseFeishuConfigUrl(text);
        if (url) flow.url = url;
      });
      flow.url = undefined;
      flow.stage = "connecting";
      const failed = () => {
        const json = parseJsonOutput(result.stdout) ?? parseJsonOutput(result.stderr);
        return new CliError(classify(`${result.stdout}\n${result.stderr}`, json), json?.error?.message ?? "飞书应用配置没有完成");
      };
      // 退出码非零也可能已经配好（见文件头），看了真实状态再说。
      try {
        current = await this.settle(flow, run, (s) => s.configured);
      } catch (error) {
        if (error instanceof CliError && error.code === "aborted") throw error;
        throw result.code !== 0 ? failed() : error;
      }
      if (!current.configured) throw result.code !== 0 ? failed() : new CliError("not_connected", "飞书应用配置后仍显示未配置");
    }

    if (!current.authenticated) {
      flow.stage = "waiting";
      const started = await run(["auth", "login", "--recommend", "--no-wait", "--json"]);
      if (typeof started?.verification_url !== "string" || typeof started?.device_code !== "string") {
        throw new CliError("upstream", "飞书没有返回授权链接");
      }
      flow.url = started.verification_url;
      const result = await this.wait(flow, "feishu", ["auth", "login", "--device-code", started.device_code, "--json"]);
      flow.url = undefined;
      flow.stage = "finishing";
      const json = parseJsonOutput(result.stdout) ?? parseJsonOutput(result.stderr);
      // 授权完成（哪怕有几项权限没批、退出码非零）就等 token 校验过；真失败（过期、拒绝）只看一眼状态。
      const completed = result.code === 0 || json?.event === "authorization_complete";
      try {
        current = await this.settle(flow, run, (s) => s.authenticated, completed ? SETTLE_TRIES : 1);
      } catch (error) {
        if (completed || (error instanceof CliError && error.code === "aborted")) throw error;
        current = { authenticated: false };
      }
      if (!current.authenticated) {
        if (completed) throw new CliError("not_connected", "飞书授权后仍显示未登录");
        throw new CliError(classify(`${result.stdout}\n${result.stderr}`, json), json?.error?.message ?? "飞书授权没有完成");
      }
    }

    flow.stage = "finishing";
    if (!current.authenticated) current = await this.settle(flow, run, (s) => s.authenticated);
    if (!current.authenticated) throw new CliError("not_connected", "飞书授权后仍显示未登录");
    this.deps.onConnected("feishu", { userId: current.openId, openId: current.openId, userName: current.userName, appId: current.appId });
    flow.stage = "done";
  }
}
