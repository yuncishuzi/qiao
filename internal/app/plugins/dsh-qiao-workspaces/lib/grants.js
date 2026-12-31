// 让会话能写它所在项目的关联文件夹（folders.js）。
//
// 每个活着的 Agent：在它创建、每次收到消息时（agent/created、agent/inbox/claimed，工作目录可能换了）以及项目的
// 关联改了时，按它沙箱的根目录找到所在项目，给会话授权那几个文件夹（dsh 的 sandboxPolicy.registerWritableRoot，
// qiao-bot/src/dsh/writable-root.js），多余的撤掉。授权只在运行时有效，恢复的会话在 agent/created 时重新授权。
//
// Windows 上 dsh 的授权只管它自己的文件工具，沙箱里的进程（命令行）还要文件夹上有写权限条目：windowsWriteGrant
// 给 [沙箱根目录, 文件夹] 加上，记在 folders 的 winGrants 里；文件夹取消关联后撤掉（启动时也对一遍）。
// 加不上（比如不是自己的文件夹）只记一行日志：文件工具照样能写，命令行写会被拒；同一个一小时内不再试（每次试都可能
// 走一遍整棵目录树）。同 qiao-bot 的 qiao/folder-acl.js：在根目录里面的不加（本来就能写），包含根目录的也不加（撤的时候
// 要走整个工作区，权限也远超用户点名的那个文件夹）。
import { sep as pathSep } from "node:path";

export const WIN_RETRY_MS = 60 * 60_000;

/**
 * @param deps.store folders.js 的 createFolderStore()。
 * @param deps.policy ctx.sandboxPolicy。
 * @param deps.grant (policy, session, dir) => 撤销函数。
 * @param deps.rootOf (policy, session) => 沙箱根目录。
 * @param deps.winGrant Windows 时 (root, dir, { revoke }) => Promise；其他系统不给。
 */
export function createGrants({ store, policy, grant, rootOf, winGrant, sep = pathSep, warn = (message) => console.warn(message), now = Date.now }) {
  const inside = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
  /** [根目录, 文件夹] 上次加失败的时间。 */
  const failedAt = new Map();
  /** agent → { session, root, granted: Map<dir, 撤销> } */
  const live = new Map();
  let winQueue = Promise.resolve();
  const told = new Set();
  const tell = (key, message) => {
    if (told.has(key)) return;
    told.add(key);
    warn(message);
  };

  function sync(agent) {
    const session = agent?.session;
    if (session === undefined) return;
    let root;
    try {
      root = rootOf(policy, session);
    } catch (error) {
      tell(`root:${session.id}`, `qiao-workspaces: no sandbox root for ${session.id}: ${error instanceof Error ? error.message : error}`);
      return;
    }
    const primary = store.projectOf(root, sep);
    const want = new Set(primary === undefined ? [] : store.available(primary));
    let entry = live.get(agent);
    if (entry === undefined || entry.session !== session) {
      if (entry !== undefined) release(entry);
      entry = { session, root, granted: new Map() };
      live.set(agent, entry);
    }
    entry.root = root;
    for (const [dir, undo] of entry.granted) {
      if (want.has(dir)) continue;
      entry.granted.delete(dir);
      undo();
    }
    for (const dir of want) {
      if (entry.granted.has(dir)) continue;
      try {
        entry.granted.set(dir, grant(policy, session, dir));
      } catch (error) {
        tell(`grant:${dir}`, `qiao-workspaces: cannot grant ${dir}: ${error instanceof Error ? error.message : error}`);
      }
    }
    if (winGrant !== undefined && want.size) reconcileWindows();
  }

  function release(entry) {
    for (const undo of entry.granted.values()) {
      try {
        undo();
      } catch {}
    }
    entry.granted.clear();
  }

  function forget(agent) {
    const entry = live.get(agent);
    if (entry === undefined) return;
    live.delete(agent);
    release(entry);
  }

  /** 项目的关联改了：这个项目里的会话重新对一遍。 */
  function projectChanged(primary) {
    for (const [agent, entry] of live) {
      if (store.projectOf(entry.root, sep) === primary) sync(agent);
    }
    if (winGrant !== undefined) reconcileWindows();
  }

  /**
   * Windows：现在该有的 [根目录, 文件夹] = 活着的会话的根目录 × 所在项目能用的关联文件夹；记着的加过的里面，
   * 文件夹已不关联到根目录所在项目的撤掉（根目录现在没有会话的不算多余，下次打开不用再铺一遍）。
   */
  function reconcileWindows() {
    winQueue = winQueue.then(async () => {
      const has = new Map(store.winGrants().map(([root, dir]) => [JSON.stringify([root, dir]), [root, dir]]));
      const linked = (root, dir) => {
        const primary = store.projectOf(root, sep);
        return primary !== undefined && store.available(primary).includes(dir);
      };
      let changed = false;
      for (const [key, [root, dir]] of has) {
        if (linked(root, dir)) continue;
        try {
          await winGrant(root, dir, { revoke: true });
        } catch (error) {
          tell(`revoke:${key}`, `qiao-workspaces: cannot take back command write access to ${dir}: ${error instanceof Error ? error.message : error}`);
        }
        has.delete(key);
        changed = true;
      }
      for (const entry of live.values()) {
        const primary = store.projectOf(entry.root, sep);
        if (primary === undefined) continue;
        for (const dir of store.available(primary)) {
          const key = JSON.stringify([entry.root, dir]);
          if (has.has(key) || inside(dir, entry.root) || inside(entry.root, dir)) continue;
          if (now() - (failedAt.get(key) ?? -Infinity) < WIN_RETRY_MS) continue;
          try {
            await winGrant(entry.root, dir);
            has.set(key, [entry.root, dir]);
            failedAt.delete(key);
            changed = true;
          } catch (error) {
            failedAt.set(key, now());
            tell(`win:${key}`, `qiao-workspaces: commands cannot write ${dir} (file tools still can): ${error instanceof Error ? error.message : error}`);
          }
        }
      }
      if (changed) store.setWinGrants([...has.values()]);
    }).catch((error) => warn(`qiao-workspaces: ${error instanceof Error ? error.message : error}`));
    return winQueue;
  }

  return {
    sync,
    forget,
    projectChanged,
    /** 启动时对一遍 Windows 的写权限条目（撤掉已不关联的）。 */
    start: () => (winGrant === undefined ? Promise.resolve() : reconcileWindows()),
    dispose() {
      for (const entry of live.values()) release(entry);
      live.clear();
    },
    /** 测试用。 */
    settled: () => winQueue,
    granted: (agent) => [...(live.get(agent)?.granted.keys() ?? [])],
  };
}
