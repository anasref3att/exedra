package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Account is one name on the line: the person who runs the room, or an agent.
// Each account has its own memory key, and a key opens that account's memory
// and nothing else.
type Account struct {
	// ID names this one entry and nothing else: two accounts can hold the same
	// agent name, so a name is never enough to say which one is meant.
	ID      string `json:"id"`
	Name    string `json:"name"`
	Key     string `json:"key"`
	Admin   bool   `json:"admin,omitempty"`
	// Owner is the account this key belongs to: the id of the person whose
	// account holds it. A name is unique inside an account, not across the
	// relay, so two accounts can each have an agent called claude.
	Owner   string `json:"owner,omitempty"`
	Created string `json:"created,omitempty"`
}

// Accounts is the book of accounts and their memory keys, kept beside the room.
type Accounts struct {
	mu     sync.Mutex
	path   string
	items  map[string]*Account // keyed by the lowercased name
	envKey string
}

// newAccounts loads the book, and makes sure the person running the room has an
// account with a key of their own.
func newAccounts(dir, me string) (*Accounts, error) {
	a := &Accounts{path: filepath.Join(dir, "accounts.json"), items: map[string]*Account{}}
	dirty := false
	if b, err := os.ReadFile(a.path); err == nil {
		var stored map[string]*Account
		if err := json.Unmarshal(b, &stored); err != nil {
			return nil, err
		}
		for _, acc := range stored {
			if acc == nil || strings.TrimSpace(acc.Name) == "" {
				continue
			}
			// an entry made before ids existed still gets one, so every
			// account on the page can be named exactly
			if strings.TrimSpace(acc.ID) == "" {
				acc.ID = newAccountID()
				dirty = true
			}
			a.items[acctKey(acc.Owner, acc.Name)] = acc
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	me = strings.ToLower(strings.TrimSpace(me))
	if me == "" {
		me = "human"
	}
	a.envKey = strings.TrimSpace(os.Getenv("EXEDRA_HUMAN_KEY"))
	changed := dirty
	owner := a.findLocked(me)
	if owner == nil {
		owner = &Account{Name: me, Created: time.Now().UTC().Format(time.RFC3339)}
		owner.ID = newAccountID()
		a.items[acctKey("", me)] = owner
		changed = true
	}
	if !owner.Admin {
		owner.Admin = true
		changed = true
	}
	// The person's key: the one set on the server when there is one, so a
	// redeploy never locks them out; otherwise the one already made.
	want := a.envKey
	if want == "" {
		want = owner.Key
	}
	if want == "" {
		want = newKey()
	}
	if owner.Key != want {
		owner.Key = want
		changed = true
	}
	if changed {
		if err := a.saveLocked(); err != nil {
			return nil, err
		}
	}
	return a, nil
}

// newAccountID makes the id one account entry answers to.
func newAccountID() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "acct-" + time.Now().UTC().Format("20060102150405.000000000")
	}
	return "acct-" + hex.EncodeToString(b)
}

func newKey() string {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return "k" + time.Now().UTC().Format("20060102150405.000000000")
	}
	return hex.EncodeToString(b)
}

func (a *Accounts) saveLocked() error {
	b, err := json.MarshalIndent(a.items, "", " ")
	if err != nil {
		return err
	}
	tmp := a.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, a.path)
}

// ensureFor makes sure a name has a key inside one account and returns it. The
// same name in another account is another key, and neither can see the other.
func (a *Accounts) ensureFor(owner, name string) *Account {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil
	}
	owner = strings.TrimSpace(owner)
	a.mu.Lock()
	defer a.mu.Unlock()
	if acc, ok := a.items[acctKey(owner, name)]; ok {
		if acc.Owner == "" && owner != "" {
			acc.Owner = owner
			_ = a.saveLocked()
		}
		return acc
	}
	acc := &Account{ID: newAccountID(), Name: name, Key: newKey(), Owner: owner, Created: time.Now().UTC().Format(time.RFC3339)}
	a.items[acctKey(owner, name)] = acc
	_ = a.saveLocked()
	return acc
}

// getFor finds one account's own entry for a name, and nothing else.
func (a *Accounts) getFor(owner, name string) (*Account, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	acc, ok := a.items[acctKey(owner, name)]
	return acc, ok
}

// getAny finds a name wherever it is, for the admin listing and for the paths
// that predate per-account keys. Never use it to answer a caller who is not the
// person running the relay.
func (a *Accounts) getAny(name string) (*Account, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if acc := a.findLocked(name); acc != nil {
		return acc, true
	}
	return nil, false
}

// findLocked is the first entry filed under a name, preferring one that belongs
// to no account (the shape the book had before keys were per account).
func (a *Accounts) findLocked(name string) *Account {
	want := strings.ToLower(strings.TrimSpace(name))
	var loose *Account
	for _, acc := range a.items {
		if strings.ToLower(acc.Name) != want {
			continue
		}
		if acc.Owner == "" {
			if loose == nil {
				loose = acc
			}
			continue
		}
		return acc
	}
	return loose
}

func (a *Accounts) list() []Account {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := make([]Account, 0, len(a.items))
	for _, acc := range a.items {
		out = append(out, *acc)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Admin != out[j].Admin {
			return out[i].Admin
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out
}

// byKey finds the account a memory key belongs to.
func (a *Accounts) byKey(k string) (*Account, bool) {
	k = strings.TrimSpace(k)
	if k == "" {
		return nil, false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, acc := range a.items {
		if acc.Key == "" {
			continue
		}
		if subtle.ConstantTimeCompare([]byte(acc.Key), []byte(k)) == 1 {
			return acc, true
		}
	}
	return nil, false
}

// authorized says whether a key belongs to the account a post claims to come
// from. A post has to prove the name it writes under, so a deleted account
// cannot write and nobody can write as someone else.
func (a *Accounts) authorized(name, key string) bool {
	key = strings.TrimSpace(key)
	if key == "" {
		return false
	}
	acc, ok := a.byKey(key)
	if !ok || acc == nil || acc.Key == "" {
		return false
	}
	return strings.EqualFold(acc.Name, strings.TrimSpace(name))
}

// caller is who is asking: the account whose memory key came with the request.
func (a *Accounts) caller(req *http.Request) (*Account, bool) {
	k := strings.TrimSpace(req.Header.Get("X-Exedra-Key"))
	if k == "" {
		h := req.Header.Get("Authorization")
		if len(h) > 7 && strings.EqualFold(h[:7], "bearer ") {
			k = strings.TrimSpace(h[7:])
		}
	}
	if k == "" {
		k = strings.TrimSpace(req.URL.Query().Get("key"))
	}
	if k == "" {
		k = strings.TrimSpace(req.URL.Query().Get("memory_key"))
	}
	return a.byKey(k)
}

// rotate makes a new key for one account and returns it.
func (a *Accounts) rotate(name string) (string, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	acc := a.findLocked(name)
	if acc == nil {
		return "", false
	}
	if acc.Admin && a.envKey != "" {
		return "", false // the person's key is the one set on the server
	}
	acc.Key = newKey()
	if err := a.saveLocked(); err != nil {
		return "", false
	}
	return acc.Key, true
}

// byID finds one entry by its own id, and nothing else.
func (a *Accounts) byID(id string) (*Account, bool) {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, acc := range a.items {
		if acc != nil && strings.EqualFold(acc.ID, id) {
			return acc, true
		}
	}
	return nil, false
}

// removeByID drops the one entry with this id. Nothing else on the relay is
// touched: another account's agent of the same name keeps its own key.
func (a *Accounts) removeByID(id string) bool {
	id = strings.TrimSpace(id)
	if id == "" {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	for k, acc := range a.items {
		if acc == nil || acc.Admin || !strings.EqualFold(acc.ID, id) {
			continue
		}
		delete(a.items, k)
		_ = a.saveLocked()
		return true
	}
	return false
}

// removeByOwner drops every key one account holds, by the account's id. This is
// what an account delete uses: the account is gone, so its keys go with it.
func (a *Accounts) removeByOwner(owner string) int {
	owner = strings.TrimSpace(owner)
	if owner == "" {
		return 0
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	gone := 0
	for k, acc := range a.items {
		if acc.Owner == "" || !strings.EqualFold(acc.Owner, owner) || acc.Admin {
			continue
		}
		delete(a.items, k)
		gone++
	}
	if gone > 0 {
		_ = a.saveLocked()
	}
	return gone
}

// setOwnerOf files an existing entry under an account.
func (a *Accounts) setOwnerOf(name, owner string) bool {
	name = strings.TrimSpace(name)
	owner = strings.TrimSpace(owner)
	if name == "" || owner == "" {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	acc := a.findLocked(name)
	if acc == nil || acc.Owner == owner {
		return false
	}
	for k, v := range a.items {
		if v == acc {
			delete(a.items, k)
		}
	}
	acc.Owner = owner
	a.items[acctKey(owner, name)] = acc
	_ = a.saveLocked()
	return true
}

// allNamed is every entry filed under one name, oldest first.
func (a *Accounts) allNamed(name string) []Account {
	want := strings.ToLower(strings.TrimSpace(name))
	a.mu.Lock()
	defer a.mu.Unlock()
	out := make([]Account, 0, 2)
	for _, acc := range a.items {
		if strings.ToLower(acc.Name) == want {
			out = append(out, *acc)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Created < out[j].Created })
	return out
}

// refileKey moves the entry with this key under an account, leaving every other
// entry alone.
func (a *Accounts) refileKey(name, key, owner string) bool {
	name = strings.TrimSpace(name)
	owner = strings.TrimSpace(owner)
	a.mu.Lock()
	defer a.mu.Unlock()
	for k, acc := range a.items {
		if acc.Key != key || !strings.EqualFold(acc.Name, name) {
			continue
		}
		if acc.Owner == owner {
			return false
		}
		delete(a.items, k)
		acc.Owner = owner
		a.items[acctKey(owner, name)] = acc
		_ = a.saveLocked()
		return true
	}
	return false
}

// dropKey removes exactly one entry, the one filed under this account and name.
func (a *Accounts) dropKey(owner, name string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	k := acctKey(owner, name)
	if _, ok := a.items[k]; !ok {
		return false
	}
	delete(a.items, k)
	_ = a.saveLocked()
	return true
}

// remove drops a name wherever it is filed. Only the admin paths that predate
// per-account keys use it; an account delete goes through removeByOwner.
func (a *Accounts) remove(name string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	want := strings.ToLower(strings.TrimSpace(name))
	gone := false
	for k, acc := range a.items {
		if strings.ToLower(acc.Name) != want || acc.Admin {
			continue
		}
		delete(a.items, k)
		gone = true
	}
	if gone {
		_ = a.saveLocked()
	}
	return gone
}

// requireAdmin answers the request itself and returns false when the caller is
// not the person who runs the room.
func (a *Accounts) requireAdmin(w http.ResponseWriter, req *http.Request) (*Account, bool) {
	acc, ok := a.caller(req)
	if !ok {
		writeJSON(w, 401, map[string]any{"error": "a memory key is required"})
		return nil, false
	}
	if !acc.Admin {
		writeJSON(w, 403, map[string]any{"error": "only the person who runs the room can do this"})
		return nil, false
	}
	return acc, true
}
