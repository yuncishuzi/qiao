// 助手设置里「本机 Agent 自己的模型、思考强度」两行（dsh-qiao-bot 的 LocalAgentRows）：列什么、默认写什么、选了发什么。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-bot/client.js");
let plan = [], at = 0, effects = [];
const react = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.length <= 1 ? children[0] : children } }),
  Component: class {}, Fragment: "Fragment", useRef: () => ({ current: null }), useSyncExternalStore: (_, read) => read(),
  useState: (init) => [plan[at++] ?? (typeof init === "function" ? init() : init), () => {}],
  useEffect: (run) => effects.push(run), useLayoutEffect: () => {}, useMemo: (make) => make(), useCallback: (fn) => fn,
};
const ui = new Proxy({}, { get: (_, key) => (key === "Icons" ? new Proxy({}, { get: (__, icon) => `ui.Icons.${String(icon)}` }) : `ui.${String(key)}`) });
let loaded;
new Function("window", readFileSync(CLIENT, "utf8"))({ __ModuleLoader__: { load: ({ factory, chunk }) => { if (!chunk) loaded = factory((name) => (name === "react" ? react : name === "dsh-qiao-ui" ? ui : {})); } } });
const { LocalAgentRows, DICTS } = loaded.__test;
const t = (key, vars = {}) => String(DICTS.zh[key] ?? key).replace(/\{(\w+)\}/g, (all, name) => vars[name] ?? all);

const bot = { id: "b", name: "Coder", model: "local-agent/codex" };
const roster = { models: [{ ref: bot.model, provider: "local-agent", id: "codex", name: "Codex" }] };
const INFO = { models: [{ value: "x-1", name: "X 1" }, { value: "x-2", name: "X 2" }], efforts: [{ value: "low", name: "Low" }, { value: "ultra", name: "Ultra" }], own: { model: "x-1", effort: "low" }, pick: {} };
function rows(info, failed = null) {
  const asked = [], sent = [];
  const env = { team: { actions: { localAgentOptions: async (id) => { asked.push(id); return INFO; }, localAgentOptionSet: async (id, patch) => { sent.push([id, patch]); return { pick: patch }; } } } };
  plan = [info, failed]; at = 0; effects = [];
  const tree = LocalAgentRows({ t, env, roster, bot, disabled: false });
  for (const run of effects) run?.();
  const list = tree === null ? [] : [tree.props.children].flat().filter(Boolean).map((row) => ({ label: row.props.label, error: row.props.error, field: row.props.children.props }));
  return { list, asked, sent };
}

test("the agent's models and levels are listed; without a pick it says what the agent uses by itself", async () => {
  const { list, asked, sent } = rows(INFO);
  assert.deepEqual(asked, ["b"]);
  assert.deepEqual(list.map((row) => row.label), ["Codex 的模型", "思考强度"]);
  assert.deepEqual(list[0].field.options, [{ value: "", label: "跟随它自己的设置（X 1）" }, { value: "x-1", label: "X 1" }, { value: "x-2", label: "X 2" }]);
  assert.deepEqual(list[1].field.options.map((option) => option.label), ["跟随它自己的设置（低）", "低", "Ultra"]);
  list[0].field.onChange("x-2");
  list[1].field.onChange("");
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(sent, [["b", { model: "x-2" }], ["b", { effort: null }]]);
});

test("a pick the agent no longer lists stays in sight; still asking or failed: nothing to pick; no options at all: no rows", () => {
  const gone = rows({ ...INFO, pick: { model: "old" } }).list[0].field;
  assert.deepEqual([gone.value, gone.options.at(-1)], ["old", { value: "old", label: "old" }]);
  const waiting = rows(null).list;
  assert.deepEqual([waiting.length, waiting[0].field.disabled, waiting[0].field.options[0].label], [1, true, "正在读取…"]);
  const failed = rows(null, new Error("Codex 没能启动")).list[0];
  assert.deepEqual([failed.error.message, failed.field.disabled], ["Codex 没能启动", true]);
  assert.equal(rows({ models: [], efforts: [], own: {}, pick: {} }).list.length, 0);
  assert.deepEqual(rows({ models: [], efforts: [], own: {}, pick: { model: "old" } }).list.map((row) => row.field.value), ["old"], "a pick can still be taken off");
});
