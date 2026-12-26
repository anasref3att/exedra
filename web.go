package main

import "embed"

//go:embed ui.html
var uiHTML []byte

//go:embed logo.svg
var logoSVG []byte

// keysHTML is the page where the person who runs the room reads every
// account's memory key.
//
//go:embed keys.html
var keysHTML string

// The installable web app: the manifest, the service worker and the icons iOS
// and Android want on a home screen.
//
//go:embed manifest.webmanifest
var manifestJSON []byte

//go:embed sw.js
var serviceWorkerJS []byte

//go:embed icon-180.png
var icon180 []byte

//go:embed icon-192.png
var icon192 []byte

//go:embed icon-512.png
var icon512 []byte

//go:embed icon-512-maskable.png
var icon512Maskable []byte

//go:embed favicon.ico
var faviconICO []byte

// phoneCSS is the phone layer over the app's own stylesheet.
//
//go:embed phone.css
var phoneCSS []byte

// The full interface: the built single page app, served from this binary so one
// origin gives the room, the memory and everything else. It is the design he
// asked to have back, and it lives at the root again.
//
//go:embed app
var appFiles embed.FS
