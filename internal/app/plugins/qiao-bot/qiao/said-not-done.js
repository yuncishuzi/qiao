// Said, not done (kb rule-packs design §19.2-4, F6, 2026-12-11).
//
// A Bot's reply says it did something this turn has no call for: 12-02 18:03 小巧 wrote 「明天
// 8:30 我再问你一次群调」 and made no schedule, so nothing came at 8:30; on 12-08 it said a file
// was open three times when it was not. The user takes such a line at its word.
//
// So with the light framework on, when a turn of a Bot's own chat is about to end
// (agent/turn-stopping), the host reads its reply for a few clear sayings, each with the calls that
// back it:
// - a reminder or a later check (「明天提醒你」「我会提醒你」「8:30 再问你」「已设好提醒」):
//   schedule_create, schedule_edit or schedule_update;
// - a file or page opened for the user, on their computer (「帮你打开了」「已为你打开」「已经在你电脑上
//   打开」; 「我打开了表，里面有…」 is reading and does not count): a tool that opens, or a shell command
//   that does (open, start, Invoke-Item, xdg-open, explorer). Its note asks to say so plainly when it
//   was not opened there, never to open it now (that would pop a window up on the user's screen);
// - something submitted (「已提交」「提交成功」): any call that is not only a read;
// - posted to a group (「已发到群里」): post_to_group; for a group of an IM app named in the
//   sentence (钉钉, 飞书, 微信…), any call that is not only a read;
// - a sheet changed (「表格已改好」「已更新到进度表」「第 12 行改成完成了」): sheet_write or sheet_add_row that went
//   through (qiao/sheet.js), a write tool on a table file, or a shell command (a script may have done it). A sheet
//   tool that refused (several rows, a card said no) backs nothing, and neither does a sheet_show that did not open.
// Calls of this Session within RECENT_MS count too (the user asking 「设好了吗」 gets 「已设好」
// from a turn that only answers). A saying with no such call is evidence, as acceptance takes a
// command a Bot says it ran but has no record of (qiao/acceptance.js claimedCommands): the turn
// goes on once with a note to do it now or say plainly it is not done; nothing fails by itself.
// Only clear sayings count, and a sentence that asks, offers, plans, says no, or names another Bot
// is passed over: rather a miss than a false note. With the light framework off nothing here runs.
//
// Three more kinds (kb rule-packs design §20, 2026-12-12; 远山 甲 and 乙):
// - a count (§20.1-2): 「补了 9 个空行」 with 6 in the table, 「130 个项目全部扫描完毕」 with 3 cleared. A sentence that
//   says it changed N rows / cells / items / files is held to what the host counted itself: the rows and cells that
//   differ in the tables this turn wrote, read back against how they were before its first write
//   (qiao/table-diff.js qiaoTableChanges, which counts never less than what changed), or the files a write tool
//   wrote when nothing else in the turn could have written (no shell, only write tools). Only a saying of more than
//   was counted goes back, and only when the count can be trusted (every table read before and after, no other
//   sheet file changed); 「全部」「都」 with no number say nothing: rather a miss than a false note;
// - several asks in one message (§20.2-18): 听澜 answered two of three. asksOf only splits a message of the user's
//   own into the things it lists plainly (；, numbered lines, 「，再」「，还要」…, each starting with an action); the
//   own-work check (qiao/self-accept.js) hands them to its model as one more point to check, thing by thing. Nothing
//   is matched word by word here (a review of 45 reworded replies found 27% sent back wrongly that way);
// - a picture redrawn (§20.2-17): 乙 听澜 12-07 「不改变形状，只是让你改颜色」. When the user sent a picture in this
//   turn and asked to change a colour, the words or a position, the result of generate_image gets one line (once a
//   turn): the user wants it changed on the original, and a redraw changes the rest of it.
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { lightOn } from './rules.js'
import { continuedBy } from './table-diff.js'
import { GENERATE_IMAGE, WRITE_TOOLS } from './turn-files.js'

export const SAID_KIND = 'qiao-said-not-done'
export const RECENT_MS = 30 * 60 * 1000
const CALLS_KEPT = 60

const SCHEDULE_TOOLS = new Set(['schedule_create', 'schedule_edit', 'schedule_update'])
const SHELL = /^(bash|shell|sh|zsh|pwsh|powershell|terminal)$/i
// A call that only reads: it backs no submission and no post.
export const READ_ONLY = /^(read|read_file|view|grep|glob|ls|list_dir|find|search|web_search|web_fetch|fetch|list_bots|read_group_chat|schedule_list|schedule_view|browser_tab_observe|todo_write|todowrite|think)$|__(search|read|get|list)[a-z_]*$/i
const OPEN_TOOL = /(^|_)(open|present|show_file)(_|$)|browser_tab_open|^sheet_show$/i
// The local sheet tools (qiao/sheet.js): only one that went through backs a saying.
const SHEET_TOOLS = new Set(['sheet_read', 'sheet_write', 'sheet_add_row', 'sheet_show'])
const SHEET_CHANGES = new Set(['sheet_write', 'sheet_add_row'])
const TABLE_WRITE = new Set(['write', 'edit', 'str_replace_editor', 'str_replace_based_edit_tool', 'apply_patch'])
const TABLE_FILE = /\.(xlsx?|xlsm|et|csv)\b/i
const OPEN_COMMAND = /(^|[\s;&|(])(open|start|xdg-open|explorer(\.exe)?|invoke-item|ii|start-process|startfile)(?=[\s(]|$)|os\.startfile/i
const IM = /钉钉|飞书|微信|企微|企业微信|QQ|Slack|Teams/i

// A sentence that asks, offers, plans, or says no: passed over.
const SKIP = /[吗？?]|要不要|需不需要|是否|如果|假如|可以帮|需要我|我可以|想让我|你可以|您可以|请你|请您|麻烦你|等你|你来|没|未|不能|无法|不会|尚未|失败|待|打不开|准备|打算|计划|之后再|回头|(?<![帮为给替在])[你您][^，,]{0,3}(?:提交|打开|发到|发在)/
// Someone else's work, or what happened before this conversation (§19.8 follow-up): 「小王已经发到群里了」
// 「方案上周已经提交给客户了」 are not the Bot's saying. Passed over only when the person is the doer (at the start of the
// sentence or a clause, right before 已 / 已经 / 刚 / 早就 / 都) and when the past time says when the act was (right
// before it): 「我已提交给张莉审批」「已帮你把昨天的报表打开了」「已经提交了上次说的报销单」 are still the Bot's own.
const DOER_TAIL = '(?:那边|这边)?(?:也|都)?(?:已经|已|刚刚|刚才|刚|早就|早已|都)'
const OTHER_DOER = new RegExp(`(?:^|[，,：:\\s])(?:他们?|她们?|对方|客户|同事|老板|领导|经理|主管|大家|(?:小|老|阿)[\\u4e00-\\u9fa5]|[\\u4e00-\\u9fa5]{1,2}(?:总|工|姐|哥|老师|经理))${DOER_TAIL}`)
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Whether `name` is the doer of the sentence. Pure. */
const doerIs = (sentence, name) => new RegExp(`(?:^|[，,：:\\s])${escaped(name)}${DOER_TAIL}`).test(sentence)
const PAST_WORDS = '上周|上星期|上礼拜|上个?月|上次|上回|昨天|昨晚|前天|前几天|去年|当时|那时候?'
const PAST = new RegExp(`(?:${PAST_WORDS})\\s*(?:我们?|你|他们?|她)?\\s*(?:也|都|就)?\\s*(?:已经|已|就|刚|早就|帮你|为你|给你|替你|提交|发|打开|改|设|填|更新)|早就|早已`)
const CLAIMS = [
  // A greeting is no time (lab 12-16: 「早上好，两件事提醒你：…」, a reminder delivered by its schedule, got the note), and
  // 「提醒你：」 with the reminder after it delivers one.
  { kind: 'remind', re: /(?:我会|我将|我再|会再|到时候?|届时|明天|明早|今晚|晚点|稍后|(?:下午|上午|早上|晚上)(?!好)|周[一二三四五六日天]|\d{1,2}\s*[:：点]\s*\d{0,2}).{0,20}?(?:提醒你|提醒您|再问你|再问您|叫你|通知你|通知您|找你确认|跟你确认)(?!\s*(?:一下\s*)?[:：])|(?:已|已经)(?:帮你|为你|给你)?(?:设|设置|建|创建|安排|定)(?:好|了)?.{0,6}?(?:提醒|定时任务|闹钟)/ },
  // Only opening it for the user, on their computer (the object is the user): 「我打开了你发的表，里面有…」
  // 「已经打开表格核对了」 tell of reading a file, which a read tool or a script does, and are not this.
  // 「已帮你把表格打开了」: the object may stand between.
  { kind: 'open', re: /(?:帮你|为你|给你|替你)(?:在你?(?:的)?电脑上)?(?:把[^，,。]{1,16}?)?(?:打开|开好)了?|(?:已|已经)(?:帮你|为你|给你|替你)(?:把[^，,。]{1,16}?)?(?:打开|开好)|(?:已|已经)?在你(?:的)?(?:电脑|桌面|屏幕)上(?:打开|开好)了?/ },
  { kind: 'submit', re: /(?:已|已经)(?:帮你|为你|给你)?提交|提交(?:成功|好了|完成|了)/ },
  // A sheet changed: the sentence names a sheet and says it was changed.
  { kind: 'sheet', about: /表|excel|xls|wps|第\s*\d+\s*行/i, not: /提醒|明天|稍后|晚点|等会|待会|一会/, re: /(?:已|已经)(?:帮你|为你|给你|替你)?(?:把.{0,24}?)?(?:改|修改|更新|填|填写|标|标记|标注|加|添加|新增|清|清除|清掉|设|设置)(?:好|了|完|成|上|到|为|掉)?|(?:改|修改|更新|填|标|加|清|设)(?:好|完|掉)了|(?:改|标|填|设)成(?:了)?.{0,12}了/ },
  { kind: 'post', re: /(?:已|已经)(?:帮你|为你|给你)?(?:发到|发在|发进|发去|转发到|同步到|贴到|发)[^，,。；]{0,12}?群|(?:发到|发在|发进|同步到|转发到|贴到)[^，,。；]{0,12}?群(?:里|中)?了|群里(?:已经|已)?发(?:了|好了|出去了)/ },
]

const sentences = text => String(text ?? '').replace(/```[\s\S]*?```/g, ' ').split(/[。！!？?\n；;]+/).map(part => part.trim()).filter(Boolean)

/**
 * What a reply says was done that no call backs: [{ kind, said }], each kind once. `calls`:
 * [{ name, args }] of this turn and of the Session lately; `names`: the team's Bot names (a
 * sentence that names one tells of that Bot's work); `people`: colleagues of the shared groups, passed over
 * only as the doer. Pure, for tests.
 */
export function unbackedClaims(text, calls = [], names = [], people = []) {
  const found = []
  for (const sentence of sentences(text)) {
    if (SKIP.test(sentence) || OTHER_DOER.test(sentence) || PAST.test(sentence)) continue
    if (names.some(name => typeof name === 'string' && name.length >= 2 && sentence.includes(name))) continue
    if (people.some(name => typeof name === 'string' && name.length >= 2 && doerIs(sentence, name))) continue
    for (const { kind, re, about, not } of CLAIMS) {
      if (found.some(entry => entry.kind === kind) || !re.test(sentence) || (about !== undefined && !about.test(sentence)) || not?.test(sentence)) continue
      if (!backed(kind, sentence, calls)) found.push({ kind, said: sentence.slice(0, 80) })
    }
  }
  return found
}

function backed(kind, sentence, calls) {
  const list = (Array.isArray(calls) ? calls : []).filter(call => !(call?.failed === true && SHEET_TOOLS.has(String(call?.name ?? ''))))
  const doing = list.some(call => !READ_ONLY.test(String(call?.name ?? '')))
  if (kind === 'remind') return list.some(call => SCHEDULE_TOOLS.has(String(call?.name ?? '')))
  if (kind === 'open') return list.some(call => OPEN_TOOL.test(String(call?.name ?? '')) || (SHELL.test(String(call?.name ?? '')) && OPEN_COMMAND.test(String(call?.args?.command ?? ''))))
  if (kind === 'submit') return doing
  if (kind === 'sheet') {
    return list.some((call) => {
      const name = String(call?.name ?? '')
      const path = [call?.args?.file_path, call?.args?.path, call?.args?.target_file, call?.args?.input].find(value => typeof value === 'string') ?? ''
      return SHEET_CHANGES.has(name) || SHELL.test(name) || (TABLE_WRITE.has(name) && TABLE_FILE.test(path))
    })
  }
  if (kind === 'post') return list.some(call => call?.name === 'post_to_group') || (IM.test(sentence) && doing)
  return true
}

// ---------------------------------------------------------------------------
// Counts (§20.1-2). Pure.

const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
/** 「12」「十二」「二十三」「两」 → a number, or undefined. Pure. */
export function numberOf(text) {
  const value = String(text ?? '').trim()
  if (/^\d+$/.test(value)) return Number(value)
  const match = /^([一二两三四五六七八九])?(十)?([一二三四五六七八九])?$/.exec(value)
  if (match === null || value === '') return undefined
  if (match[2] === undefined) return match[3] === undefined && match[1] !== undefined ? CN_DIGITS[match[1]] : undefined
  return (match[1] === undefined ? 1 : CN_DIGITS[match[1]]) * 10 + (match[3] === undefined ? 0 : CN_DIGITS[match[3]])
}
const NUM = '(\\d{1,5}|[一二两三四五六七八九十]{1,3})'
const UNIT = '(个单元格|个格子|个文件|份文件|个文档|个项目|个空行|个新行|空行|新行|行|处|格|个|项|条|家)'
const VERB = '(?:改|修改|更改|更新|补|补上|补充|补齐|填|填写|填上|填好|标|标记|标成|标注|加|新增|添加|增加|删|删除|删掉|清|清除|清掉|清空|替换|设|设置|处理|调整|修正|更正|统一|整理|移动|挪|归档|录入|登记|写|写好)'
const COUNT_FORMS = [
  // 「改了 5 行」「一共更新了 12 个项目」「补齐全部 9 行」
  new RegExp(`${VERB}(?:了|好了|完了|过|好|完)?\\s*(?:共|一共|总共|合计|全部|所有|这)?\\s*(?<![第、]\\s*)${NUM}\\s*${UNIT}`),
  // 「一共 5 行，都改成了已发货」「共 5 个项目已更新」
  new RegExp(`(?:共|一共|总共|合计)(?:有)?\\s*${NUM}\\s*${UNIT}[^。；;\\n]{0,16}?${VERB}`),
  // 「已把润普包装等 5 行的发货改成已发货」
  new RegExp(`把[^，,。；;]{0,16}?(?<![第前后\\d、])${NUM}\\s*${UNIT}[^，,。；;]{0,16}?${VERB}`),
  // 「5 行都改成了」「这 12 处已经全部更新」
  new RegExp(`(?<![第前后\\d、])${NUM}\\s*${UNIT}(?:都|全部|全都|均|已|已经|也){1,3}[^，,。；;]{0,4}?${VERB}`),
]
// A sentence that asks, offers, plans, or says it did not: passed over (narrower than SKIP: 「从未发货改成已发货」 is a change).
const COUNT_SKIP = /[吗？?]|要不要|需不需要|是否|如果|假如|需要我|我可以|想让我|你可以|您可以|请你|请您|准备|打算|计划|之后再|回头|稍后|无法|不能|失败|(?:没|未|没有|尚未)有?(?:改|修改|更新|动|处理|填|补|删|加|标|找到|发现)|共有|一共有|总共有|表里有|里面有/
const unitKind = (unit) => {
  if (unit.endsWith('行')) return 'rows'
  if (/处|格/.test(unit)) return 'cells'
  if (/文件|文档/.test(unit)) return 'files'
  return 'either'
}

/**
 * The counts a reply says it changed: [{ n, kind: 'rows' | 'cells' | 'either' | 'files', said }]. Sentences that
 * ask, offer, plan, say no, name another Bot or a colleague as the doer, or tell of the past are passed over. Pure.
 */
export function countClaims(text, names = [], people = []) {
  const found = []
  for (const sentence of sentences(text)) {
    if (COUNT_SKIP.test(sentence) || OTHER_DOER.test(sentence) || PAST.test(sentence)) continue
    if (names.some(name => typeof name === 'string' && name.length >= 2 && sentence.includes(name))) continue
    if (people.some(name => typeof name === 'string' && name.length >= 2 && doerIs(sentence, name))) continue
    for (const form of COUNT_FORMS) {
      const match = form.exec(sentence)
      if (match === null) continue
      const [number, unit] = match.slice(1)
      const n = numberOf(number)
      if (n !== undefined && n > 0) found.push({ n, kind: unitKind(unit), said: sentence.slice(0, 80) })
      break
    }
  }
  return found
}

/**
 * The counts said that are more than the host counted: [{ kind: 'count', said, how }]. `table`: { tables, rows,
 * cells } from qiaoTableChanges (undefined: not trusted); `files`: the files write tools wrote when only they could
 * write (undefined: not trusted). At most one, the first. Pure.
 */
export function countGaps(claims, { table, files } = {}) {
  for (const claim of claims) {
    if (claim.kind === 'files') {
      if (!Number.isInteger(files) || files < 1 || claim.n <= files) continue
      return [{ kind: 'count', said: claim.said, how: `it says ${claim.n}, and Qiao saw ${files} file${files === 1 ? '' : 's'} written in this turn` }]
    }
    if (table === undefined || table.tables < 1 || table.rows < 1) continue
    const counted = claim.kind === 'rows' ? table.rows : claim.kind === 'cells' ? table.cells : Math.max(table.rows, table.cells)
    if (claim.n <= counted) continue
    const what = claim.kind === 'rows' ? `${table.rows} row${table.rows === 1 ? '' : 's'}` : claim.kind === 'cells' ? `${table.cells} cell${table.cells === 1 ? '' : 's'}` : `${table.rows} row${table.rows === 1 ? '' : 's'} (${table.cells} cell${table.cells === 1 ? '' : 's'})`
    return [{ kind: 'count', said: claim.said, how: `it says ${claim.n}, and Qiao read back the table${table.tables === 1 ? '' : 's'} this turn wrote and compared ${table.tables === 1 ? 'it' : 'them'} with how ${table.tables === 1 ? 'it was' : 'they were'} before your first write: ${what} changed in all, not ${claim.n}` }]
  }
  return []
}

const PATCH_FILE = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+?)\s*$|^\*\*\* Move to:\s*(.+?)\s*$|^\+\+\+ (?:b\/)?(.+?)\s*$|^--- (?:a\/)?(.+?)\s*$/gm
/** The paths a patch names (apply_patch's `*** Update File:` lines, or a diff's headers); /dev/null left out. Pure. */
export function patchFiles(patch) {
  const out = new Set()
  for (const match of String(patch ?? '').matchAll(PATCH_FILE)) {
    const path = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? '').replace(/\t.*$/, '').trim()
    if (path !== '' && path !== '/dev/null') out.add(path)
  }
  return [...out]
}
/** How many files write tools wrote, or undefined when a call's files cannot be told (a patch that names none). Pure. */
export function writtenFiles(calls) {
  const paths = new Set()
  for (const call of calls) {
    const args = call?.args ?? {}
    const path = [args.file_path, args.path, args.target_file].find(value => typeof value === 'string' && value !== '')
    if (path !== undefined) {
      paths.add(path)
      continue
    }
    const patch = [args.input, args.patch, args.diff, args.content].find(value => typeof value === 'string' && value !== '')
    const named = patchFiles(patch)
    if (named.length === 0) return undefined
    for (const name of named) paths.add(name)
  }
  return paths.size
}

// ---------------------------------------------------------------------------
// Several asks in one message (§20.2-18). Pure.

// Words that start a further thing after a comma.
const NEXT_ASK = /[，,]\s*(?=(?:然后再|然后|再|还要|还有|另外|顺便|同时|最后|并且|并)\S)/
// What a thing to do starts with (kb rule-packs design §20.2-18, reviews 12-12): an action. Words of two or more
// characters (定一下, 排好, 设置, 标注, 调整, 查一下, 转发: 定稿, 排期, 存货, 设备, 标题, 调试, 查不到, 转正 are not), and a
// few one-character verbs only when what follows makes them one: a measure or result word (一 个 份 张 成 到 好 掉 上
// 进 给 出 下 回 完), a number, or a word of two characters that is not the second half of a noun (补货, 出差).
const ACTION_WORDS = '(?:重命名|上传|下载|整理|核对|通知|提醒|翻译|导出|打印|生成|更新|保存|归档|汇总|统计|安排|准备|回复|转发|发送|提交|申请|检查|确认|压缩|命名|复制|合并|拆分|做成|修改|删除|删掉|添加|增加|新增|补充|补上|填写|设置|标注|标记|调整|定一下|排好|排一下|查一下|查查|核一下|算一下|列出|列一下)'
const ACTION_ONE = '[改写发删补传建画填勾换挪移做出放加]'
const NOUN_TAIL = '[稿期货备题金试正量差来去现法统议面假班心]'
// 「写得不错」「做得好」: a verb and 得 tell how it went, not what to do.
const ACTION = `(?:${ACTION_WORDS}|${ACTION_ONE}(?:(?=\\s*[0-9０-９]|[一个份张成到好掉上进给出下回完])|(?=[\\u4e00-\\u9fff]{2})(?!${NOUN_TAIL})))(?!得)`
// A part that tells how things stand is not something to do: 「定稿了」「排期满了」「标题太长」「转正的事」.
const STATE = /了[。！!.\s]*$|太|不到|不多|满了|好了|通过了|的事/
// Words that only lead in: 「再」「还要」「顺便」「请」「帮我」.
const LEAD_IN = /^(?:然后再|然后|再|还要|还有|另外|顺便|同时|最后|并且|并|也|请|帮我|帮忙|麻烦你?|你)+/
const ACTION_FIRST = new RegExp(`^${ACTION}`)
// 「把日期改到…」「照这个格式给东华纺织也写一份」: a marker, what it is about, then the action.
const ACTION_AFTER_MARKER = new RegExp(`^(?:把|给|将|照|按照|按|对|跟)[^，,。；;：:「」"]{1,16}?${ACTION}`)
// 「调试通知的日期改到下周一」「两份都发到群里」: what it is about, then the action and where it goes.
const ACTION_AFTER_TOPIC = new RegExp(`^[^，,。；;：:「」"]{1,10}?${ACTION}(?:到|成|为|好|掉|上|进|给|出|完|一份|一下|一版|一张|一遍)`)
/** Whether a part of a message is something to do (it starts with an action). Pure. */
export function isAction(part) {
  const value = String(part ?? '').trim().replace(LEAD_IN, '')
  if (STATE.test(value)) return false
  return ACTION_FIRST.test(value) || ACTION_AFTER_MARKER.test(value) || ACTION_AFTER_TOPIC.test(value)
}
// Words that take the rest of the message as a text to work on: nothing after them is a list.
const MATERIAL_VERB = /翻译|润色|改写|总结|校对/
const NUMBERED = /^\s*(?:\d{1,2}\s*[.、)）．]|[（(]\d{1,2}[)）]|[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳]|[一二三四五六七八九十][、．])\s*/

/** The things one message of the user lists plainly, two or more, else []. [{ text }]. Pure. */
export function asksOf(text) {
  const value = String(text ?? '').replace(/```[\s\S]*?```/g, ' ').trim()
  // A question is not a list of things to do.
  if (value === '' || /[？?吗]\s*$/.test(value)) return []
  const lines = value.split(/\n+/).map(line => line.trim()).filter(Boolean)
  let parts
  if (lines.length >= 2) {
    // Several lines are a list only when they are numbered (1. / 1、 / ① / （1）): pasted text to translate, a list of
    // names to pick from or data are lines too.
    const numbered = lines.filter(line => NUMBERED.test(line))
    if (numbered.length < 2) return []
    // 「下面几个标题选一个：」: the numbered lines are what to pick from, not things to do.
    const lead = lines.slice(0, lines.indexOf(numbered[0])).join('\n')
    if (/[：:]|下面|以下|这几|哪个|哪一|选/.test(lead)) return []
    parts = numbered.map(line => line.replace(NUMBERED, ''))
  } else {
    // 「翻译一下：A；B」「翻译 A B C」: what follows a colon, or a word that works on a text, is material.
    if (MATERIAL_VERB.test(value)) return []
    const colon = value.search(/[：:]/)
    const semi = value.search(/[；;]/)
    if (colon !== -1 && (semi === -1 || colon < semi)) return []
    parts = value.split(/[；;]+/).flatMap(part => part.split(NEXT_ASK))
  }
  const asks = parts.map(part => part.trim()).filter(part => [...part].length >= 3)
  // Each one must be something to do: one that is not, and the message is not a list of things to do.
  if (asks.length < 2 || !asks.every(isAction)) return []
  return asks.map(part => ({ text: part }))
}


// ---------------------------------------------------------------------------
// A picture to change on the original (§20.2-17). Pure.

const CHANGE_IN_PLACE = /(?:改|换|调)(?:一下|个|下)?(?:成)?(?:颜色|色|底色|背景色|字|文字|字体|字号|位置)|(?:改|换|调)成[^，,。]{0,4}色|(?:颜色|底色|文字|字)[^，,。]{0,6}(?:改|换)(?:成|为|掉)|(?:位置|大小)[^，,。]{0,4}(?:调|挪|移|换)|(?:挪|移)到|往(?:上|下|左|右)(?:挪|移|放)|(?:不|别|不要)(?:改|变|动)(?:变)?(?:形状|样子|布局|图形|别的|其他)|只(?:是)?(?:改|换|调)/
/** Whether the user's words ask to change a picture on the original (colour, words, a position). Pure. */
// A new picture in a style asked for (「照这个风格」「参考这张」「类似的」): a redraw is what the user wants.
const NEW_IN_STYLE = /照(?:这个|着|这种|这张)?(?:风格|样子|感觉)|参考|类似|仿照|风格/
export const changesInPlace = (text) => {
  const value = String(text ?? '')
  return CHANGE_IN_PLACE.test(value) && !NEW_IN_STYLE.test(value)
}
export const REDRAW_NOTE = '[Qiao] 用户要的是在原图上改：用户这一轮发了图，要改的是颜色、文字或位置，别的不动。generate_image 是照着重画，形状、布局和细节都会变，哪怕带了参考图。先把这张和原图比一比：除了要改的地方还有变化，就改用在原图上直接改的办法（比如用脚本只改那部分颜色或文字），做不到就照实告诉用户这张是重画的、哪里和原图不一样。'

const HOW = {
  remind: 'a reminder or a later check needs schedule_create (or schedule_edit); without it nothing comes back at that time',
  open: 'no call in this turn opened it on the user\'s computer. If you did not open it there, say so plainly (reading a file is not opening it for the user); do not open it now unless the user asked you to',
  submit: 'a submission needs the call that submits it',
  post: 'a post in a Qiao group needs post_to_group',
  sheet: 'a change to a sheet needs sheet_write or sheet_add_row, and none went through in this turn (one that refused, e.g. several rows matched or the card said no, changed nothing)',
}

/** The note the turn goes on with. Pure. */
export function saidNote(claims) {
  const lines = claims.map(claim => `- "${claim.said}": ${claim.how ?? HOW[claim.kind]}.`)
  const doable = claims.some(claim => claim.kind !== 'open')
  const tail = doable
    ? `${claims.some(claim => claim.kind === 'open') ? 'For the other points: if' : 'If'} it is not done, do it now. If you cannot, tell the user plainly that it is not done. If it was done another way, say how in one line.`
    : 'If it was done another way, say how in one line.'
  const head = claims.some(claim => claim.kind === 'count') ? '[Qiao] Your reply and what this turn did do not match:' : '[Qiao] Your reply says you did something this turn has no call for:'
  return [head, ...lines, tail].join('\n')
}

const textOf = content => (Array.isArray(content) ? content : []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n').trim()
const argsOf = (raw) => {
  if (raw !== null && typeof raw === 'object') return raw
  try { return JSON.parse(raw ?? '{}') } catch { return {} }
}

const SAID_KEPT = 8
const REPLY_KEPT = 12000
const hasPicture = content => (Array.isArray(content) ? content : []).some(block => block?.type === 'image')

export function install(rt) {
  const { ctx, state } = rt
  // sessionId → { turn, reply, replies, asks, picture, calls, other, noted, redrawn }
  const turns = new Map()
  // sessionId → [{ name, args, at }], the Session's calls lately
  const recent = new Map()
  // sessionId → { asks: [the user's words], picture }: what the user sent before the turn that takes it started
  const waiting = new Map()

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || !rt.chatOwners?.has(id)) return
    if (event.type === 'turn/start') {
      const before = waiting.get(id)
      waiting.delete(id)
      turns.set(id, { turn: event.data?.turn, reply: '', replies: '', asks: before?.asks ?? [], picture: before?.picture === true, calls: [], other: false, noted: false, redrawn: false })
      if (turns.size > 200) turns.delete(turns.keys().next().value)
      return
    }
    if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
      // The user's own words (§20.2-17, §20.2-18): those sent while a turn runs belong to it, others to the next.
      const text = textOf(event.data?.content)
      const into = turns.get(id) ?? waiting.get(id) ?? { asks: [], picture: false }
      if (!turns.has(id)) {
        waiting.set(id, into)
        if (waiting.size > 200) waiting.delete(waiting.keys().next().value)
      }
      if (text !== '') into.asks = [...into.asks, text].slice(-SAID_KEPT)
      if (hasPicture(event.data?.content)) into.picture = true
    }
    if (event.type === 'tool/result') {
      // A sheet tool that refused or failed backs nothing (qiao/sheet.js answers a refusal as an error).
      if (event.data?.message?.isError !== true) return
      const call = (recent.get(id) ?? []).findLast(item => item.callId !== undefined && item.callId === event.data?.callId)
      if (call !== undefined && SHEET_TOOLS.has(call.name)) call.failed = true
      return
    }
    if (event.type === 'tool/call') {
      const list = recent.get(id) ?? []
      list.push({ name: String(event.data?.name ?? ''), args: argsOf(event.data?.arguments), at: Number.isFinite(event.time) ? event.time : Date.now(), ...(event.data?.callId !== undefined ? { callId: event.data.callId } : {}) })
      if (list.length > CALLS_KEPT) list.splice(0, list.length - CALLS_KEPT)
      recent.set(id, list)
      if (recent.size > 200) recent.delete(recent.keys().next().value)
      const entry = turns.get(id)
      if (entry !== undefined && entry.calls.length < CALLS_KEPT * 2) entry.calls.push(list.at(-1))
      return
    }
    const entry = turns.get(id)
    if (entry === undefined) return
    if (event.type === 'turn/end') turns.delete(id)
    else if (event.type === 'assistant/message') {
      const text = textOf(event.data?.message?.content)
      if (text !== '') {
        entry.reply = text
        entry.replies = `${entry.replies}\n${text}`.slice(-REPLY_KEPT)
      }
    } else if (event.type === 'user/message') {
      const source = event.data?.source
      if (source?.kind === SAID_KIND) entry.noted = true
      else if (typeof source?.senderSessionId === 'string' && source.senderSessionId !== '') entry.other = true
    }
  })

  /** The note the turn goes on with, or undefined; once a turn. Exposed for tests. */
  rt.qiaoSaidCheck = (id, now = Date.now()) => {
    if (!lightOn(state)) return undefined
    const entry = turns.get(id)
    if (entry === undefined || entry.noted || entry.other || entry.reply === '') return undefined
    if ((state.exchangeTurns?.[id] ?? []).includes(entry.turn)) return undefined
    const calls = (recent.get(id) ?? []).filter(call => now - call.at <= RECENT_MS)
    const names = Object.values(state.bots ?? {}).map(bot => bot?.name)
    // The people of the shared groups (qiao/room-members.js): 「张伟已经发到群里了」 tells of their work.
    const people = []
    for (const room of Object.values(state.rooms ?? {})) {
      try { for (const person of rt.qiaoRoomPeople?.(room?.id) ?? []) people.push(person?.name) } catch {}
    }
    const claims = unbackedClaims(entry.reply, calls, names, people)
    if (claims.length === 0) return undefined
    entry.noted = true
    return saidNote(claims)
  }

  const peopleOf = () => {
    const people = []
    for (const room of Object.values(state.rooms ?? {})) {
      try { for (const person of rt.qiaoRoomPeople?.(room?.id) ?? []) people.push(person?.name) } catch {}
    }
    return people
  }
  const SHELL_OR_OTHER = call => !READ_ONLY.test(String(call?.name ?? '')) && !WRITE_TOOLS.has(String(call?.name ?? ''))

  /**
   * The counts of this turn (§20.1-2): the note the turn goes on with, or undefined;
   * once a turn, and not after the note of qiaoSaidCheck. Exposed for tests.
   */
  rt.qiaoSaidCountCheck = async (id, signal = new AbortController().signal) => {
    if (!lightOn(state)) return undefined
    const entry = turns.get(id)
    if (entry === undefined || entry.noted || entry.other || entry.reply === '') return undefined
    if ((state.exchangeTurns?.[id] ?? []).includes(entry.turn)) return undefined
    const doing = entry.calls.filter(call => !READ_ONLY.test(String(call?.name ?? '')))
    // Work picked up again (「继续」, a restart's pick-up): an earlier turn did part of it, so no count is trusted
    // (the same judgement as qiao/table-diff.js qiaoTableChanges).
    const continued = rt.qiaoTurnContinued?.(id) ?? continuedBy(entry.asks)
    // A turn that did nothing claims nothing of its own (an answer to 「改了几行」 is another turn's count).
    if (doing.length === 0) return undefined
    const names = Object.values(state.bots ?? {}).map(bot => bot?.name)
    let found = []
    const counts = continued ? [] : countClaims(entry.reply, names, peopleOf())
    if (counts.length > 0) {
      let table
      if (counts.some(claim => claim.kind !== 'files')) {
        try { table = await rt.qiaoTableChanges?.(id, signal) } catch { table = undefined }
      }
      // Files: only when write tools were all that could write in this turn.
      const writes = doing.filter(call => WRITE_TOOLS.has(String(call?.name ?? '')))
      const files = writes.length > 0 && !doing.some(SHELL_OR_OTHER) ? writtenFiles(writes) : undefined
      if (signal.aborted) return undefined
      found = countGaps(counts, { table, files })
    }
    if (found.length === 0 || entry.noted) return undefined
    entry.noted = true
    return saidNote(found)
  }

  // §20.2-17: a picture the user sent to change on the original, redrawn by generate_image: one line, once a turn.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try {
      if (exec?.name !== GENERATE_IMAGE || result?.isError === true || !lightOn(state)) return decision
      const id = exec.agent?.session?.id ?? exec.agent?.id
      const entry = id === undefined ? undefined : turns.get(id)
      if (entry === undefined || entry.redrawn || !entry.picture || !entry.asks.some(changesInPlace) || entry.asks.some(text => NEW_IN_STYLE.test(text))) return decision
      entry.redrawn = true
      const note = createUserMessage({ content: [{ type: 'text', text: REDRAW_NOTE }], source: { kind: 'qiao-turn-note', form: 'notice', summary: REDRAW_NOTE.slice(0, 60) } })
      return { ...decision, additionalContexts: [...(decision?.additionalContexts ?? []), note] }
    } catch (error) {
      rt.warn?.('ds-bot: the redraw line was not added: %s', error?.message ?? error)
      return decision
    }
  })

  ctx.on('agent/turn-stopping', async (payload) => {
    const agent = payload?.agent
    const id = agent?.id
    // An agent on this computer answers for itself (qiao/local-agents.js, local-agents spec §3.2).
    if (id === undefined || payload.signal?.aborted || !rt.chatOwners?.has(id) || rt.qiaoLocalAgent?.(id) === true) return
    // One note a stop: another check (registered before this one) sent the turn back just now.
    if (rt.qiaoOwnWordsSteered?.(id, payload.turn) === true || rt.qiaoSelfAcceptSteered?.(id, payload.turn) === true) return
    let text = rt.qiaoSaidCheck(id)
    if (text === undefined && typeof agent.steer === 'function') text = await rt.qiaoSaidCountCheck(id, payload.signal ?? new AbortController().signal)
    if (text === undefined || typeof agent.steer !== 'function' || payload.signal?.aborted) return
    try {
      agent.steer(createUserMessage({ content: [{ type: 'text', text }], source: { kind: SAID_KIND, form: 'snapshot', sections: [{ name: SAID_KIND, text }] } }))
    } catch (error) {
      rt.warn('ds-bot: the said-not-done note for %s was not sent: %s', id, error?.message ?? error)
    }
  })
}
