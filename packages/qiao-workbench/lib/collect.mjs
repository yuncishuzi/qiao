// 收集一个目录里的文件（给依赖打包用）：跳过符号链接（报错）、按过滤函数去掉不要的。
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";

export function collect(dir, { into = "", skip = () => false } = {}) {
  const out = [];
  const walk = (at) => {
    for (const name of readdirSync(at).sort()) {
      const full = join(at, name);
      const rel = relative(dir, full).split(sep).join(posix.sep);
      if (skip(rel, name)) continue;
      const st = lstatSync(full);
      if (st.isSymbolicLink()) throw new Error(`不收符号链接：${rel}`);
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) out.push({ path: into ? `${into}/${rel}` : rel, mode: st.mode & 0o111 ? 0o755 : 0o644, content: readFileSync(full) });
    }
  };
  walk(dir);
  return out;
}
