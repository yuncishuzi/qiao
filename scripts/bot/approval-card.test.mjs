// 授权卡正文给不懂技术的人看（dsh-qiao-bot client.js 的 PlainApprovalCard；kb rule-packs §19.5 第 4 条）。
// 远山 12-09 12:00，用户：「你那个权限提示我根本看不懂到底要做啥」——那张是同事小方在群「自动化」里发起、小巧要跑的 pwsh，
// 正文是整条 PowerShell。现在宿主写了大白话（approval.plain）的卡都按大白话画，原始的话和命令收进「具体内容」。
// Run with the runtime's Node: "$RT/node" --test scripts/bot/approval-card.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-bot/client.js");

function loadClient(open = false) {
  let exported;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    Fragment: "fragment",
    // 「具体内容」展开与否：第一个 useState(false) 是 open。
    useState: (initial) => [initial === false ? open : typeof initial === "function" ? initial() : initial, () => {}],
    useRef: (value = null) => ({ current: value }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useMemo: (make) => make(),
    useCallback: (fn) => fn,
    useContext: (context) => context?._current ?? context?._defaultValue,
    createContext: (value) => ({ _defaultValue: value, Provider: "provider" }),
    useSyncExternalStore: (_, read) => read(),
  };
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? react : {})); } } };
  new Function("window", readFileSync(CLIENT, "utf8"))(window);
  return exported;
}

const fill = (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ""));
const textsOf = (node) => {
  const out = [];
  const walk = (value) => {
    if (value === null || value === undefined || value === false) return;
    if (typeof value === "string" || typeof value === "number") return void out.push(String(value));
    if (Array.isArray(value)) return value.forEach(walk);
    for (const child of value.children ?? []) walk(child);
  };
  walk(node.children);
  return out.join("\n");
};
const card = (approval, open = false) => {
  const { DICTS, PlainApprovalCard } = loadClient(open).__test;
  const t = (key, values) => fill(DICTS.zh[key] ?? key, values);
  return { node: PlainApprovalCard({ t, env: { team: { actions: {} } }, bot: { id: "m1", name: "小巧" }, approval }), t };
};

const COMMAND = "$p='D:\\PLC\\自动化工程项目\\远山科技\\低压\\南平\\东湖明辉供热有限公司1.28MW 屋顶分布式光伏发电建设项目'; if(Test-Path $p){ Get-ChildItem $p -Recurse | Select-Object FullName,Length,LastWriteTime }";
const PLAIN = "小巧要查看文件和文件夹，涉及 D 盘上的「东湖明辉供热有限公司1.28MW 屋顶分布式光伏发电建设项目」。这是同事小方在群「自动化」里让它做的，要用你的电脑和身份，所以先等你同意。";
const memberCard = { id: "a1", botId: "m1", roomId: "r1", tool: "pwsh", reason: `小方 (a colleague the group "自动化" is shared with, not the user) started this work: Run a command on this computer: ${COMMAND}`, display: { zh: `小方发起：在这台电脑上运行命令：${COMMAND}`, en: "…" }, detail: { code: COMMAND }, member: { account: "u2", name: "小方", roomId: "r1" }, plain: PLAIN };

test("同事发起的命令卡：正文是大白话，命令和原文收在「具体内容」里", () => {
  const { node, t } = card(memberCard);
  const shown = textsOf(node);
  assert.match(shown, /小巧要查看文件和文件夹/);
  assert.doesNotMatch(shown, /Get-ChildItem|Test-Path|\$p=/, "折起来时看不到命令");
  assert.match(shown, new RegExp(t("approval.showDetail")));
  assert.equal(node.props.title, t("approval.titleMember", { name: "小方" }));
  const opened = textsOf(card(memberCard, true).node);
  assert.match(opened, /Get-ChildItem/, "点开「具体内容」能看到命令");
  assert.match(opened, /小方发起：在这台电脑上运行命令/);
});

test("沙箱越权卡：正文没有 sandbox / danger-full-access / escalate，原话收在「具体内容」里", () => {
  const escalation = { id: "a2", botId: "m1", tool: "pwsh", reason: "escalate sandbox to danger-full-access: 要做今天的「AI改」跟踪表，沙箱只允许写工作区。", display: { zh: "允许本次操作使用 danger-full-access 权限：…", en: "…" }, detail: { code: "Copy-Item 'D:\\PLC\\a.xls' 'D:\\PLC\\b.xls'" }, plain: "小巧要复制文件，涉及 D 盘上的「a.xls」和「b.xls」（要做今天的「AI改」跟踪表）。这超出了它平时自己能做的范围，所以先等你同意。" };
  const { node } = card(escalation);
  const shown = `${node.props.title}\n${node.props.sub}\n${textsOf(node)}`;
  assert.doesNotMatch(shown, /sandbox|danger-full-access|escalate|沙箱|Copy-Item/i);
  assert.match(textsOf(card(escalation, true).node), /escalate sandbox to danger-full-access/);
});

test("宿主还在写大白话时先占位，不先露命令", () => {
  const { node, t } = card({ ...memberCard, plain: undefined, plainPending: true });
  const shown = textsOf(node);
  assert.match(shown, new RegExp(t("approval.plainPending")));
  assert.doesNotMatch(shown, /Get-ChildItem/);
});

test("宿主兜底写的那句（plainFallback）：命令直接摆在下面，不折叠", () => {
  const code = "gci D:\\PLC\\旧备份 -Recurse | % { $_.Delete() }";
  const { node } = card({ id: "a3", botId: "m1", tool: "pwsh", reason: "escalate sandbox to danger-full-access: 整理旧备份", detail: { code }, plain: "小巧要在这台电脑上运行一条命令，涉及 D 盘上的「旧备份」（整理旧备份）。这超出了它平时自己能做的范围，所以先等你同意。", plainFallback: true });
  const shown = textsOf(node);
  assert.match(shown, /运行一条命令/);
  assert.match(shown, /\$_\.Delete\(\)/, "折起来时也看得到命令");
});
