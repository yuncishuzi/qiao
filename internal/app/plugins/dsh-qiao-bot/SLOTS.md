# Bot 页的插件插槽

别的插件（包括用户让 Agent 帮忙做的插件）可以往 Bot 页上挂按钮、右栏、面板标签、提示条和设置。插槽都由 dsh-qiao-bot 在主区注册时声明（`client.js` 里的 `PLUGIN_SLOTS`），只在电脑上的本机团队里显示：手机、远程的电脑、共享群都不显示。

浏览器用的 `qiao.bot.side`、`qiao.bot.head.tool` 是另外两个插槽，由浏览器插件独占，别的插件不要用。

## 插槽一览

| 插槽 | 类型 | 位置 | 额外参数 |
|---|---|---|---|
| `qiao.bot.head.tools` | list | 顶栏右边的按钮区，在浏览器按钮旁边 | — |
| `qiao.bot.sides` | keyed | 聊天右边的一栏。按 key 显示当前打开的那个，同时只开一个 | `sideKey` |
| `qiao.bot.panel.tabs` | keyed | 详情面板的标签，排在内置的「任务 / 技能 / 记忆 / 文件」（群里是「成员 / 文件 / 记忆」）后面。选中时显示这个插件的内容 | `tabKey` |
| `qiao.bot.composer.tools` | list | 输入框下面的工具行，在「知识库」按钮后面。只读时不显示 | — |
| `qiao.bot.message.actions` | list | Bot 每条文字回复下面的一排（电脑上） | `message` |
| `qiao.bot.banners` | list | 聊天区上方，和「只读」「连接断开」提示条同一带 | — |
| `qiao.bot.settings.sections` | list | 「助手和设置」里某个 Bot 的设置页，排在「危险操作」前面 | `Section`、`Row` |

list 插槽注册时要给 `id`，按 `order` 从小到大排（默认 0）。keyed 插槽注册时要给 `key`，同一个插槽里不能重复。

每个条目还可以写 `ns`：它的 `settings` 读写的命名空间（见「Bot 上的插件设置」）。不写时用 `id`（list）或 `key`（keyed）。同一个插件的几个条目要共用一份设置，就都写同一个 `ns`。

## 每个组件拿到的 props（QiaoBotSlotApi）

```ts
{
  kind: "bot" | "room",
  bot,              // 私聊：Bot 记录（id、name、plugins…）；群聊里没有
  room, members,    // 群聊：群记录、成员 [{ id, name, bot }]；私聊里没有
  browserKey,       // 私聊："bot:<id>"（和浏览器同一个键）；群聊是 null
  readOnly,         // 页面只读（别人的团队、离线等）时是 true
  Button,           // 顶栏图标按钮：({ label, pressed, dot, onClick, children: 图标 })
  compose(text),    // 把一段字追加进这个聊天的输入框并聚焦，不会替用户发送。输入框不在屏幕上时存进草稿
  side: { current, open(key), close(), toggle(key) },  // qiao.bot.sides 的开关；current 是开着的 key 或 null
  SidePane,         // 右栏外壳：({ title, icon?, onClose?, children })
  settings,         // 私聊页和设置页：这个条目自己那个 ns 的设置 { ns, get(), set(value) }（见「Bot 上的插件设置」）；群聊页是 null
}
```

- 右栏状态每个 Bot、每个群各记一份，切到别的聊天再回来还在。新打开的页面默认关着，只存在内存里。插件右栏和浏览器右栏可以同时开着。
- `SidePane` 带标题栏和关闭按钮，左边缘可以拖动改宽度（双击恢复默认宽度）。传 `expandable: true` 时标题栏多一个「放大」：收起应用左侧栏、这一栏拉到聊天只留最窄，再点还原侧栏和原来的宽度（放大着拖宽度就退出放大）。标题栏里可以放自己的东西：传 `head`（一个元素，占掉标题的位置，比如工作台把项目标签放在这里，省掉单独一行）。默认 480px；插件可以传 `defaultWidth`：数字，或 `(并排区域的宽) => 数字`（剪辑工作台用并排区域的 60%），会夹在最窄和上限之间；用户拖过的宽度优先。宽度按 key 记在 localStorage 里，最窄 320px。拖动上限是聊天区留够 360px（会扣掉同时开着的浏览器右栏）；窗口变窄时右栏自己收窄，但不低于 320px。不传 `onClose` 时，关闭按钮就关掉这一栏。在 `qiao.bot.sides` 里拿到的 `SidePane` 已经绑定好这一栏的 key。
- `qiao.bot.message.actions` 的 `message` 是 `{ id, text, time, seq?, botId }`：`text` 是回复的原文（Markdown 源码），`time` 是毫秒时间，`botId` 是说这句话的 Bot（群里是发言的成员）。
- `icon` 可以是 React 元素，也可以是组件。

## 注册示例（client 端）

```js
window.__ModuleLoader__.load({
  id: "my-plugin",
  factory: (require) => {
    const react = require("react");
    const h = react.createElement;
    const module = { exports: {} };

    function Icon() {
      return h("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, "aria-hidden": true }, h("path", { d: "M4 6h16M4 12h16M4 18h10" }));
    }
    // 顶栏按钮：开关自己的右栏
    function HeadButton({ Button, side }) {
      return h(Button, { label: "笔记", pressed: side.current === "my-notes", onClick: () => side.toggle("my-notes") }, h(Icon));
    }
    // 右栏：用 SidePane 包起来
    function NotesSide({ SidePane, bot, room, compose }) {
      return h(SidePane, { title: "笔记", icon: Icon }, h("button", { onClick: () => compose("帮我把笔记整理一下") }, "问 " + (bot?.name ?? room?.name)));
    }
    // 面板标签
    function NotesTab({ kind, bot, room }) {
      return h("div", null, kind === "bot" ? bot.name : room.name);
    }
    // 回复下面的按钮
    function SaveReply({ message }) {
      return h("button", { onClick: () => navigator.clipboard.writeText(message.text) }, "存一下");
    }
    // 设置分节：settings 只读写这个条目自己的 ns（这里是注册时写的 "my-plugin"）
    function Settings({ Section, Row, settings, readOnly }) {
      const [on, setOn] = react.useState(settings.get()?.on === true);
      return h(Section, { title: "我的插件" }, h(Row, { label: "打开" }, h("input", { type: "checkbox", checked: on, disabled: readOnly, onChange: async (e) => {
        setOn(e.target.checked);
        await settings.set({ on: e.target.checked });
      } })));
    }
    // 别的插槽读同一份设置：同一个 ns 就用 settings.get()，也可以直接读 bot.plugins
    function HeadButtonIfOn(props) {
      return props.bot?.plugins?.["my-plugin"]?.on ? h(HeadButton, props) : null;
    }

    module.exports.apply = (ctx) => {
      ctx.slots.inject("qiao.bot.head.tools", () => ctx.slots.register({ name: "qiao.bot.head.tools", id: "my-plugin", order: 10 }, HeadButtonIfOn));
      ctx.slots.inject("qiao.bot.sides", () => ctx.slots.register({ name: "qiao.bot.sides", key: "my-notes", ns: "my-plugin" }, NotesSide));
      ctx.slots.inject("qiao.bot.panel.tabs", () => ctx.slots.register({ name: "qiao.bot.panel.tabs", key: "my-notes", label: () => "笔记", icon: Icon, kinds: ["bot", "room"] }, NotesTab));
      ctx.slots.inject("qiao.bot.message.actions", () => ctx.slots.register({ name: "qiao.bot.message.actions", id: "my-save" }, SaveReply));
      ctx.slots.inject("qiao.bot.settings.sections", () => ctx.slots.register({ name: "qiao.bot.settings.sections", id: "my-plugin" }, Settings));
    };
    return module.exports;
  }
});
```

`ctx.slots.inject` 会等 dsh-qiao-bot 把插槽声明好再注册，插件谁先加载都没关系。

### 面板标签的标签名和图标

直接写在 `qiao.bot.panel.tabs` 的注册参数里：

- `label`：字符串，或者返回字符串的函数（想跟着界面语言变就用函数）。不写时显示 key。
- `icon`：React 元素或组件。
- `kinds`：`["bot"]` 只在私聊里出现，`["room"]` 只在群里出现，不写两边都有。
- `order`：在插件标签之间排序。

### 从外面打开右栏

```js
window.dispatchEvent(new CustomEvent("qiao:bot-side", { detail: { botId: "<Bot id>", key: "my-notes" } }));
// 群：{ roomId: "<群 id>", key }；key 传 null 是关上
```

页面不在屏幕上时先记下来，切到那个 Bot 或群时右栏就是开着的。这个事件不会切换页面。

## Bot 上的插件设置

- 存在 Bot 记录的 `plugins: { [ns]: JSON }` 里。`ns` 用插件自己的名字，规则是 `^[a-z][a-z0-9-]{0,39}$`。每个值转成 JSON 后不超过 16 KB，一个 Bot 最多 32 个 ns。
- 每个插槽条目拿到的 `settings` 只管它自己那个 ns（注册时的 `ns`，没写就是 `id` 或 `key`）：
  - `settings.get()` 读，没有时是 `undefined`；
  - `settings.set(value)` 写，`value` 传 `null` 或 `undefined` 表示删掉；返回的 Promise 在保存完成后 resolve；
  - `settings.ns` 是它的 ns。
  - 旧写法 `get(ns)`、`set(ns, value)` 在 ns 就是自己的时候照样能用；ns 不是自己的会抛错，所以一个插件改不了别的插件的设置。
- 写入走 `update-bot`，只有用户在页面上能改，Bot 自己的工具改不了。页面只读、在远程电脑上、值不合规（不是 JSON、超过 16 KB、ns 不合规——比如 id 里带下划线又没写 `ns`）时，`set` 抛错。群聊页没有 Bot，`settings` 是 `null`。
- 设置存在 `bot/state.json` 里，会进本机备份，也会跟着团队的云端同步到别的电脑：云端那份整份替换本机这份。
- 要读别的插件的设置（或者没有 `settings` 的地方），直接读 `bot.plugins?.[ns]`。这是只读的，改了也不会保存。

## node 端 API

qiao-bot 在的时候，`globalThis[Symbol.for("qiao.bot")]` 上有这几个函数：

- `pluginSettingsOf(botId, ns)`：读某个 Bot 上这个插件的设置，返回一份拷贝；没有时返回 `undefined`。
- `roomDirsOf(botId)`：这个 Bot 所在、有自己文件夹的群 `[{ roomId, name, dir }]`。Bot 在群里的座位在群的文件夹里干活。
- `workDirOf({ botId })`：这个 Bot 的工作目录（它自己设的，没设就是团队文件夹），和它的会话用的一样；拿不到时 `null`。
- `botIdOf(sessionId)`：这个会话是哪个 Bot 正在说话的会话（私聊，或群里的座位），返回 Bot id；不是 Bot 的会话返回 `null`。
- `registerToolGate({ tool, allow })`：返回取消函数。在 Bot 的会话里，`allow({ botId, sessionId })` 不返回 `true`（包括返回 `false` 或抛错）时，这个会话里看不到这个工具。Agent 模式的会话不受影响。只对全局注册的工具（在插件 node 端 `apply` 里 `ctx.tools.register` 的）有效。闸门登记、取消，或 Bot 的插件设置改了时，会马上重新判一遍；另外每轮开始时也会再判。
- `registerSkillGate({ skill, allow })`：同上，管的是技能。`skill` 是技能的完整名字（小写字母、数字、`-`），不支持前缀或通配；要管几个技能就登记几个闸门。`allow` 不返回 `true` 时，这个 Bot 会话的技能清单里没有这个技能，`skill` 工具按名字加载会被拒绝，用户直接调用也不行。Agent 模式的会话不受影响。重新判的时机和工具闸门一样。对全局注册的技能（插件 node 端 `ctx.skills.register` 或 provider 给的）有效。做法是在这个 Bot 的 agent 作用域里登记一个同名、不能调用的技能把它盖住，所以如果这个 Bot 自己有一个同名的技能（技能库里给它的），闸门对那个不起作用——起名时避开。

插件的加载顺序不固定，所以不要假设 qiao-bot 已经在了，推荐用排队的写法：

```js
const PENDING = Symbol.for("qiao.bot.pending");
let offGate = null;
let offSkill = null;
const hook = (api) => {
  // qiao-bot 每次启动（包括热重载后）都会调一次，所以要在这里重新登记
  const on = ({ botId }) => api.pluginSettingsOf(botId, "my-plugin")?.on === true;
  offGate = api.registerToolGate({ tool: "my_tool", allow: on });
  offSkill = api.registerSkillGate({ skill: "my-plugin-guide", allow: on });
};
(globalThis[PENDING] ??= []).push(hook);

// 插件卸载时
const queue = globalThis[PENDING];
const at = queue.indexOf(hook);
if (at !== -1) queue.splice(at, 1);
offGate?.();
offSkill?.();
```

`api` 里有 `pluginSettingsOf`、`botIdOf`、`registerToolGate`、`registerSkillGate` 这四个函数（`workDirOf` 只在 `globalThis[Symbol.for("qiao.bot")]` 上有）。qiao-bot 已经启动时，`push` 进去的回调会立刻执行；还没启动时，回调先排着，启动时再执行。

## 打开文件

Bot 页上点本机的文件（助手交来的文件卡片、消息里的本地文件链接）时，先问插件登记的打开器，认领了就不弹文件预览：

```js
const openers = (globalThis[Symbol.for("qiao.bot.fileOpeners")] ??= new Set());
const open = (path) => (isMine(path) ? (showItMyWay(path), true) : false);
openers.add(open); // 卸载时 openers.delete(open)
```

打开器同步回 true / false，不要抛错；工作台用它把项目里的 film.html 开在右栏。
