package e2eref

import "crypto/rand"
import "io"

func rngReader() io.Reader { return rand.Reader }
