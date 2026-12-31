/**
 * tool-defs.js — 把 tool-spec.js 的作者写法（dsh `defineTool` 的 ValueSchemaSpec）转成 dsh 认的
 * 原始 ToolDefinition（JSON Schema）。
 *
 * 为什么要自己转：Qiao 的插件用绝对路径加载，解析不到 `@deepseek-ai/dsh-tools`，没有 `defineTool`
 * 可用（dsh-qiao-browser 也是直接给 ToolDefinition）。上游的 spec 用的是 defineTool 那套写法：
 * 每个属性上 `required: true`、`{ type: 'json' }` 表示任意 JSON。这里只实现 spec 里用到的子集。
 */

/**
 * ValueSchemaSpec 的一个节点 → JSON Schema 节点。
 * @param {object} spec
 * @returns {object}
 */
export function valueToJsonSchema(spec) {
  if (!spec || typeof spec !== 'object') return {};
  if (spec.type === 'json') {
    return spec.description ? { description: spec.description } : {};
  }
  const out = {};
  for (const [key, value] of Object.entries(spec)) {
    if (key === 'required' || key === 'properties' || key === 'items') continue;
    out[key] = value;
  }
  if (spec.items) out.items = valueToJsonSchema(spec.items);
  if (spec.properties) {
    const { properties, required } = propertiesToJsonSchema(spec.properties);
    out.properties = properties;
    if (required.length > 0) out.required = required;
  }
  return out;
}

function propertiesToJsonSchema(props) {
  const properties = {};
  const required = [];
  for (const [name, spec] of Object.entries(props)) {
    properties[name] = valueToJsonSchema(spec);
    if (spec?.required === true) required.push(name);
  }
  return { properties, required };
}

/**
 * 工具的参数表（每个属性一个 spec）→ 对象根的 JSON Schema。
 * @param {Record<string, object>} params
 */
export function parametersToJsonSchema(params) {
  const { properties, required } = propertiesToJsonSchema(params ?? {});
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

/**
 * 模型偶尔把布尔、数字写成字符串（`"dryRun": "true"`，2026-11-05 实测），按参数表的类型转回来，
 * 别让一次笔误白跑一轮。只转能无歧义转换的值，其余原样交给后面的校验报错。
 * @param {Record<string, object>} params  tool-spec 的参数表
 * @param {object} args  模型给的参数（宿主冻结过，返回新对象）
 */
export function coerceArgs(params, args) {
  if (!args || typeof args !== 'object') return args;
  const out = { ...args };
  for (const [name, spec] of Object.entries(params ?? {})) {
    const v = out[name];
    if (typeof v !== 'string') continue;
    const s = v.trim();
    if (spec?.type === 'boolean' && /^(true|false)$/i.test(s)) out[name] = s.toLowerCase() === 'true';
    else if ((spec?.type === 'integer' || spec?.type === 'number') && s !== '' && Number.isFinite(Number(s))) {
      const n = Number(s);
      if (spec.type === 'number' || Number.isInteger(n)) out[name] = n;
    }
  }
  return out;
}

/**
 * `advanced` 里的参数（tool-spec.js 的 `advancedParameters`）展开回顶层：只认登记过的名字，
 * 顶层已有的不被覆盖。模型偶尔把对象写成 JSON 字符串，能解析就照用；解析不了就当没给。
 * @param {object} spec
 * @param {object} args
 */
export function expandAdvanced(spec, args) {
  if (!args || typeof args !== 'object' || !spec.advancedParameters || !('advanced' in args)) return args;
  const { advanced, ...rest } = args;
  let extra = advanced;
  if (typeof extra === 'string') {
    try { extra = JSON.parse(extra); } catch { extra = null; }
  }
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return rest;
  const out = { ...rest };
  for (const name of Object.keys(spec.advancedParameters)) {
    if (name in extra && !(name in out)) out[name] = extra[name];
  }
  return out;
}

/**
 * spec + execute → 可以直接 `ctx.tools.register()` 的 ToolDefinition。
 *
 * @param {object} spec  tool-spec.js 里某个 `*ToolSpec()` 的返回值
 * @param {(args:object, exec:object) => Promise<unknown>} execute
 */
export function toToolDefinition(spec, execute) {
  return {
    name: spec.name,
    description: spec.description,
    parameters: parametersToJsonSchema(spec.parameters),
    output: {
      schema: valueToJsonSchema(spec.output.schema),
      render: spec.output.render,
    },
    ...(spec.timeoutMs ? { timeoutMs: spec.timeoutMs } : {}),
    ...(spec.isConcurrencySafe ? { isConcurrencySafe: spec.isConcurrencySafe } : {}),
    execute: (args, exec) => execute(coerceArgs({ ...spec.parameters, ...spec.advancedParameters }, expandAdvanced(spec, args)), exec),
  };
}
