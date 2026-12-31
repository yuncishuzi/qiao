/**
 * 有后台盯着的时候屏幕不熄（12-19 用户：盯着任务时保持不息屏）。按引用计数：第一个盯着的拿住，最后一个放掉才松。
 *
 * - macOS：起系统自带的 caffeinate -d -i（不让屏幕和电脑因为闲着睡下去），-w 跟着本进程：插件进程没了它也退。
 * - Windows：起一个不显示窗口的 PowerShell，调 SetThreadExecutionState（屏幕要亮着、系统要醒着），等本进程退出；
 *   线程在，设定就在，杀掉就恢复。
 * - 别的系统：不做。
 * 起不来（没有这个命令、被拦）不报错，盯照常，只是可能熄屏。
 */
import { spawn as spawnChild } from "node:child_process";

const WIN_SCRIPT = (pid) => [
  "$ErrorActionPreference='SilentlyContinue';",
  "Add-Type -Namespace Q -Name P -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);';",
  // ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
  "[Q.P]::SetThreadExecutionState([uint32]2147483651) | Out-Null;",
  `Wait-Process -Id ${pid}`,
].join(" ");

/**
 * @param platform - process.platform。
 * @param spawn - 测试换掉。
 * @returns `{ hold() → release() }`：hold 一次就要 release 一次（release 多叫无害）。
 */
export function createAwake({ platform = process.platform, spawn = spawnChild, pid = process.pid, log = () => {} } = {}) {
  let count = 0;
  let child = null;
  const start = () => {
    try {
      if (platform === "darwin") child = spawn("/usr/bin/caffeinate", ["-d", "-i", "-w", String(pid)], { stdio: "ignore" });
      else if (platform === "win32") child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", WIN_SCRIPT(pid)], { stdio: "ignore", windowsHide: true });
      else return;
      // 上一个进程退出时，下一次监控可能已经启动。
      const started = child;
      const clear = () => { if (child === started) child = null; };
      started.on?.("error", clear);
      started.on?.("exit", clear);
      child.unref?.();
      log("屏幕保持常亮：开");
    } catch {
      child = null;
    }
  };
  const end = () => {
    const c = child;
    child = null;
    if (!c) return;
    try { c.kill(); } catch { /* 已经没了 */ }
    log("屏幕保持常亮：关");
  };
  return {
    hold() {
      count += 1;
      if (count === 1) start();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        count = Math.max(0, count - 1);
        if (count === 0) end();
      };
    },
    get holding() { return count > 0; },
  };
}
