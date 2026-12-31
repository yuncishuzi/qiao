// The report the Main Bot owes in its own chat when work it posted to a group from there
// is done (qiao/group-work.js 'done' / 'done-read').
//
// 2026-11-09: the user said "现在发版吧" in 小巧's own chat; 小巧 handed it to the group,
// the release went out, and its group Session wrapped up there. The user had read the
// group, so the 'done-read' note said "end the turn without writing"; the model wrote
// "[无待办]" instead, and that was all the user got in the chat they were waiting in.
// Reading the group is not being told: the note now asks for a short report every time,
// and the host does not rely on the model for it:
//
// - quietPlaceholder: a reply that is only a bracketed "nothing" ([PASS], [无待办], 【无】,
//   [no action]) is not shown in the Bot's own chat (src/host/parts.js), the same as an
//   empty one;
// - owesReport: a 'done' / 'done-read' turn that ended with nothing but that (or nothing)
//   gets one more turn (src/host/turns.js) with REPORT_TEXT.

const NOTHING = String.raw`pass|skip|silent|none|nothing|no\s*(?:action|reply|update|todo|to-?dos?)|无|没有|暂无|无事|无待办|无需(?:操作|回复|汇报|处理)|无更新|无新消息|不用回复|静默`
// A tail that only says it is done is still nothing: （无需回复，已答。）, [none, done]; any other tail is content.
const DONE_TAIL = String.raw`已答|已回答|已回复|已处理|已完成|已经答了|已经回复|done|answered|handled`
const PLACEHOLDER = new RegExp(String.raw`^\s*[[【(（]\s*(?:${NOTHING})(?:\s*[，,、；;]\s*(?:${DONE_TAIL}))?\s*[。.]?\s*[\]】)）]\s*$`, 'iu')

export const quietPlaceholder = text => typeof text === 'string' && PLACEHOLDER.test(text)

const REPORT_NOTES = new Set(['done', 'done-read'])

/** The turn answered a 'done' note for work posted from this chat, and wrote no report. */
export const owesReport = (info, reply) => info?.role === 'progress' && REPORT_NOTES.has(info.note) && info.retried !== true
  && (typeof reply !== 'string' || reply.trim() === '' || quietPlaceholder(reply))

export const REPORT_NOTE = 'you wrote no report'
export const REPORT_TEXT = 'The work the user asked for in this chat is done in the group, and you ended the turn without telling them. They are waiting here for your word, even if they read the group. Write it now in one or two lines: what came of it (released, pushed, merged, checked — with the version or commit when there is one) and anything left for them to decide or check. Do not retell the discussion. Only if you already told the user in this chat how it ended, reply [PASS].'
