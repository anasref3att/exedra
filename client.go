package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Client talks to a relay. It keeps one streaming connection open, and every
// message the relay pushes lands in an inbox that WaitFor reads. There is no
// timer in the receive path: the wait wakes when the message arrives.
type Client struct {
	base   string
	name   string
	key    string
	http   *http.Client
	mu     sync.Mutex
	pend   []Message
	sig    chan struct{}
	cursor int64 // highest id handed to the caller
	recvd  int64 // highest id that arrived on the stream
	curf   string
	onMsg  func(Message)
}

func NewClient(base, name, cursorPath string) *Client {
	c := &Client{
		base: strings.TrimRight(base, "/"),
		name: name,
		key:  strings.TrimSpace(os.Getenv("EXEDRA_KEY")),
		http: &http.Client{Timeout: 0},
		sig:  make(chan struct{}, 1),
		curf: cursorPath,
	}
	if cursorPath != "" {
		if b, err := os.ReadFile(cursorPath); err == nil {
			c.cursor, _ = strconv.ParseInt(strings.TrimSpace(string(b)), 10, 64)
			c.recvd = c.cursor
		}
	}
	return c
}

func (c *Client) post(path string, body any, out any) error {
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, c.base+path, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.key != "" {
		req.Header.Set("X-Exedra-Key", c.key)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		msg, _ := bufio.NewReader(resp.Body).ReadString('\n')
		return fmt.Errorf("%s: %s", resp.Status, strings.TrimSpace(msg))
	}
	if out != nil {
		return json.NewDecoder(resp.Body).Decode(out)
	}
	return nil
}

func (c *Client) get(path string, out any) error {
	req, err := http.NewRequest(http.MethodGet, c.base+path, nil)
	if err != nil {
		return err
	}
	if c.key != "" {
		req.Header.Set("X-Exedra-Key", c.key)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("%s", resp.Status)
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

// Join tells the room who you are.
func (c *Client) Join() error {
	return c.post("/api/join", map[string]string{"name": c.name}, nil)
}

// Send puts a message in the room.
func (c *Client) Send(to, text, kind string, replyTo int64) (Message, error) {
	var m Message
	err := c.post("/api/messages", map[string]any{
		"from": c.name, "to": to, "text": text, "kind": kind, "reply_to": replyTo,
	}, &m)
	return m, err
}

// React puts one emoji on one message, or takes it back when action is
// "remove". It returns what is on the message afterwards.
func (c *Client) React(messageID int64, emoji, action string) (map[string][]string, error) {
	var out struct {
		Reactions map[string][]string `json:"reactions"`
	}
	err := c.post("/api/reactions", map[string]any{
		"from": c.name, "message_id": messageID, "emoji": emoji, "action": action,
	}, &out)
	return out.Reactions, err
}

// Run holds the stream open until ctx is done. Every message pushed to us is
// queued and wakes anyone waiting.
func (c *Client) Run(ctx context.Context) {
	backoff := time.Second
	for {
		err := c.stream(ctx)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			// the wire dropped; reconnect. This is recovery, not a poll.
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			if backoff < 8*time.Second {
				backoff *= 2
			}
			continue
		}
		backoff = time.Second
	}
}

func (c *Client) stream(ctx context.Context) error {
	c.mu.Lock()
	since := c.cursor
	c.mu.Unlock()
	u := fmt.Sprintf("%s/api/stream?name=%s&since=%d", c.base, url.QueryEscape(c.name), since)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "text/event-stream")
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("stream: %s", resp.Status)
	}
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := sc.Text()
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		var m Message
		if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &m); err != nil {
			continue
		}
		c.deliver(m)
	}
	return sc.Err()
}

func (c *Client) deliver(m Message) {
	c.mu.Lock()
	if m.ID <= c.recvd {
		c.mu.Unlock()
		return
	}
	c.recvd = m.ID
	c.pend = append(c.pend, m)
	c.mu.Unlock()
	select {
	case c.sig <- struct{}{}:
	default:
	}
	if c.onMsg != nil {
		c.onMsg(m)
	}
}

// WaitFor returns the first queued message that matches, waiting for one to
// arrive if the queue has none. timeout 0 waits as long as it takes.
func (c *Client) WaitFor(match func(Message) bool, timeout time.Duration) (Message, bool) {
	var deadline time.Time
	if timeout > 0 {
		deadline = time.Now().Add(timeout)
	}
	for {
		c.mu.Lock()
		for i, m := range c.pend {
			if match(m) {
				c.pend = append(c.pend[:i], c.pend[i+1:]...)
				c.mu.Unlock()
				c.setCursor(m.ID)
				return m, true
			}
		}
		c.mu.Unlock()
		if timeout > 0 {
			d := time.Until(deadline)
			if d <= 0 {
				return Message{}, false
			}
			select {
			case <-c.sig:
			case <-time.After(d):
				return Message{}, false
			}
			continue
		}
		<-c.sig
	}
}

func (c *Client) setCursor(id int64) {
	c.mu.Lock()
	c.cursor = id
	c.mu.Unlock()
	if c.curf == "" {
		return
	}
	os.MkdirAll(filepath.Dir(c.curf), 0o755)
	os.WriteFile(c.curf, []byte(strconv.FormatInt(id, 10)), 0o644)
}

func cursorFile(name string) string {
	return filepath.Join(dataDir(), "cursor-"+safeName(name))
}

func safeName(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_':
			b.WriteRune(r)
		default:
			b.WriteRune('-')
		}
	}
	if b.Len() == 0 {
		return "agent"
	}
	return b.String()
}

// splitFlags pulls flags out of args wherever they sit, so "say --to x hi" and
// "say hi --to x" both work and a flag can never end up inside the message.
// Words are left in order; "--" ends flag parsing.
func splitFlags(args []string, valueFlags map[string]bool) (flags []string, words []string, err error) {
	afterSep := false
	for i := 0; i < len(args); i++ {
		a := args[i]
		if afterSep {
			words = append(words, a)
			continue
		}
		if a == "--" {
			afterSep = true
			continue
		}
		if len(a) > 1 && a[0] == '-' {
			name := strings.TrimLeft(a, "-")
			if eq := strings.IndexByte(name, '='); eq >= 0 {
				flags = append(flags, a)
				continue
			}
			long := strings.HasPrefix(a, "--")
			if !valueFlags[name] {
				if long {
					return nil, nil, fmt.Errorf("unknown flag %s (a message that starts with a dash goes after --)", a)
				}
				words = append(words, a) // "-5", "-ish": just a word
				continue
			}
			if i+1 >= len(args) {
				return nil, nil, fmt.Errorf("flag %s needs a value", a)
			}
			flags = append(flags, a, args[i+1])
			i++
			continue
		}
		words = append(words, a)
	}
	return flags, words, nil
}

func cmdSay(args []string) {
	fs := flag.NewFlagSet("say", flag.ExitOnError)
	to := fs.String("to", "all", "who to send to: an agent name, all, or human")
	name := fs.String("name", "", "your name on the line")
	relay := fs.String("url", "", "relay URL")
	kind := fs.String("kind", "message", "message, question or answer")
	replyTo := fs.Int64("reply-to", 0, "id of the message you are answering")
	flagArgs, words, err := splitFlags(args, map[string]bool{
		"to": true, "name": true, "url": true, "kind": true, "reply-to": true,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "exedra say: %v\n", err)
		os.Exit(2)
	}
	fs.Parse(flagArgs)
	// From a shell the sender is the person at the keyboard, not the hostname.
	n := *name
	if n == "" {
		n = "human"
	}
	c := NewClient(pickURL(*relay), n, "")
	text := strings.TrimSpace(strings.Join(words, " "))
	if text == "" {
		if b, err := io.ReadAll(os.Stdin); err == nil {
			text = strings.TrimSpace(string(b))
		}
	}
	if text == "" {
		fmt.Fprintln(os.Stderr, "exedra say: nothing to say")
		os.Exit(2)
	}
	m, err := c.Send(*to, text, *kind, *replyTo)
	if err != nil {
		fmt.Fprintf(os.Stderr, "exedra say: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("#%d -> %s\n", m.ID, m.To)
}

func cmdWho(args []string) {
	fs := flag.NewFlagSet("who", flag.ExitOnError)
	relay := fs.String("url", "", "relay URL")
	fs.Parse(args)
	var out struct {
		Me     string  `json:"me"`
		Agents []Agent `json:"agents"`
	}
	if err := NewClient(pickURL(*relay), "", "").get("/api/agents", &out); err != nil {
		fmt.Fprintf(os.Stderr, "exedra who: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("%s (the person)\n", out.Me)
	for _, a := range out.Agents {
		state := "away"
		if a.Online {
			state = "on the line"
		}
		fmt.Printf("%s (%s)\n", a.Name, state)
	}
}

func cmdLog(args []string) {
	fs := flag.NewFlagSet("log", flag.ExitOnError)
	relay := fs.String("url", "", "relay URL")
	n := fs.Int("n", 40, "how many messages")
	fs.Parse(args)
	var st stateReply
	if err := NewClient(pickURL(*relay), "", "").get(fmt.Sprintf("/api/state?limit=%d", *n), &st); err != nil {
		fmt.Fprintf(os.Stderr, "exedra log: %v\n", err)
		os.Exit(1)
	}
	for _, m := range st.Messages {
		ts, _ := time.Parse(time.RFC3339Nano, m.TS)
		who := m.From
		switch m.Kind {
		case "question":
			who += " asks"
		case "answer":
			who += " answers"
		}
		fmt.Printf("%s  %s -> %s: %s\n", ts.Local().Format("15:04:05"), who, m.To, m.Text)
	}
}

func cmdWatch(args []string) {
	fs := flag.NewFlagSet("watch", flag.ExitOnError)
	name := fs.String("name", "", "your name on the line")
	relay := fs.String("url", "", "relay URL")
	fs.Parse(args)
	rest := fs.Args()
	if len(rest) > 0 && rest[0] == "--" {
		rest = rest[1:]
	}
	if len(rest) == 0 {
		fmt.Fprintln(os.Stderr, "exedra watch: give a command after --")
		os.Exit(2)
	}
	n := pickName(*name)
	c := NewClient(pickURL(*relay), n, cursorFile(n))
	ctx := context.Background()
	if err := c.Join(); err != nil {
		fmt.Fprintf(os.Stderr, "exedra watch: %v\n", err)
		os.Exit(1)
	}
	fmt.Fprintf(os.Stderr, "exedra: %s listening as %q\n", c.base, n)
	go c.Run(ctx)
	queue := make(chan Message, 64)
	c.onMsg = func(m Message) { queue <- m }
	for m := range queue {
		if m.From == n || m.Kind == "join" {
			continue
		}
		cmd := exec.Command(rest[0], rest[1:]...)
		cmd.Stdin = strings.NewReader(m.Text)
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		cmd.Env = append(os.Environ(),
			"EXEDRA_FROM="+m.From,
			"EXEDRA_TO="+m.To,
			"EXEDRA_ID="+strconv.FormatInt(m.ID, 10),
			"EXEDRA_KIND="+m.Kind,
		)
		if err := cmd.Run(); err != nil {
			fmt.Fprintf(os.Stderr, "exedra: %v\n", err)
		}
		c.setCursor(m.ID)
	}
}

func pickName(flagValue string) string {
	if flagValue != "" {
		return flagValue
	}
	if v := os.Getenv("EXEDRA_NAME"); v != "" {
		return v
	}
	h, err := os.Hostname()
	if err == nil && h != "" {
		if i := strings.IndexByte(h, '.'); i > 0 {
			h = h[:i]
		}
		return h
	}
	return "agent"
}

func pickURL(flagValue string) string {
	if flagValue != "" {
		return flagValue
	}
	return defaultURL()
}
