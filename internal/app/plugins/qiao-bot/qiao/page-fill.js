// A Bot's chat pages by part (src/host/parts.js chatPage): one page is one part, or
// EARLIER_PAGE messages of a long one. Bots that start a new part often (小巧) leave
// parts of one question and one answer, so the first page did not fill a phone screen;
// the page then read the part before, and the one before that, each a round trip, and
// every page landed above what was already drawn: the rows the user was looking at were
// pushed down a step at a time, then snapped to the bottom once the chat was taller than
// the screen (user 2026-12-04, phone video: 「进 bot 聊天页会跳动」).
//
// A page now carries on into the parts before it, in the same request, until it holds
// FILL_ITEMS items or FILL_READS reads were made. The page still opens at the newest
// part (its sessionId); its cursor is where the last read stopped. A short chat stays a
// short page with no cursor, so the page draws it once.
//
// The cursor a filled page hands back is tagged `fill: 1` (parts.js reads only `part` and
// `beforeSeq`): a phone keeps pages by their exact request (dsh-qiao-remote cache key), and
// one saved from an older host under the same `{ part }` holds a single part, so the tag
// keeps that one from standing in for a filled page.
//
// Filling stops after FILL_MS too, so a slow archived part does not hold the first screen.
//
// Only a page that asks for it is filled (`{ fill: true }`; the chat endpoint passes the
// request's `fill`). A phone carries its own copy of the Bot page (mobile/web build copies
// dsh-qiao-bot/client.js), and an older one cannot take a filled page: it joins a new part
// by the page's first divider and would show the earlier parts twice. So a page that does
// not ask stays one part, as before, and only the pages that know filled pages get them.
//
// The chat list's previews (qiao/tails.js) read only the newest items and pass
// `{ fill: false }`.

export const FILL_ITEMS = 30
export const FILL_READS = 8
export const FILL_MS = 1500

export function install(rt) {
  const chatPage = rt.chatPage
  rt.chatPage = async (botId, cursor, { fill = false } = {}) => {
    const page = await chatPage(botId, cursor)
    if (!fill || !Array.isArray(page?.items)) return page
    let items = page.items
    let next = page.cursor ?? null
    const until = Date.now() + FILL_MS
    for (let reads = 1; next !== null && items.length < FILL_ITEMS && reads < FILL_READS && Date.now() < until; reads++) {
      let earlier
      try {
        earlier = await chatPage(botId, next)
      } catch {
        break // what was read is shown; the page reads on from `next` itself
      }
      if (!Array.isArray(earlier?.items)) break
      items = [...earlier.items, ...items]
      next = earlier.cursor ?? null
    }
    const reached = next === null ? null : { ...next, fill: 1 }
    return items === page.items && reached === null ? page : { ...page, items, cursor: reached }
  }
}
