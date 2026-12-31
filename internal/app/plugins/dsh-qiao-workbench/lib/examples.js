/**
 * 内置示例工作台（用户 12-11：只给一个「创建工作台」，用户不知道能做到什么程度）。
 * 启动时把示例复制一份到「自己做的工作台」文件夹（user/<id>），之后就是普通的自己做的工作台：能用、能编辑、能删。
 * 每个示例只放一次：放过的记在 <工作台根>/examples.json，用户删了不再放回来；user/ 里已经有同名文件夹的不动它。
 * 跟着 Qiao 升级：用户那份还是原样（和当时放进去的、或以前发过的哪一版一样，examples/history.json）就换成新版；
 * 改过的（点「编辑」让 AI 改过）、正在编辑的不动。
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ID = /^[a-z][a-z0-9-]*$/;

/** 一组文件（[相对路径, 内容]）的指纹：按路径排序，路径和内容都算进去。 */
export function hashFiles(files) {
  const hash = createHash("sha256");
  for (const [name, content] of [...files].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    hash.update(name.replaceAll("\\", "/"));
    hash.update("\0");
    hash.update(content);
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** 一个文件夹（工作台包）的指纹；.DS_Store 这类系统文件不算。 */
export function hashDir(dir) {
  const files = [];
  const walk = (d, prefix) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (entry.name === ".DS_Store" || entry.name === "Thumbs.db" || entry.name === "desktop.ini") continue;
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p, `${prefix}${entry.name}/`);
      else if (entry.isFile()) files.push([`${prefix}${entry.name}`, readFileSync(p)]);
    }
  };
  walk(dir, "");
  return hashFiles(files);
}

/**
 * @param sources - 示例文件夹的列表（每个里面有 workbench.json，文件夹名就是 id）。
 * @param userDir - 自己做的工作台的文件夹（user/）。
 * @param stateFile - 记放过哪些的文件。
 * @returns 这次放进去的 id。
 */
export function seedExamples({ sources, userDir, stateFile, history = {}, isEditing = () => false, log = () => {} }) {
  let state = { seeded: [], hashes: {} };
  try {
    const data = JSON.parse(readFileSync(stateFile, "utf8"));
    if (Array.isArray(data?.seeded)) state = { seeded: data.seeded.filter((id) => typeof id === "string"), hashes: data.hashes && typeof data.hashes === "object" ? { ...data.hashes } : {} };
  } catch {}
  const seeded = new Set(state.seeded);
  const hashes = state.hashes;
  const added = [];
  const updated = [];
  let changed = false;
  for (const dir of sources) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(dir, "workbench.json"), "utf8"));
    } catch {
      continue;
    }
    const id = manifest?.id;
    if (typeof id !== "string" || !ID.test(id)) continue;
    // 放过的：用户那份还是原样（和当时放进去的、或以前发过的哪一版一模一样）就换成这一版；改过的、删了的不动（用户 12-11）
    if (seeded.has(id)) {
      const target = join(userDir, id);
      if (!existsSync(target) || isEditing(id)) continue;
      try {
        const shipped = hashDir(dir);
        const current = hashDir(target);
        if (current === shipped) {
          if (hashes[id] !== shipped) (hashes[id] = shipped), (changed = true);
          continue;
        }
        const pristine = current === hashes[id] || (history[id] ?? []).includes(current);
        if (!pristine) continue;
        const tmp = join(userDir, `.${id}-updating`);
        const old = join(userDir, `.${id}-old`);
        rmSync(tmp, { recursive: true, force: true });
        rmSync(old, { recursive: true, force: true });
        cpSync(dir, tmp, { recursive: true });
        renameSync(target, old);
        try {
          renameSync(tmp, target);
        } catch (error) {
          renameSync(old, target);
          throw error;
        }
        rmSync(old, { recursive: true, force: true });
        hashes[id] = shipped;
        changed = true;
        updated.push(id);
      } catch (error) {
        log(`示例 ${id} 没更新：${error instanceof Error ? error.message : String(error)}`);
      }
      continue;
    }
    seeded.add(id);
    changed = true;
    const target = join(userDir, id);
    // 用户已经有同 id 的（自己做的、改过的）：不覆盖，只记成放过
    if (existsSync(target)) continue;
    try {
      mkdirSync(userDir, { recursive: true });
      // 先复制到临时文件夹再改名：中途失败不留半截（半截的工作台会被当成坏了的显示出来）
      const tmp = join(userDir, `.${id}-seeding`);
      rmSync(tmp, { recursive: true, force: true });
      cpSync(dir, tmp, { recursive: true });
      renameSync(tmp, target);
      hashes[id] = hashDir(target);
      added.push(id);
    } catch (error) {
      seeded.delete(id);
      log(`示例 ${id} 没放进去：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (changed) {
    try {
      writeFileSync(`${stateFile}.tmp`, `${JSON.stringify({ seeded: [...seeded], hashes }, null, 2)}\n`);
      renameSync(`${stateFile}.tmp`, stateFile);
    } catch (error) {
      log(`examples.json 没写进去：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (updated.length > 0) log(`示例更新到这一版：${updated.join("、")}`);
  return added;
}

/** 插件带的「发出去过的版本」指纹（examples/history.json，scripts/workbench/example-history.mjs 生成）。 */
export function exampleHistory(pluginDir) {
  try {
    const data = JSON.parse(readFileSync(join(pluginDir, "examples", "history.json"), "utf8"));
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

/** 插件里的示例文件夹：examples/ 下每个子文件夹（「创建工作台」技能里那个小看板只给 AI 照着写，不放）。 */
export function exampleSources(pluginDir) {
  const out = [];
  const root = join(pluginDir, "examples");
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) if (entry.isDirectory() && ID.test(entry.name)) out.push(join(root, entry.name));
  } catch {}
  return out;
}
