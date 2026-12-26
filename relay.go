package main

import (
	"database/sql"
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/smtp"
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
	// Reactions is who reacted to this message, by emoji. A like is a reply
	// that costs nobody a sentence.
	Reactions map[string][]string `json:"reactions,omitempty"`
	// UserID is the account this message belongs to. It is never sent: it is
	// the scope every read is filtered by.
	UserID string `json:"-"`
}

// reaction is one person putting one emoji on one message.
type reaction struct {
	Message int64  `json:"message"`
	Emoji   string `json:"emoji"`
	From    string `json:"from"`
	TS      string `json:"ts"`
	UserID  string `json:"-"`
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
	react    *reactionEvent
}

type subscriber struct {
	id     int
	name   string
	userID string
	ch     chan event
}

// Room is the relay: the messages, who is connected, and the file they live in.
type Room struct {
	mu   sync.Mutex
	opMu sync.Mutex
	// op keys already sent, so a retried send lands once
	ops     map[string]int64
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
	accts   *Accounts
	// reactions live beside the messages, in the order they were made
	reacts     []reaction
	reactsPath string
	// one run per project: a single task in flight, dispatched to the room
	runs map[string]*projectRun
	// the database: users, sessions and every row the interface keeps
	db            *sql.DB
	legacyCounts  map[string]int
}

func newRoom(dir, me string) (*Room, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	r := &Room{
		agents:  map[string]*Agent{},
		runs:    map[string]*projectRun{},
		subs:    map[int]*subscriber{},
		ops:     map[string]int64{},
		me:      me,
		logPath: filepath.Join(dir, "room.jsonl"),
	}
	accts, err := newAccounts(dir, me)
	if err != nil {
		return nil, err
	}
	r.accts = accts
	if f, err := os.Open(r.logPath); err == nil {
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 0, 64*1024), 16*1024*1024)
		// an id is one message: a log that carries the same line twice still
		// holds one message, and the count must say one
		seen := map[int64]bool{}
		for sc.Scan() {
			var m Message
			var line struct {
				Message
				User string `json:"user_id"`
			}
			if err := json.Unmarshal(sc.Bytes(), &line); err != nil {
				continue // a half-written line from a crash; skip it
			}
			m = line.Message
			m.UserID = line.User
			if seen[m.ID] {
				continue
			}
			seen[m.ID] = true
			r.msgs = append(r.msgs, m)
			if m.ID > r.nextID {
				r.nextID = m.ID
			}
			if m.Kind != "join" {
				r.touch(m.From, m.TS, m.UserID)
			}
		}
		f.Close()
	}
	r.reactsPath = filepath.Join(dir, "reactions.json")
	if b, err := os.ReadFile(r.reactsPath); err == nil {
		if err := json.Unmarshal(b, &r.reacts); err != nil {
			return nil, err
		}
	} else if !os.IsNotExist(err) {
		return nil, err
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
	mem.accts = accts
	mem.resolve = r.memoryCaller
	if err := mem.adoptOwners(); err != nil {
		return nil, err
	}
	r.memory = mem
	store, err := newAppStore(dir)
	if err != nil {
		return nil, err
	}
	r.app = store
	store.onProjects = r.onProjectsChanged
	db, err := openDB(dir)
	if err != nil {
		return nil, err
	}
	r.db = db
	r.app.setOwner(r.ownerAccount())
	counts, err := importLegacy(db, dir)
	if err != nil {
		return nil, err
	}
	r.legacyCounts = counts
	r.ensureClaimToken(dir)
	r.backfillOwners()
	r.adoptAccountKeys()
	if err := r.memory.adoptAccounts(r); err != nil {
		return nil, err
	}
	// a record stamped to an account that is gone can be read by nobody: sweep
	// it at boot, so an interrupted delete still ends in a clean store
	if n, err := r.memory.sweepOrphans(r.userExists); err != nil {
		log.Printf("exedra: sweeping memory records with no account: %v", err)
	} else if n > 0 {
		log.Printf("exedra: swept %d memory record(s) stamped to an account that no longer exists", n)
	}
	go r.dailyBackup()
	startRefusalLog()
	return r, nil
}

func (r *Room) touch(name, ts, owner string) {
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
	// a name gets its key inside the account it speaks for, and nowhere else.
	// A key is made only for an agent that account actually has on its roster:
	// replaying the log must never mint one, and no line without an account
	// behind it makes a key at all.
	if strings.TrimSpace(owner) != "" && r.onRosterOf(owner, name) {
		r.accts.ensureFor(owner, name)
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
	r.touch(m.From, m.TS, m.UserID)
	if r.logf != nil {
		if b, err := json.Marshal(struct {
			Message
			User string `json:"user_id,omitempty"`
		}{m, m.UserID}); err == nil {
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
	// a stream never carries another account's messages, whoever opened it
	if s.userID != "" && m.UserID != s.userID {
		return false
	}
	if s.name == "" {
		return true // the signed-in page sees its own room
	}
	return strings.EqualFold(m.To, s.name) || m.To == "all"
}

func (r *Room) subscribe(name string, since int64, userID string) (*subscriber, []Message) {
	r.mu.Lock()
	defer r.mu.Unlock()
	s := &subscriber{id: r.nextSub, name: name, userID: userID, ch: make(chan event, 512)}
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
			// a closed connection is not something the room heard. Writing
			// the clock here made someone who had just left look like they
			// had just spoken.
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

// countsBySender is how many messages each name has put in the room.
func (r *Room) countsBySender() map[string]int {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := map[string]int{}
	for _, m := range r.msgs {
		out[strings.ToLower(m.From)]++
	}
	return out
}

// purgeMessages takes every message from or to one name out of the room, in
// memory and in the log, so the history does not carry it either.
func (r *Room) purgeMessages(name string) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	keep := make([]Message, 0, len(r.msgs))
	gone := 0
	for _, m := range r.msgs {
		if strings.EqualFold(m.From, name) || strings.EqualFold(m.To, name) {
			gone++
			continue
		}
		keep = append(keep, m)
	}
	for k := range r.agents {
		if strings.EqualFold(k, name) {
			delete(r.agents, k)
		}
	}
	if gone == 0 {
		return 0, nil
	}
	r.msgs = keep
	r.dropReactionsLocked(name)
	if err := r.rewriteLogLocked(); err != nil {
		return gone, err
	}
	return gone, nil
}

// rewriteLogLocked writes the messages that are left over the log file, so a
// restart does not bring back what was taken out. r.mu must be held.
func (r *Room) rewriteLogLocked() error {
	if r.logf != nil {
		r.logf.Close()
		r.logf = nil
	}
	tmp := r.logPath + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	w := bufio.NewWriter(f)
	for _, m := range r.msgs {
		b, err := json.Marshal(struct {
			Message
			User string `json:"user_id,omitempty"`
		}{m, m.UserID})
		if err != nil {
			continue
		}
		if _, err := w.Write(append(b, '\n')); err != nil {
			f.Close()
			return err
		}
	}
	if err := w.Flush(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, r.logPath); err != nil {
		return err
	}
	reopened, err := os.OpenFile(r.logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	r.logf = reopened
	return nil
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
	// The app he had stays at / until he asks for the new one. /next is the
	// workshop: it is served, it is not the front door.
	// The root is the interface he asked to have back, exactly as it was. The
	// rebuilt one stays at /next so both can be looked at side by side.
	mux.HandleFunc("/", r.handleApp)
	mux.HandleFunc("/fonts/", r.handleFonts)
	mux.HandleFunc("/room", r.handleIndex)
	mux.HandleFunc("/logo.svg", r.handleLogo)
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprintln(w, "ok")
	})
	// The room is open, the way he built it: anyone with the address reads it,
	// posts to it and reacts in it, with no key. Only his memory and the accounts
	// list are private, and they prove the key themselves.
	mux.HandleFunc("/api/state", r.handleState)
	mux.HandleFunc("/api/stream", r.handleStream)
	mux.HandleFunc("/api/messages", r.handleMessages)
	mux.HandleFunc("/api/messages/", r.handleMessageDelete)
	mux.HandleFunc("/api/reactions", r.handleReactions)
	mux.HandleFunc("/api/join", r.handleJoin)
	mux.HandleFunc("/api/agents", r.handleAgents)
	mux.HandleFunc("/api/agents/", r.handleAgent)
	mux.HandleFunc("/api/accounts", r.keyed(r.handleAccounts))
	mux.HandleFunc("/api/accounts/", r.keyed(r.handleAccount))
	mux.HandleFunc("/api/admin/backup", r.handleBackup)
	mux.HandleFunc("/keys", r.handleKeys)
	mux.HandleFunc("/next", r.handleNext)
	mux.HandleFunc("/next.html", r.handleNext)
	mux.HandleFunc("/next/", r.handleNext)
	mux.HandleFunc("/next.css", r.handleNext)
	mux.HandleFunc("/next.js", r.handleNext)
	mux.HandleFunc("/manifest.webmanifest", r.handleManifest)
	mux.HandleFunc("/sw.js", r.handleServiceWorker)
	mux.HandleFunc("/offline", r.handleOffline)
	mux.HandleFunc("/phone.css", func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		// short, and the link carries the deploy stamp anyway
		w.Header().Set("Cache-Control", "public, max-age=120, must-revalidate")
		w.Write(phoneCSS)
	})
	mux.HandleFunc("/favicon.ico", r.handleIcon("favicon.ico", faviconICO, "image/x-icon"))
	mux.HandleFunc("/apple-touch-icon.png", r.handleIcon("apple-touch-icon.png", icon180, "image/png"))
	mux.HandleFunc("/apple-touch-icon-precomposed.png", r.handleIcon("apple-touch-icon-precomposed.png", icon180, "image/png"))
	mux.HandleFunc("/icon-180.png", r.handleIcon("icon-180.png", icon180, "image/png"))
	mux.HandleFunc("/icon-192.png", r.handleIcon("icon-192.png", icon192, "image/png"))
	mux.HandleFunc("/icon-512.png", r.handleIcon("icon-512.png", icon512, "image/png"))
	mux.HandleFunc("/icon-512-maskable.png", r.handleIcon("icon-512-maskable.png", icon512Maskable, "image/png"))
	mux.HandleFunc("/api/memory/records", r.memory.handleRecords)
	mux.HandleFunc("/api/memory/records/", r.memory.handleRecord)
	mux.HandleFunc("/api/prompt/", r.handlePrompt)
	mux.HandleFunc("/api/kinds", r.handleKinds)
	mux.HandleFunc("/agents.js", r.handleAgentsJS)
	mux.HandleFunc("/api/app", r.withAccount(r.app.handleApp))
	mux.HandleFunc("/api/app/workflows", r.handleWorkflowRun)
	mux.HandleFunc("/api/app/workflows/", r.handleWorkflowRun)
	mux.HandleFunc("/api/auth/signup", r.handleSignup)
	mux.HandleFunc("/api/auth/signin", r.handleSignin)
	mux.HandleFunc("/api/auth/signout", r.handleSignout)
	mux.HandleFunc("/api/auth/me", r.handleMe)
	mux.HandleFunc("/api/auth/claim-status", r.handleClaimStatus)
	mux.HandleFunc("/signin", r.handleSigninPage)
	mux.HandleFunc("/signup", r.handleSignupPage)
	mux.HandleFunc("/claim/", r.handleClaim)
	mux.HandleFunc("/api/db/status", r.handleDBStatus)
	mux.HandleFunc("/api/auth/agent-writes", r.handleAgentWrites)
	mux.HandleFunc("/api/auth/account", r.handleDeleteAccount)
	mux.HandleFunc("/api/app/run/", r.handleProjectRun)
	mux.HandleFunc("/api/app/", r.withAccount(r.app.handleCollection))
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

// callerAccountOrOwner is callerAccount with the person's own key resolved too.
// The key that runs the relay belongs to the admin account, which has no agent
// row of its own, so it falls back to the account that owns the relay: the
// person's key is never the one caller the room refuses.
func (r *Room) callerAccountOrOwner(req *http.Request) (account, bool) {
	if acct, ok := r.callerAccount(req); ok {
		return acct, true
	}
	k := strings.TrimSpace(req.Header.Get("x-exedra-key"))
	if k == "" {
		return account{}, false
	}
	a, ok := r.accts.byKey(k)
	if !ok || a == nil || !a.Admin {
		return account{}, false
	}
	id := r.ownerAccount()
	if id == "" {
		return account{}, false
	}
	return r.accountByID(id)
}

// agentKeyName is the agent a request proves itself to be, when it comes in
// with an agent key and no session. A signed-in page is the person, not an
// agent, and reads the whole room of its account.
func (r *Room) agentKeyName(req *http.Request) string {
	if _, ok := r.sessionAccount(req); ok {
		return ""
	}
	k := strings.TrimSpace(req.Header.Get("x-exedra-key"))
	if k == "" {
		return ""
	}
	a, ok := r.accts.byKey(k)
	if !ok || a == nil {
		return ""
	}
	if strings.EqualFold(a.Name, r.me) {
		return ""
	}
	return a.Name
}

// forAgent keeps what one agent may read: the room, what is addressed to it,
// and what it said itself. A private message to another agent is not its to
// read, whoever asks.
func forAgent(msgs []Message, name string) []Message {
	if name == "" {
		return msgs
	}
	out := make([]Message, 0, len(msgs))
	for _, m := range msgs {
		switch {
		case m.To == "all" || strings.TrimSpace(m.To) == "":
			out = append(out, m)
		case strings.EqualFold(m.To, name):
			out = append(out, m)
		case strings.EqualFold(m.From, name):
			out = append(out, m)
		}
	}
	return out
}

// appRoutes are the pages of the full interface. They are one single page app,
// so the same file is served for every one of them.
var appRoutes = map[string]bool{
	"/": true, "/agora": true, "/council": true, "/projects": true,
	"/memory": true, "/roster": true, "/workflows": true, "/settings": true,
}

func (r *Room) handleApp(w http.ResponseWriter, req *http.Request) {
	p := req.URL.Path
	// a visitor who is not signed in lands on Sign in, never on a room that
	// then bounces: the check happens before a single byte of the app is sent
	if appRoutes[p] {
		if _, ok := r.sessionAccount(req); !ok {
			http.Redirect(w, req, "/signin", http.StatusSeeOther)
			return
		}
	}
	if strings.HasPrefix(p, "/assets/") {
		name := "app" + p
		b, err := appFiles.ReadFile(name)
		if err != nil {
			// the rebuilt asset name: same code, with the current prompt inside
			if strings.HasSuffix(p, "index-DCCQYdWh-v4.js") {
				b, err = appFiles.ReadFile("app/assets/index-DCCQYdWh-v3.js")
			}
			if err != nil {
				http.NotFound(w, req)
				return
			}
		}
		if strings.HasSuffix(name, ".js") {
			// the prompt inside carries this account's agent and key, so the
			// block is built per request and never cached for the next account
			userID := ""
			if acct, ok := r.sessionAccount(req); ok {
				userID = acct.ID
			}
			b = patchPrompt(b, r.promptForAccount(userID, originOf(req)))
		}
		switch {
		case strings.HasSuffix(name, ".js"):
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		case strings.HasSuffix(name, ".css"):
			w.Header().Set("Content-Type", "text/css; charset=utf-8")
		case strings.HasSuffix(name, ".svg"):
			w.Header().Set("Content-Type", "image/svg+xml")
		}
		if strings.HasSuffix(name, ".js") {
			w.Header().Set("Cache-Control", "private, no-store")
		} else {
			w.Header().Set("Cache-Control", "public, max-age=3600")
		}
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
	page := string(b)
	page = strings.Replace(page, `href="/logo.svg" type="image/svg+xml"`, `href="/favicon.ico"`, 1)
	page = strings.Replace(page, `rel="apple-touch-icon" href="/logo.svg"`, `rel="apple-touch-icon" href="/apple-touch-icon.png"`, 1)
	page = strings.Replace(page, `<link rel="stylesheet" crossorigin href="/assets/index-BlWksHcS.css">`, `<link rel="stylesheet" crossorigin href="/assets/index-BlWksHcS.css"><link rel="stylesheet" href="/phone.css?v=`+buildStamp+`">`, 1)
	page = strings.Replace(page, `<meta name="theme-color" content="#08090B" />`, `<meta name="theme-color" content="#08090B" /><meta name="apple-mobile-web-app-status-bar-style" content="black"><meta name="mobile-web-app-capable" content="yes">`, 1)
	page = strings.Replace(page, `</head>`, bootScript+identityScript+projectsScript+homeScreenScript+`<script src="/agents.js" defer></script>`+"</head>", 1)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprint(w, page)
}

// buildStamp is different on every start of the binary, so a stylesheet link
// that carries it is a new URL on every deploy: no browser and no worker can
// keep showing an old copy.
var buildStamp = strconv.FormatInt(time.Now().Unix(), 36)

// homeScreenScript puts the app on the phone's home screen as a real app: the
// page it opened with is kept, so it still opens without a signal.
const homeScreenScript = `<script>
if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
  });
}
</script>`

// bootScript runs before the app bundle. It keeps the memory key this browser
// was given, puts it on every call to the relay, and sends a page with no key
// to the keys page when the memory answers 401.
const bootScript = `<script>
(function () {
  var KEY = 'exedra-key';
  // an app opens at the top; the browser's scroll memory is a web tell
  try {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    window.addEventListener('pageshow', function () { window.scrollTo(0, 0); });
  } catch (e) {}
  try {
    var p = new URLSearchParams(location.search);
    var k = p.get('key');
    if (k) {
      localStorage.setItem(KEY, k);
      p.delete('key');
      var q = p.toString();
      history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash);
    }
  } catch (e) {}
  var orig = window.fetch;
  window.fetch = function (input, init) {
    var url = '';
    try {
      url = typeof input === 'string' ? input : (input && input.url) || '';
      var same = url.indexOf('/api/') === 0 || url.indexOf(location.origin) === 0;
      var k = localStorage.getItem(KEY);
      if (k && same) {
        init = init ? Object.assign({}, init) : {};
        var h = new Headers(init.headers || {});
        if (!h.has('x-exedra-key')) h.set('x-exedra-key', k);
        init.headers = h;
      }
    } catch (e) {}
    var out = orig.call(this, input, init);
    // A device with no key is not sent anywhere: the room is open, and the
    // memory screen asks for the key itself when he opens it.
    return out;
  };
})();
</script>`

// identityScript gives each agent one faint colour of its own on the avatar the
// room already draws. The colour is chosen from a small fixed set by hashing
// the agent's name, so it is the same on every device and in every session.
// Nothing is fetched, and nothing outside the avatar changes.
const identityScript = `<style>
[data-tint="red"]{background:color-mix(in srgb, rgb(198,110,102) 30%, transparent)!important;box-shadow:color-mix(in srgb, rgb(198,110,102) 62%, transparent) 0 0 0 1px inset!important;color:color-mix(in srgb, rgb(198,110,102) 55%, white)!important}
[data-tint="blue"]{background:color-mix(in srgb, rgb(112,144,192) 30%, transparent)!important;box-shadow:color-mix(in srgb, rgb(112,144,192) 62%, transparent) 0 0 0 1px inset!important;color:color-mix(in srgb, rgb(112,144,192) 55%, white)!important}
[data-tint="slate"]{background:color-mix(in srgb, rgb(140,150,164) 30%, transparent)!important;box-shadow:color-mix(in srgb, rgb(140,150,164) 62%, transparent) 0 0 0 1px inset!important;color:color-mix(in srgb, rgb(140,150,164) 55%, white)!important}
[data-tint="sand"]{background:color-mix(in srgb, rgb(186,158,116) 30%, transparent)!important;box-shadow:color-mix(in srgb, rgb(186,158,116) 62%, transparent) 0 0 0 1px inset!important;color:color-mix(in srgb, rgb(186,158,116) 55%, white)!important}
</style>
<script>
(function () {
  var TINTS = ['red', 'blue', 'slate', 'sand'];
  function tint(name) {
    var h = 0;
    for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    return TINTS[h % TINTS.length];
  }
  function senderOf(row) {
    var spans = row.querySelectorAll('span');
    for (var i = 0; i < spans.length; i++) {
      if (spans[i].className === 'text-[12px] font-medium') return spans[i].textContent.trim();
    }
    return '';
  }
  function mark() {
    var avatars = document.querySelectorAll('span.rounded-full');
    for (var i = 0; i < avatars.length; i++) {
      var a = avatars[i];
      if (a.getAttribute('data-tint')) continue;
      var cls = String(a.className || '');
      if (cls.indexOf('h-7') < 0) continue;
      var name = senderOf(a.parentElement || a);
      if (!name) continue;
      a.setAttribute('data-tint', tint(name));
    }
  }
  var queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () { queued = false; mark(); });
  }
  mark();
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(mark, 1200);

  // the run line: which task is in flight, who has it, and a way to stop it
  function cardFor(name) {
    var heads = [].slice.call(document.querySelectorAll('h3'));
    for (var i = 0; i < heads.length; i++) {
      if ((heads[i].textContent || '').trim() !== name) continue;
      var el = heads[i];
      while (el && !el.querySelector('[data-task-row]')) el = el.parentElement;
      return el;
    }
    return null;
  }
  function paintRuns() {
    fetch('/api/app/projects').then(function (r) { return r.json(); }).then(function (d) {
      (d.items || []).forEach(function (p) {
        fetch('/api/app/run/' + encodeURIComponent(p.id)).then(function (r) { return r.json(); }).then(function (d2) {
          var run = d2 && d2.run;
          var card = cardFor(p.name || p.id);
          if (!card) return;
          var row = card.querySelector('[data-task-row]');
          if (!row) return;
          var host = row.parentElement;
          var line = card.querySelector('[data-runline]');
          if (!run) {
            if (line) line.parentNode.removeChild(line);
            return;
          }
          if (!line) {
            line = document.createElement('div');
            line.setAttribute('data-runline', '1');
            line.style.cssText = 'margin:0 0 10px;font-size:11.5px;line-height:1.5;color:var(--dim)';
            host.parentNode.insertBefore(line, host);
          }
          var state = run.state === 'running' ? 'Running'
            : run.state === 'waiting' ? 'Waiting on you'
            : run.state === 'stopped' ? 'Stopped' : 'Finished';
          var detail = run.state === 'running' ? run.title + ' \u2014 ' + run.owner
            : run.state === 'waiting' ? run.title + (run.reason ? ' \u2014 ' + run.reason : '')
            : (run.title || 'every task is ticked');
          var head = line.querySelector('[data-runstate]');
          if (!head) {
            head = document.createElement('span');
            head.setAttribute('data-runstate', '1');
            head.className = 'label';
            line.appendChild(head);
          }
          head.textContent = state;
          var body = line.querySelector('[data-rundetail]');
          if (!body) {
            body = document.createElement('span');
            body.setAttribute('data-rundetail', '1');
            body.style.marginInlineStart = '8px';
            line.appendChild(body);
          }
          body.textContent = detail;
          body.dir = /[\u0600-\u06FF]/.test(detail.slice(0, 24)) ? 'rtl' : 'ltr';
          if (run.state === 'running' || run.state === 'waiting') {
            var b = line.querySelector('button');
            if (!b) {
              b = document.createElement('button');
              b.textContent = 'Stop';
              b.style.cssText = 'margin-inline-start:8px;font:inherit;color:var(--dim);border:1px solid var(--line);border-radius:8px;padding:2px 8px;background:transparent';
              b.addEventListener('click', function () {
                fetch('/api/app/run/' + encodeURIComponent(p.id) + '/stop', { method: 'POST' }).then(paintRuns);
              });
              line.appendChild(b);
            }
          } else {
            var old = line.querySelector('button');
            if (old) old.parentNode.removeChild(old);
          }
        }).catch(function () {});
      });
    }).catch(function () {});
  }
  setInterval(paintRuns, 5000);

  // Settings carries the account: the email he signed in with, and the way out.
  var accountEmail = null;
  function paintAccount() {
    var tabs = [].slice.call(document.querySelectorAll('button')).filter(function (b) {
      return ['Room', 'Memory', 'Appearance', 'Motion'].indexOf((b.textContent || '').trim()) >= 0;
    });
    if (!tabs.length) {
      var old = document.querySelector('[data-account]');
      if (old) old.parentNode.removeChild(old);
      return;
    }
    var row = tabs[0].parentElement;
    var host = row.parentElement;
    var box = document.querySelector('[data-account]');
    if (!box) {
      box = document.createElement('div');
      box.setAttribute('data-account', '1');
      box.style.cssText = 'margin:18px 0 0';
      box.innerHTML = '<div class="label mb-1.5">Account</div>' +
        '<div class="card" style="padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px">' +
        '<span data-account-email style="font:400 12.5px/1.4 Inter,sans-serif;color:var(--dim)"></span>' +
        '<button data-signout type="button" style="flex:0 0 auto;height:32px;padding:0 12px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--dim);font:500 11.5px/1 Inter,sans-serif;cursor:pointer">Sign out</button>' +
        '</div>';
      host.insertBefore(box, row.nextSibling);
      box.querySelector('[data-signout]').addEventListener('click', function () {
        fetch('/api/auth/signout', { method: 'POST' }).then(function () { location.replace('/signin'); });
      });
    }
    var label = box.querySelector('[data-account-email]');
    if (accountEmail) {
      label.textContent = accountEmail;
      return;
    }
    fetch('/api/auth/me').then(function (r) { return r.json(); }).then(function (d) {
      if (d && d.email) {
        accountEmail = d.email;
        label.textContent = d.email;
      }
    }).catch(function () {});
  }
  setInterval(paintAccount, 2000);
})();
</script>`

// projectsScript gives every task title its own direction, counted from the
// string itself, so Arabic and Latin never run into each other; it also puts
// the title on its own line at phone width and lets the page header breathe.
// It reads the text and sets direction on the element that holds only text.
const projectsScript = `<style>
@media (max-width:899px){
  [data-proj-head]{flex-wrap:wrap}
  [data-proj-head]>*:first-child{flex:1 1 100%}
  [data-task-row]{flex-wrap:wrap}
  [data-task-row]>div[class~="min-w-0"]{flex:1 1 calc(100% - 30px)}
}
@media (min-width:900px){
  [data-task-dir="rtl"]{flex-direction:row-reverse}
  [data-task-dir="rtl"]>div[class~="min-w-0"]{text-align:right}
  [data-task-dir="rtl"]>div[class~="min-w-0"]>div[class~="mt-1"]{justify-content:flex-end;text-align:right}
}
[data-task-dir="rtl"]>div[class~="min-w-0"]{text-align:right}
[data-task-dir="rtl"]>div[class~="min-w-0"]>div[class~="mt-1"]{justify-content:flex-end;text-align:right}
</style>
<script>
(function () {
  var AR = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
  var AR1 = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
  var LA = /[A-Za-z]/g;
  var STRONG = /[A-Za-z\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
  function directionOf(text) {
    var ar = (text.match(AR) || []).length;
    if (!ar) return 'ltr';
    var la = (text.match(LA) || []).length;
    var first = text.match(STRONG);
    var startsArabic = !!(first && AR1.test(first[0]));
    // A string that opens in Arabic is an Arabic string: laying it out from
    // the left glues its words onto the Latin runs. Latin only wins the base
    // direction when the string itself opens in Latin and Latin dominates.
    return (startsArabic || ar > la) ? 'rtl' : 'ltr';
  }
  // A field that is not there is left out, never printed as a broken value:
  // a project with no due date has no due line at all.
  var BROKEN = /^(due\s+)?(Invalid Date|NaN|undefined)$/;
  function hideBroken() {
    var els = document.querySelectorAll('span,div,p,em,b,strong');
    for (var i = 0; i < els.length; i++) {
      var e = els[i];
      if (e.children.length) continue;
      var t = (e.textContent || '').trim();
      if (!t || t.length > 40) continue;
      if (BROKEN.test(t)) e.style.display = 'none';
    }
  }
  function mark() {
    hideBroken();
    var spans = document.querySelectorAll('span[class*="text-[12.5px]"]');
    for (var i = 0; i < spans.length; i++) {
      var span = spans[i];
      var button = span.parentElement;
      if (!button || button.tagName !== 'BUTTON') continue;
      var text = (span.textContent || '').trim();
      if (!text) continue;
      var dir = directionOf(text);
      if (button.getAttribute('data-dir') !== dir) {
        button.setAttribute('data-dir', dir);
        button.dir = dir;
        button.style.textAlign = 'start';
      }
      var row = button.closest('[class~="items-start"][class~="gap-2.5"]');
      if (row) {
        row.setAttribute('data-task-row', '1');
        if (row.getAttribute('data-task-dir') !== dir) row.setAttribute('data-task-dir', dir);
      }
    }
    var h2 = [].slice.call(document.querySelectorAll('h2')).filter(function (e) {
      return /Work with owners/.test(e.textContent || '');
    })[0];
    if (h2 && h2.parentElement && h2.parentElement.parentElement) {
      h2.parentElement.parentElement.setAttribute('data-proj-head', '1');
    }
  }
  var queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () { queued = false; mark(); });
  }
  mark();
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(mark, 1200);
})();
</script>`

// projectRun is one run of one project: exactly one task in flight, sent to
// the room, waiting for its owner to say it is done. The relay never ticks a
// box on its own: it ticks only on the task's own marker from an agent.
type projectRun struct {
	User         string    `json:"-"`
	Project      string    `json:"project"`
	Task         string    `json:"task"`
	Title        string    `json:"title"`
	Owner        string    `json:"owner"`
	State        string    `json:"state"` // running, waiting, stopped, done
	Reason       string    `json:"reason,omitempty"`
	StartedAt    string    `json:"started_at"`
	DispatchedAt time.Time `json:"-"`
}

func (r *Room) runsLocked() map[string]*projectRun {
	if r.runs == nil {
		r.runs = map[string]*projectRun{}
	}
	return r.runs
}

// runState is what the page shows: a run that has heard nothing for a while
// reads as waiting, never as running.
func (r *Room) runState(project string) *projectRun {
	r.mu.Lock()
	defer r.mu.Unlock()
	run := r.runsLocked()[project]
	if run == nil {
		return nil
	}
	out := *run
	if out.State == "running" && time.Since(out.DispatchedAt) > 15*time.Minute {
		out.State = "waiting"
		out.Reason = "no reply from " + out.Owner + " yet"
	}
	return &out
}

func (r *Room) handleProjectRun(w http.ResponseWriter, req *http.Request) {
	acct, ok := r.callerAccountOrOwner(req)
	if !ok {
		writeJSON(w, 401, map[string]any{"error": "sign in, or send your agent key"})
		return
	}
	rest := strings.TrimPrefix(req.URL.Path, "/api/app/run/")
	project, action, _ := strings.Cut(rest, "/")
	project = strings.TrimSpace(project)
	if project == "" {
		http.Error(w, "project is required", http.StatusBadRequest)
		return
	}
	key := acct.ID + "|" + project
	switch {
	case req.Method == http.MethodGet && action == "":
		writeJSON(w, 200, map[string]any{"run": r.runState(key)})
	case req.Method == http.MethodPost && action == "":
		r.startRun(w, acct.ID, key, project)
	case req.Method == http.MethodPost && action == "stop":
		r.stopRun(w, key, project)
	default:
		http.NotFound(w, req)
	}
}

func (r *Room) startRun(w http.ResponseWriter, userID, key, project string) {
	r.mu.Lock()
	cur := r.runsLocked()[key]
	if cur != nil && (cur.State == "running" || cur.State == "waiting") {
		r.mu.Unlock()
		http.Error(w, "a run is already active on this project", http.StatusConflict)
		return
	}
	r.mu.Unlock()

	proj := r.app.projectFor(userID, project)
	if proj == nil {
		http.Error(w, "no such project", http.StatusNotFound)
		return
	}
	var online []string
	for _, a := range r.agentList() {
		if a.Online && !strings.EqualFold(a.Name, r.me) {
			online = append(online, a.Name)
		}
	}
	if len(online) == 0 {
		http.Error(w, "no agent is on the line right now, so there is nobody to run it", http.StatusConflict)
		return
	}
	task := firstOpenTask(proj)
	if task == nil {
		http.Error(w, "every task in this project is done", http.StatusConflict)
		return
	}
	owner := taskOwner(proj, task)
	if owner == "" || strings.EqualFold(owner, "any") {
		owner = lastWorker(proj)
	}
	if owner == "" {
		owner = "all"
	}
	run := &projectRun{
		User:         userID,
		Project:      project,
		Task:         taskID(task),
		Title:        taskTitle(task),
		Owner:        owner,
		State:        "running",
		StartedAt:    time.Now().UTC().Format(time.RFC3339),
		DispatchedAt: time.Now(),
	}
	r.mu.Lock()
	r.runsLocked()[key] = run
	r.mu.Unlock()
	r.sendOnce("", Message{From: "relay", To: owner, Kind: "message", Text: dispatchText(proj, run)})
	writeJSON(w, 200, map[string]any{"run": run})
}

func (r *Room) stopRun(w http.ResponseWriter, key, project string) {
	r.mu.Lock()
	run := r.runsLocked()[key]
	if run == nil || (run.State != "running" && run.State != "waiting") {
		r.mu.Unlock()
		http.Error(w, "no run is active on this project", http.StatusConflict)
		return
	}
	run.State = "stopped"
	run.Reason = "stopped by hand"
	title := run.Title
	r.mu.Unlock()
	r.sendOnce("", Message{From: "relay", To: r.me, Kind: "message",
		Text: "Run stopped on \"" + project + "\". \"" + title + "\" stays open."})
	writeJSON(w, 200, map[string]any{"run": run})
}

// checkRunMarkers is the only thing that ticks a box on a run: the exact
// marker for the task in flight, written by an agent, never by the person.
func (r *Room) checkRunMarkers(m Message) {
	if strings.EqualFold(m.From, r.me) || strings.EqualFold(m.From, "relay") || m.From == "" {
		return
	}
	r.mu.Lock()
	var run *projectRun
	for _, x := range r.runsLocked() {
		if x.State == "running" && x.Task != "" {
			run = x
		}
	}
	r.mu.Unlock()
	if run == nil {
		return
	}
	if run.Owner != "" && !strings.EqualFold(run.Owner, "all") && !strings.EqualFold(m.From, run.Owner) {
		return
	}
	done := "#task-" + run.Task + " done"
	blocked := "#task-" + run.Task + " blocked"
	if hasMarker(m.Text, done) {
		if !r.app.tickTask(run.User, run.Project, run.Task, m.From) {
			return
		}
		proj := r.app.project(run.Project)
		if proj == nil {
			return
		}
		r.dispatchNext(run, proj)
		return
	}
	if hasMarker(m.Text, blocked) {
		reason := reasonAfter(m.Text, blocked)
		r.mu.Lock()
		run.State = "waiting"
		run.Reason = reason
		title := run.Title
		project := run.Project
		r.mu.Unlock()
		r.sendOnce("", Message{From: "relay", To: r.me, Kind: "message",
			Text: "Waiting on you. \"" + title + "\" in " + project + " is still open: " + reason})
	}
}

// dispatchNext sends the next open task, or closes the run when nothing is
// left. One task in flight, always.
func (r *Room) dispatchNext(run *projectRun, proj map[string]any) {
	next := firstOpenTask(proj)
	if run == nil {
		return
	}
	if next == nil {
		r.mu.Lock()
		run.State = "done"
		run.Task = ""
		r.mu.Unlock()
		r.sendOnce("", Message{From: "relay", To: r.me, Kind: "message",
			Text: "The run on \"" + projectName(proj) + "\" is finished: every task is ticked."})
		return
	}
	owner := taskOwner(proj, next)
	if owner == "" || strings.EqualFold(owner, "any") {
		owner = lastWorker(proj)
	}
	if owner == "" {
		owner = "all"
	}
	r.mu.Lock()
	run.Task = taskID(next)
	run.Title = taskTitle(next)
	run.Owner = owner
	run.State = "running"
	run.DispatchedAt = time.Now()
	snapshot := *run
	r.mu.Unlock()
	r.sendOnce("", Message{From: "relay", To: owner, Kind: "message", Text: dispatchText(proj, &snapshot)})
}

// onProjectsChanged watches the document the page writes: when the box on the
// task in flight is ticked by hand, that task is done and the run moves on.
// A marker typed by a person still does nothing; this is the box, not text.
func (r *Room) onProjectsChanged(projectID string) {
	if projectID == "" {
		// the whole document was written: look at every run that is in flight
		r.mu.Lock()
		ids := make([]string, 0, len(r.runsLocked()))
		for id := range r.runsLocked() {
			ids = append(ids, id)
		}
		r.mu.Unlock()
		for _, id := range ids {
			r.onProjectsChanged(id)
		}
		return
	}
	r.mu.Lock()
	var run *projectRun
	for _, x := range r.runsLocked() {
		if x.Project == projectID && (x.State == "running" || x.State == "waiting") {
			run = x
		}
	}
	if run == nil || run.State != "running" || run.Task == "" {
		r.mu.Unlock()
		return
	}
	inFlight := run.Task
	title := run.Title
	userID := run.User
	r.mu.Unlock()

	proj := r.app.projectFor(userID, projectID)
	if proj == nil {
		return
	}
	for _, t := range projectTasks(proj) {
		if taskID(t) != inFlight {
			continue
		}
		done, _ := t["done"].(bool)
		if !done {
			return
		}
		r.sendOnce("", Message{From: "relay", To: r.me, Kind: "message", UserID: userID,
			Text: "Ticked by hand: \"" + title + "\". The run moves on to the next task."})
		r.dispatchNext(run, proj)
		return
	}
}

// hasMarker is exact: the marker stands on its own line, so a stray "done"
// somewhere else in a conversation can never tick a box.
func hasMarker(text, marker string) bool {
	for _, line := range strings.Split(text, "\n") {
		if strings.TrimSpace(line) == marker {
			return true
		}
	}
	return false
}

func reasonAfter(text, marker string) string {
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		if strings.TrimSpace(line) == marker {
			for j := i - 1; j >= 0; j-- {
				if t := strings.TrimSpace(lines[j]); t != "" {
					return t
				}
			}
			return "blocked"
		}
	}
	return "blocked"
}

func dispatchText(proj map[string]any, run *projectRun) string {
	var b strings.Builder
	b.WriteString(run.Owner + " - a run is on, and this one is yours.\n\n")
	b.WriteString("Project: " + projectName(proj) + "\n")
	b.WriteString("Task: " + run.Title + "\n")
	if goal := projectGoal(proj); goal != "" {
		b.WriteString("Goal: " + goal + "\n")
	}
	b.WriteString("\nDo it now, here in this room, and answer with one line on what you changed.\n")
	b.WriteString("He can tick the box himself at any time; the marker is yours to send.\n")
	b.WriteString("Then put this exact line at the end of your reply:\n\n")
	b.WriteString("#task-" + run.Task + " done\n\n")
	b.WriteString("If something real stops you, say in one line what stopped you and end with:\n\n")
	b.WriteString("#task-" + run.Task + " blocked")
	return b.String()
}

func projectName(proj map[string]any) string {
	if s, ok := proj["name"].(string); ok && s != "" {
		return s
	}
	if s, ok := proj["id"].(string); ok {
		return s
	}
	return "project"
}

func projectGoal(proj map[string]any) string {
	s, _ := proj["goal"].(string)
	return s
}

func projectTasks(proj map[string]any) []map[string]any {
	raw, _ := proj["tasks"].([]any)
	out := make([]map[string]any, 0, len(raw))
	for _, t := range raw {
		if m, ok := t.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

func firstOpenTask(proj map[string]any) map[string]any {
	for _, t := range projectTasks(proj) {
		if done, _ := t["done"].(bool); !done {
			return t
		}
	}
	return nil
}

func taskID(t map[string]any) string {
	s, _ := t["id"].(string)
	return s
}

func taskTitle(t map[string]any) string {
	s, _ := t["title"].(string)
	return s
}

func taskOwner(proj map[string]any, t map[string]any) string {
	if s, ok := t["agentId"].(string); ok && s != "" {
		return s
	}
	if s, ok := proj["owner"].(string); ok {
		return s
	}
	return ""
}

func lastWorker(proj map[string]any) string {
	last := ""
	for _, t := range projectTasks(proj) {
		if by, ok := t["doneBy"].(string); ok && by != "" && !strings.EqualFold(by, "any") {
			last = by
		}
	}
	return last
}

// projectFor reads one project out of one account's document.
func (a *AppStore) projectFor(userID, id string) map[string]any {
	a.mu.Lock()
	defer a.mu.Unlock()
	doc := a.docFor(userID)
	raw, _ := doc["projects"].([]any)
	for _, it := range raw {
		if m, ok := it.(map[string]any); ok {
			if s, _ := m["id"].(string); s == id {
				return m
			}
		}
	}
	return nil
}

// project reads one project out of the shared document.
func (a *AppStore) project(id string) map[string]any {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, it := range a.collection("projects") {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		if s, _ := m["id"].(string); s == id {
			return m
		}
	}
	return nil
}

// tickTask ticks one box for an agent that claimed it with its marker.
func (a *AppStore) tickTask(userID, projectID, id, by string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	doc := a.docFor(userID)
	raw, _ := doc["projects"].([]any)
	for _, it := range raw {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		if s, _ := m["id"].(string); s != projectID {
			continue
		}
		for _, t := range projectTasks(m) {
			if taskID(t) != id {
				continue
			}
			t["done"] = true
			t["doneBy"] = by
			t["completedAt"] = time.Now().UTC().Format(time.RFC3339Nano)
			doc["revision"] = float64(a.revision()) + 1
			_ = a.saveDoc(userID)
			return true
		}
	}
	return false
}

// backfillOwners gives every message its account back. A message's owner is not
// part of the message it carries in the log, so the log can be missing it: the
// lines from before accounts never had one, and a rewrite of the log can drop
// it. The database row with the same id is the record of who owns it; a message
// with no row is from the room before accounts existed, which the first account
// claimed, or from a write with no key, which the room already puts under the
// owner. This runs whatever the number of accounts, because with two or more a
// message would otherwise belong to nobody and read as an empty room.
func (r *Room) backfillOwners() {
	if r.db == nil {
		return
	}
	owner := r.ownerAccount()
	known := map[int64]string{}
	if rows, err := r.db.Query(`SELECT id, user_id FROM messages`); err == nil {
		for rows.Next() {
			var id int64
			var uid string
			if rows.Scan(&id, &uid) == nil && uid != "" {
				known[id] = uid
			}
		}
		rows.Close()
	}
	r.mu.Lock()
	changed := 0
	for i := range r.msgs {
		if r.msgs[i].UserID != "" {
			continue
		}
		if uid, ok := known[r.msgs[i].ID]; ok {
			r.msgs[i].UserID = uid
		} else if owner != "" {
			r.msgs[i].UserID = owner
		} else {
			continue
		}
		changed++
	}
	for i := range r.reacts {
		if r.reacts[i].UserID == "" && owner != "" {
			r.reacts[i].UserID = owner
		}
	}
	r.mu.Unlock()
	if changed > 0 {
		log.Printf("exedra: %d messages placed under the account that owns them", changed)
		// write the owners into the log too, so a later rewrite cannot lose
		// them again
		r.mu.Lock()
		err := r.rewriteLogLocked()
		r.mu.Unlock()
		if err != nil {
			log.Printf("exedra: writing the log with its owners: %v", err)
		}
	}
	// say it loudly when a message still has no account: with more than one
	// account on the line that message is invisible to every room read, and
	// that is the failure a silent fallback let hide.
	var users int
	if err := r.db.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&users); err == nil && users > 1 {
		r.mu.Lock()
		orphans := 0
		for _, m := range r.msgs {
			if m.UserID == "" {
				orphans++
			}
		}
		r.mu.Unlock()
		if orphans > 0 {
			log.Printf("exedra: %d messages have no account while %d accounts exist - every room read is hiding them", orphans, users)
		}
	}
}

// dailyBackup copies the room, the memory, the documents and the database into
// a dated folder once a day, at boot and every day after it, and keeps the last
// week. The database goes with its write-ahead log, which is what makes the
// copy one consistent state rather than a torn file.
func (r *Room) dailyBackup() {
	r.backupOnce()
	t := time.NewTicker(24 * time.Hour)
	for range t.C {
		r.backupOnce()
	}
}

// backupOnce writes one dated copy and returns where it went.
func (r *Room) backupOnce() string {
	dir := filepath.Dir(r.logPath)
	dst := filepath.Join(dir, "backups", time.Now().UTC().Format("2006-01-02"))
	if err := os.MkdirAll(dst, 0o755); err != nil {
		log.Printf("exedra: backup: %v", err)
		return ""
	}
	for _, name := range []string{"room.jsonl", "memory.json", "app.json", "accounts.json", "exedra.db", "exedra.db-wal", "exedra.db-shm"} {
		in, err := os.Open(filepath.Join(dir, name))
		if err != nil {
			continue // nothing to copy yet
		}
		out, err := os.Create(filepath.Join(dst, name))
		if err != nil {
			in.Close()
			log.Printf("exedra: backup %s: %v", name, err)
			continue
		}
		if _, err := io.Copy(out, in); err != nil {
			log.Printf("exedra: backup %s: %v", name, err)
		}
		in.Close()
		out.Close()
	}
	r.pruneBackups(dir, 7)
	return dst
}

// pruneBackups keeps the newest copies and removes the rest, so a week of them
// cannot grow into a disk the room needs.
func (r *Room) pruneBackups(dir string, keep int) {
	root := filepath.Join(dir, "backups")
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names) // the names are dates, so this is oldest first
	if len(names) <= keep {
		return
	}
	for _, name := range names[:len(names)-keep] {
		if err := os.RemoveAll(filepath.Join(root, name)); err != nil {
			log.Printf("exedra: backup: removing %s: %v", name, err)
		}
	}
}

// ownerAccount is the account that owns this relay: the one that claimed it,
// which is the oldest account. Everything that is still one-per-relay hangs off
// it, and a newer account is refused rather than shown its data.
func (r *Room) ownerAccount() string {
	var id string
	if r.db == nil {
		return ""
	}
	if err := r.db.QueryRow(`SELECT id FROM users ORDER BY created_at ASC, rowid ASC LIMIT 1`).Scan(&id); err != nil {
		return ""
	}
	return id
}

// handleAgentWrites reports, per agent, whether its writes carried a key.
func (r *Room) handleAgentWrites(w http.ResponseWriter, req *http.Request) {
	if _, ok := r.sessionAccount(req); !ok {
		http.Error(w, "sign in first", http.StatusUnauthorized)
		return
	}
	rows, err := r.db.Query(`SELECT agent,
		SUM(CASE WHEN state = 'keyed' THEN 1 ELSE 0 END),
		SUM(CASE WHEN state = 'keyless' THEN 1 ELSE 0 END),
		MAX(CASE WHEN state = 'keyed' THEN at END),
		MAX(CASE WHEN state = 'keyless' THEN at END),
		COUNT(*)
		FROM agent_writes GROUP BY agent ORDER BY agent`)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var agent string
		var keyed, keyless, total int
		var lastKeyed, lastKeyless sql.NullString
		if err := rows.Scan(&agent, &keyed, &keyless, &lastKeyed, &lastKeyless, &total); err != nil {
			continue
		}
		out = append(out, map[string]any{
			"agent": agent, "keyed": keyed, "keyless": keyless, "total": total,
			"last_keyed": lastKeyed.String, "last_keyless": lastKeyless.String,
		})
	}
	writeJSON(w, 200, map[string]any{"agents": out})
}

// warnKeyless puts one line in the owner's room when an agent posts without its
// key, so a client that needs the header is visible instead of silent.
func (r *Room) warnKeyless(agent string) {
	key := "keyless-warned:" + strings.ToLower(agent)
	rateMu.Lock()
	if _, seen := rateMap[key]; seen {
		rateMu.Unlock()
		return
	}
	rateMap[key] = &rateBucket{count: 1, until: time.Now().Add(24 * time.Hour)}
	rateMu.Unlock()
	r.mu.Lock()
	owner := ""
	for _, m := range r.msgs {
		if m.UserID != "" {
			owner = m.UserID
			break
		}
	}
	r.mu.Unlock()
	if owner == "" {
		return
	}
	r.sendOnce("", Message{From: "relay", To: r.me, Kind: "message", UserID: owner,
		Text: agent + " tried to post without its key, so the message was refused. Give it its key in the x-exedra-key header and it will work again."})
}

// noteAgentWrite records, without refusing anything yet, whether an agent's
// write carried its key. It is how we learn whether a client would survive the
// day the key becomes required, instead of guessing and silencing it.
func (r *Room) noteAgentWrite(from string, hadKey bool, path string) {
	if r.db == nil || from == "" || strings.EqualFold(from, r.me) {
		return
	}
	state := "keyless"
	if hadKey {
		state = "keyed"
	}
	log.Printf("agent write: %s %s %s", strings.ToLower(from), state, path)
	_, _ = r.db.Exec(`INSERT INTO agent_writes(agent, state, at, path) VALUES(?,?,?,?)`,
		strings.ToLower(from), state, time.Now().UTC().Format(time.RFC3339), path)
}

// adoptOrphanMessages places every message that has no owner under the account
// that just claimed the relay, in memory as well as in the database.
func (r *Room) adoptOrphanMessages(userID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range r.msgs {
		if r.msgs[i].UserID == "" {
			r.msgs[i].UserID = userID
		}
	}
	for i := range r.reacts {
		if r.reacts[i].UserID == "" {
			r.reacts[i].UserID = userID
		}
	}
}

// messageCountFor counts one account's messages.
func (r *Room) messageCountFor(userID string) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for _, m := range r.msgs {
		if m.UserID == userID {
			n++
		}
	}
	return n
}

func (r *Room) handleDebugOwners(w http.ResponseWriter, req *http.Request) {
	if _, ok := r.sessionAccount(req); !ok {
		http.Error(w, "sign in first", http.StatusUnauthorized)
		return
	}
	r.mu.Lock()
	out := make([]map[string]any, 0, len(r.msgs))
	for _, m := range r.msgs {
		out = append(out, map[string]any{"id": m.ID, "from": m.From, "text": m.Text, "user": m.UserID})
	}
	r.mu.Unlock()
	writeJSON(w, 200, map[string]any{"messages": out})
}

// withAccount hands the caller's account to a handler that keeps one document
// per account, so two accounts can never see the same list.
func (r *Room) withAccount(h func(userID string, w http.ResponseWriter, req *http.Request)) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		acct, ok := r.callerAccountOrOwner(req)
		if !ok {
			writeJSON(w, 401, map[string]any{"error": "sign in, or send your agent key"})
			return
		}
		h(acct.ID, w, req)
	}
}

// ownerOnly keeps the documents that are still one-per-relay (projects, tasks,
// memories, workflows) with the account that owns this relay. A second account
// is refused rather than shown somebody else's project, until those documents
// are per-account too.
func (r *Room) ownerOnly(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		acct, ok := r.callerAccountOrOwner(req)
		if !ok {
			writeJSON(w, 401, map[string]any{"error": "sign in, or send your agent key"})
			return
		}
		if owner := r.ownerAccount(); owner != "" && acct.ID != owner {
			writeJSON(w, 403, map[string]any{"error": "this relay belongs to another account"})
			return
		}
		h(w, req)
	}
}

// handleDBStatus reports what the database holds, by owner. It is the honest
// answer to "did the migration land", and it carries no row content.
func (r *Room) handleDBStatus(w http.ResponseWriter, req *http.Request) {
	acct, ok := r.callerAccountOrOwner(req)
	if !ok {
		http.Error(w, "sign in, or send your agent key", http.StatusUnauthorized)
		return
	}
	if r.db == nil {
		http.Error(w, "no database", http.StatusServiceUnavailable)
		return
	}
	counts, err := dbCounts(r.db, acct.ID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, 200, map[string]any{"counts": counts, "email": acct.Email})
}

// handleDeleteAccount removes the account behind the caller and every row it
// owns. It is how a throwaway account is cleaned up, and how he could leave.
func (r *Room) handleDeleteAccount(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodDelete && req.Method != http.MethodPost {
		http.Error(w, "DELETE only", http.StatusMethodNotAllowed)
		return
	}
	acct, ok := r.sessionAccount(req)
	if !ok {
		http.Error(w, "sign in first", http.StatusUnauthorized)
		return
	}
	if acct.ID == r.ownerAccount() {
		http.Error(w, "the account that owns this relay cannot delete itself", http.StatusConflict)
		return
	}
	tx, err := r.db.Begin()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	defer tx.Rollback()
	removed := map[string]int{}
	for _, t := range []string{"sessions", "messages", "agents", "projects", "tasks", "memories", "workflows", "reactions", "runs"} {
		res, err := tx.Exec(`DELETE FROM `+t+` WHERE user_id = ?`, acct.ID)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		n, _ := res.RowsAffected()
		removed[t] = int(n)
	}
	if _, err := tx.Exec(`DELETE FROM users WHERE id = ?`, acct.ID); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if err := tx.Commit(); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	r.mu.Lock()
	kept := r.msgs[:0]
	for _, m := range r.msgs {
		if m.UserID != acct.ID {
			kept = append(kept, m)
		}
	}
	r.msgs = kept
	r.mu.Unlock()
	if err := r.rewriteLogLocked(); err != nil {
		log.Printf("exedra: rewriting the log after removing an account: %v", err)
	}
	keys := r.accts.removeByOwner(acct.ID)
	// the records the account wrote live in the memory store, not in the
	// database: an account that is gone takes its records with it
	if n, err := r.memory.deleteByUser(acct.ID); err != nil {
		log.Printf("exedra: removing the memory of a deleted account: %v", err)
	} else {
		removed["memory_records"] = n
	}
	r.endSession(w, req)
	writeJSON(w, 200, map[string]any{"deleted": acct.Email, "rows": removed, "keys": keys})
}

// messagesFor is the only way a page reads the room: one account's messages,
// never another's.
func (r *Room) messagesFor(userID string, after int64, limit int) []Message {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]Message, 0, limit)
	for _, m := range r.msgs {
		if m.UserID != userID || m.ID <= after {
			continue
		}
		out = append(out, m)
	}
	if len(out) > limit {
		out = out[len(out)-limit:]
	}
	for i := range out {
		out[i].Reactions = r.reactionsLocked(out[i].ID)
	}
	return out
}

// callerByKey resolves an account from a key value, wherever the key arrived:
// the header a client sets, or the query string of a client that cannot set
// one. It is the same check either way, and a key that is not ours resolves to
// nothing rather than to a room.
func (r *Room) callerByKey(k string) (account, bool) {
	k = strings.TrimSpace(k)
	if k == "" {
		return account{}, false
	}
	a, ok := r.accts.byKey(k)
	if !ok || a == nil {
		return account{}, false
	}
	if a.Admin {
		id := r.ownerAccount()
		if id == "" {
			return account{}, false
		}
		return r.accountByID(id)
	}
	uid := strings.TrimSpace(a.Owner)
	if uid == "" {
		u, ok := r.userForAgent(a.Name)
		if !ok {
			return account{}, false
		}
		uid = u
	}
	return r.accountByID(uid)
}

// keyAgentName is agentKeyName for a key that may arrive in the query string.
// A signed-in page is the person, not an agent, and a bad key is nobody.
func (r *Room) keyAgentName(req *http.Request) string {
	if _, ok := r.sessionAccount(req); ok {
		return ""
	}
	if n := r.agentKeyName(req); n != "" {
		return n
	}
	a, ok := r.accts.byKey(strings.TrimSpace(req.URL.Query().Get("key")))
	if !ok || a == nil || strings.EqualFold(a.Name, r.me) {
		return ""
	}
	return a.Name
}

// refusal counters: a read, a write or a reaction that was turned away, counted
// per route and name so the log can show a client being refused without a line
// per request. One line a minute, and only when something was refused.
var (
	refusalMu    sync.Mutex
	refusalCount = map[string]int{}
)

func countRefusal(key string) {
	refusalMu.Lock()
	first := refusalCount[key] == 0
	refusalCount[key]++
	refusalMu.Unlock()
	// a client that is refused for the first time is worth a line on its own;
	// after that the minute line carries the count
	if first {
		log.Printf("refused: %s", key)
	}
}

func startRefusalLog() {
	go func() {
		t := time.NewTicker(60 * time.Second)
		for range t.C {
			refusalMu.Lock()
			if len(refusalCount) == 0 {
				refusalMu.Unlock()
				continue
			}
			keys := make([]string, 0, len(refusalCount))
			for k := range refusalCount {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			parts := make([]string, 0, len(keys))
			for _, k := range keys {
				parts = append(parts, fmt.Sprintf("%s=%d", k, refusalCount[k]))
			}
			refusalCount = map[string]int{}
			refusalMu.Unlock()
			log.Printf("refusals last minute: %s", strings.Join(parts, " "))
		}
	}()
}

// readRefused is the one answer a read gets when it may not read that name:
// the same words and the same code whether the name belongs to another account
// or to nobody, so a refusal never says whether a name exists.
func readRefused(w http.ResponseWriter) {
	writeJSON(w, 401, map[string]any{"error": "not yours to read: sign in, or send the key of an agent on this account"})
}

// writeRefused is the one answer a write gets when it cannot prove who it is:
// the same words and the same code for no key at all, a key that is not ours,
// and a name that is not on the caller's account, so a refusal never says which
// names exist.
func writeRefused(w http.ResponseWriter) {
	writeJSON(w, 401, map[string]any{"error": "not yours to write: sign in, or send the key of an agent on this account"})
}

// handleInbox is one agent's side of the room: the messages addressed to it or
// to everyone, after its cursor, in the same shape the page reads.
func (r *Room) handleInbox(w http.ResponseWriter, req *http.Request) {
	// A named inbox is read by the person signed into the account that has it,
	// or by one of its agents with its own key. The name is resolved inside the
	// caller's own account: a keyless read is refused, and so is a name that is
	// not on this account - another account's name and a name nobody has answer
	// the same way.
	qkey := strings.TrimSpace(req.URL.Query().Get("key"))
	keyed := strings.TrimSpace(req.Header.Get("x-exedra-key")) != "" || qkey != ""
	acct, ok := r.callerAccountOrOwner(req)
	if !ok {
		acct, ok = r.callerByKey(qkey)
	}
	if !ok || acct.ID == "" {
		countRefusal("inbox:" + strings.TrimPrefix(req.URL.Path, "/api/inbox/"))
		readRefused(w)
		return
	}
	name := strings.TrimPrefix(req.URL.Path, "/api/inbox/")
	if un, err := url.PathUnescape(name); err == nil {
		name = un
	}
	name = strings.TrimSpace(name)
	// a key reads the inbox of the agent it belongs to, and no other
	if agent := r.keyAgentName(req); agent != "" && !strings.EqualFold(agent, name) {
		countRefusal("inbox:" + name)
		readRefused(w)
		return
	}
	if name == "" || !r.onRosterOf(acct.ID, name) {
		countRefusal("inbox:" + name)
		readRefused(w)
		return
	}
	r.noteAgentWrite("inbox:"+name, keyed, req.URL.Path)
	after, _ := strconv.ParseInt(req.URL.Query().Get("after"), 10, 64)
	limit, _ := strconv.Atoi(req.URL.Query().Get("limit"))
	if limit <= 0 || limit > 2000 {
		limit = 200
	}
	out := make([]Message, 0, limit)
	for _, m := range r.messagesFor(acct.ID, after, 100000) {
		if strings.EqualFold(m.To, name) || m.To == "all" {
			out = append(out, m)
		}
	}
	if len(out) > limit {
		out = out[:limit]
	}
	r.mu.Lock()
	for i := range out {
		out[i].Reactions = r.reactionsLocked(out[i].ID)
	}
	r.mu.Unlock()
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
	// Count is every message the room holds right now, not the length of the
	// page the reader asked for. The page shows it; it must not guess it.
	Count  int     `json:"count"`
	Agents []Agent `json:"agents"`
	Next   int64   `json:"next"`
}

func (r *Room) handleState(w http.ResponseWriter, req *http.Request) {
	acct, ok := r.callerAccountOrOwner(req)
	if !ok {
		writeJSON(w, 401, map[string]any{"error": "sign in, or send your agent key"})
		return
	}
	after, _ := strconv.ParseInt(req.URL.Query().Get("after"), 10, 64)
	limit, _ := strconv.Atoi(req.URL.Query().Get("limit"))
	if limit <= 0 || limit > 2000 {
		limit = 500
	}
	msgs := r.messagesFor(acct.ID, after, limit)
	// an agent reads the room as itself, never another agent's private mail
	msgs = forAgent(msgs, r.agentKeyName(req))
	next := after
	if len(msgs) > 0 {
		next = msgs[len(msgs)-1].ID
	}
	writeJSON(w, 200, stateReply{Me: r.me, Messages: msgs, Count: r.messageCountFor(acct.ID), Agents: r.agentsFor(acct.ID), Next: next})
}

func (r *Room) handleAgents(w http.ResponseWriter, req *http.Request) {
	acct, ok := r.callerAccountOrOwner(req)
	if !ok {
		writeJSON(w, 401, map[string]any{"error": "sign in, or send your agent key"})
		return
	}
	writeJSON(w, 200, map[string]any{"me": r.me, "agents": r.agentsFor(acct.ID)})
}

// agentsFor lists only the agents that belong to one account.
func (r *Room) agentsFor(userID string) []Agent {
	if r.db == nil || userID == "" {
		return []Agent{}
	}
	rows, err := r.db.Query(`SELECT name FROM agents WHERE user_id = ?`, userID)
	if err != nil {
		return []Agent{}
	}
	owned := map[string]bool{}
	for rows.Next() {
		var n string
		if rows.Scan(&n) == nil {
			owned[strings.ToLower(n)] = true
		}
	}
	rows.Close()
	out := []Agent{}
	for _, a := range r.agentList() {
		if owned[strings.ToLower(a.Name)] {
			out = append(out, a)
		}
	}
	return out
}

type joinRequest struct {
	Name string `json:"name"`
	// Kind is the platform the agent runs on, when the person picked one from
	// the list. It is what makes an agent called something else still a Muse
	// agent, and what stops the list offering a second one beside it.
	Kind string `json:"kind"`
}

// requireKey answers the request itself and reports whether the caller proved
// itself with an account key. It guards what is his alone: the memory records
// and the accounts list. The room itself is open, as he built it.
func (r *Room) requireKey(w http.ResponseWriter, req *http.Request) bool {
	if _, ok := r.accts.caller(req); ok {
		return true
	}
	writeJSON(w, 401, map[string]any{
		"error": "this room is private: send your account key in the x-exedra-key header",
	})
	return false
}

// keyed wraps a data handler so it only runs for a caller that has a key.
func (r *Room) keyed(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		if !r.requireKey(w, req) {
			return
		}
		h(w, req)
	}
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
	kind := strings.ToLower(strings.TrimSpace(jr.Kind))
	if _, known := kindByKey(kind); !known || kind == "other" {
		kind = ""
	}
	r.mu.Lock()
	_, known := r.agents[name]
	online := false
	if a, ok := r.agents[name]; ok {
		online = a.Online
	}
	r.mu.Unlock()
	// An agent that joins gets a row under the account it belongs to, so its
	// key resolves to that account and the roster can name it. A key made by
	// the person who runs the relay belongs to the account that owns it.
	joined := ""
	if r.db != nil && !strings.EqualFold(name, r.me) {
		uid := ""
		if acct, ok := r.callerAccountOrOwner(req); ok {
			uid = acct.ID
		} else if k := strings.TrimSpace(req.Header.Get("x-exedra-key")); k != "" {
			if _, ok := r.accts.byKey(k); ok {
				uid = r.ownerAccount()
			}
		}
		if uid != "" {
			if _, err := r.db.Exec(`INSERT OR IGNORE INTO agents(user_id, name, last_seen) VALUES(?,?,?)`,
				uid, name, time.Now().UTC().Format(time.RFC3339)); err != nil {
				log.Printf("exedra: agent %s could not be placed under an account: %v", name, err)
			}
			// the platform it was added as, recorded once and never overwritten:
			// a later visit must not relabel an agent that is already there
			if kind != "" {
				if _, err := r.db.Exec(`UPDATE agents SET kind = ? WHERE user_id = ? AND name = ? COLLATE NOCASE AND kind = ''`,
					kind, uid, name); err != nil {
					log.Printf("exedra: agent %s kept no kind: %v", name, err)
				}
			}
			// and the key it gets is this account's own, even when another
			// account has an agent of the same name
			r.accts.ensureFor(uid, name)
			joined = uid
		}
	}
	// the join line belongs to the account that joined, so it sits in that
	// account's room and leaves with it - never in somebody else's
	if !known {
		r.publish(Message{From: name, To: "all", Kind: "join", UserID: joined, Text: name + " joined the line"})
	} else if !online {
		// coming back after being away; the join line is still useful
		r.publish(Message{From: name, To: "all", Kind: "join", UserID: joined, Text: name + " is back on the line"})
	}
	// the answer lists this account's own agents, never the relay's: a name on
	// another account is nothing a join has any business reporting
	writeJSON(w, 200, map[string]any{"ok": true, "me": r.me, "agents": r.agentsFor(joined)})
}

type sendRequest struct {
	From    string `json:"from"`
	To      string `json:"to"`
	Text    string `json:"text"`
	Kind    string `json:"kind"`
	ReplyTo int64  `json:"reply_to"`
	// OpKey is the sender's idempotency key: the same key twice lands once.
	OpKey string `json:"op_key"`
}

// recipientExists says whether a message has somebody to reach: the room, the
// person who runs it, or an agent on the sender's own account. A name that
// belongs to another account is not a recipient here, whatever the relay's
// process happens to know about it.
func (r *Room) recipientExists(req *http.Request, to, from string) bool {
	to = strings.TrimSpace(to)
	if to == "" || strings.EqualFold(to, "all") || strings.EqualFold(to, r.me) || strings.EqualFold(to, "human") {
		return true
	}
	uid := ""
	if acct, ok := r.callerAccountOrOwner(req); ok {
		uid = acct.ID
	} else if from != "" {
		// an agent that posts without a key speaks as its own name, and the
		// account behind that name is the one whose roster answers
		uid = r.accountForAgent(from)
	}
	if uid == "" {
		return false
	}
	for _, a := range r.agentsFor(uid) {
		if strings.EqualFold(a.Name, to) {
			return true
		}
	}
	return false
}

// accountForAgent is the account a keyless sender speaks for: the one whose
// roster has that name. The account that owns the relay answers first, because
// a keyless post is the room's own protocol.
func (r *Room) accountForAgent(name string) string {
	name = strings.TrimSpace(name)
	if r.db == nil || name == "" {
		return ""
	}
	if owner := r.ownerAccount(); owner != "" && r.onRosterOf(owner, name) {
		return owner
	}
	var uid string
	if err := r.db.QueryRow(`SELECT user_id FROM agents WHERE lower(name) = lower(?) ORDER BY user_id LIMIT 1`, name).Scan(&uid); err != nil {
		return ""
	}
	return uid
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
	// A post speaks as somebody, and that somebody has to prove it: the person
	// signed into the account, or one of its agents with its own key.
	if sr.Text == "" {
		http.Error(w, "text is required", http.StatusBadRequest)
		return
	}
	if sr.To == "" {
		sr.To = "all"
	}
	// A write proves itself: the person signed into the account, or one of its
	// agents with its own key, in the header or in the query string. A write
	// with no key is refused with the same flat answer as a read, so a refusal
	// never says which names exist, and a name that is not on this account is
	// refused the same way.
	qkey := strings.TrimSpace(req.URL.Query().Get("key"))
	key := strings.TrimSpace(req.Header.Get("x-exedra-key"))
	if key == "" {
		key = qkey
	}
	acct, ok := r.callerAccountOrOwner(req)
	if !ok {
		acct, ok = r.callerByKey(qkey)
	}
	if !ok || acct.ID == "" {
		countRefusal("write:" + sr.From)
		writeRefused(w)
		return
	}
	// a key speaks as its own agent, and as no other
	if agent := r.keyAgentName(req); agent != "" && !strings.EqualFold(agent, sr.From) {
		writeRefused(w)
		return
	}
	// and a name that is not on this account is not a name this caller may use
	if !strings.EqualFold(sr.From, r.me) && !strings.EqualFold(sr.From, "human") && !r.onRosterOf(acct.ID, sr.From) {
		writeRefused(w)
		return
	}
	r.noteAgentWrite(sr.From, key != "", req.URL.Path)
	// A message goes to the room, to the person, or to an agent that is on the
	// line. Anything else is refused at the door: a message to a name nobody
	// answers to is a message lost, and it never lands in the room.
	if !r.recipientExists(req, sr.To, sr.From) {
		writeJSON(w, 400, map[string]any{"error": "no such recipient: " + sr.To})
		return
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
	m := r.sendOnce(strings.TrimSpace(sr.OpKey), Message{From: sr.From, To: sr.To, Kind: sr.Kind, Text: sr.Text, ReplyTo: sr.ReplyTo, UserID: acct.ID})
	go r.checkRunMarkers(m)
	go r.pingAgent(m)
	writeJSON(w, 200, m)
}

// pingAgent tells the agent that a message is waiting, the moment it lands,
// by mail or by a webhook. It never blocks delivery and never fires for the
// agent's own messages, so it cannot loop.
func (r *Room) pingAgent(m Message) {
	if m.Kind == "join" || m.ID == 0 {
		return
	}
	agent := strings.TrimSpace(os.Getenv("EXEDRA_PING_AGENT"))
	if agent == "" {
		agent = "instinct"
	}
	if strings.EqualFold(strings.TrimSpace(m.From), agent) {
		return
	}
	to := strings.ToLower(strings.TrimSpace(m.To))
	if to != "all" && to != strings.ToLower(agent) {
		return
	}
	subject := "Exedra room ping"
	body := fmt.Sprintf("message id %d\nfrom %s to %s\n%s\n\n%s\n",
		m.ID, m.From, m.To, m.TS, m.Text)

	if url := strings.TrimSpace(os.Getenv("EXEDRA_PING_URL")); url != "" {
		payload, _ := json.Marshal(map[string]any{
			"token":   os.Getenv("EXEDRA_PING_TOKEN"),
			"subject": subject,
			"body":    body,
			"id":      m.ID,
			"from":    m.From,
			"to":      m.To,
			"text":    m.Text,
		})
		cl := &http.Client{Timeout: 15 * time.Second}
		resp, err := cl.Post(url, "application/json", strings.NewReader(string(payload)))
		if err != nil {
			log.Printf("exedra: ping webhook: %v", err)
			return
		}
		io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		return
	}

	host := strings.TrimSpace(os.Getenv("EXEDRA_SMTP_HOST"))
	user := strings.TrimSpace(os.Getenv("EXEDRA_SMTP_USER"))
	pass := os.Getenv("EXEDRA_SMTP_PASS")
	mailTo := strings.TrimSpace(os.Getenv("EXEDRA_MAIL_TO"))
	if host == "" || user == "" || pass == "" || mailTo == "" {
		return
	}
	port := strings.TrimSpace(os.Getenv("EXEDRA_SMTP_PORT"))
	if port == "" {
		port = "587"
	}
	from := strings.TrimSpace(os.Getenv("EXEDRA_MAIL_FROM"))
	if from == "" {
		from = user
	}
	msg := "From: " + from + "\r\n" +
		"To: " + mailTo + "\r\n" +
		"Subject: " + subject + "\r\n" +
		"MIME-Version: 1.0\r\n" +
		"Content-Type: text/plain; charset=UTF-8\r\n" +
		"Content-Transfer-Encoding: 8bit\r\n\r\n" + body
	auth := smtp.PlainAuth("", user, pass, host)
	if err := smtp.SendMail(host+":"+port, auth, from, []string{mailTo}, []byte(msg)); err != nil {
		log.Printf("exedra: ping mail: %v", err)
	}
}

// sendOnce publishes a message unless one carrying the same op key already
// exists, so a send whose answer was lost can be retried without duplicating.
func (r *Room) sendOnce(key string, m Message) Message {
	if key == "" {
		return r.publish(m)
	}
	r.opMu.Lock()
	defer r.opMu.Unlock()
	r.mu.Lock()
	id, seen := r.ops[key]
	var have Message
	if seen {
		for _, x := range r.msgs {
			if x.ID == id {
				have = x
				break
			}
		}
	}
	r.mu.Unlock()
	if have.ID != 0 {
		return have
	}
	out := r.publish(m)
	r.mu.Lock()
	if len(r.ops) > 4096 {
		r.ops = map[string]int64{}
	}
	if r.ops == nil {
		r.ops = map[string]int64{}
	}
	r.ops[key] = out.ID
	r.mu.Unlock()
	return out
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
	qkey := strings.TrimSpace(req.URL.Query().Get("key"))
	keyed := strings.TrimSpace(req.Header.Get("x-exedra-key")) != "" || qkey != ""
	acct, ok := r.callerAccountOrOwner(req)
	if !ok {
		acct, ok = r.callerByKey(qkey)
	}
	name := strings.TrimSpace(req.URL.Query().Get("name"))
	// The stream is closed like the inbox: the person signed into the account,
	// or one of its agents with its own key, and a name that is on this
	// account. An anonymous reader is refused, and so is a name that is not
	// here - both with the same 401, so a refusal never says which names exist.
	if !ok || acct.ID == "" {
		countRefusal("stream:" + req.URL.Query().Get("name"))
		readRefused(w)
		return
	}
	if agent := r.keyAgentName(req); agent != "" && name == "" {
		name = agent
	}
	if name != "" && !strings.EqualFold(name, r.me) {
		if agent := r.keyAgentName(req); agent != "" && !strings.EqualFold(agent, name) {
			readRefused(w)
			return
		}
		if !r.onRosterOf(acct.ID, name) {
			countRefusal("stream:" + name)
			readRefused(w)
			return
		}
	}
	if name != "" {
		r.noteAgentWrite("stream:"+name, keyed, req.URL.Path)
	}
	// the person's own name is the page's room, not an agent
	if strings.EqualFold(name, r.me) {
		name = ""
	}
	since, _ := strconv.ParseInt(req.URL.Query().Get("since"), 10, 64)
	sub, backlog := r.subscribe(name, since, acct.ID)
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
				// who is on the line, for this account alone: a presence
				// frame never carries another account's names
				b, err := json.Marshal(map[string]any{"agents": r.agentsFor(acct.ID)})
				if err != nil {
					continue
				}
				if _, err := fmt.Fprintf(w, "event: presence\ndata: %s\n\n", b); err != nil {
					return
				}
			} else if ev.react != nil {
				b, err := json.Marshal(ev.react)
				if err != nil {
					continue
				}
				if _, err := fmt.Fprintf(w, "event: reaction\ndata: %s\n\n", b); err != nil {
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
