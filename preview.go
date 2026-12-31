package main

import (
	_ "embed"
	"net/http"
)

// The motion preview: one page, self-contained, served only when /next is asked
// for with ?preview=1. It carries its own copy of the stylesheet and its own
// script, so it shares nothing with the live pages and changes none of them.
//
//go:embed preview.html
var previewHTML []byte

func (r *Room) handlePreview(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(previewHTML)
}
