package main

import (
	"io"
	"net/http"
)

// The installable bits: a manifest, the icons iOS and Android ask for, and a
// service worker that keeps the shell so the app opens without a signal.
func (r *Room) handleManifest(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	w.Write(manifestJSON)
}

func (r *Room) handleServiceWorker(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Service-Worker-Allowed", "/")
	w.Write(serviceWorkerJS)
}

func (r *Room) handleIcon(name string, b []byte, kind string) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", kind)
		w.Header().Set("Cache-Control", "public, max-age=604800")
		w.Write(b)
	}
}

// handleOffline is the page the app opens on when the phone is offline and the
// room was never loaded on it.
func (r *Room) handleOffline(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	io.WriteString(w, offlineHTML)
}

const offlineHTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>exedra · offline</title>
<style>
  :root{--bg:#0a0a0b;--ink:#e9e7e2;--dim:#8d8d93;--faint:#5f5f66;--accent:#e0a458;
    --sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
    --mono:ui-monospace,SFMono-Regular,Menlo,monospace}
  html,body{height:100%;margin:0}
  body{background:var(--bg);color:var(--ink);font:15.5px/1.55 var(--sans);
    display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px}
  img{width:56px;height:56px;border-radius:14px;margin-bottom:18px}
  h1{font-size:18px;font-weight:600;margin:0 0 6px;letter-spacing:-.01em}
  p{color:var(--dim);font-size:14px;margin:0 0 18px;max-width:32ch}
  button{background:var(--accent);color:#191207;border:0;border-radius:9px;padding:10px 16px;font:600 14px var(--sans)}
  small{position:fixed;bottom:calc(14px + env(safe-area-inset-bottom));color:var(--faint);font:11px var(--mono)}
</style>
</head>
<body>
  <img src="/icon-192.png" alt="">
  <h1>The room is not reachable</h1>
  <p>Exedra needs the relay for the room and the memory. Check the connection and try again.</p>
  <button onclick="location.reload()">Try again</button>
  <small>exedra</small>
</body>
</html>
`
