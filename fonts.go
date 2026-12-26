package main

import (
	"embed"
	"net/http"
	"strings"
)

// The type the app draws with is served from this origin. A phone that cannot
// reach a font server must still get the room, so nothing here is fetched from
// anywhere but us.
//
//go:embed fonts/*.woff2
var fontFiles embed.FS

// handleFonts serves /fonts/v1/<name>.woff2. The v1 in the path is the version
// of the whole set: the file names never change, so replacing a file means a
// new segment, and a URL that carries a version can be kept for a year.
func (r *Room) handleFonts(w http.ResponseWriter, req *http.Request) {
	p := strings.TrimPrefix(req.URL.Path, "/fonts/v1/")
	if p == "" || strings.Contains(p, "/") || !strings.HasSuffix(p, ".woff2") {
		http.NotFound(w, req)
		return
	}
	b, err := fontFiles.ReadFile("fonts/" + p)
	if err != nil {
		http.NotFound(w, req)
		return
	}
	w.Header().Set("Content-Type", "font/woff2")
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Write(b)
}
