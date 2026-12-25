package main

import (
	_ "embed"
	"net/http"
	"strings"
)

// The new interface: hand written, phone first, no build step. Served beside
// the old one until it is reviewed.
//
//go:embed next.html
var nextHTML string

//go:embed next.css
var nextCSS []byte

//go:embed next.js
var nextJS []byte

// handleNext serves the new app on every /next route. It is one page for now;
// the screens inside it are chosen by the path.
func (r *Room) handleNext(w http.ResponseWriter, req *http.Request) {
	switch {
	case req.URL.Path == "/next.css":
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		w.Header().Set("Cache-Control", "public, max-age=120, must-revalidate")
		w.Write(nextCSS)
	case req.URL.Path == "/next.js":
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		w.Header().Set("Cache-Control", "public, max-age=120, must-revalidate")
		w.Write(nextJS)
	default:
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Write([]byte(strings.ReplaceAll(nextHTML, "__STAMP__", buildStamp)))
	}
}
