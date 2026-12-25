package main

import "embed"

//go:embed ui.html
var uiHTML []byte

//go:embed logo.svg
var logoSVG []byte

// The full interface: the built single page app, served from this binary so one
// origin gives the room, the memory and everything else.
//
//go:embed app
var appFiles embed.FS
