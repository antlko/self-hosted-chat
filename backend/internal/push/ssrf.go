package push

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"syscall"
	"time"
)

// ErrBlockedTarget means the endpoint is not a public https push service.
var ErrBlockedTarget = errors.New("push: blocked target")

var blockedPrefixes = func() []netip.Prefix {
	var out []netip.Prefix
	for _, s := range []string{
		"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24",
		"240.0.0.0/4", "64:ff9b::/96", "64:ff9b:1::/48", "2002::/16", "2001::/32", "2001:db8::/32", "100::/64",
	} {
		out = append(out, netip.MustParsePrefix(s))
	}
	return out
}()

// blockedIP reports whether ip must never be contacted (loopback, private, link-local incl. cloud metadata, multicast, ...).
func blockedIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsValid() || ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsInterfaceLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return true
	}
	for _, p := range blockedPrefixes {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// Resolver resolves a host name (tests inject one).
type Resolver func(ctx context.Context, host string) ([]netip.Addr, error)

func defaultResolver(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

// ValidateEndpoint checks a subscription endpoint: https, port 443, no credentials, public addresses only (every address the
// name resolves to). allowPrivate is the test-only override. The dialer re-checks the address it really connects to, which
// closes DNS-rebinding between this check and delivery.
func ValidateEndpoint(ctx context.Context, raw string, allowPrivate bool, res Resolver) error {
	if len(raw) < 8 || len(raw) > 2048 {
		return fmt.Errorf("%w: length", ErrBlockedTarget)
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.User != nil || u.Fragment != "" {
		return fmt.Errorf("%w: malformed", ErrBlockedTarget)
	}
	if allowPrivate {
		if u.Scheme != "https" && u.Scheme != "http" {
			return fmt.Errorf("%w: scheme", ErrBlockedTarget)
		}
		return nil
	}
	if u.Scheme != "https" {
		return fmt.Errorf("%w: scheme", ErrBlockedTarget)
	}
	if p := u.Port(); p != "" && p != "443" {
		return fmt.Errorf("%w: port", ErrBlockedTarget)
	}
	host := strings.TrimSuffix(u.Hostname(), ".")
	if host == "" {
		return fmt.Errorf("%w: host", ErrBlockedTarget)
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		if blockedIP(ip) {
			return fmt.Errorf("%w: address", ErrBlockedTarget)
		}
		return nil
	}
	if res == nil {
		res = defaultResolver
	}
	rctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	ips, err := res(rctx, host)
	if err != nil || len(ips) == 0 {
		return fmt.Errorf("%w: unresolvable", ErrBlockedTarget)
	}
	for _, ip := range ips {
		if blockedIP(ip) {
			return fmt.Errorf("%w: address", ErrBlockedTarget)
		}
	}
	return nil
}

// newClient returns an HTTP client for push delivery: bounded timeouts, no proxy, no redirects, and a dialer that refuses
// blocked addresses after DNS resolution.
func newClient(allowPrivate bool, timeout time.Duration) *http.Client {
	d := &net.Dialer{Timeout: 5 * time.Second}
	if !allowPrivate {
		d.Control = func(network, address string, _ syscall.RawConn) error {
			host, _, err := net.SplitHostPort(address)
			if err != nil {
				return ErrBlockedTarget
			}
			ip, err := netip.ParseAddr(host)
			if err != nil || blockedIP(ip) {
				return ErrBlockedTarget
			}
			return nil
		}
	}
	tr := &http.Transport{
		Proxy:                 nil,
		DialContext:           d.DialContext,
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   5 * time.Second,
		ResponseHeaderTimeout: timeout,
		MaxIdleConns:          32,
		MaxIdleConnsPerHost:   2,
		IdleConnTimeout:       60 * time.Second,
	}
	return &http.Client{
		Transport:     tr,
		Timeout:       timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}
