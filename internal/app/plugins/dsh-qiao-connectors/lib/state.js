/**
 * 本工作区的连接状态：`$DSH_HOME/qiao-connectors/state.json`。
 *
 * 只存身份标识（钉钉 profile、用户 id、组织名；飞书 open_id、员工 user_id、应用 id），**不存任何凭证**：
 * 凭证在 CLI 自己的存储里（钥匙串 / 加密文件）。每个 Qiao 工作区一个 DSH_HOME，所以天然按工作区分开。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FILE = "state.json";

function empty() {
  return { dingtalk: null, feishu: null, wecom: null, tmeet: null };
}

function clean(value) {
  const state = empty();
  if (value === null || typeof value !== "object") return state;
  for (const provider of ["dingtalk", "feishu", "wecom", "tmeet"]) {
    const account = value[provider];
    if (account !== null && typeof account === "object" && typeof account.userId === "string" && account.userId !== "") {
      state[provider] = account;
    }
  }
  return state;
}

export class StateStore {
  /** @param dir - 插件数据目录。 */
  constructor(dir) {
    this.dir = dir;
    this.path = join(dir, FILE);
    this.listeners = new Set();
  }

  read() {
    try {
      return clean(JSON.parse(readFileSync(this.path, "utf8")));
    } catch {
      return empty();
    }
  }

  /**
   * 读改写：update 拿到当前状态的副本，改完返回（或直接改它）。写入是先写临时文件再改名，不会留下半截 JSON。
   * @returns 写入后的状态。
   */
  update(update) {
    const current = this.read();
    const next = clean(update(current) ?? current);
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2));
    renameSync(tmp, this.path);
    for (const listener of this.listeners) listener(next);
    return next;
  }

  /** @returns 取消订阅的函数。 */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
