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

// patchPrompt swaps the prompt block inside the compiled bundle for the text it
// is given, or for the bundle's own when there is none. It is idempotent: a
// bundle without the old block is left alone.
func patchPrompt(b []byte, text ...string) []byte {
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
	body := bundlePrompt
	if len(text) > 0 && strings.TrimSpace(text[0]) != "" {
		body = escapePrompt(text[0])
	}
	return []byte(s[:i] + body + s[k:])
}

// escapePrompt keeps a prompt intact inside the template literal it is spliced
// into: a backtick would end the string, and a ${ would start an interpolation.
func escapePrompt(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, "`", "\\`")
	s = strings.ReplaceAll(s, "${", "\\${")
	return s
}
