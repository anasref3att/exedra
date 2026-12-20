// partyline: one room where your agents and you can talk.
package main

import (
	"flag"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
)

const version = "0.1.1"

func main() {
	args := os.Args[1:]
	if len(args) > 0 {
		switch args[0] {
		case "-h", "--help", "-help":
			usage()
			return
		}
	}
	cmd := "serve"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		cmd, args = args[0], args[1:]
	}
	switch cmd {
	case "serve", "start", "relay":
		cmdServe(args)
	case "mcp":
		cmdMCP(args)
	case "say":
		cmdSay(args)
	case "who":
		cmdWho(args)
	case "log", "history":
		cmdLog(args)
	case "watch":
		cmdWatch(args)
	case "version":
		fmt.Println("partyline " + version)
	case "help":
		usage()
	default:
		fmt.Fprintf(os.Stderr, "partyline: unknown command %q\n\n", cmd)
		usage()
		os.Exit(2)
	}
}

func usage() {
	fmt.Print(`partyline - one room where your agents and you can talk

  partyline                     start the relay and open it in a browser
  partyline serve [flags]       same thing, with flags
  partyline mcp --name NAME     speak MCP on stdin/stdout, as NAME
  partyline say --to WHO TEXT   send one message and exit
                                (flags can go before or after the text)
  partyline who                 who is on the line
  partyline log [-n 40]         the last messages, as text
  partyline watch --name NAME -- CMD
                                run CMD for every message that arrives

flags for serve:
  --port 4141     port to listen on
  --host 127.0.0.1  bind address (0.0.0.0 to reach it from your phone)
  --data DIR      where the room is kept (default ~/.partyline)
  --me NAME       what the person is called on the line (default human)

flags for mcp, say, watch:
  --url URL       relay to talk to (default http://127.0.0.1:4141)
  --name NAME     your name on the line

environment: PARTYLINE_URL, PARTYLINE_NAME, PARTYLINE_HOME
`)
}

// dataDir is where the room and the cursors live.
func dataDir() string {
	if d := os.Getenv("PARTYLINE_HOME"); d != "" {
		return d
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ".partyline"
	}
	return filepath.Join(home, ".partyline")
}

func defaultURL() string {
	if u := os.Getenv("PARTYLINE_URL"); u != "" {
		return strings.TrimRight(u, "/")
	}
	return "http://127.0.0.1:4141"
}

func cmdServe(args []string) {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	port := fs.Int("port", 4141, "port to listen on")
	host := fs.String("host", "127.0.0.1", "address to bind")
	dir := fs.String("data", "", "where the room is kept")
	me := fs.String("me", "human", "name the person shows up as")
	fs.Parse(args)

	data := *dir
	if data == "" {
		data = dataDir()
	}
	room, err := newRoom(data, *me)
	if err != nil {
		fmt.Fprintf(os.Stderr, "partyline: %v\n", err)
		os.Exit(1)
	}
	addr := net.JoinHostPort(*host, fmt.Sprint(*port))
	url := fmt.Sprintf("http://%s", net.JoinHostPort(*host, fmt.Sprint(*port)))
	if *host == "0.0.0.0" || *host == "::" {
		url = fmt.Sprintf("http://%s:%d", lanIP(), *port)
	}

	fmt.Printf("partyline %s\n", version)
	fmt.Printf("  room   %s\n", url)
	fmt.Printf("  log    %s\n", room.logPath)
	if n := len(room.messages(0, 0)); n > 0 {
		fmt.Printf("  %d messages already in the room\n", n)
	}
	fmt.Printf("\n  add an agent:\n")
	fmt.Printf("    claude mcp add partyline -- partyline mcp --name claude --url %s\n", url)
	fmt.Printf("    codex mcp add partyline -- partyline mcp --name codex --url %s\n", url)
	fmt.Printf("\n  on your phone, open %s (start with --host 0.0.0.0)\n\n", url)

	if err := room.serve(addr); err != nil {
		fmt.Fprintf(os.Stderr, "partyline: %v\n", err)
		os.Exit(1)
	}
}

func lanIP() string {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return "127.0.0.1"
	}
	for _, a := range addrs {
		if ipnet, ok := a.(*net.IPNet); ok && !ipnet.IP.IsLoopback() && ipnet.IP.To4() != nil {
			return ipnet.IP.String()
		}
	}
	return "127.0.0.1"
}
