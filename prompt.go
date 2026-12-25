package main

import (
	_ "embed"
	"strings"
)

// The connection prompt that ships inside the compiled app is older than the
// one the relay serves. Rather than leave two prompts in the world, the page
// gets the current text: the bundle's own block is replaced on the way out.
//
//go:embed prompt_bundle.txt
var bundlePrompt string

const promptMarker = "# Exedra: the room you answer in"

// patchPrompt swaps the prompt block inside the compiled bundle for the one the
// relay serves. It is idempotent: a bundle without the old block is left alone.
func patchPrompt(b []byte) []byte {
	s := string(b)
	i := strings.Index(s, promptMarker)
	if i < 0 {
		return b
	}
	k := i
	for {
		j := strings.IndexByte(s[k:], '`')
		if j < 0 {
			return b
		}
		k += j
		if s[k-1] != '\\' {
			break
		}
		k++
	}
	return []byte(s[:i] + bundlePrompt + s[k:])
}
