// An extra directory a Session may write besides its workspace (a project's linked folders,
// dsh-qiao-workspaces).
//
// dsh (0.2.2 and 0.3.0) grants one per live Session with
// sandboxPolicy.registerWritableRoot(session, directory): file tools and the sandboxed shell
// honour it, and the sandbox policy section tells the model ("Additional writable
// directories"). The grant is runtime-only: it is made again after a resume or a fork.
//
// On Windows dsh applies those grants to its own file tools only, not to sandboxed processes.
// A sandboxed process there runs on a write-restricted token carrying the workspace's write
// SID (dsh-sandbox-windows-acl's workspaceWriteSid(workspaceRoot), the root being the policy's
// workspaceRoot) and may write only where an ACE names that SID; dsh puts one on the workspace
// root. windowsWriteGrant puts the same ACE (with dsh's Low label and ambient-delete deny) on a
// linked folder through the package's own AclWriteGrant, so commands can write there too. The
// ACE is standing, like dsh's workspace one (re-propagating it through a large tree on every
// start would be slow), and is taken off again when the folder is unlinked.
//
// This replaced @dsh-electron/dsh-plugin-multi-root-workspace, which subclassed dsh's fs and
// sandbox providers and so only ran on the dsh releases it listed (not 0.3.0).
import { dshImport } from './load.js'

/**
 * @param sandboxPolicy ctx.sandboxPolicy.
 * @param session a live Session.
 * @param {string} directory absolute.
 * @returns {() => void} takes the grant back.
 */
export function grantWritableRoot(sandboxPolicy, session, directory) {
  if (typeof sandboxPolicy?.registerWritableRoot !== 'function') throw new Error('this dsh cannot grant extra writable directories (sandboxPolicy.registerWritableRoot)')
  return sandboxPolicy.registerWritableRoot(session, directory)
}

/** The workspace root a Session's sandbox runs in, exactly as the sandbox derives it. */
export function sandboxRoot(sandboxPolicy, session) {
  return sandboxPolicy.resolve({ session }).workspaceRoot
}

let acl
/**
 * dsh's own Windows ACL package, as dsh loads it (only ever on Windows): `sidOf(root)` is the write SID a process
 * sandboxed in `root` carries, `create(sid)` an AclWriteGrant for it (add(dir, standing?) puts the ACE on,
 * dispose() takes the non-standing ones off). Also used by qiao-bot's qiao/folder-acl.js (a Bot's folder grants).
 */
export async function windowsAcl() {
  acl ??= dshImport('@deepseek-ai/dsh-sandbox-windows-acl')
  const m = await acl
  if (typeof m.workspaceWriteSid !== 'function' || typeof m.AclWriteGrant?.create !== 'function') throw new Error('dsh-sandbox-windows-acl no longer exports workspaceWriteSid / AclWriteGrant')
  return { sidOf: root => m.workspaceWriteSid(root), create: sid => m.AclWriteGrant.create(sid) }
}

/**
 * Windows only: lets processes sandboxed in `workspaceRoot` write `directory` (grant), or no
 * longer (revoke). Throws on a Win32 failure, e.g. a folder the user does not own.
 * @param {string} workspaceRoot the sandbox root (sandboxRoot()).
 * @param {string} directory
 * @param {{ revoke?: boolean }} [options]
 */
export async function windowsWriteGrant(workspaceRoot, directory, { revoke = false } = {}) {
  const { sidOf, create } = await windowsAcl()
  const grant = create(sidOf(workspaceRoot))
  try {
    // add() skips an ACE that is already there; a revocable add is taken off by dispose().
    grant.add(directory, !revoke)
  } finally {
    grant.dispose()
  }
}
