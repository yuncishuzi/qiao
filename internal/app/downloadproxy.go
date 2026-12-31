package app

import (
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Qiao downloads its runtime and components from GitHub, which many people
// reach only through a proxy. An app opened from the Dock or the Start menu
// has no HTTPS_PROXY, so downloads also follow the system's proxy setting.
// Only the shell's own downloads use it, never the requests to the user's
// model services.

// systemProxy is the system's manual proxy setting. PAC files are not read.
type systemProxy struct {
	server string   // host:port, "" for none
	bypass []string // hosts, *.suffixes and CIDRs that go direct
}

const systemProxyTTL = 15 * time.Second

var (
	systemProxyMu   sync.Mutex
	systemProxyAt   time.Time
	systemProxyLast systemProxy
	readSystemProxy = systemProxySettings // replaced in tests
)

func currentSystemProxy() systemProxy {
	systemProxyMu.Lock()
	defer systemProxyMu.Unlock()
	if systemProxyAt.IsZero() || time.Since(systemProxyAt) > systemProxyTTL {
		p := readSystemProxy()
		if p.server != systemProxyLast.server {
			log.Printf("downloads: system proxy %q", p.server)
		}
		systemProxyLast, systemProxyAt = p, time.Now()
	}
	return systemProxyLast
}

// downloadProxy is the proxy for one download: the environment's when it names
// one, else the system's.
func downloadProxy(req *http.Request) (*url.URL, error) {
	if u, err := http.ProxyFromEnvironment(req); u != nil || err != nil {
		return u, err
	}
	host := strings.ToLower(req.URL.Hostname())
	if host == "localhost" || net.ParseIP(host).IsLoopback() {
		return nil, nil
	}
	p := currentSystemProxy()
	if p.server == "" || bypassed(host, p.bypass) {
		return nil, nil
	}
	return &url.URL{Scheme: "http", Host: p.server}, nil
}

func bypassed(host string, list []string) bool {
	ip := net.ParseIP(host)
	for _, rule := range list {
		rule = strings.ToLower(strings.TrimSpace(rule))
		switch {
		case rule == "":
		case rule == "<local>":
			if ip == nil && !strings.Contains(host, ".") {
				return true
			}
		case strings.Contains(rule, "/"):
			if _, n, err := net.ParseCIDR(rule); err == nil && ip != nil && n.Contains(ip) {
				return true
			}
		case strings.HasPrefix(rule, "*"):
			if strings.HasSuffix(host, rule[1:]) {
				return true
			}
		case strings.HasSuffix(rule, "*"):
			if strings.HasPrefix(host, strings.TrimSuffix(rule, "*")) {
				return true
			}
		case host == rule:
			return true
		}
	}
	return false
}

// parseScutilProxy reads `scutil --proxy` (macOS).
func parseScutilProxy(out string) systemProxy {
	vals := map[string]string{}
	var p systemProxy
	inList := false
	for _, line := range strings.Split(out, "\n") {
		k, v, ok := strings.Cut(strings.TrimSpace(line), " : ")
		switch {
		case strings.TrimSpace(line) == "}":
			inList = false
		case !ok:
		case k == "ExceptionsList":
			inList = true
		case inList:
			p.bypass = append(p.bypass, v)
		default:
			vals[k] = v
		}
	}
	for _, kind := range []string{"HTTPS", "HTTP"} {
		if vals[kind+"Enable"] == "1" && vals[kind+"Proxy"] != "" && vals[kind+"Port"] != "" {
			p.server = net.JoinHostPort(vals[kind+"Proxy"], vals[kind+"Port"])
			break
		}
	}
	return p
}

// parseWindowsProxy reads the ProxyServer and ProxyOverride registry values:
// "host:port" for everything, or "http=…;https=…" per scheme.
func parseWindowsProxy(server, override string) systemProxy {
	p := systemProxy{bypass: strings.Split(override, ";")}
	server = strings.TrimSpace(server)
	if strings.Contains(server, "=") {
		by := map[string]string{}
		for _, part := range strings.Split(server, ";") {
			if k, v, ok := strings.Cut(part, "="); ok {
				by[strings.ToLower(strings.TrimSpace(k))] = strings.TrimSpace(v)
			}
		}
		server = by["https"]
		if server == "" {
			server = by["http"]
		}
	}
	p.server = strings.TrimSuffix(strings.TrimPrefix(strings.TrimPrefix(server, "http://"), "https://"), "/")
	return p
}
