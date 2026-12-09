// Package turn mints coturn "use-auth-secret" REST credentials.
package turn

import (
	"crypto/hmac"
	"crypto/sha1" //nolint:gosec // required by the TURN REST scheme (HMAC-SHA1)
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Credentials returns username "<expiry>:<tag>" and password base64(HMAC-SHA1(secret, username)).
//
// The tag is a short keyed hash of the user id: stable per user (so coturn's user-quota counts all of one user's allocations
// together) and not reversible to the id without the secret. The expiry is aligned to the hour and lies between 1 and 2 hours
// ahead, so the username is also stable for a whole hour; the caller reports ttl = 1 h as the guaranteed minimum lifetime.
func Credentials(secret, userID string, now time.Time) (username, password string) {
	k := hmac.New(sha256.New, []byte(secret))
	k.Write([]byte("turn-user-v1:" + userID))
	tag := hex.EncodeToString(k.Sum(nil))[:16]
	expiry := (now.Unix()/3600 + 2) * 3600
	username = strconv.FormatInt(expiry, 10) + ":" + tag
	m := hmac.New(sha1.New, []byte(secret)) //nolint:gosec
	m.Write([]byte(username))
	return username, base64.StdEncoding.EncodeToString(m.Sum(nil))
}

// Expiry parses the expiry out of a username (0 when malformed).
func Expiry(username string) int64 {
	for i := 0; i < len(username); i++ {
		if username[i] == ':' {
			n, _ := strconv.ParseInt(username[:i], 10, 64)
			return n
		}
	}
	return 0
}

// MaxStunField bounds the `stun` field of GET /api/turn.
const MaxStunField = 2

// CoturnStun returns the STUN addresses (0..2) to send next to coturn credentials: the first entries of STUN_URLS when set,
// else stun:<host>:<port> derived from the first UDP turn: URL (coturn answers STUN binding requests on its TURN port), else none.
func CoturnStun(stunURLs, turnURLs []string) []string {
	if len(stunURLs) > 0 {
		n := len(stunURLs)
		if n > MaxStunField {
			n = MaxStunField
		}
		out := make([]string, 0, n)
		for _, u := range stunURLs[:n] {
			if i := strings.IndexByte(u, ':'); i > 0 && !strings.Contains(u[i+1:], ":") { // stun:host without a port: add the default
				if u[:i] == "stuns" {
					u += ":5349"
				} else {
					u += ":3478"
				}
			}
			out = append(out, u)
		}
		return out
	}
	for _, u := range turnURLs {
		if !strings.HasPrefix(u, "turn:") {
			continue
		}
		rest := u[len("turn:"):]
		if j := strings.IndexByte(rest, '?'); j >= 0 {
			if q, err := url.ParseQuery(rest[j+1:]); err != nil || (q.Get("transport") != "" && q.Get("transport") != "udp") {
				continue
			}
			rest = rest[:j]
		}
		if rest == "" || strings.ContainsAny(rest, " \t\r\n/@#%") {
			continue
		}
		host, port, err := net.SplitHostPort(rest)
		if err != nil { // no port: the TURN default
			host, port = rest, "3478"
		}
		n, perr := strconv.Atoi(port)
		if perr != nil || n < 1 || n > 65535 || host == "" || strings.ContainsAny(host, "[]:") {
			continue // IPv6 literals and anything odd are not derived
		}
		return []string{"stun:" + strings.ToLower(host) + ":" + strconv.Itoa(n)}
	}
	return nil
}
