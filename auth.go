package main

import (
	"crypto/rand"
	"crypto/subtle"
	"os"
	"path/filepath"
	"log"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// hashPassword turns a password into the only form the server keeps.
func hashPassword(password string) (string, error) {
	b, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// checkPassword compares a password with its hash. The error is never logged
// with the password in it, and the caller answers the same thing either way.
func checkPassword(hash, password string) bool {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

// newSessionToken is 32 random bytes, url-safe, and only its hash is stored.
func newSessionToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// ---- accounts, sessions and the two doors -------------------------------

type account struct {
	ID    string `json:"id"`
	Email string `json:"email"`
}

const sessionCookie = "exedra_session"

// claimToken comes from the environment, never from the repository and never
// from the app: it is the only way the first account can be made.
func claimToken() string { return strings.TrimSpace(os.Getenv("EXEDRA_CLAIM_TOKEN")) }

// ensureClaimToken makes sure there is a claim token even when the deploy has
// none in its environment: it generates one once, keeps it on the volume, and
// prints the link to the server log so the owner can take it. It never appears
// in the app and never in the room.
func (r *Room) ensureClaimToken(dir string) {
	if claimToken() != "" {
		return
	}
	path := filepath.Join(dir, "claim.txt")
	if b, err := os.ReadFile(path); err == nil {
		if t := strings.TrimSpace(string(b)); t != "" {
			_ = os.Setenv("EXEDRA_CLAIM_TOKEN", t)
			return
		}
	}
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return
	}
	tok := base64.RawURLEncoding.EncodeToString(buf)
	if err := os.WriteFile(path, []byte(tok), 0o600); err != nil {
		return
	}
	_ = os.Setenv("EXEDRA_CLAIM_TOKEN", tok)
	log.Printf("claim link: /claim/%s", tok)
}

// accountCount is how many accounts exist. Zero means this relay is unclaimed.
func (r *Room) accountCount() int {
	var n int
	if err := r.db.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&n); err != nil {
		return 0
	}
	return n
}

const sessionDays = 30

// newUserID is a random id, not an email in disguise.
func newUserID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return "u_" + base64.RawURLEncoding.EncodeToString(b), nil
}

func tokenHash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// createAccount inserts a user, and the very first one claims every legacy row
// in the same transaction. If anything fails, nothing is written at all.
func (r *Room) createAccount(email, password string) (account, map[string]int, error) {
	id, err := newUserID()
	if err != nil {
		return account{}, nil, err
	}
	hash, err := hashPassword(password)
	if err != nil {
		return account{}, nil, err
	}
	tx, err := r.db.Begin()
	if err != nil {
		return account{}, nil, err
	}
	defer tx.Rollback()

	var existing int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&existing); err != nil {
		return account{}, nil, err
	}
	if _, err := tx.Exec(`INSERT INTO users(id, email, password_hash, created_at) VALUES(?,?,?,?)`,
		id, email, hash, time.Now().UTC().Format(time.RFC3339)); err != nil {
		return account{}, nil, err
	}
	claimed := map[string]int{}
	if existing == 0 {
		// the catch-up import: agents come from the room log, which the file
		// import cannot see, so they are filled in here before the claim
		if err := importLegacyAgents(tx, r); err != nil {
			return account{}, nil, err
		}
		claimed, err = claimLegacy(tx, id)
		if err != nil {
			return account{}, nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return account{}, nil, err
	}
	return account{ID: id, Email: email}, claimed, nil
}

// importLegacyAgents writes the agents the room knows about under the legacy
// owner, so the first account claims them with everything else.
func importLegacyAgents(tx *sql.Tx, r *Room) error {
	seen := map[string]bool{}
	for _, a := range r.agentList() {
		if a.Name == "" || strings.EqualFold(a.Name, r.me) {
			continue
		}
		seen[a.Name] = true
		if _, err := tx.Exec(`INSERT OR IGNORE INTO agents(user_id, name, last_seen) VALUES(?,?,?)`,
			legacyOwner, a.Name, a.Last); err != nil {
			return err
		}
	}
	for _, m := range r.messages(0, 0) {
		if m.From == "" || seen[m.From] || strings.EqualFold(m.From, r.me) {
			continue
		}
		seen[m.From] = true
		if _, err := tx.Exec(`INSERT OR IGNORE INTO agents(user_id, name, last_seen) VALUES(?,?,?)`,
			legacyOwner, m.From, m.TS); err != nil {
			return err
		}
	}
	return nil
}

func (r *Room) lookupAccount(email string) (string, string, bool) {
	var id, hash string
	err := r.db.QueryRow(`SELECT id, password_hash FROM users WHERE email = ?`, email).Scan(&id, &hash)
	if err != nil {
		return "", "", false
	}
	return id, hash, true
}

func (r *Room) startSession(w http.ResponseWriter, userID string) error {
	token, err := newSessionToken()
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	exp := now.Add(sessionDays * 24 * time.Hour)
	if _, err := r.db.Exec(`INSERT INTO sessions(token_hash, user_id, created_at, last_seen, expires_at) VALUES(?,?,?,?,?)`,
		tokenHash(token), userID, now.Format(time.RFC3339), now.Format(time.RFC3339), exp.Format(time.RFC3339)); err != nil {
		return err
	}
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   sessionDays * 24 * 60 * 60,
	})
	return nil
}

// sessionAccount resolves the cookie to an account and renews the session as it
// is used. An expired row is deleted, never silently accepted.
func (r *Room) sessionAccount(req *http.Request) (account, bool) {
	c, err := req.Cookie(sessionCookie)
	if err != nil || c.Value == "" {
		return account{}, false
	}
	var userID, expires string
	err = r.db.QueryRow(`SELECT user_id, expires_at FROM sessions WHERE token_hash = ?`, tokenHash(c.Value)).Scan(&userID, &expires)
	if err != nil {
		return account{}, false
	}
	exp, err := time.Parse(time.RFC3339, expires)
	if err != nil || time.Now().After(exp) {
		_, _ = r.db.Exec(`DELETE FROM sessions WHERE token_hash = ?`, tokenHash(c.Value))
		return account{}, false
	}
	now := time.Now().UTC()
	_, _ = r.db.Exec(`UPDATE sessions SET last_seen = ?, expires_at = ? WHERE token_hash = ?`,
		now.Format(time.RFC3339), now.Add(sessionDays*24*time.Hour).Format(time.RFC3339), tokenHash(c.Value))
	var email string
	if err := r.db.QueryRow(`SELECT email FROM users WHERE id = ?`, userID).Scan(&email); err != nil {
		return account{}, false
	}
	return account{ID: userID, Email: email}, true
}

func (r *Room) endSession(w http.ResponseWriter, req *http.Request) {
	if c, err := req.Cookie(sessionCookie); err == nil && c.Value != "" {
		_, _ = r.db.Exec(`DELETE FROM sessions WHERE token_hash = ?`, tokenHash(c.Value))
	}
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: "", Path: "/", HttpOnly: true, Secure: true,
		SameSite: http.SameSiteLaxMode, MaxAge: -1,
	})
}

// ---- rate limiting ------------------------------------------------------

type rateBucket struct {
	count int
	until time.Time
}

var rateMu sync.Mutex
var rateMap = map[string]*rateBucket{}

// allowRate is a small fixed window per key: enough to stop a script, small
// enough to remember without a table.
func allowRate(key string, limit int, window time.Duration) bool {
	rateMu.Lock()
	defer rateMu.Unlock()
	now := time.Now()
	b := rateMap[key]
	if b == nil || now.After(b.until) {
		rateMap[key] = &rateBucket{count: 1, until: now.Add(window)}
		return true
	}
	if b.count >= limit {
		return false
	}
	b.count++
	return true
}

func clientIP(req *http.Request) string {
	if h := req.Header.Get("X-Forwarded-For"); h != "" {
		if i := strings.IndexByte(h, ','); i > 0 {
			return strings.TrimSpace(h[:i])
		}
		return strings.TrimSpace(h)
	}
	host, _, err := net.SplitHostPort(req.RemoteAddr)
	if err != nil {
		return req.RemoteAddr
	}
	return host
}

// ---- the endpoints ------------------------------------------------------

type credentials struct {
	Email    string `json:"email"`
	Password string `json:"password"`
	Claim    string `json:"claim"`
}

func validEmail(s string) bool {
	if len(s) < 3 || len(s) > 254 || strings.ContainsAny(s, " \t\r\n") {
		return false
	}
	at := strings.IndexByte(s, '@')
	if at <= 0 || at == len(s)-1 {
		return false
	}
	dot := strings.LastIndexByte(s[at+1:], '.')
	return dot > 0 && dot < len(s[at+1:])-1
}

func (r *Room) handleSignup(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	if !allowRate("signup:"+clientIP(req), 5, time.Hour) {
		http.Error(w, "too many attempts, try again later", http.StatusTooManyRequests)
		return
	}
	var c credentials
	if err := json.NewDecoder(http.MaxBytesReader(w, req.Body, 4096)).Decode(&c); err != nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return
	}
	email := strings.ToLower(strings.TrimSpace(c.Email))
	if !validEmail(email) {
		http.Error(w, "that does not look like an email address", http.StatusBadRequest)
		return
	}
	if len(c.Password) < 8 {
		http.Error(w, "the password needs at least 8 characters", http.StatusBadRequest)
		return
	}
	// Before the first account exists this relay is not open: the only door is
	// the one-time claim link, so nobody who finds the address first can take it.
	if r.accountCount() == 0 {
		want := claimToken()
		if want == "" || subtle.ConstantTimeCompare([]byte(c.Claim), []byte(want)) != 1 {
			http.Error(w, "this relay is not open yet", http.StatusForbidden)
			return
		}
	}
	acct, claimed, err := r.createAccount(email, c.Password)
	if err != nil {
		http.Error(w, "that email is already taken", http.StatusConflict)
		return
	}
	if err := r.startSession(w, acct.ID); err != nil {
		http.Error(w, "could not start a session", http.StatusInternalServerError)
		return
	}
	writeJSON(w, 201, map[string]any{"ok": true, "email": acct.Email, "claimed": claimed})
}

func (r *Room) handleSignin(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	if !allowRate("signin:"+clientIP(req), 10, 15*time.Minute) {
		http.Error(w, "too many attempts, try again later", http.StatusTooManyRequests)
		return
	}
	var c credentials
	if err := json.NewDecoder(http.MaxBytesReader(w, req.Body, 4096)).Decode(&c); err != nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return
	}
	email := strings.ToLower(strings.TrimSpace(c.Email))
	id, hash, ok := r.lookupAccount(email)
	if !ok || !checkPassword(hash, c.Password) {
		// one answer for a wrong password and for an address that does not
		// exist: nothing here says which one it was
		http.Error(w, "email or password is wrong", http.StatusUnauthorized)
		return
	}
	if err := r.startSession(w, id); err != nil {
		http.Error(w, "could not start a session", http.StatusInternalServerError)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "email": email})
}

func (r *Room) handleSignout(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	r.endSession(w, req)
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (r *Room) handleMe(w http.ResponseWriter, req *http.Request) {
	acct, ok := r.sessionAccount(req)
	if !ok {
		writeJSON(w, 401, map[string]any{"signed_in": false})
		return
	}
	writeJSON(w, 200, map[string]any{"signed_in": true, "email": acct.Email})
}

// handleClaimStatus tells the screens which door they are standing at.
func (r *Room) handleClaimStatus(w http.ResponseWriter, req *http.Request) {
	open := r.accountCount() > 0
	writeJSON(w, 200, map[string]any{
		"open":           open,
		"claim_required": !open,
		"claim_token_set": claimToken() != "",
	})
}

// handleClaim serves the create-account screen from the one-time link, and
// nothing at all once the relay has an owner.
func (r *Room) handleClaim(w http.ResponseWriter, req *http.Request) {
	token := strings.TrimPrefix(req.URL.Path, "/claim/")
	if r.accountCount() > 0 {
		http.Error(w, "this relay has already been claimed", http.StatusGone)
		return
	}
	want := claimToken()
	if want == "" || subtle.ConstantTimeCompare([]byte(token), []byte(want)) != 1 {
		http.NotFound(w, req)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	page := authPage("Create account - Exedra", "Create your account",
		"The first account takes over this relay: the room, the agents, the project and the memory already here.",
		"Create account", `Already have one? <a href="/signin">Sign in</a>`, token)
	page = strings.Replace(page, "<body>", `<body data-mode="signup">`, 1)
	w.Write([]byte(page))
}

// userForAgent finds the account that owns an agent name. Agents are rows in
// the database under their owner, so a key that proves the agent proves the
// account it belongs to.
func (r *Room) userForAgent(name string) (string, bool) {
	if r.db == nil || name == "" {
		return "", false
	}
	var id string
	err := r.db.QueryRow(`SELECT user_id FROM agents WHERE name = ? COLLATE NOCASE LIMIT 1`, name).Scan(&id)
	if err != nil || id == "" {
		return "", false
	}
	return id, true
}

func (r *Room) accountByID(id string) (account, bool) {
	var email string
	if err := r.db.QueryRow(`SELECT email FROM users WHERE id = ?`, id).Scan(&email); err != nil {
		return account{}, false
	}
	return account{ID: id, Email: email}, true
}

// callerAccount resolves who is asking: the person through a session cookie, or
// an agent through its own key. A request with neither, or with a key that
// belongs to nobody, is not a caller at all.
func (r *Room) callerAccount(req *http.Request) (account, bool) {
	if acct, ok := r.sessionAccount(req); ok {
		return acct, true
	}
	key := strings.TrimSpace(req.Header.Get("x-exedra-key"))
	if key == "" {
		return account{}, false
	}
	agent, ok := r.accts.caller(req)
	if !ok || agent == nil {
		return account{}, false
	}
	// a key belongs to the account it was filed under, so a name that two
	// accounts share still resolves to the right one
	userID := strings.TrimSpace(agent.Owner)
	if userID == "" {
		u, ok := r.userForAgent(agent.Name)
		if !ok {
			return account{}, false
		}
		userID = u
	}
	return r.accountByID(userID)
}
