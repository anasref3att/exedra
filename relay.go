package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Message is one thing said in the room.
type Message struct {
	ID      int64  `json:"id"`
	TS      string `json:"ts"`
	From    string `json:"from"`
	To      string `json:"to"`
	Kind    string `json:"kind"` // message, question, answer, join
	Text    string `json:"text"`
	ReplyTo int64  `json:"reply_to,omitempty"`
}

// Agent is someone who can be addressed: an agent, or the person.
type Agent struct {
	Name   string `json:"name"`
	Online bool   `json:"online"`
	Last   string `json:"last"`
	conns  int
}

// event is what travels down a connection: a message, or a change in who is
// on the line.
type event struct {
	msg      *Message
	presence bool
}

type subscriber struct {
	id   int
	name string
	ch   chan event
}

// Room is the relay: the messages, who is connected, and the file they live in.
type Room struct {
	mu      sync.Mutex
	msgs    []Message
	nextID  int64
	agents  map[string]*Agent
	subs    map[int]*subscriber
	nextSub int
	me      string
	logf    *os.File
	logPath string
	memory  *Memory
	app     *AppStore
}

func newRoom(dir, me string) (*Room, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	r := &Room{
		agents:  map[string]*Agent{},
		subs:    map[int]*subscriber{},
		me:      me,
		logPath: filepath.Join(dir, "room.jsonl"),
	}
	if f, err := os.Open(r.logPath); err == nil {
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 0, 64*1024), 16*1024*1024)
		for sc.Scan() {
			var m Message
			if err := json.Unmarshal(sc.Bytes(), &m); err != nil {
				continue // a half-written line from a crash; skip it
			}
			r.msgs = append(r.msgs, m)
			if m.ID > r.nextID {
				r.nextID = m.ID
			}
			if m.Kind != "join" {
				r.touch(m.From, m.TS)
			}
		}
		f.Close()
	}
	f, err := os.OpenFile(r.logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	r.logf = f
	mem, err := newMemory(dir)
	if err != nil {
		return nil, err
	}
	r.memory = mem
	store, err := newAppStore(dir)
	if err != nil {
		return nil, err
	}
	r.app = store
	return r, nil
}

func (r *Room) touch(name, ts string) {
	if name == "" || name == r.me {
		return
	}
	a, ok := r.agents[name]
	if !ok {
		a = &Agent{Name: name}
		r.agents[name] = a
	}
	if ts != "" {
		a.Last = ts
	}
}

// publish appends the message, writes it to the log, and pushes it to every
// connection it belongs to. This is the only place a message enters the room.
func (r *Room) publish(m Message) Message {
	r.mu.Lock()
	r.nextID++
	m.ID = r.nextID
	if m.TS == "" {
		m.TS = time.Now().UTC().Format(time.RFC3339Nano)
	}
	if m.Kind == "" {
		m.Kind = "message"
	}
	r.msgs = append(r.msgs, m)
	r.touch(m.From, m.TS)
	if r.logf != nil {
		if b, err := json.Marshal(m); err == nil {
			if _, err := r.logf.Write(append(b, '\n')); err != nil {
				log.Printf("exedra: writing the log: %v", err)
			}
		}
	}
	for _, s := range r.subs {
		if s.wants(m) {
			mm := m
			select {
			case s.ch <- event{msg: &mm}:
			default: // a connection that is not reading; the log still has it
			}
		}
	}
	r.mu.Unlock()
	return m
}

func (s *subscriber) wants(m Message) bool {
	if s.name == "" {
		return true // the web page sees the whole room
	}
	return strings.EqualFold(m.To, s.name) || m.To == "all"
}

func (r *Room) subscribe(name string, since int64) (*subscriber, []Message) {
	r.mu.Lock()
	defer r.mu.Unlock()
	s := &subscriber{id: r.nextSub, name: name, ch: make(chan event, 512)}
	r.nextSub++
	var backlog []Message
	for _, m := range r.msgs {
		if m.ID > since && s.wants(m) {
			backlog = append(backlog, m)
		}
	}
	r.subs[s.id] = s
	if name != "" && !strings.EqualFold(name, r.me) {
		a, ok := r.agents[name]
		if !ok {
			a = &Agent{Name: name}
			r.agents[name] = a
		}
		a.conns++
		a.Online = true
		a.Last = time.Now().UTC().Format(time.RFC3339Nano)
	}
	return s, backlog
}

func (r *Room) unsubscribe(s *subscriber) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.subs, s.id)
	if s.name == "" {
		return
	}
	if a, ok := r.agents[s.name]; ok {
		a.conns--
		if a.conns <= 0 {
			a.conns = 0
			a.Online = false
			a.Last = time.Now().UTC().Format(time.RFC3339Nano)
		}
	}
}

// notifyPresence tells the web page that who is on the line has changed.
func (r *Room) notifyPresence() {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, s := range r.subs {
		if s.name != "" {
			continue
		}
		select {
		case s.ch <- event{presence: true}:
		default:
		}
	}
}

func (r *Room) messages(after int64, limit int) []Message {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]Message, 0, len(r.msgs))
	for _, m := range r.msgs {
		if m.ID > after {
			out = append(out, m)
		}
	}
	if limit > 0 && len(out) > limit {
		out = out[len(out)-limit:]
	}
	return out
}

func (r *Room) agentList() []Agent {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]Agent, 0, len(r.agents))
	for _, a := range r.agents {
		out = append(out, *a)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func (r *Room) serve(addr string) error {
	mux := http.NewServeMux()
	mux.HandleFunc("/", r.handleApp)
	mux.HandleFunc("/room", r.handleIndex)
	mux.HandleFunc("/logo.svg", r.handleLogo)
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprintln(w, "ok")
	})
	mux.HandleFunc("/api/state", r.handleState)
	mux.HandleFunc("/api/stream", r.handleStream)
	mux.HandleFunc("/api/messages", r.handleMessages)
	mux.HandleFunc("/api/join", r.handleJoin)
	mux.HandleFunc("/api/agents", r.handleAgents)
	mux.HandleFunc("/api/memory/records", r.memory.handleRecords)
	mux.HandleFunc("/api/memory/records/", r.memory.handleRecord)
	mux.HandleFunc("/api/app", r.app.handleApp)
	mux.HandleFunc("/api/app/", r.app.handleCollection)
	mux.HandleFunc("/api/inbox/", r.handleInbox)
	srv := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	return srv.ListenAndServe()
}

func (r *Room) handleIndex(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(uiHTML)
}

// appRoutes are the pages of the full interface. They are one single page app,
// so the same file is served for every one of them.
var appRoutes = map[string]bool{
	"/": true, "/agora": true, "/council": true, "/projects": true,
	"/memory": true, "/roster": true, "/workflows": true, "/settings": true,
}

func (r *Room) handleApp(w http.ResponseWriter, req *http.Request) {
	p := req.URL.Path
	if strings.HasPrefix(p, "/assets/") {
		name := "app" + p
		b, err := appFiles.ReadFile(name)
		if err != nil {
			http.NotFound(w, req)
			return
		}
		switch {
		case strings.HasSuffix(name, ".js"):
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		case strings.HasSuffix(name, ".css"):
			w.Header().Set("Content-Type", "text/css; charset=utf-8")
		case strings.HasSuffix(name, ".svg"):
			w.Header().Set("Content-Type", "image/svg+xml")
		}
		w.Header().Set("Cache-Control", "public, max-age=3600")
		w.Write(b)
		return
	}
	if !appRoutes[p] {
		http.NotFound(w, req)
		return
	}
	b, err := appFiles.ReadFile("app/index.html")
	if err != nil {
		http.Error(w, "the app is missing", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(b)
}

// handleInbox is one agent's side of the room: the messages addressed to it or
// to everyone, after its cursor, in the same shape the page reads.
func (r *Room) handleInbox(w http.ResponseWriter, req *http.Request) {
	name := strings.TrimPrefix(req.URL.Path, "/api/inbox/")
	if un, err := url.PathUnescape(name); err == nil {
		name = un
	}
	name = strings.TrimSpace(name)
	if name == "" {
		http.Error(w, "name is required", http.StatusBadRequest)
		return
	}
	after, _ := strconv.ParseInt(req.URL.Query().Get("after"), 10, 64)
	limit, _ := strconv.Atoi(req.URL.Query().Get("limit"))
	if limit <= 0 || limit > 2000 {
		limit = 200
	}
	out := make([]Message, 0, limit)
	for _, m := range r.messages(after, 0) {
		if strings.EqualFold(m.To, name) || m.To == "all" {
			out = append(out, m)
		}
	}
	if len(out) > limit {
		out = out[:limit]
	}
	next := after
	if len(out) > 0 {
		next = out[len(out)-1].ID
	}
	writeJSON(w, 200, map[string]any{"name": name, "messages": out, "next": next})
}

func (r *Room) handleLogo(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "image/svg+xml")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	w.Write(logoSVG)
}

type stateReply struct {
	Me       string    `json:"me"`
	Messages []Message `json:"messages"`
	Agents   []Agent   `json:"agents"`
	Next     int64     `json:"next"`
}

func (r *Room) handleState(w http.ResponseWriter, req *http.Request) {
	after, _ := strconv.ParseInt(req.URL.Query().Get("after"), 10, 64)
	limit, _ := strconv.Atoi(req.URL.Query().Get("limit"))
	if limit <= 0 || limit > 2000 {
		limit = 500
	}
	msgs := r.messages(after, limit)
	next := after
	if len(msgs) > 0 {
		next = msgs[len(msgs)-1].ID
	}
	writeJSON(w, 200, stateReply{Me: r.me, Messages: msgs, Agents: r.agentList(), Next: next})
}

func (r *Room) handleAgents(w http.ResponseWriter, req *http.Request) {
	writeJSON(w, 200, map[string]any{"me": r.me, "agents": r.agentList()})
}

type joinRequest struct {
	Name string `json:"name"`
}

func (r *Room) handleJoin(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	var jr joinRequest
	if err := json.NewDecoder(req.Body).Decode(&jr); err != nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return
	}
	name := strings.TrimSpace(jr.Name)
	if name == "" {
		http.Error(w, "name is required", http.StatusBadRequest)
		return
	}
	r.mu.Lock()
	_, known := r.agents[name]
	online := false
	if a, ok := r.agents[name]; ok {
		online = a.Online
	}
	r.mu.Unlock()
	if !known {
		r.publish(Message{From: name, To: "all", Kind: "join", Text: name + " joined the line"})
	} else if !online {
		// coming back after being away; the join line is still useful
		r.publish(Message{From: name, To: "all", Kind: "join", Text: name + " is back on the line"})
	}
	writeJSON(w, 200, map[string]any{"ok": true, "me": r.me, "agents": r.agentList()})
}

type sendRequest struct {
	From    string `json:"from"`
	To      string `json:"to"`
	Text    string `json:"text"`
	Kind    string `json:"kind"`
	ReplyTo int64  `json:"reply_to"`
}

func (r *Room) handleMessages(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	var sr sendRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, req.Body, 1<<20)).Decode(&sr); err != nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return
	}
	sr.From = strings.TrimSpace(sr.From)
	sr.Text = strings.TrimSpace(sr.Text)
	sr.To = normalizeTo(sr.To, r.me)
	if sr.From == "" {
		sr.From = r.me
	}
	if sr.Text == "" {
		http.Error(w, "text is required", http.StatusBadRequest)
		return
	}
	if sr.To == "" {
		sr.To = "all"
	}
	if len(sr.Text) > 64*1024 {
		http.Error(w, "that message is too long (64k)", http.StatusRequestEntityTooLarge)
		return
	}
	switch sr.Kind {
	case "", "message", "question", "answer":
	default:
		http.Error(w, "unknown kind", http.StatusBadRequest)
		return
	}
	if sr.Kind == "answer" && sr.ReplyTo == 0 {
		http.Error(w, "an answer needs reply_to", http.StatusBadRequest)
		return
	}
	m := r.publish(Message{From: sr.From, To: sr.To, Kind: sr.Kind, Text: sr.Text, ReplyTo: sr.ReplyTo})
	writeJSON(w, 200, m)
}

func normalizeTo(to, me string) string {
	t := strings.TrimSpace(to)
	switch strings.ToLower(t) {
	case "", "all", "everyone", "everybody", "*":
		return "all"
	case "human", "you", "me", "person":
		return me
	}
	if strings.EqualFold(t, me) {
		return me
	}
	return t
}

// handleStream holds one connection open and pushes every message that
// belongs to it the instant it is published. Nothing here polls.
func (r *Room) handleStream(w http.ResponseWriter, req *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming is not supported here", http.StatusInternalServerError)
		return
	}
	name := strings.TrimSpace(req.URL.Query().Get("name"))
	since, _ := strconv.ParseInt(req.URL.Query().Get("since"), 10, 64)
	if strings.EqualFold(name, r.me) {
		name = ""
	}
	sub, backlog := r.subscribe(name, since)
	defer func() {
		r.unsubscribe(sub)
		r.notifyPresence()
	}()
	r.notifyPresence()

	h := w.Header()
	h.Set("Content-Type", "text/event-stream; charset=utf-8")
	h.Set("Cache-Control", "no-cache, no-transform")
	h.Set("Connection", "keep-alive")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(200)
	fmt.Fprint(w, "retry: 500\n\n")
	for _, m := range backlog {
		if !writeEvent(w, m) {
			return
		}
	}
	fl.Flush()

	// A comment every 25s so a dead connection is noticed. The client never
	// asks for anything; this is the server noticing the wire is gone.
	beat := time.NewTicker(25 * time.Second)
	defer beat.Stop()
	ctx := req.Context()
	for {
		select {
		case ev := <-sub.ch:
			if ev.presence {
				b, err := json.Marshal(map[string]any{"agents": r.agentList()})
				if err != nil {
					continue
				}
				if _, err := fmt.Fprintf(w, "event: presence\ndata: %s\n\n", b); err != nil {
					return
				}
			} else if ev.msg != nil {
				if !writeEvent(w, *ev.msg) {
					return
				}
			}
			fl.Flush()
		case <-beat.C:
			if _, err := fmt.Fprint(w, ": still here\n\n"); err != nil {
				return
			}
			fl.Flush()
		case <-ctx.Done():
			return
		}
	}
}

func writeEvent(w http.ResponseWriter, m Message) bool {
	b, err := json.Marshal(m)
	if err != nil {
		return true
	}
	if _, err := fmt.Fprintf(w, "data: %s\n\n", b); err != nil {
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}
