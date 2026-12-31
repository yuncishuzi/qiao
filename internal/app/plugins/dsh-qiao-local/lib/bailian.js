/**
 * 用户自己的百炼 Key（只在社区版里有）：电脑操作的小判断（决策模型）和实时语音识别。两样各有开关，都默认关。
 *
 * 百炼的 Key 有两种，地址不一样：
 *  - 套餐（Token Plan，sk-sp- 开头）：决策模型走套餐的地址；套餐里没有流式语音识别，实时语音用不了；
 *  - 按量付费（sk- 开头）：决策模型的地址里要有业务空间 ID；实时语音不用。
 * Key 存在 dsh 的凭据里（只写不读，不进备份），开关和业务空间 ID 存在 qiao-local/models.json。
 */
import { readJson, writeJson } from "./roles.js";

export const KEY_REF = "QIAO_BAILIAN_API_KEY";
/** 以前只能用环境变量配的那个名字：没在设置里填过 Key 时照旧认它，只给决策模型。 */
export const ENV_KEY = "MY_BAILIAN_API_KEY";
const PLAN_BASE = "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1";
export const planKey = (key) => /^sk-sp-/i.test(String(key ?? ""));

const invalid = (code) => Object.assign(new Error(code), { code: `bailian/${code}` });

export function checkKey(value) {
  const key = typeof value === "string" ? value.trim() : "";
  if (!/^sk-[\x21-\x7E]{8,300}$/.test(key) || /["'=]/.test(key)) throw invalid("key");
  return key;
}
/** 业务空间 ID；贴整个地址进来也认。空的为 ""。 */
export function checkSpace(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (raw === "") return "";
  const id = raw.replace(/^https:\/\//i, "").split(/[./]/)[0];
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{2,62}$/.test(id)) throw invalid("space");
  return id;
}
/** 决策模型的地址；还缺业务空间 ID 为 null。 */
export function decideBase(key, space) {
  if (planKey(key)) return PLAN_BASE;
  return space ? `https://${space}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` : null;
}

export function createBailian({ file, credentials, env = process.env }) {
  const saved = () => {
    const value = readJson(file).bailian ?? {};
    return { decide: value.decide === true, voice: value.voice === true, space: typeof value.space === "string" ? value.space : "" };
  };
  const stored = async () => {
    try {
      const got = await credentials()?.resolve?.(KEY_REF);
      return (typeof got === "string" ? got : got?.value) || null;
    } catch {
      return null;
    }
  };
  return {
    /** 给设置页看的：Key 只说有没有、是不是套餐的。 */
    async view() {
      const [key, now] = [await stored(), saved()];
      return { ...now, key: key !== null, plan: planKey(key), decideReady: key !== null && decideBase(key, now.space) !== null, voiceReady: key !== null && !planKey(key) };
    },
    async save({ key, space, decide, voice }) {
      const store = credentials();
      const next = saved();
      if (space !== undefined) next.space = checkSpace(space);
      const fresh = key === undefined || key === "" ? undefined : key === null ? null : checkKey(key);
      const using = fresh === undefined ? await stored() : fresh;
      if (decide !== undefined) next.decide = decide === true;
      if (voice !== undefined) next.voice = voice === true;
      if (next.decide && (using === null || decideBase(using, next.space) === null)) {
        if (decide === true) throw invalid(using === null ? "key" : "space");
        next.decide = false;
      }
      if (next.voice && (using === null || planKey(using))) {
        if (voice === true) throw invalid(using === null ? "key" : "plan");
        next.voice = false;
      }
      if (typeof fresh === "string") await store.set(KEY_REF, fresh);
      else if (fresh === null && (await stored()) !== null) await store.unset(KEY_REF);
      writeJson(file, { ...readJson(file), bailian: next });
      return this.view();
    },
    /** 决策模型现在怎么连：`{ key, base }`，没开、没配齐为 null。 */
    async decide() {
      const [key, now] = [await stored(), saved()];
      if (key !== null) {
        const base = decideBase(key, now.space);
        return now.decide && base !== null ? { key, base } : null;
      }
      const own = String(env[ENV_KEY] ?? "").trim();
      const base = own === "" ? null : decideBase(own, now.space);
      return base === null ? null : { key: own, base };
    },
    /** 实时语音用的 Key；没开、是套餐的 Key 为 null。 */
    async voice() {
      const key = await stored();
      return key !== null && saved().voice && !planKey(key) ? key : null;
    },
  };
}
