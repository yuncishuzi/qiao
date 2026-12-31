// Secrets in a command, hidden before it is shown or kept (outward-action spec 2026-11-27, third and
// fourth reviews): the host's card, a Bot's reason (written into inflight.json), the diagnostics log, a
// standing permission's label and key, and the host's lines (a shared group's colleagues read those too).
//
// What is hidden (the rest of the command, `;` `&&` `|` included, stays):
// - an address's userinfo: https://user:token@host/… → https://***@host/…;
// - the value of a name that is a secret's (isSecretName: GH_TOKEN=, PGPASSWORD=, --api-key=, ?access_token=,
//   :_authToken=, sig=), after `=`, or after a space for an option (--password x, --otp 123456);
// - -p with its value attached (mysql -pXXX) or after a space (docker login -p XXX), and the part after
//   the colon of -u / --user user:pass;
// - `password x` (.netrc), `aws_secret_access_key x` / `aws_session_token x`;
// - the value of a here-string (<<< ghp_…), of Authorization / Proxy-Authorization / Cookie / Set-Cookie /
//   PRIVATE-TOKEN / X-…-Key / X-…-Token headers, a Bearer token, and tokens by their well-known
//   prefixes (ghp_, github_pat_, glpat-, npm_, xox?-, AKIA…).
// Names are read as words (KEY_ID, --author, monkey= and key=value in a message are not secrets).
//
// Every pattern starts at the beginning of a run (a lookbehind), so a long run is read once, not once
// per position: linear time. Text longer than MAX is cut there first, then hidden.
// Pure, only the standard library (dsh-qiao-guard and qiao-bot share it).

export const MAX = 4000

// Secret words inside one word (PGPASSWORD, x-access-token), and words that are secrets only on their own.
const STRONG = /token|secret|passw(?:or)?d|credential|apikey|authtoken|privatekey/
const EXACT = new Set(['pwd', 'pass', 'otp', 'sig', 'signature', 'cookie', 'sessionid'])
// With one of these, "key" / "auth" is a secret (api_key, access-key, NPM_AUTH); with these it is not (KEY_ID).
const NOT_SECRET = new Set(['id', 'ids', 'name', 'names', 'file', 'path', 'type', 'size', 'ring', 'server', 'url', 'host', 'user', 'mode', 'method', 'or'])

/** Whether a name (GH_TOKEN, --api-key, _authToken, sig) is a secret's, read as words. Pure. */
export function isSecretName(name) {
  const words = String(name ?? '').replace(/^[-_.:/]+/, '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[_.\-/:]+/).filter(Boolean)
  if (words.length === 0) return false
  if (words.some(word => STRONG.test(word) || EXACT.has(word))) return true
  const keyish = words.filter(word => word === 'key' || word === 'keys' || word === 'auth')
  return keyish.length > 0 && words.length > keyish.length && !words.some(word => NOT_SECRET.has(word))
}

const VALUE = `("[^"]*"|'[^']*'|[^\\s'";&|<>]+)`
const NAME_EQ = new RegExp(`(?<![\\w.-])([\\w.-]+)=${VALUE}`, 'g')
// Long options only: a short one with letters glued on (-psecretpw) is not a name (fifth review F2).
const OPTION_SPACE = /(?<![\w-])(--[A-Za-z][\w.-]*)(\s+)("[^"]*"|'[^']*'|[^\s'";&|<>-][^\s'";&|<>]*)/g
// Options whose value is a secret though their name alone would not say so (fifth review F1).
const SECRET_OPTIONS = new Set(['--key', '--auth', '--auth-key', '--passphrase'])
const secretOption = option => isSecretName(option) || SECRET_OPTIONS.has(option.toLowerCase())
const USERINFO = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s/@'"]+@/gi
const RULES = [
  // A PEM private key block, to its END or to the end of the text (the text is at most MAX long).
  [/-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]{0,8000}?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|$)/g, '-----BEGIN PRIVATE KEY----- *** -----END PRIVATE KEY-----'],
  // Address userinfo.
  [USERINFO, '$1***@'],
  // -u / --user user:pass, also -uuser:pass and -u :pass (curl): the part after the colon.
  [/(?<![\w-])(-u|--user)(\s+|=)?([^\s:'"]*):([^\s'";&|<>]+)/g, '$1$2$3:***'],
  // aws configure set …
  [/(?<![\w])(aws_secret_access_key|aws_session_token)(\s+)([^\s'";&|<>]+)/gi, '$1$2***'],
  // A here-string's word.
  [/(<<<\s*)("[^"]*"|'[^']*'|[^\s;&|]+)/g, '$1***'],
  // JSON / YAML-ish "name": "value" with a secret's name.
  // (also written inside a double-quoted shell string, \"name\":\"value\").
  [/(\\?["'])([\w.-]+)\1(\s*:\s*)(\\?"(?:[^"\\]|\\(?!"))*\\?"|'[^']*')/g, (whole, quote, name, colon, value) => (secretOption(name) || isSecretName(name) ? `${quote}${name}${quote}${colon}${value.startsWith('\\') ? '\\"***\\"' : '"***"'}` : whole)],
  // Headers: the value up to the closing quote, the line's end or the next shell operator (fifth review A1).
  [/(?<![\w-])((?:proxy-)?authorization|set-cookie|cookie|private-token|api-key|apikey|x-[\w-]*?-(?:key|token))(\s*:\s*)([^'"\n;&|$`(]+)/gi, '$1$2***'],
  [/(?<![\w])(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***'],
  // An OAuth code in an address.
  [/(?<=[?&])(code)=([^&#\s'";|<>]+)/g, '$1=***'],
  // Tokens by their prefix.
  [/(?<![\w-])(?:gh[pousr]_|github_pat_|glpat-|npm_|xox[abpr]-|hf_|(?:sk|rk|pk)_(?:live|test)_)[A-Za-z0-9_-]{6,}/g, '***'],
  [/(?<![\w-])sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}/g, '***'],
  // A JWT, a Slack webhook's path.
  [/(?<![\w-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '***'],
  [/(hooks\.slack\.com\/(?:services|workflows)\/)[A-Za-z0-9/_-]+/gi, '$1***'],
  [/(?<![\w-])AIza[0-9A-Za-z_-]{30,}/g, '***'],
  [/(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])/g, '***'],
]

// Rules that hold only inside one simple command of a kind (fifth review F2, F3):
// - -p is a password after mysql…, mariadb…, sshpass and a `login` (docker / podman / helm login), attached
//   (-psecret, -p'x y', any case) or after a space; elsewhere -p is a path, a port or a level (mkdir -p,
//   ssh -p 22, patch -p1, docker run -p8080:80, git log -pS);
// - `password x` is a password in a .netrc (the command names machine or login): "password reset" is not;
// - -a after redis-cli; --body / -b after gh secret set; a secret's value after git config <name>.
const PASSWORD_P = /(?<![\w-])(?:login|mysql\w*|mariadb\w*|sshpass|twine)(?![\w-])/
const P_ATTACHED = /(?<![\w-])-p(?![\s=])("[^"]*"|'[^']*'|[^\s;&|<>]+)/g
const P_SPACE = /(?<![\w-])(-p\s+)("[^"]*"|'[^']*'|[^\s'";&|<>-][^\s'";&|<>]*)/g
const NETRC = /(?<![\w-])(?:machine|login)(?![\w-])/
const NETRC_PASSWORD = /(?<=^|[^A-Za-z]|\\[nrt])(password|passwd)(\s+)([^\s'"\\;&|<>]+)/gi
const REDIS = /(?<![\w-])redis-cli(?![\w-])/
const REDIS_A = /(?<![\w-])(-a\s+)("[^"]*"|'[^']*'|[^\s;&|<>]+)/g
const GH_SECRET = /(?<![\w-])gh\s+secret\s+set(?![\w-])/
const GH_BODY = /(?<![\w-])(--body|-b)(\s+|=)("[^"]*"|'[^']*'|[^\s;&|<>]+)/g

// git config <section.name> <value>: a secret's name (user.password, credential.token).
const GIT_CONFIG = /(?<![\w-])git\s+config(?![\w-])/
const CONFIG_PAIR = /(?<![\w.-])([A-Za-z][\w-]*\.[\w.-]+)(\s+)("[^"]*"|'[^']*'|[^\s;&|<>-][^\s;&|<>]*)/g

const STDIN_SECRET = /--password-stdin|--with-token|(?<![\w-])sudo\s+-S(?![\w-])/
// (each argument one character class away from the next: a run of quoted words has one way to match,
// not exponentially many: sixth review B1).
const PIPED_IN = /(?<![\w-])(echo|printf)(?:[ \t]+(?:"[^"]*"|'[^']*'|[^\s|;&<>'"])+)+([ \t]*\|)/g

/** Only the userinfo of addresses hidden (a standing permission's key keeps the rest: fifth review F4). Pure. */
export const hideUserinfo = text => (typeof text === 'string' ? text.replace(USERINFO, '$1***@') : text)

/** The text with its secrets replaced by ***. */
export function redact(text) {
  if (typeof text !== 'string' || text === '') return text
  let out = text.length > MAX ? `${text.slice(0, MAX)}…` : text
  // A value that is itself name=value (--from-literal=password=…) is looked at again (sixth review 6).
  // (two levels deep at most: a=a=a=… is no list of secrets).
  const nameEq = depth => (whole, name, value) => {
    if (isSecretName(name) || (name.startsWith('-') && SECRET_OPTIONS.has(name.toLowerCase()))) return `${name}=***`
    if (depth >= 2) return whole
    const inner = value.replace(/^(["'])([\s\S]*)\1$/, '$2')
    return inner.includes('=') ? `${name}=${value.replace(inner, inner.replace(new RegExp(NAME_EQ.source, 'g'), nameEq(depth + 1)))}` : whole
  }
  out = out.replace(NAME_EQ, nameEq(0))
  out = out.replace(OPTION_SPACE, (whole, option, space) => (secretOption(option) ? `${option}${space}***` : whole))
  for (const [pattern, to] of RULES) out = out.replace(pattern, to)
  // A secret piped in: `echo x | docker login --password-stdin`, `… | gh auth login --with-token`, `… | sudo -S`.
  if (STDIN_SECRET.test(out)) out = out.replace(PIPED_IN, '$1 ***$2')
  // One simple command at a time.
  out = out.split(/(?<=[;&|\n])/).map((part) => {
    let one = part
    if (PASSWORD_P.test(one)) one = one.replace(P_ATTACHED, '-p***').replace(P_SPACE, '$1***')
    if (NETRC.test(one)) one = one.replace(NETRC_PASSWORD, '$1$2***')
    if (REDIS.test(one)) one = one.replace(REDIS_A, '$1***')
    if (GH_SECRET.test(one)) one = one.replace(GH_BODY, '$1$2***')
    if (GIT_CONFIG.test(one)) one = one.replace(CONFIG_PAIR, (whole, name, space) => (isSecretName(name) ? `${name}${space}***` : whole))
    return one
  }).join('')
  return out
}
