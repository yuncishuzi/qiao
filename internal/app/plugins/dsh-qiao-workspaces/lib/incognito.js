// 「无痕项目」（用户 12-17）：新建项目时打开，项目里的会话全是无痕的（不读也不写用户的记忆）——dsh-qiao-kb 按会话的
// 工作目录问这里（projectOf）。清理时「删除项目和会话」把项目和里面的会话一起永久删掉（index.js），记忆不受影响：
// 无痕会话本来就没往记忆里写过东西。
//
// 记在 $DSH_HOME/qiao-incognito-projects.json：{ version: 1, projects: { <工作区 id>: { path, createdAt } } }，
// path 是项目主文件夹（dsh 记的规范路径），createdAt 是打开无痕的时间（毫秒）。
//
// 项目文件夹默认留着；用户在删除确认框里勾上时移到废纸篓 / 回收站（moveToTrash，能找回），不直接删。
// trashBlocker 挡住不该整个扔掉的文件夹：用户主目录和它的上级、桌面 / 文稿 / 下载这类系统文件夹、Qiao 自己的数据目录、
// 装着别的项目或关联文件夹的文件夹、磁盘根目录、Windows 的网络路径（那里没有回收站，会直接删掉）。
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, posix, sep as pathSep, win32 } from "node:path";

export const INCOGNITO_FILE = "qiao-incognito-projects.json";

/** path 等于 root 或在 root 里面。Windows 上不分大小写。 */
export function inside(path, root, { sep = pathSep, platform = process.platform } = {}) {
  if (typeof path !== "string" || typeof root !== "string" || path === "" || root === "") return false;
  const fold = (value) => (platform === "win32" ? value.toLowerCase() : value);
  const p = fold(path);
  const r = fold(root);
  return p === r || p.startsWith(r.endsWith(sep) ? r : r + sep);
}

/**
 * @param {{ home?: string, sep?: string, platform?: string }} options home 是 DSH_HOME；没有时只记在内存里（测试）。
 */
export function createIncognitoStore({ home, sep = pathSep, platform = process.platform } = {}) {
  const file = home ? join(home, INCOGNITO_FILE) : undefined;
  /** 工作区 id → { path, createdAt } */
  const projects = new Map();
  if (file && existsSync(file)) {
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      for (const [id, entry] of Object.entries(saved?.projects ?? {})) {
        if (typeof entry?.path !== "string" || !isAbsolute(entry.path)) continue;
        projects.set(id, { path: entry.path, createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : 0 });
      }
    } catch (error) {
      // 读不出来：先另存一份，下次写的时候不把它直接盖掉。
      console.warn("qiao-workspaces: incognito projects unreadable, starting empty:", error instanceof Error ? error.message : error);
      try {
        copyFileSync(file, `${file}.bad-${Date.now()}`);
      } catch {}
    }
  }

  function save() {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, `${JSON.stringify({ version: 1, projects: Object.fromEntries(projects) }, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
  }

  /** 改了就写下来；写不下来时内存退回原样再抛出，免得内存和文件对不上。 */
  function commit(change) {
    const before = new Map(projects);
    change();
    try {
      save();
    } catch (error) {
      projects.clear();
      for (const [id, entry] of before) projects.set(id, entry);
      throw error;
    }
  }
  return {
    ids: () => [...projects.keys()],
    has: (id) => projects.has(id),
    entry: (id) => projects.get(id),
    /** 把项目记成无痕。同一个文件夹以前的记录（比如那个项目被 dsh 的「删除项目」移走了）一起去掉。 */
    add(id, path, now = Date.now()) {
      commit(() => {
        for (const [other, entry] of projects) if (other !== id && entry.path === path) projects.delete(other);
        projects.set(id, { path, createdAt: now });
      });
    },
    /** 这个文件夹上新建了一个不是无痕的项目：以前留下的无痕记录不再算数。 */
    forgetPath(path) {
      if ([...projects.values()].some((entry) => entry.path === path)) {
        commit(() => {
          for (const [id, entry] of projects) if (entry.path === path) projects.delete(id);
        });
      }
    },
    remove(id) {
      if (projects.has(id)) commit(() => projects.delete(id));
    },
    /** cwd 所在的无痕项目 id：路径相同或在它里面，几个都包含时取最里面的；没有时 undefined。 */
    projectOf(cwd) {
      if (typeof cwd !== "string" || cwd === "") return undefined;
      let best;
      for (const [id, entry] of projects) {
        if (!inside(cwd, entry.path, { sep, platform })) continue;
        if (best === undefined || entry.path.length > projects.get(best).path.length) best = id;
      }
      return best;
    },
  };
}

/** 主目录下这些文件夹整个扔进废纸篓太危险（就算选成了项目文件夹）。比较时不分大小写。 */
const SYSTEM_FOLDERS = new Set(["desktop", "documents", "downloads", "library", "pictures", "movies", "music", "applications", "public", "videos", "onedrive", "icloud drive", "appdata", "dropbox", "google drive", "桌面", "文稿", "文档", "下载"]);

/**
 * 项目文件夹能不能移到废纸篓：能时 null，不能时说原因（只给日志和测试看，界面上不显示勾选项）。
 * @param folder 项目主文件夹。
 * @param options.home 用户主目录。
 * @param options.dataHome Qiao 的数据目录（DSH_HOME）。
 * @param options.others 别的项目的主文件夹和所有关联文件夹（这个项目自己的关联文件夹也算：它们不跟着删）。
 */
export function trashBlocker(folder, { home, dataHome, others = [], sep = pathSep, platform = process.platform } = {}) {
  const opts = { sep, platform };
  const path = platform === "win32" ? win32 : posix;
  if (typeof folder !== "string" || !path.isAbsolute(folder)) return "relative";
  if (platform === "win32" && /^[\\/]{2}/.test(folder)) return "network";
  if (path.dirname(folder) === folder) return "root";
  if (home && inside(home, folder, opts)) return "home";
  if (home && inside(path.dirname(folder), home, opts) && inside(home, path.dirname(folder), opts) && SYSTEM_FOLDERS.has(path.basename(folder).toLowerCase())) return "system";
  if (dataHome && (inside(folder, dataHome, opts) || inside(dataHome, folder, opts))) return "data";
  for (const other of others) {
    if (typeof other === "string" && other !== "" && inside(other, folder, opts)) return "other";
  }
  return null;
}

/** 有没有办法移到废纸篓 / 回收站。 */
export function canTrash(platform = process.platform) {
  return platform === "darwin" || platform === "win32";
}

// macOS：用 osascript 的 JavaScript 调 NSFileManager 的 trashItemAtURL（和访达「移到废纸篓」一样，能放回原处），
// 不经过访达，不会弹「想要控制访达」的授权。路径从参数传进去，不拼进脚本。
const MAC_TRASH = `function run(argv) {
  ObjC.import("Foundation");
  const error = Ref();
  const ok = $.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(argv[0]), null, error);
  if (!ok) throw new Error(error[0] ? ObjC.unwrap(error[0].localizedDescription) : "trash failed");
  return "ok";
}`;

// Windows：SHFileOperation 带 FOF_ALLOWUNDO 进回收站，不弹「确定要移到回收站吗」、不弹错误框、不显示进度
// （FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT）。进不了回收站时（回收站关了、文件夹超过它的上限）
// SHFileOperation 会直接永久删除：带上 FOF_WANTNUKEWARNING，那时先问用户（取消 = 失败，文件夹不动）；
// 不是固定磁盘（U 盘、网络盘，没有回收站）的一开始就不做。路径经环境变量传进去，不拼进命令。
const WIN_TRASH = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class QiaoTrash {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct SHFILEOPSTRUCT { public IntPtr hwnd; public uint wFunc; public string pFrom; public string pTo; public ushort fFlags; public bool fAnyOperationsAborted; public IntPtr hNameMappings; public string lpszProgressTitle; }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHFileOperation(ref SHFILEOPSTRUCT op);
  public static int Recycle(string path) {
    SHFILEOPSTRUCT op = new SHFILEOPSTRUCT();
    op.wFunc = 3;
    op.pFrom = path + "\\0\\0";
    op.fFlags = 0x0040 | 0x0010 | 0x0400 | 0x0004 | 0x4000;
    int code = SHFileOperation(ref op);
    return code != 0 ? code : (op.fAnyOperationsAborted ? 1223 : 0);
  }
}
'@
$drive = New-Object System.IO.DriveInfo([System.IO.Path]::GetPathRoot($env:QIAO_TRASH_PATH))
if ($drive.DriveType -ne [System.IO.DriveType]::Fixed) { [Console]::Error.WriteLine("not a fixed drive: no Recycle Bin"); exit 1 }
$code = [QiaoTrash]::Recycle($env:QIAO_TRASH_PATH)
if ($code -ne 0) { [Console]::Error.WriteLine("SHFileOperation $code"); exit 1 }`;

/**
 * 把文件夹移到废纸篓 / 回收站。失败时抛错（文件夹原样留着）。
 * @param options.run (file, args, options) => Promise，测试时替换。
 */
export async function moveToTrash(path, { platform = process.platform, run = execFileAsync } = {}) {
  if (platform === "darwin") {
    await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", MAC_TRASH, path], {});
  } else if (platform === "win32") {
    const root = process.env.SystemRoot || "C:\\Windows";
    // 多行脚本（here-string）走 -EncodedCommand（UTF-16LE 的 base64），不靠命令行引号。
    const encoded = Buffer.from(WIN_TRASH, "utf16le").toString("base64");
    await run(join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], {
      env: { ...process.env, QIAO_TRASH_PATH: path },
      windowsHide: true,
    });
  } else {
    throw new Error("No trash on this system");
  }
  if (existsSync(path)) throw new Error("The folder is still there");
}

function execFileAsync(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 60_000, maxBuffer: 1024 * 1024, ...options }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || error.message).trim().slice(0, 300)));
      else resolve(stdout);
    });
  });
}
