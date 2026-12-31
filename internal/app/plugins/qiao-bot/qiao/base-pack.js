// The base rule pack, built in: the community edition has no cloud to get packs from, so every team works with
// this one (qiao/rules.js). A pack names the habits that are on; the rest of the rules hold for every team.
export const BASE_PACK = Object.freeze({
  id: 'base',
  habits: Object.freeze([
    'H-ask-call-limit',
    'H-budget-escalate',
    'H-kickoff-copy',
    'H-kickoff-created-by-bot',
    'H-kickoff-first-task',
    'H-kickoff-instructions',
    'H-kickoff-main',
    'H-kickoff-plain',
    'H-kickoff-tail',
    'H-kickoff-template',
    'H-kickoff-user-brief',
    'H-lead-mode',
    'H-main-no-more-than-asked',
    'H-row-call-limit',
    'H-row-limit-note-1',
    'H-row-limit-note-2',
    'H-side-answer-user',
    'H-offrole-card',
    'H-progress-nudge',
    'H-rule-lead',
    'H-rule-steps',
    'H-rule-report',
    'H-rule-request',
  ]),
  numbers: Object.freeze({}),
  // What acceptance looks at on top, by the words of the work.
  checks: Object.freeze([
    { when: ['审批单', '提审批', '申请单', '出差申请', '请假单', '报销单', '补卡', '用车申请', '提报'], text: '提交到系统的单子回读过单据详情或记录页：交回单号、状态和当前待办人；没看到新记录不算提交成功，也没有重复提交。单子上的日期和用户原话对得上：只说了几号的，月份问过或按说话那天推得出，不在用户说的时间以外。' },
    { when: ['归档', '整理桌面', '清理桌面'], text: '文件放进已有的归档位置（没有新建同名文件夹），逐个回读确认在位；重复件只列出、没删，新旧版本都还在；~$ 开头的临时锁文件没动。' },
    { when: ['图册', '宣传册', '彩页', '产品手册', '产品介绍', '对外稿', '发给客户', '给客户看', '投标文件', '公众号文章'], text: '对外的稿子里只有给读者看的内容：没有内部修订说明（「前版有误」「已更正」「较上版改了」）、内部口径和成本、毛利、底价、内部备注或批注；改过的数直接写新数，不解释改过。' },
  ]),
})
