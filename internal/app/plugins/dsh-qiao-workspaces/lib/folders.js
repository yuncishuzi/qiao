// 项目的关联文件夹（「管理项目目录」）：项目主文件夹 → 其他文件夹，存在 $DSH_HOME/qiao-project-folders.json。
//
// 以前存在 multi-root 插件（@dsh-electron/dsh-plugin-multi-root-workspace）自己的 storages/multi_root_workspace.json，
// 那个插件只支持它列出的 dsh 版本（0.3.0 不在里面），Qiao 改成自己记、自己授权（grants.js）。第一次读时没有自己的文件，
// 就把插件那份的 tables.roots[主文件夹].roots[].path 搬过来，原文件不动。
//
// winGrants：Windows 上给关联文件夹加过写权限条目（ACE）的 [沙箱根目录, 文件夹]，取消关联或下次启动发现已不关联时撤掉。
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, sep as pathSep } from "node:path";

export const FILE = "qiao-project-folders.json";
export const LEGACY_FILE = join("storages", "multi_root_workspace.json");

/** 插件那份里的关联：{ 主文件夹: [文件夹…] }；读不了或格式不对时空。 */
export function legacyFolders(text) {
  try {
    const roots = JSON.parse(text)?.tables?.roots;
    if (roots === null || typeof roots !== "object") return {};
    const projects = {};
    for (const [primary, entry] of Object.entries(roots)) {
      const paths = (Array.isArray(entry?.roots) ? entry.roots : []).map((root) => root?.path).filter((path) => typeof path === "string" && path !== "" && path !== primary);
      if (paths.length) projects[primary] = [...new Set(paths)];
    }
    return projects;
  } catch {
    return {};
  }
}

const isDirectory = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/**
 * @param {{ home?: string, onChange?: (primary: string) => void }} options home 是 DSH_HOME；没有时只记在内存里（测试）。
 */
export function createFolderStore({ home, onChange = () => {} } = {}) {
  const file = home ? join(home, FILE) : undefined;
  let data = { version: 1, projects: {}, winGrants: [] };
  if (file && existsSync(file)) {
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      data = { version: 1, projects: saved?.projects ?? {}, winGrants: Array.isArray(saved?.winGrants) ? saved.winGrants : [] };
    } catch (error) {
      console.warn("qiao-workspaces: project folders unreadable, starting empty:", error instanceof Error ? error.message : error);
    }
  } else if (home && existsSync(join(home, LEGACY_FILE))) {
    data.projects = legacyFolders(readFileSync(join(home, LEGACY_FILE), "utf8"));
    if (Object.keys(data.projects).length) save();
  }

  function save() {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, `${JSON.stringify(data, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
  }

  const paths = (primary) => data.projects[primary] ?? [];
  return {
    /** 关联的文件夹（不含主文件夹），state 为 missing 的是现在找不到的。 */
    list: (primary) => paths(primary).map((path) => ({ id: path, path, state: isDirectory(path) ? "available" : "missing" })),
    /** 能用的关联文件夹路径。 */
    available: (primary) => paths(primary).filter(isDirectory),
    projects: () => Object.keys(data.projects),
    /** 包含 path 的项目主文件夹（最长的那个），没有时 undefined。 */
    projectOf(path, sep = pathSep) {
      let best;
      for (const primary of Object.keys(data.projects)) {
        if ((path === primary || path.startsWith(primary.endsWith(sep) ? primary : primary + sep)) && (best === undefined || primary.length > best.length)) best = primary;
      }
      return best;
    },
    add(primary, path) {
      if (path === primary || paths(primary).includes(path)) return;
      data.projects[primary] = [...paths(primary), path];
      save();
      onChange(primary);
    },
    remove(primary, path) {
      if (!paths(primary).includes(path)) return;
      const rest = paths(primary).filter((entry) => entry !== path);
      if (rest.length) data.projects[primary] = rest;
      else delete data.projects[primary];
      save();
      onChange(primary);
    },
    winGrants: () => data.winGrants.map(([root, path]) => [root, path]),
    setWinGrants(list) {
      data.winGrants = list.map(([root, path]) => [root, path]);
      save();
    },
  };
}
