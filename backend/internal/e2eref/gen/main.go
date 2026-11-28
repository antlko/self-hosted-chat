// Command gen writes docs/PROTOCOL-vectors.json (run via go generate in e2eref).
package main

import (
	"fmt"
	"os"

	"self-hosted-chat/internal/e2eref"
)

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: gen <output.json>")
		os.Exit(2)
	}
	v, err := e2eref.GenerateVectors()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	b, err := e2eref.MarshalVectors(v)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if err := os.WriteFile(os.Args[1], append(b, '\n'), 0o644); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
