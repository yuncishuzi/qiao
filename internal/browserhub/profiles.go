package browserhub

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode/utf8"
)

// Browser profiles: named, persistent website data stores for the Browser
// tabs (browser_darwin.go), so sign-ins survive restarts and several
// accounts of one site can be signed in at once, one per profile. The list
// lives in <dshGoDir>/browser-profiles.json; Default is what a new tab uses
// and follows the user's last pick. A profile's ID is the store's UUID.

type browserProfile struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type browserProfileList struct {
	Profiles []browserProfile `json:"profiles"`
	Default  string           `json:"default"`
}

type browserProfiles struct {
	mu   sync.Mutex
	path string // "" until first use: dataDir() is read lazily
	list browserProfileList
	load bool
}

var browserProfileStore = &browserProfiles{}

const browserProfileMaxName = 40

var errNoProfile = errors.New("没有这个 profile")

func newUUID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func cleanProfileName(name string) (string, error) {
	name = strings.Join(strings.Fields(name), " ")
	if name == "" {
		return "", errors.New("profile 名字不能为空")
	}
	if utf8.RuneCountInString(name) > browserProfileMaxName {
		return "", fmt.Errorf("profile 名字最多 %d 个字", browserProfileMaxName)
	}
	return name, nil
}

// ensure loads the file once and makes sure there is a default profile.
// Callers hold p.mu.
func (p *browserProfiles) ensure() {
	if !p.load {
		p.load = true
		if p.path == "" {
			p.path = filepath.Join(dataDir(), "browser-profiles.json")
		}
		if b, err := os.ReadFile(p.path); err == nil {
			if err := json.Unmarshal(b, &p.list); err != nil {
				log.Printf("browser profiles: %v", err)
			}
		}
	}
	if len(p.list.Profiles) == 0 {
		p.list.Profiles = []browserProfile{{ID: newUUID(), Name: "默认"}}
		p.list.Default = p.list.Profiles[0].ID
		p.save()
	}
	if p.find(p.list.Default) < 0 {
		p.list.Default = p.list.Profiles[0].ID
	}
}

func (p *browserProfiles) save() {
	b, _ := json.MarshalIndent(p.list, "", "  ")
	if err := os.MkdirAll(filepath.Dir(p.path), 0o755); err != nil {
		log.Printf("browser profiles: %v", err)
		return
	}
	tmp := p.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		log.Printf("browser profiles: %v", err)
		return
	}
	if err := os.Rename(tmp, p.path); err != nil {
		log.Printf("browser profiles: %v", err)
	}
}

func (p *browserProfiles) find(id string) int {
	for i, pr := range p.list.Profiles {
		if pr.ID == id {
			return i
		}
	}
	return -1
}

// snapshot is the list for the page.
func (p *browserProfiles) snapshot() browserProfileList {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ensure()
	return browserProfileList{Profiles: append([]browserProfile(nil), p.list.Profiles...), Default: p.list.Default}
}

// storeFor maps a tab's profile to the store to open: the profile itself
// when it exists, else the default one.
func (p *browserProfiles) storeFor(id string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ensure()
	if id != "" && p.find(id) >= 0 {
		return id
	}
	return p.list.Default
}

// nameOf is a profile's name, "" if unknown.
func (p *browserProfiles) nameOf(id string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ensure()
	if i := p.find(id); i >= 0 {
		return p.list.Profiles[i].Name
	}
	return ""
}

// lookup finds a profile by ID or (case-insensitive) name.
func (p *browserProfiles) lookup(key string) (browserProfile, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ensure()
	key = strings.TrimSpace(key)
	for _, pr := range p.list.Profiles {
		if pr.ID == key || strings.EqualFold(pr.Name, key) {
			return pr, true
		}
	}
	return browserProfile{}, false
}

func (p *browserProfiles) names() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ensure()
	out := make([]string, len(p.list.Profiles))
	for i, pr := range p.list.Profiles {
		out[i] = pr.Name
	}
	return out
}

func (p *browserProfiles) create(name string) (browserProfile, error) {
	name, err := cleanProfileName(name)
	if err != nil {
		return browserProfile{}, err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ensure()
	for _, pr := range p.list.Profiles {
		if strings.EqualFold(pr.Name, name) {
			return browserProfile{}, fmt.Errorf("已经有叫「%s」的 profile", name)
		}
	}
	pr := browserProfile{ID: newUUID(), Name: name}
	p.list.Profiles = append(p.list.Profiles, pr)
	p.save()
	return pr, nil
}

func (p *browserProfiles) rename(id, name string) error {
	name, err := cleanProfileName(name)
	if err != nil {
		return err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ensure()
	i := p.find(id)
	if i < 0 {
		return errNoProfile
	}
	for j, pr := range p.list.Profiles {
		if j != i && strings.EqualFold(pr.Name, name) {
			return fmt.Errorf("已经有叫「%s」的 profile", name)
		}
	}
	p.list.Profiles[i].Name = name
	p.save()
	return nil
}

// remove deletes a profile from the list and returns where its tabs go.
// The last profile cannot be removed.
func (p *browserProfiles) remove(id string) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ensure()
	i := p.find(id)
	if i < 0 {
		return "", errNoProfile
	}
	if len(p.list.Profiles) == 1 {
		return "", errors.New("至少要留一个 profile")
	}
	p.list.Profiles = append(p.list.Profiles[:i], p.list.Profiles[i+1:]...)
	if p.list.Default == id {
		p.list.Default = p.list.Profiles[0].ID
	}
	p.save()
	return p.list.Default, nil
}

func (p *browserProfiles) setDefault(id string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.ensure()
	if p.find(id) < 0 {
		return errNoProfile
	}
	if p.list.Default != id {
		p.list.Default = id
		p.save()
	}
	return nil
}
