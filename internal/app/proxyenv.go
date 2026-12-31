package app

// Dead local proxies. Accelerators and VPN tools often set HTTP(S)_PROXY to a
// port on this machine (127.0.0.1:12506 in one Windows report) and leave it
// behind after they quit. Every request from Qiao, and from dsh and the tools
// it starts with Qiao's environment, then fails with "proxyconnect tcp ...".
// At launch, before anything reads the proxy settings (net/http caches them on
// first use), a proxy variable that points at this machine where nothing
// answers is dropped from the process environment, so Qiao goes direct.
// Proxies on other hosts are never touched, and neither is a local one that
// answers.

import (
	"log"
	"net"
	"net/url"
	"os"
	"strings"
	"time"
)

// proxyEnvNames are the variables Go, curl, Node tooling and Python read.
var proxyEnvNames = []string{"HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"}

// localProxyProbeTimeout: a live proxy on loopback accepts at once; a closed
// port is refused, which on Windows takes about two seconds of retries.
const localProxyProbeTimeout = 800 * time.Millisecond

// dropDeadLocalProxies clears proxy variables whose proxy is a loopback
// address that does not accept connections.
func dropDeadLocalProxies() {
	dropDeadLocalProxiesWith(os.Getenv, os.Unsetenv, func(addr string) bool {
		conn, err := net.DialTimeout("tcp", addr, localProxyProbeTimeout)
		if err != nil {
			return false
		}
		conn.Close()
		return true
	})
}

func dropDeadLocalProxiesWith(getenv func(string) string, unsetenv func(string) error, alive func(addr string) bool) {
	checked := map[string]bool{}
	for _, name := range proxyEnvNames {
		value := strings.TrimSpace(getenv(name))
		if value == "" {
			continue
		}
		addr, ok := localProxyAddr(value)
		if !ok {
			continue
		}
		up, seen := checked[addr]
		if !seen {
			up = alive(addr)
			checked[addr] = up
		}
		if up {
			continue
		}
		log.Printf("proxy: %s=%s does not answer; going direct", name, value)
		_ = unsetenv(name)
	}
}

// localProxyAddr returns host:port of a proxy setting that points at this
// machine. Settings without a scheme ("127.0.0.1:12506") are read as http.
func localProxyAddr(value string) (string, bool) {
	if !strings.Contains(value, "://") {
		value = "http://" + value
	}
	u, err := url.Parse(value)
	if err != nil || u.Hostname() == "" {
		return "", false
	}
	host := u.Hostname()
	if !strings.EqualFold(host, "localhost") {
		ip := net.ParseIP(host)
		if ip == nil || !ip.IsLoopback() {
			return "", false
		}
	}
	port := u.Port()
	if port == "" {
		switch strings.ToLower(u.Scheme) {
		case "https":
			port = "443"
		case "socks5", "socks5h", "socks":
			port = "1080"
		default:
			port = "80"
		}
	}
	return net.JoinHostPort(host, port), true
}
