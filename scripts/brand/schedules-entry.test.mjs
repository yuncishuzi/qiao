// 侧栏里 dsh 的「自动化任务」入口改叫「定时任务」：同一个 id 盖住，还是 dsh 自己那一页；没有别的「自动化」入口。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../../internal/app/plugins/dsh-qiao-brand/client.js", import.meta.url), "utf8");
const node = (type, props) => ({ type, props });

test("dsh's schedules entry is renamed in place; there is no automation page", () => {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react/jsx-runtime" ? { jsx: node, jsxs: node } : name === "@deepseek-ai/dsh-client-ui-primitives" ? { IconClockOutlineRegular: "Clock" } : {})); } } };
  new Function("window", "globalThis", "document", source)(window, new EventTarget(), {});
  const { installSchedulesEntry } = exported.__test;
  const seen = [];
  let dicts;
  installSchedulesEntry({
    slots: { inject: (_name, fn) => fn(), register: (options, component) => { seen.push({ options, component }); return () => {}; } },
    locale: { register: (_name, value) => { dicts = value; }, bind: () => (key) => dicts.zh[key] },
    effect: (fn) => fn(),
  });
  assert.equal(seen.length, 1);
  const [{ options, component }] = seen;
  assert.deepEqual([options.name, options.id, options.priority, options.label()], ["sidebar.panellist", "schedules", -1, "定时任务"]);
  assert.equal(component({ size: 16 }).props.size, 16);
  assert.deepEqual(Object.keys(dicts.zh), Object.keys(dicts.en));
  assert.doesNotMatch(source, /qiao-automation|自动化中心/);
});
