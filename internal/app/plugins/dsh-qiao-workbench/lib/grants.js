/**
 * 对外动作的批准（自媒体分发设计稿 knowledge-base docs/superpowers/specs/2026-12-10-qiao-publish-workbench-design.md §6.2）：
 * 用户在工作台的确认卡上点了「发布」，就把这一批记成一条批准；Bot 随后在浏览器里点各平台的「发布」时，
 * dsh-qiao-browser 的 confirmPublish 先来这里问，对得上就不再一个平台弹一次确认。
 *
 * 一条批准：
 *   owner  谁的（bot:<id> 或 session:<id>，和浏览器的页面键同一套）
 *   hosts  能放行的网站（平台创作者后台的域名；子域名也算）
 *   file   确认时的内容文件（项目里的 publish.json，绝对路径）+ omit（算哈希时去掉的字段：状态、链接这些发布中会变的）
 *          放行前重算一遍哈希，和确认时不一样（内容在确认后改过）就不放行，走原来的确认
 *   uses   每个网站最多放行几次（重试也要点发布；不够了就走原来的确认）
 *   过期   默认 2 小时
 *
 * 只放行「发布 / 提交」这一类，付款类在 confirmPublish 那边先挡掉，不来这里。
 * 防的是 Bot 平常的错（内容改了还接着发、发到没确认的平台），不防故意绕过（审查标准见设计稿）。
 *
 * 只用 Node 标准库。
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

export const GRANT_TTL_MS = 2 * 60 * 60_000;
export const GRANT_USES = 3;
const MAX_GRANTS = 50;

/** 去掉 omit 里的键（任何一层）、键排好序的 JSON：同样的内容永远同一个字符串。 */
export function canonical(value, omit = new Set()) {
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v, omit)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).filter((k) => !omit.has(k) && value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k], omit)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** 内容文件的哈希（读不了、不是 JSON 回 null）。 */
export function contentHash(file, omit = [], read = (p) => readFileSync(p, "utf8")) {
  let parsed;
  try {
    parsed = JSON.parse(read(file));
  } catch {
    return null;
  }
  return createHash("sha256").update(canonical(parsed, new Set(omit))).digest("hex");
}

/** 一个域名是不是列表里的（相等或是它的子域名）。 */
export function hostMatches(host, hosts) {
  const h = String(host ?? "").toLowerCase().replace(/\.$/, "");
  if (h === "") return null;
  return hosts.find((allowed) => h === allowed || h.endsWith(`.${allowed}`)) ?? null;
}

/**
 * @param opts.ownerOf - (sessionId) => "bot:<id>" | "session:<id>"（index.js 的 hostApi().ownerOf）。
 * @param opts.now - 测试用。
 * @param opts.read - 读内容文件（测试用）。
 */
export function createGrants({ ownerOf = (id) => `session:${id}`, now = Date.now, read } = {}) {
  /** id → grant */
  const grants = new Map();
  const sweep = () => {
    const t = now();
    for (const [id, g] of grants) if (g.expires <= t) grants.delete(id);
    while (grants.size > MAX_GRANTS) grants.delete(grants.keys().next().value);
  };
  return {
    /**
     * 记一条批准。hosts 为空、owner 不对时抛错。file 给了但读不出哈希也抛错（确认的是读不到的内容，不能放行）。
     * @returns { id, expires }
     */
    add({ owner, hosts, file = null, omit = [], ttlMs = GRANT_TTL_MS, uses = GRANT_USES, label = "", expectHash = null }) {
      if (typeof owner !== "string" || !/^(bot|session):./.test(owner)) throw new Error("批准要有归属（bot 或会话）");
      const list = [...new Set((Array.isArray(hosts) ? hosts : []).map((h) => String(h).toLowerCase().trim()).filter((h) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)))];
      if (list.length === 0) throw new Error("批准要列出能放行的网站");
      let hash = null;
      if (file !== null) {
        hash = contentHash(file, omit, read);
        if (hash === null) throw new Error("读不了要确认的内容文件");
        // 确认卡打开时的内容（action/check 算的）：之后变了，用户确认的就不是现在的内容。
        if (expectHash !== null && expectHash !== hash) throw Object.assign(new Error("内容在确认时改过了，请重新确认"), { code: "changed" });
      }
      sweep();
      const id = randomBytes(8).toString("hex");
      const expires = now() + Math.max(60_000, Math.min(ttlMs, 12 * GRANT_TTL_MS));
      grants.set(id, { id, owner, hosts: list, file, omit: [...omit], hash, expires, left: Object.fromEntries(list.map((h) => [h, Math.max(1, Math.min(uses, 10))])), label: String(label).slice(0, 200) });
      return { id, expires };
    },
    /**
     * 浏览器要点「发布」前问：这个会话、这个网址有没有有效的批准。有就用掉一次、回 true。
     * 内容改过（哈希对不上）的批准作废。
     */
    allow({ session, url }) {
      if (typeof session !== "string" || session === "") return false;
      let host;
      try {
        host = new URL(String(url)).hostname;
      } catch {
        return false;
      }
      sweep();
      const owner = ownerOf(session);
      for (const g of [...grants.values()].reverse()) {
        if (g.owner !== owner) continue;
        const matched = hostMatches(host, g.hosts);
        if (matched === null || g.left[matched] <= 0) continue;
        if (g.file !== null && contentHash(g.file, g.omit, read) !== g.hash) {
          grants.delete(g.id);
          continue;
        }
        g.left[matched] -= 1;
        return true;
      }
      return false;
    },
    /** 撤掉一条（确认了但消息没发出去）。 */
    revokeId: (id) => grants.delete(id),
    /** 撤掉某个归属的全部批准（用户停下了）。 */
    revoke(owner) {
      for (const [id, g] of grants) if (g.owner === owner) grants.delete(id);
    },
    list: () => [...grants.values()].map(({ id, owner, hosts, expires, left, label }) => ({ id, owner, hosts, expires, left: { ...left }, label })),
  };
}
