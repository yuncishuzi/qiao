// 实时盘面量过的形状（lib/live.js 收尾时解法交的 keep）：只记行列和取样灵敏度，按应用和窗口标题的摘要存。
// 不存图、位置、颜色、内容和窗口名。
import { readFile, mkdir, rename, writeFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { digest } from "./selection-plan.js";

const valid = r => Number.isInteger(r?.threshold) && r.threshold>=1 && r.threshold<=64 &&
  [r.rows,r.cols].every(v=>Number.isInteger(v)&&v>=5&&v<=64);

export function layoutPriors(file) {
  let tail=Promise.resolve();
  async function load() {
    let rows;
    try { rows=JSON.parse(await readFile(file,"utf8")); }
    catch(e) { if(e.code==="ENOENT") return []; throw e; }
    if (!Array.isArray(rows) || rows.length>32 || rows.some(r=> !/^[a-f0-9]{64}$/.test(r?.key) || !valid(r)))
      throw Error("invalid layout");
    return rows;
  }
  return (app,title,privateMode)=>{
    const key=digest([app,title]);
    return {
      async read() {
        if(privateMode()) return;
        await tail;
        return (await load()).find(r=>r.key===key);
      },
      save({rows,cols,threshold}={}) {
        const op=tail.then(async()=>{
          if(privateMode() || !valid({rows,cols,threshold})) return;
          const old=await load();
          if(old.some(r=>r.key===key && r.rows===rows && r.cols===cols && r.threshold===threshold)) return;
          const next=[{key,rows,cols,threshold},...old.filter(r=>r.key!==key)].slice(0,32);
          await mkdir(dirname(file),{recursive:true,mode:0o700});
          const temp=file+"."+randomUUID();
          try {
            await writeFile(temp,JSON.stringify(next),{flag:"wx",mode:0o600});
            if(!privateMode()) await rename(temp,file);
          } finally { await rm(temp,{force:true}); }
        });
        tail=op.catch(()=>{});
        return op;
      },
    };
  };
}
