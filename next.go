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
	// ?preview=1 asks for the motion preview instead of the live page.
	if req.URL.Query().Get("preview") == "1" {
		r.handlePreview(w, req)
		return
	}
	switch {
	case req.URL.Path == "/next.css":
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		assetCache(w, req)
		w.Write(nextCSS)
	case req.URL.Path == "/next.js":
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		assetCache(w, req)
		w.Write(nextJS)
	default:
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Write([]byte(strings.ReplaceAll(nextHTML, "__STAMP__", buildStamp)))
	}
}

// assetCache answers for the two files a page loads: the stylesheet and the
// script. The page asks for them with the build stamp in the query, so a
// stamped URL names one exact build and may be kept for a year. A request
// without a stamp names no build, so it may not be kept at all.
func assetCache(w http.ResponseWriter, req *http.Request) {
	if req.URL.Query().Get("v") != "" {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
}
