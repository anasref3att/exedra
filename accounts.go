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
	Name    string `json:"name"`
	Key     string `json:"key"`
	Admin   bool   `json:"admin,omitempty"`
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
	if b, err := os.ReadFile(a.path); err == nil {
		var stored map[string]*Account
		if err := json.Unmarshal(b, &stored); err != nil {
			return nil, err
		}
		for name, acc := range stored {
			if acc == nil {
				continue
			}
			acc.Name = name
			a.items[strings.ToLower(name)] = acc
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	me = strings.ToLower(strings.TrimSpace(me))
	if me == "" {
		me = "human"
	}
	a.envKey = strings.TrimSpace(os.Getenv("EXEDRA_HUMAN_KEY"))
	changed := false
	owner, ok := a.items[me]
	if !ok {
		owner = &Account{Name: me, Created: time.Now().UTC().Format(time.RFC3339)}
		a.items[me] = owner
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

// ensure makes sure a name has an account and returns it, key and all.
func (a *Accounts) ensure(name string) *Account {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if acc, ok := a.items[strings.ToLower(name)]; ok {
		return acc
	}
	acc := &Account{Name: name, Key: newKey(), Created: time.Now().UTC().Format(time.RFC3339)}
	a.items[strings.ToLower(name)] = acc
	if err := a.saveLocked(); err != nil {
		return acc
	}
	return acc
}

func (a *Accounts) get(name string) (*Account, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	acc, ok := a.items[strings.ToLower(strings.TrimSpace(name))]
	return acc, ok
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
	acc, ok := a.get(name)
	if !ok || acc == nil || acc.Key == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(acc.Key), []byte(key)) == 1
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
	acc, ok := a.items[strings.ToLower(strings.TrimSpace(name))]
	if !ok {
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

// remove drops an account. The caller removes its memory and messages.
func (a *Accounts) remove(name string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	key := strings.ToLower(strings.TrimSpace(name))
	acc, ok := a.items[key]
	if !ok || acc.Admin {
		return false
	}
	delete(a.items, key)
	_ = a.saveLocked()
	return true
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
