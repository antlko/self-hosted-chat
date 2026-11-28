// Package turn mints coturn "use-auth-secret" REST credentials.
package turn

import (
	"crypto/hmac"
	"crypto/sha1" //nolint:gosec // required by the TURN REST scheme (HMAC-SHA1)
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"strconv"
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
