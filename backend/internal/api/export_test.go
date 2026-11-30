package api

import "time"

// SetBodyReadTimeout shortens the JSON body read deadline for a test and returns the restore function.
func SetBodyReadTimeout(d time.Duration) func() {
	old := bodyReadTimeout
	bodyReadTimeout = d
	return func() { bodyReadTimeout = old }
}
