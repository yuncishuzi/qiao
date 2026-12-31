// 页面检查器（lib/inspect.js installInspector，在沙箱页面里跑）：look 给的编号在页面整块重画以后还能用。
// 用一个最小的假 DOM 在 vm 里跑检查器源码（它本来就是原样拼进桥的，不能引用外面的名字）。
// 跑：node --test scripts/workbench/inspect.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { installInspector } from "../../internal/app/plugins/dsh-qiao-workbench/lib/inspect.js";
import { inspectText } from "../../internal/app/plugins/dsh-qiao-workbench/lib/pagetools.js";

let currentBody = null;
class Element {
  constructor(tag, attrs = {}, text = "") {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.parent = null;
    this.dataset = {};
    this.clicks = 0;
    this.text = text;
  }
  get childNodes() {
    return [...(this.text ? [{ nodeType: 3, textContent: this.text }] : []), ...this.children];
  }
  get textContent() {
    return this.text + this.children.map((c) => c.textContent).join("");
  }
  get isConnected() {
    let at = this;
    while (at.parent) at = at.parent;
    return at === currentBody;
  }
  append(...kids) {
    for (const kid of kids) {
      kid.parent = this;
      this.children.push(kid);
    }
    return this;
  }
  replaceChildren(...kids) {
    for (const kid of this.children) kid.parent = null;
    this.children = [];
    return this.append(...kids);
  }
  getAttribute(name) {
    return name in this.attrs ? this.attrs[name] : null;
  }
  matches(selector) {
    return selector.includes("button") && this.tagName === "BUTTON";
  }
  getBoundingClientRect() {
    return { width: 10, height: 10, left: 0, top: 0 };
  }
  scrollIntoView() {}
  click() {
    this.clicks++;
  }
}

function page() {
  const body = new Element("body");
  const context = {
    Element,
    console: { error() {}, warn() {}, log() {}, info() {}, debug() {} },
    window: { addEventListener() {} },
    document: { body, title: "t", documentElement: { dataset: {} } },
    getComputedStyle: () => ({ display: "block", visibility: "visible", position: "static" }),
    setTimeout: (fn) => (fn(), 0),
    innerWidth: 800,
    innerHeight: 600,
  };
  context.globalThis = context;
  currentBody = body;
  vm.createContext(context);
  const inspector = vm.runInContext(`(${installInspector.toString()})()`, context);
  return { body, inspector };
}

test("act：页面整块重画后，同一编号描述没变就用新元素；变了才算找不到", async () => {
  const { body, inspector } = page();
  const list = new Element("div");
  const first = new Element("button", {}, "保存");
  body.append(list.append(first));
  const seen = await inspector.run({ op: "look" });
  assert.match(seen.tree, /\[e1\] button "保存"/);

  // 页面写完文件又渲染了一遍：按钮换成了新的同样一个
  const again = new Element("button", {}, "保存");
  list.replaceChildren(again);
  await inspector.run({ op: "act", steps: [{ op: "click", ref: "e1" }] });
  assert.equal(again.clicks, 1, "clicked the re-rendered button");
  assert.equal(first.clicks, 0);

  // 这回 e1 成了别的按钮：不能点错
  list.replaceChildren(new Element("button", {}, "删除"));
  await assert.rejects(inspector.run({ op: "act", steps: [{ op: "click", ref: "e1" }] }), /找不到 e1/);
  await assert.rejects(inspector.run({ op: "act", steps: [{ op: "click", ref: "e9" }] }), /找不到 e9/);
});

test("Qiao 替页面弹的确认框：look 报出来，act 的 dialog 回答；没有框时报错", async () => {
  const { body, inspector } = page();
  body.append(new Element("button", {}, "删除"));
  const answers = [];
  inspector.setDialogAnswer((ok) => answers.push(ok));
  await assert.rejects(inspector.run({ op: "act", steps: [{ op: "dialog", value: "ok" }] }), /现在没有 Qiao 的确认框/);
  inspector.setDialog({ kind: "confirm", title: "删除这条想法？", text: "删了找不回来", ok: "删除" });
  const seen = await inspector.run({ op: "look" });
  assert.equal(seen.dialog.title, "删除这条想法？");
  assert.match(inspectText(seen), /Qiao 正替页面弹着确认框「删除这条想法？」：删了找不回来/);
  const out = await inspector.run({ op: "act", steps: [{ op: "dialog", value: "cancel" }] });
  assert.deepEqual(answers, [false]);
  assert.deepEqual([...out.done], ["dialog cancel"]);
  assert.equal(out.dialog, undefined, "answered: no longer reported");
});

test("toolLabel：清单的 label 优先，没写取说明的第一小句，太长不取", async () => {
  const { toolLabel } = await import("../../internal/app/plugins/dsh-qiao-workbench/lib/pagetools.js");
  assert.equal(toolLabel({ label: "加卡片", description: "往看板加一张卡片：生成 id" }), "加卡片");
  assert.equal(toolLabel({ description: "「看板」工作台的工具：往看板加一张卡片：生成 id" }), "往看板加一张卡片");
  assert.equal(toolLabel({ description: "记一笔流水账，写进月份文件" }), "记一笔流水账");
  assert.equal(toolLabel({ description: "这是一个非常非常非常非常长的而且没有标点的工具说明文字" }), "");
});
