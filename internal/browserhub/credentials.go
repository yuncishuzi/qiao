package browserhub

// Website passwords for the Bots' browser (the password card, Bot spec §33).
//
// A Bot that stops at a sign-in page puts a card in its chat
// (qiao-bot's browser_tab_credential). The user types the account and
// password, or a one-time code, into the card. The page sends them through
// the Bot backend to this endpoint, and the shell types them into the
// fields of that Session's tab itself. The Bot hears only that the fields
// were filled, with the account masked. A saved password lives in the
// system keychain (Keychain on the Mac, Credential Manager on Windows), one
// item per account. The list of what is saved, without the passwords, is
// in <dshGoDir>/browser-credentials.json. Next time the Bot reaches that
// site's sign-in page, observe says a password is saved, and
// browser_tab_act action "login" has the shell fill it again.
//
// A password the user did not save is kept in memory for that Session only
// (pendingTTL), so a two-step sign-in (account first, password on the next
// page) can still finish with "login".

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// credentialOpPrefix: the endpoint's ops for passwords and codes.
const credentialOpPrefix = "credential-"

// ErrKeyNotFound: the keychain has no item for that id (what the shell's
// keychain answers for go-keyring's ErrNotFound).
var ErrKeyNotFound = errors.New("钥匙串里没有这一项")

var errNoKeychain = errors.New("这台电脑没有系统钥匙串")

// Keychain seams: the shells put the system keychain in (SetKeychain), tests
// swap them. The account of an item is the entry's id. None by default.
var (
	siteKeyGet    = func(id string) (string, error) { return "", errNoKeychain }
	siteKeySet    = func(id, password string) error { return errNoKeychain }
	siteKeyDelete = func(id string) error { return errNoKeychain }
)

// SetKeychain puts the system keychain behind the saved website passwords.
func SetKeychain(get func(id string) (string, error), set func(id, password string) error, del func(id string) error) {
	siteKeyGet, siteKeySet, siteKeyDelete = get, set, del
}

// pendingTTL: how long an unsaved password stays usable for its Session.
const pendingTTL = 30 * time.Minute

type siteCredential struct {
	ID       string `json:"id"`
	Host     string `json:"host"`
	Username string `json:"username"`
	SavedAt  int64  `json:"savedAt"`
	UsedAt   int64  `json:"usedAt,omitempty"`
}

type credentialStore struct {
	mu     sync.Mutex
	path   string // "" is <dshGoDir>/browser-credentials.json
	loaded bool
	items  []siteCredential
}

var siteCredentials = &credentialStore{}

func (c *credentialStore) file() string {
	if c.path != "" {
		return c.path
	}
	return filepath.Join(dataDir(), "browser-credentials.json")
}

// load reads the list once; c.mu held.
func (c *credentialStore) load() {
	if c.loaded {
		return
	}
	c.loaded = true
	b, err := os.ReadFile(c.file())
	if err != nil {
		return
	}
	var items []siteCredential
	if json.Unmarshal(b, &items) == nil {
		c.items = items
	}
}

// write saves the list; c.mu held.
func (c *credentialStore) write() error {
	b, err := json.MarshalIndent(c.items, "", "  ")
	if err != nil {
		return err
	}
	path := c.file()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (c *credentialStore) list() []siteCredential {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.load()
	return append([]siteCredential{}, c.items...)
}

// forHost lists the accounts saved for the site host belongs to.
func (c *credentialStore) forHost(host string) []siteCredential {
	if host == "" {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.load()
	var out []siteCredential
	for _, item := range c.items {
		if sameSite(item.Host, host) {
			out = append(out, item)
		}
	}
	return out
}

// save keeps a password for host and username; the same account on the same
// host is replaced.
func (c *credentialStore) save(host, username, password string) (siteCredential, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.load()
	now := time.Now().UnixMilli()
	for i, item := range c.items {
		if item.Host == host && item.Username == username {
			if err := siteKeySet(item.ID, password); err != nil {
				return item, keychainError(err)
			}
			c.items[i].SavedAt = now
			return c.items[i], c.write()
		}
	}
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		return siteCredential{}, err
	}
	item := siteCredential{ID: hex.EncodeToString(buf), Host: host, Username: username, SavedAt: now}
	if err := siteKeySet(item.ID, password); err != nil {
		return item, keychainError(err)
	}
	c.items = append(c.items, item)
	if err := c.write(); err != nil {
		c.items = c.items[:len(c.items)-1]
		_ = siteKeyDelete(item.ID)
		return item, err
	}
	return item, nil
}

func (c *credentialStore) remove(id string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.load()
	for i, item := range c.items {
		if item.ID == id {
			if err := siteKeyDelete(id); err != nil && !errors.Is(err, ErrKeyNotFound) {
				return keychainError(err)
			}
			c.items = append(c.items[:i], c.items[i+1:]...)
			return c.write()
		}
	}
	return nil
}

func (c *credentialStore) used(id string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i, item := range c.items {
		if item.ID == id {
			c.items[i].UsedAt = time.Now().UnixMilli()
			_ = c.write()
			return
		}
	}
}

func keychainError(err error) error {
	return fmt.Errorf("系统钥匙串没有存进去：%v", err)
}

// secondLevels are the labels under a country code that are not a site of
// their own (example.com.cn, example.co.uk).
var secondLevels = map[string]bool{"com": true, "net": true, "org": true, "gov": true, "edu": true, "co": true, "ac": true}

// sharedHosts give each customer a subdomain of their own: a.github.io and
// b.github.io are two sites, so a password for one never fills the other.
var sharedHosts = map[string]bool{
	"github.io": true, "gitee.io": true, "vercel.app": true, "netlify.app": true, "pages.dev": true, "workers.dev": true,
	"web.app": true, "firebaseapp.com": true, "appspot.com": true, "herokuapp.com": true, "azurewebsites.net": true,
	"cloudfront.net": true, "blogspot.com": true, "myshopify.com": true, "ngrok.io": true, "ngrok-free.app": true,
}

// siteOf is the part of a host that names the site: open.example.com and
// id.example.com are the same site, a.example.com.cn is example.com.cn.
// An IP address is a site of its own, whole: 192.168.1.1 and 203.0.1.1 are not one site (they
// share no owner), so a router's password never goes to another address (review 2026-12-07).
func siteOf(host string) string {
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	if net.ParseIP(strings.Trim(host, "[]")) != nil {
		return host
	}
	labels := strings.Split(host, ".")
	n := len(labels)
	if n <= 2 {
		return host
	}
	if (len(labels[n-1]) == 2 && secondLevels[labels[n-2]]) || sharedHosts[labels[n-2]+"."+labels[n-1]] {
		return strings.Join(labels[n-3:], ".")
	}
	return strings.Join(labels[n-2:], ".")
}

func sameSite(a, b string) bool {
	return a != "" && b != "" && siteOf(a) == siteOf(b)
}

// maskAccount shows enough of an account to tell it apart: 138****0000,
// ab***@qq.com.
func maskAccount(s string) string {
	if at := strings.LastIndex(s, "@"); at > 0 {
		local := []rune(s[:at])
		keep := 1
		if len(local) > 3 {
			keep = 2
		}
		return string(local[:keep]) + "***" + s[at:]
	}
	r := []rune(s)
	switch n := len(r); {
	case n == 0:
		return ""
	case n <= 2:
		return strings.Repeat("*", n)
	case n <= 6:
		return string(r[:1]) + "***" + string(r[n-1:])
	default:
		return string(r[:3]) + "****" + string(r[n-4:])
	}
}

// credentialArgs: what the Bot backend sends with a credential-* op. The
// password and the code reach only this process and the page's fields.
type credentialArgs struct {
	Kind     string `json:"kind,omitempty"` // "password" or "code"
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	Code     string `json:"code,omitempty"`
	Save     bool   `json:"save,omitempty"`
	ID       string `json:"id,omitempty"`
	// Host (fill): 卡片问的是哪个网站（credential-page 当时的 host）。页面已经换到别的网站
	// （Bot 共用页面时，另一个会话可能在卡片等着的时候把它带走了）就不填、不存。
	Host string `json:"host,omitempty"`
}

type pendingCredential struct {
	host, username, password string
	at                       time.Time
}

// credFields: the refs of the login fields the page found ("" for none).
type credFields struct {
	User string `json:"user"`
	Pass string `json:"pass"`
	Code string `json:"code"`
	// Boxes: the code is split into this many one-character boxes, Code the first.
	Boxes int `json:"boxes,omitempty"`
	// Frame: the cross-origin frame the fields are in ("" for the page itself, frames.go);
	// Host: that frame's site, which the card names and the password belongs to.
	Frame string `json:"-"`
	Host  string `json:"-"`
}

func (f credFields) empty() bool { return f.User == "" && f.Pass == "" && f.Code == "" }

// hostFor is the site the fields belong to: the frame's when they are in one, else pageHost.
func (f credFields) hostFor(pageHost string) string {
	if f.Frame != "" && f.Host != "" {
		return f.Host
	}
	return pageHost
}

func (h *agentHub) credStore() *credentialStore {
	if h.creds != nil {
		return h.creds
	}
	return siteCredentials
}

// findCredFields finds the sign-in boxes on the page and its same-origin frames, or else in a
// cross-origin frame (frames.go).
func (h *agentHub) findCredFields(ctx context.Context, view string) (credFields, error) {
	return h.credFieldsIn(ctx, view, true)
}

// credFieldsIn is findCredFields; frames false looks at the page and its same-origin frames only.
func (h *agentHub) credFieldsIn(ctx context.Context, view string, frames bool) (credFields, error) {
	var f credFields
	raw, err := h.eval(ctx, view, "credFields", map[string]any{})
	if err != nil {
		return f, err
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		return f, err
	}
	if !f.empty() || !frames {
		return f, nil
	}
	if g, ok := h.frameCredFields(ctx, view); ok {
		return g, nil
	}
	return f, nil
}

// pendingFor is the Session's unsaved password for host, if one is still fresh.
func (h *agentHub) pendingFor(session, host string) (pendingCredential, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	p, ok := h.pending[session]
	if !ok {
		return p, false
	}
	if time.Since(p.at) > pendingTTL {
		delete(h.pending, session)
		return p, false
	}
	return p, sameSite(p.host, host)
}

func (h *agentHub) keepPending(session string, p pendingCredential) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.pending == nil {
		h.pending = map[string]pendingCredential{}
	}
	h.pending[session] = p
}

// credential runs a credential-* op: "page" (what the Session's page asks
// for and what is saved for its site), "fill" (the card's answer), "list"
// and "delete" (the settings page).
func (h *agentHub) credential(ctx context.Context, session, op string, c credentialArgs) (any, error) {
	if h.cloud {
		return nil, errCloudCredential
	}
	switch op {
	case "list":
		items := h.credStore().list()
		out := make([]map[string]any, 0, len(items))
		for _, item := range items {
			row := map[string]any{"id": item.ID, "host": item.Host, "username": item.Username, "savedAt": item.SavedAt}
			if item.UsedAt != 0 {
				row["usedAt"] = item.UsedAt
			}
			out = append(out, row)
		}
		return out, nil
	case "delete":
		if c.ID == "" {
			return nil, errors.New("没有说删哪一个")
		}
		return true, h.credStore().remove(c.ID)
	}
	view, err := h.viewFor(session)
	if err != nil {
		if op == "page" {
			return map[string]any{"open": false}, nil
		}
		return nil, errors.New("这个会话的浏览器已经关了：让 Bot 重新打开登录页再填")
	}
	s, err := h.state(ctx, view)
	if err != nil {
		return nil, err
	}
	f, err := h.findCredFields(ctx, view)
	if err != nil {
		return nil, err
	}
	host := f.hostFor(hostOf(s.URL))
	switch op {
	case "page":
		saved := []string{}
		for _, item := range h.credStore().forHost(host) {
			saved = append(saved, maskAccount(item.Username))
		}
		// pending: Qiao holds an unsaved password this Session typed into a card for this site
		// (a two-step sign-in's second page): the Bot fills it with login, no card is needed.
		_, pending := h.pendingFor(session, host)
		return map[string]any{"open": true, "host": host, "url": s.URL, "user": f.User != "", "password": f.Pass != "", "code": f.Code != "", "saved": saved, "pending": pending}, nil
	case "fill":
		if c.Host == "" {
			return nil, errors.New("这张卡片没有记下是哪个网站的，没有填：让 Bot 重新打开登录页再问一次")
		}
		if !strings.EqualFold(strings.TrimSpace(c.Host), host) {
			return nil, fmt.Errorf("页面已经换到别的网站了（现在是 %s，卡片问的是 %s），没有填，也没有保存：让 Bot 重新打开 %s 的登录页再问一次", host, c.Host, c.Host)
		}
		h.touch(view)
		defer h.rest(view)
		if c.Kind == "code" {
			code := strings.TrimSpace(c.Code)
			if code == "" {
				return nil, errors.New("验证码是空的")
			}
			if f.Code == "" {
				return nil, errors.New("页面上没找到填验证码的地方：可能已经换了页面，点「打开浏览器」自己填")
			}
			if err := h.fillCred(ctx, session, view, f, f.Code, code); err != nil {
				return nil, err
			}
			return map[string]any{"host": host, "filled": []string{"code"}}, nil
		}
		username := strings.TrimSpace(c.Username)
		if c.Password == "" {
			return nil, errors.New("密码是空的")
		}
		if f.User == "" && f.Pass == "" {
			return nil, errors.New("页面上没找到账号或密码输入框：可能已经换了页面，点「打开浏览器」看一下")
		}
		if f.User != "" && username == "" {
			return nil, errors.New("请填账号")
		}
		saved := false
		if c.Save {
			if _, err := h.credStore().save(host, username, c.Password); err != nil {
				return nil, err
			}
			saved = true
		} else {
			h.keepPending(session, pendingCredential{host: host, username: username, password: c.Password, at: time.Now()})
		}
		filled, err := h.fillLogin(ctx, session, view, f, username, c.Password)
		if err != nil {
			return nil, err
		}
		return map[string]any{"host": host, "filled": filled, "username": maskAccount(username), "saved": saved}, nil
	}
	return nil, fmt.Errorf("不认识的操作 %q", op)
}

// fillLogin types the account and the password into the fields the page
// has (a two-step sign-in shows one of them at a time).
func (h *agentHub) fillLogin(ctx context.Context, session, view string, f credFields, username, password string) ([]string, error) {
	filled := []string{}
	if f.User != "" && username != "" {
		if err := h.fillCred(ctx, session, view, f, f.User, username); err != nil {
			return filled, err
		}
		filled = append(filled, "username")
	}
	if f.Pass != "" {
		if err := h.fillCred(ctx, session, view, f, f.Pass, password); err != nil {
			return filled, err
		}
		filled = append(filled, "password")
	}
	return filled, nil
}

// fillCred types one value into a field. What the page or fill says back
// is not passed on: it could carry the value.
func (h *agentHub) fillCred(ctx context.Context, session, view string, f credFields, ref, value string) error {
	// A code split into boxes, or a box in a cross-origin frame: click it with the virtual mouse
	// and type (a split code moves on to the next box by itself, as when a person types it), then
	// write it by script when that did not land.
	boxes := ref == f.Code && f.Boxes > 1
	if boxes || f.Frame != "" {
		if h.typeIn(ctx, session, view, f.Frame, ref, value, boxes) {
			return nil
		}
		if err := h.scriptFill(ctx, view, f.Frame, ref, value, boxes); err != nil {
			return errors.New("没有填进去：" + strings.ReplaceAll(err.Error(), value, "***"))
		}
		return nil
	}
	out, err := h.fill(ctx, session, view, ref, value, false)
	if err != nil {
		return errors.New("没有填进去：" + strings.ReplaceAll(err.Error(), value, "***"))
	}
	if m, ok := out.(map[string]any); ok {
		if done, has := m["ok"].(bool); has && !done {
			return errors.New("没有填进去：输入框没有接受这段文字")
		}
	}
	return nil
}

// The cloud computer keeps no website passwords yet (Bot spec §37.15, phase
// B): no card to fill a page from, no login from a saved password.
var (
	errCloudCredential = errors.New("云电脑上暂时不能用密码卡填账号密码")
	errCloudLogin      = errors.New("云电脑上 Qiao 还不能存网站密码，login 用不了：用 browser_tab_handoff 把浏览器交给用户，请用户在手机上自己登录（先在页面上切到短信验证码或账号密码登录，扫码在云电脑上用不了）")
)

// login is browser_tab_act's "login": fill the account and password Qiao
// keeps for this site (a.Value picks the account when there are several).
func (h *agentHub) login(ctx context.Context, session, view string, s browserState, a agentArgs) (any, error) {
	if h.cloud {
		return nil, errCloudLogin
	}
	f, err := h.findCredFields(ctx, view)
	if err != nil {
		return nil, err
	}
	host := f.hostFor(hostOf(s.URL))
	want := strings.TrimSpace(fmt.Sprint(valueOr(a.Value, "")))
	type option struct {
		id, username, password string
	}
	var options []option
	if p, ok := h.pendingFor(session, host); ok {
		options = append(options, option{username: p.username, password: p.password})
	}
	for _, item := range h.credStore().forHost(host) {
		dup := false
		for _, o := range options {
			if o.username == item.Username {
				dup = true
			}
		}
		if !dup {
			options = append(options, option{id: item.ID, username: item.Username})
		}
	}
	if len(options) == 0 {
		return nil, fmt.Errorf("Qiao 没有存 %s 的密码：Bot 模式下用 browser_tab_credential 请用户在卡片里填（你看不到密码）；不能用卡片时请用户接管浏览器自己登录", host)
	}
	pick := -1
	if want != "" {
		for i, o := range options {
			if o.username == want || maskAccount(o.username) == want {
				pick = i
				break
			}
		}
	} else if len(options) == 1 {
		pick = 0
	}
	if pick < 0 {
		names := make([]string, len(options))
		for i, o := range options {
			names[i] = maskAccount(o.username)
		}
		return nil, fmt.Errorf("这个网站存了几个账号：%s。用 value 写要用哪一个（照这里的写法）", strings.Join(names, "、"))
	}
	o := options[pick]
	if o.password == "" {
		pw, err := siteKeyGet(o.id)
		if err != nil {
			return nil, fmt.Errorf("从系统钥匙串取密码没有成功（%v）：请用户在卡片里重新填，或接管浏览器自己登录", err)
		}
		o.password = pw
	}
	if f.User == "" && f.Pass == "" {
		return nil, errors.New("页面上没找到账号或密码输入框：先 observe 看看是不是在登录页（有的网站要先点「密码登录」）")
	}
	filled, err := h.fillLogin(ctx, session, view, f, o.username, o.password)
	if err != nil {
		return nil, err
	}
	if o.id != "" {
		h.credStore().used(o.id)
	}
	return map[string]any{"ok": true, "filled": filled, "username": maskAccount(o.username)}, nil
}

// credentialHint is the line observe adds on a sign-in page of a site Qiao
// keeps a password for ("" when there is none or the page asks for none).
// f: the sign-in boxes observe found (findCredFields); host: the page's site.
func (h *agentHub) credentialHint(session, host string, f credFields) string {
	if h.cloud || (f.User == "" && f.Pass == "") {
		return ""
	}
	host = f.hostFor(host)
	var names []string
	if p, ok := h.pendingFor(session, host); ok {
		names = append(names, maskAccount(p.username))
	}
	for _, item := range h.credStore().forHost(host) {
		name := maskAccount(item.Username)
		dup := false
		for _, n := range names {
			dup = dup || n == name
		}
		if !dup {
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		if f.Frame != "" && f.Pass != "" {
			return "\n🔑 登录框在内嵌的 " + host + " 页面里（跨域，上面读不到）：密码卡（browser_tab_credential）照样能填进去，不用交给用户。\n"
		}
		return ""
	}
	return "\n🔑 Qiao 存着这个网站的账号密码（" + strings.Join(names, "、") + "）：用 browser_tab_act({ action: \"login\" }) 由 Qiao 填进账号和密码框（你看不到密码），再点登录。\n"
}
