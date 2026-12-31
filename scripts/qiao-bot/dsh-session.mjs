// A detached dsh Session for tests, on whichever runtime the test runs with.
// dsh 0.3.0: a Session sits on data from a live `sessionData` service (the persisted one,
// in memory here), whose
// state definitions (request header, tool history, ...) the `sessions` store
// registers; Session.fromData makes a detached one over it. Before 0.3.0:
// Session.create(id) in dsh-session.
import { dshImport } from '../../internal/app/plugins/qiao-bot/src/dsh/load.js'

let services

async function sessionServices() {
  services ??= (async () => {
    const { Context } = await dshImport('@deepseek-ai/cordis')
    // Without a sessionPersistence service the persisted data service keeps the log in memory.
    const persisted = await dshImport('@deepseek-ai/dsh-session-data-persisted')
    const SessionDataService = persisted.PersistedSessionDataService ?? persisted.default
    const store = await dshImport('@deepseek-ai/dsh-session-store')
    const ctx = new Context()
    await ctx.plugin(SessionDataService)
    await ctx.plugin(store.SessionStore)
    // The store registers its state definitions once sessionData is there.
    await new Promise(resolve => setTimeout(resolve, 0))
    return { ctx, Session: store.Session }
  })()
  return services
}

export async function detachedSession(id) {
  const store = await dshImport('@deepseek-ai/dsh-session-store').catch(() => undefined)
  if (typeof store?.Session?.fromData === 'function') {
    const { ctx, Session } = await sessionServices()
    const data = await ctx.sessionData.create(id)
    return Session.fromData(data, { mode: 'create' })
  }
  const { Session } = await dshImport('@deepseek-ai/dsh-session')
  return Session.create(id)
}
