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

// The full interface: the built single page app, served from this binary so one
// origin gives the room, the memory and everything else.
//
//go:embed app
var appFiles embed.FS
