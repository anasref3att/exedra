package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
)

// defaultMemoryOwner is who the records from before accounts existed belong to:
// the agent that uploaded the person's memory into the room.
const defaultMemoryOwner = "instinct"

// MemoryRecord is one thing an account remembers: a page of its memory, kept as
// a record so the account can read it, add to it and correct it.
//
// Owner is the agent that wrote it, UserID the account it belongs to. No other
// account can read it, and inside an account an agent reads only its own.
type MemoryRecord struct {
	ID      string   `json:"id"`
	Owner   string   `json:"owner,omitempty"`
	UserID  string   `json:"user_id,omitempty"`
	Title   string   `json:"title"`
	Type    string   `json:"type"`
	Date    string   `json:"date"`
	Path    string   `json:"path"`
	Tags    []string `json:"tags"`
	Aliases []string `json:"aliases"`
	Bytes   int      `json:"bytes"`
	Body    string   `json:"body,omitempty"`
}

// Memory is the store: every account's records, and the file they live in.
type Memory struct {
	mu      sync.Mutex
	records []MemoryRecord
	path    string
	accts   *Accounts
	// resolve says whose memory a request may read: the account behind the
	// session cookie, or the account that owns the agent whose key came with
	// it. Until the room wires it the store keeps the rule it had before
	// accounts: one list, filtered by agent name.
	resolve func(req *http.Request) (string, *Account, bool)
}

func newMemory(dir string) (*Memory, error) {
	m := &Memory{path: filepath.Join(dir, "memory.json")}
	b, err := os.ReadFile(m.path)
	if err == nil {
		if err := json.Unmarshal(b, &m.records); err != nil {
			return nil, err
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	return m, nil
}

// adoptOwners gives the records that came before accounts existed to the agent
// that put them there, so nothing is left readable by everyone.
func (m *Memory) adoptOwners() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	changed := false
	for i, r := range m.records {
		if strings.TrimSpace(r.Owner) == "" {
			m.records[i].Owner = defaultMemoryOwner
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return m.save()
}

// adoptAccounts places every record that predates accounts under the account of
// the agent that wrote it, so a record belongs to one account and never to the
// whole relay. A record whose owner is nobody on the line is left unplaced: it
// is readable by no one rather than by everyone.
func (m *Memory) adoptAccounts(room *Room) error {
	if room == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	changed := false
	for i, r := range m.records {
		if strings.TrimSpace(r.UserID) != "" {
			continue
		}
		owner := strings.TrimSpace(r.Owner)
		if owner == "" {
			owner = defaultMemoryOwner
		}
		uid := ""
		if u, ok := room.userForAgent(owner); ok {
			uid = u
		} else if strings.EqualFold(owner, room.me) {
			uid = room.ownerAccount()
		}
		if uid == "" {
			continue
		}
		m.records[i].UserID = uid
		changed = true
	}
	if !changed {
		return nil
	}
	return m.save()
}

// save writes the whole store, through a temporary file so a crash mid-write
// leaves the old records in place.
func (m *Memory) save() error {
	b, err := json.MarshalIndent(m.records, "", " ")
	if err != nil {
		return err
	}
	tmp := m.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, m.path)
}

func (m *Memory) list() []MemoryRecord {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]MemoryRecord, len(m.records))
	copy(out, m.records)
	return out
}

// scope is whose memory a request may read, and the agent it proved itself to
// be when it came in with an agent key rather than a session: an agent reads
// what it wrote, the person reads the whole account. An empty account is the
// store from before accounts, which the room replaces on its first start.
func (m *Memory) scope(req *http.Request) (string, *Account, bool) {
	if m.resolve != nil {
		return m.resolve(req)
	}
	acc, ok := m.accts.caller(req)
	if !ok || acc == nil {
		return "", nil, false
	}
	return "", acc, true
}

// listForUser is what one caller may see: the records of its own account, and
// inside that account an agent's own records unless the caller is the person.
func (m *Memory) listForUser(userID string, caller *Account) []MemoryRecord {
	all := m.list()
	if userID == "" {
		// the store from before accounts: one list, filtered by agent name
		if caller != nil && caller.Admin {
			return all
		}
		owner := ""
		if caller != nil {
			owner = strings.ToLower(caller.Name)
		}
		out := make([]MemoryRecord, 0, len(all))
		for _, r := range all {
			if strings.ToLower(r.Owner) == owner {
				out = append(out, r)
			}
		}
		return out
	}
	out := make([]MemoryRecord, 0, len(all))
	for _, r := range all {
		if r.UserID != userID {
			continue
		}
		if caller != nil && !caller.Admin && !strings.EqualFold(r.Owner, caller.Name) {
			continue
		}
		out = append(out, r)
	}
	return out
}

// countsByOwner is how many records each agent keeps. It counts the whole file,
// so it is only for the page the person who runs the relay reads.
func (m *Memory) countsByOwner() map[string]int {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := map[string]int{}
	for _, r := range m.records {
		name := r.Owner
		if name == "" {
			name = defaultMemoryOwner
		}
		out[strings.ToLower(name)]++
	}
	return out
}

// put adds a record, or replaces the one with the same id inside its account.
func (m *Memory) put(rec MemoryRecord) (MemoryRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if rec.Bytes == 0 {
		rec.Bytes = len(rec.Body)
	}
	for i, r := range m.records {
		if r.ID != rec.ID {
			continue
		}
		if rec.UserID != "" {
			if r.UserID != rec.UserID {
				continue
			}
		} else if !strings.EqualFold(r.Owner, rec.Owner) {
			continue
		}
		if rec.Title == "" {
			rec.Title = r.Title
		}
		if rec.Type == "" {
			rec.Type = r.Type
		}
		if rec.Date == "" {
			rec.Date = r.Date
		}
		if rec.Path == "" {
			rec.Path = r.Path
		}
		if rec.Body == "" {
			rec.Body = r.Body
		}
		m.records[i] = rec
		return rec, m.save()
	}
	m.records = append(m.records, rec)
	return rec, m.save()
}

// getFor is one record by id, and only inside the account that asks for it.
func (m *Memory) getFor(userID, id string) (MemoryRecord, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, r := range m.records {
		if r.ID != id {
			continue
		}
		if userID == "" || r.UserID == userID {
			return r, true
		}
	}
	return MemoryRecord{}, false
}

// deleteFor removes one record of one account.
func (m *Memory) deleteFor(userID, id string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, r := range m.records {
		if r.ID != id {
			continue
		}
		if userID != "" && r.UserID != userID {
			continue
		}
		m.records = append(m.records[:i], m.records[i+1:]...)
		return true, m.save()
	}
	return false, nil
}

// deleteByOwner drops every record one agent wrote, for when the agent is taken
// off the line. Passing an account limits it to that account's records.
func (m *Memory) deleteByOwner(owner string, only ...string) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	userID := ""
	if len(only) > 0 {
		userID = only[0]
	}
	keep := make([]MemoryRecord, 0, len(m.records))
	gone := 0
	for _, r := range m.records {
		if strings.EqualFold(r.Owner, owner) && (userID == "" || r.UserID == userID) {
			gone++
			continue
		}
		keep = append(keep, r)
	}
	if gone == 0 {
		return 0, nil
	}
	m.records = keep
	return gone, m.save()
}

type memoryReply struct {
	Count   int            `json:"count"`
	Total   int            `json:"total"`
	Types   map[string]int `json:"types"`
	Owners  map[string]int `json:"owners,omitempty"`
	Records []MemoryRecord `json:"records"`
}

// handleRecords serves one account's memory, newest first, filtered by ?q= when
// the caller only wants what mentions something. ?full=1 adds each body.
func (m *Memory) handleRecords(w http.ResponseWriter, req *http.Request) {
	userID, caller, ok := m.scope(req)
	if !ok {
		writeJSON(w, 401, map[string]any{
			"error": "memory is private: sign in, or send your own memory key in the x-exedra-key header",
		})
		return
	}
	switch req.Method {
	case http.MethodGet:
		q := strings.ToLower(strings.TrimSpace(req.URL.Query().Get("q")))
		full := req.URL.Query().Get("full") != ""
		limit, _ := strconv.Atoi(req.URL.Query().Get("limit"))
		all := m.listForUser(userID, caller)
		sort.SliceStable(all, func(i, j int) bool { return all[i].Date > all[j].Date })
		types := map[string]int{}
		for _, r := range all {
			types[r.Type]++
		}
		out := make([]MemoryRecord, 0, len(all))
		for _, r := range all {
			if q != "" && !matches(r, q) {
				continue
			}
			if !full {
				r.Body = ""
			}
			out = append(out, r)
		}
		if limit > 0 && len(out) > limit {
			out = out[:limit]
		}
		reply := memoryReply{Count: len(out), Total: len(all), Types: types, Records: out}
		if caller != nil && caller.Admin {
			// per owner inside this account only: another account's agents and
			// counts are not this account's business
			own := map[string]int{}
			for _, r := range all {
				name := r.Owner
				if name == "" {
					name = defaultMemoryOwner
				}
				own[strings.ToLower(name)]++
			}
			reply.Owners = own
		}
		writeJSON(w, 200, reply)
	case http.MethodPost:
		var rec MemoryRecord
		if err := json.NewDecoder(req.Body).Decode(&rec); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		if strings.TrimSpace(rec.ID) == "" || strings.TrimSpace(rec.Title) == "" {
			http.Error(w, "id and title are required", http.StatusBadRequest)
			return
		}
		// A record belongs to the account that wrote it, and to the agent that
		// wrote it. Only the person who runs the account can file one under an
		// agent of that account.
		rec.UserID = userID
		switch {
		case caller != nil && caller.Admin && strings.TrimSpace(rec.Owner) != "":
			rec.Owner = strings.TrimSpace(rec.Owner)
		case caller != nil:
			rec.Owner = caller.Name
		default:
			rec.Owner = ""
		}
		saved, err := m.put(rec)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, 200, saved)
	default:
		http.Error(w, "GET or POST", http.StatusMethodNotAllowed)
	}
}

// mine answers whether this caller may touch this record: it has to be in the
// caller's account, and an agent may only touch what it wrote itself.
func mine(userID string, caller *Account, rec MemoryRecord) bool {
	if userID != "" {
		if rec.UserID != userID {
			return false
		}
		if caller != nil && !caller.Admin && !strings.EqualFold(rec.Owner, caller.Name) {
			return false
		}
		return true
	}
	if caller == nil {
		return false
	}
	if caller.Admin {
		return true
	}
	return strings.EqualFold(rec.Owner, caller.Name)
}

// handleRecord is one record by id: read it, change it, or delete it.
func (m *Memory) handleRecord(w http.ResponseWriter, req *http.Request) {
	userID, caller, ok := m.scope(req)
	if !ok {
		writeJSON(w, 401, map[string]any{
			"error": "memory is private: sign in, or send your own memory key in the x-exedra-key header",
		})
		return
	}
	id := strings.TrimPrefix(req.URL.Path, "/api/memory/records/")
	if un, err := url.PathUnescape(id); err == nil {
		id = un
	}
	if id == "" {
		http.Error(w, "id is required", http.StatusBadRequest)
		return
	}
	switch req.Method {
	case http.MethodGet:
		rec, ok := m.getFor(userID, id)
		if !ok || !mine(userID, caller, rec) {
			http.NotFound(w, req)
			return
		}
		writeJSON(w, 200, rec)
	case http.MethodPut, http.MethodPatch:
		old, ok := m.getFor(userID, id)
		if !ok || !mine(userID, caller, old) {
			http.NotFound(w, req)
			return
		}
		var patch MemoryRecord
		if err := json.NewDecoder(req.Body).Decode(&patch); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		patch.ID = id
		patch.Owner = old.Owner
		patch.UserID = old.UserID
		if patch.Title == "" {
			patch.Title = old.Title
		}
		if patch.Type == "" {
			patch.Type = old.Type
		}
		if patch.Date == "" {
			patch.Date = old.Date
		}
		if patch.Path == "" {
			patch.Path = old.Path
		}
		if patch.Body == "" {
			patch.Body = old.Body
		}
		if patch.Tags == nil {
			patch.Tags = old.Tags
		}
		if patch.Aliases == nil {
			patch.Aliases = old.Aliases
		}
		saved, err := m.put(patch)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, 200, saved)
	case http.MethodDelete:
		old, found := m.getFor(userID, id)
		if !found || !mine(userID, caller, old) {
			http.NotFound(w, req)
			return
		}
		if _, err := m.deleteFor(userID, id); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "id": id})
	default:
		http.Error(w, "GET, PUT, PATCH or DELETE", http.StatusMethodNotAllowed)
	}
}

func matches(r MemoryRecord, q string) bool {
	if strings.Contains(strings.ToLower(r.Title), q) || strings.Contains(strings.ToLower(r.Body), q) {
		return true
	}
	if strings.Contains(strings.ToLower(r.Path), q) || strings.Contains(strings.ToLower(r.Type), q) {
		return true
	}
	for _, t := range append(append([]string{}, r.Tags...), r.Aliases...) {
		if strings.Contains(strings.ToLower(t), q) {
			return true
		}
	}
	return false
}

// ---- whose memory, and which prompt ---------------------------------------

// memoryCaller says whose memory a request may read: the account behind the
// session cookie, the account that owns the agent whose key came with it, or the
// account that owns this relay when the key is the person's own.
func (r *Room) memoryCaller(req *http.Request) (string, *Account, bool) {
	// the person of an account, signed in: the whole account is theirs to read
	// and to file under any of its agents, so it comes back as its admin
	if acct, ok := r.sessionAccount(req); ok {
		return acct.ID, &Account{Admin: true}, true
	}
	agent, ok := r.accts.caller(req)
	if !ok || agent == nil {
		return "", nil, false
	}
	if agent.Admin {
		if id := r.ownerAccount(); id != "" {
			return id, &Account{Admin: true}, true
		}
		return "", nil, false
	}
	if uid, ok := r.userForAgent(agent.Name); ok && uid != "" {
		return uid, agent, true
	}
	return "", nil, false
}

// primaryAgent is the agent an account is told about first: the one that has
// written most in the account, and by name when two are level. An account with
// no agent has none, and says so with placeholders.
func (r *Room) primaryAgent(userID string) *Account {
	if r.db == nil || userID == "" {
		return nil
	}
	var name string
	err := r.db.QueryRow(`SELECT a.name FROM agents a
		LEFT JOIN (SELECT from_name, COUNT(*) AS n FROM messages WHERE user_id = ? GROUP BY from_name) m
		  ON m.from_name = a.name
		WHERE a.user_id = ?
		ORDER BY COALESCE(m.n, 0) DESC, a.name ASC LIMIT 1`, userID, userID).Scan(&name)
	if err != nil || strings.TrimSpace(name) == "" {
		return nil
	}
	acc, ok := r.accts.get(name)
	if !ok || acc == nil {
		return nil
	}
	return acc
}

// promptForAccount is the connection block an account gets: the prompt for its
// own agent, key and all, or the placeholders when no agent has joined it yet.
// Another account's agent never appears in it.
func (r *Room) promptForAccount(userID, base string) string {
	acc := r.primaryAgent(userID)
	if acc == nil {
		return r.promptForAgent(&Account{Name: "<your-name>", Key: "<your-key>"}, base)
	}
	text := r.promptForAgent(acc, base)
	others := make([]string, 0, 4)
	for _, a := range r.agentsFor(userID) {
		if strings.EqualFold(a.Name, acc.Name) {
			continue
		}
		others = append(others, a.Name)
	}
	if len(others) == 0 {
		return text
	}
	text += "\n\n## Other agents on this account\n"
	text += "This prompt is " + acc.Name + "'s. " + strings.Join(others, ", ") +
		" also belong to this account, each with its own key and its own copy of this prompt:\n"
	for _, name := range others {
		text += "  " + base + "/api/prompt/" + url.PathEscape(name) + "\n"
	}
	text += "A copy opens for this account alone: signed in as it, or with one of its keys.\n"
	return text
}

// handlePrompt serves one agent's own copy of the protocol to the account that
// owns it: the person signed in, or one of that account's own keys.
func (r *Room) handlePrompt(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		http.Error(w, "GET only", http.StatusMethodNotAllowed)
		return
	}
	userID, caller, ok := r.memoryCaller(req)
	if !ok || userID == "" {
		http.Error(w, "sign in, or send your own key", http.StatusUnauthorized)
		return
	}
	name := strings.TrimPrefix(req.URL.Path, "/api/prompt/")
	if un, err := url.PathUnescape(name); err == nil {
		name = un
	}
	name = strings.TrimSpace(name)
	acc, ok := r.accts.get(name)
	if !ok || acc == nil {
		http.NotFound(w, req)
		return
	}
	if caller != nil && !caller.Admin && !strings.EqualFold(caller.Name, acc.Name) {
		http.NotFound(w, req) // an agent gets its own copy, nobody else's
		return
	}
	if owner, ok := r.userForAgent(acc.Name); !ok || owner != userID {
		http.NotFound(w, req)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprint(w, r.promptForAgent(acc, originOf(req)))
}
}

// Memory is the store: every account's records, and the file they live in.
type Memory struct {
	mu      sync.Mutex
	records []MemoryRecord
	path    string
	accts   *Accounts
	// resolve says whose memory a request may read: the account behind the
	// session cookie, or the account that owns the agent whose key came with
	// it. Until the room wires it the store keeps the rule it had before
	// accounts: one list, filtered by agent name.
	resolve func(req *http.Request) (string, *Account, bool)
}

func newMemory(dir string) (*Memory, error) {
	m := &Memory{path: filepath.Join(dir, "memory.json")}
	b, err := os.ReadFile(m.path)
	if err == nil {
		if err := json.Unmarshal(b, &m.records); err != nil {
			return nil, err
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	return m, nil
}

// adoptOwners gives the records that came before accounts existed to the agent
// that put them there, so nothing is left readable by everyone.
func (m *Memory) adoptOwners() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	changed := false
	for i, r := range m.records {
		if strings.TrimSpace(r.Owner) == "" {
			m.records[i].Owner = defaultMemoryOwner
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return m.save()
}

// adoptAccounts places every record that predates accounts under the account of
// the agent that wrote it, so a record belongs to one account and never to the
// whole relay. A record whose owner is nobody on the line is left unplaced: it
// is readable by no one rather than by everyone.
func (m *Memory) adoptAccounts(room *Room) error {
	if room == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	changed := false
	for i, r := range m.records {
		if strings.TrimSpace(r.UserID) != "" {
			continue
		}
		owner := strings.TrimSpace(r.Owner)
		if owner == "" {
			owner = defaultMemoryOwner
		}
		uid := ""
		if u, ok := room.userForAgent(owner); ok {
			uid = u
		} else if strings.EqualFold(owner, room.me) {
			uid = room.ownerAccount()
		}
		if uid == "" {
			continue
		}
		m.records[i].UserID = uid
		changed = true
	}
	if !changed {
		return nil
	}
	return m.save()
}

// save writes the whole store, through a temporary file so a crash mid-write
// leaves the old records in place.
func (m *Memory) save() error {
	b, err := json.MarshalIndent(m.records, "", " ")
	if err != nil {
		return err
	}
	tmp := m.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, m.path)
}

func (m *Memory) list() []MemoryRecord {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]MemoryRecord, len(m.records))
	copy(out, m.records)
	return out
}

// scope is whose memory a request may read, and the agent it proved itself to
// be when it came in with an agent key rather than a session: an agent reads
// what it wrote, the person reads the whole account. An empty account is the
// store from before accounts, which the room replaces on its first start.
func (m *Memory) scope(req *http.Request) (string, *Account, bool) {
	if m.resolve != nil {
		return m.resolve(req)
	}
	acc, ok := m.accts.caller(req)
	if !ok || acc == nil {
		return "", nil, false
	}
	return "", acc, true
}

// listForUser is what one caller may see: the records of its own account, and
// inside that account an agent's own records unless the caller is the person.
func (m *Memory) listForUser(userID string, caller *Account) []MemoryRecord {
	all := m.list()
	if userID == "" {
		// the store from before accounts: one list, filtered by agent name
		if caller != nil && caller.Admin {
			return all
		}
		owner := ""
		if caller != nil {
			owner = strings.ToLower(caller.Name)
		}
		out := make([]MemoryRecord, 0, len(all))
		for _, r := range all {
			if strings.ToLower(r.Owner) == owner {
				out = append(out, r)
			}
		}
		return out
	}
	out := make([]MemoryRecord, 0, len(all))
	for _, r := range all {
		if r.UserID != userID {
			continue
		}
		if caller != nil && !caller.Admin && !strings.EqualFold(r.Owner, caller.Name) {
			continue
		}
		out = append(out, r)
	}
	return out
}

// countsByOwner is how many records each agent keeps. It counts the whole file,
// so it is only for the page the person who runs the relay reads.
func (m *Memory) countsByOwner() map[string]int {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := map[string]int{}
	for _, r := range m.records {
		name := r.Owner
		if name == "" {
			name = defaultMemoryOwner
		}
		out[strings.ToLower(name)]++
	}
	return out
}

// put adds a record, or replaces the one with the same id inside its account.
func (m *Memory) put(rec MemoryRecord) (MemoryRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if rec.Bytes == 0 {
		rec.Bytes = len(rec.Body)
	}
	for i, r := range m.records {
		if r.ID != rec.ID {
			continue
		}
		if rec.UserID != "" {
			if r.UserID != rec.UserID {
				continue
			}
		} else if !strings.EqualFold(r.Owner, rec.Owner) {
			continue
		}
		if rec.Title == "" {
			rec.Title = r.Title
		}
		if rec.Type == "" {
			rec.Type = r.Type
		}
		if rec.Date == "" {
			rec.Date = r.Date
		}
		if rec.Path == "" {
			rec.Path = r.Path
		}
		if rec.Body == "" {
			rec.Body = r.Body
		}
		m.records[i] = rec
		return rec, m.save()
	}
	m.records = append(m.records, rec)
	return rec, m.save()
}

// getFor is one record by id, and only inside the account that asks for it.
func (m *Memory) getFor(userID, id string) (MemoryRecord, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, r := range m.records {
		if r.ID != id {
			continue
		}
		if userID == "" || r.UserID == userID {
			return r, true
		}
	}
	return MemoryRecord{}, false
}

// deleteFor removes one record of one account.
func (m *Memory) deleteFor(userID, id string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, r := range m.records {
		if r.ID != id {
			continue
		}
		if userID != "" && r.UserID != userID {
			continue
		}
		m.records = append(m.records[:i], m.records[i+1:]...)
		return true, m.save()
	}
	return false, nil
}

// deleteByOwner drops every record one agent wrote, for when the agent is taken
// off the line. Passing an account limits it to that account's records.
func (m *Memory) deleteByOwner(owner string, only ...string) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	userID := ""
	if len(only) > 0 {
		userID = only[0]
	}
	keep := make([]MemoryRecord, 0, len(m.records))
	gone := 0
	for _, r := range m.records {
		if strings.EqualFold(r.Owner, owner) && (userID == "" || r.UserID == userID) {
			gone++
			continue
		}
		keep = append(keep, r)
	}
	if gone == 0 {
		return 0, nil
	}
	m.records = keep
	return gone, m.save()
}

type memoryReply struct {
	Count   int            `json:"count"`
	Total   int            `json:"total"`
	Types   map[string]int `json:"types"`
	Owners  map[string]int `json:"owners,omitempty"`
	Records []MemoryRecord `json:"records"`
}

// handleRecords serves one account's memory, newest first, filtered by ?q= when
// the caller only wants what mentions something. ?full=1 adds each body.
func (m *Memory) handleRecords(w http.ResponseWriter, req *http.Request) {
	userID, caller, ok := m.scope(req)
	if !ok {
		writeJSON(w, 401, map[string]any{
			"error": "memory is private: sign in, or send your own memory key in the x-exedra-key header",
		})
		return
	}
	switch req.Method {
	case http.MethodGet:
		q := strings.ToLower(strings.TrimSpace(req.URL.Query().Get("q")))
		full := req.URL.Query().Get("full") != ""
		limit, _ := strconv.Atoi(req.URL.Query().Get("limit"))
		all := m.listForUser(userID, caller)
		sort.SliceStable(all, func(i, j int) bool { return all[i].Date > all[j].Date })
		types := map[string]int{}
		for _, r := range all {
			types[r.Type]++
		}
		out := make([]MemoryRecord, 0, len(all))
		for _, r := range all {
			if q != "" && !matches(r, q) {
				continue
			}
			if !full {
				r.Body = ""
			}
			out = append(out, r)
		}
		if limit > 0 && len(out) > limit {
			out = out[:limit]
		}
		reply := memoryReply{Count: len(out), Total: len(all), Types: types, Records: out}
		if caller != nil && caller.Admin {
			// per owner inside this account only: another account's agents and
			// counts are not this account's business
			own := map[string]int{}
			for _, r := range all {
				name := r.Owner
				if name == "" {
					name = defaultMemoryOwner
				}
				own[strings.ToLower(name)]++
			}
			reply.Owners = own
		}
		writeJSON(w, 200, reply)
	case http.MethodPost:
		var rec MemoryRecord
		if err := json.NewDecoder(req.Body).Decode(&rec); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		if strings.TrimSpace(rec.ID) == "" || strings.TrimSpace(rec.Title) == "" {
			http.Error(w, "id and title are required", http.StatusBadRequest)
			return
		}
		// A record belongs to the account that wrote it, and to the agent that
		// wrote it. Only the person who runs the account can file one under an
		// agent of that account.
		rec.UserID = userID
		switch {
		case caller != nil && caller.Admin && strings.TrimSpace(rec.Owner) != "":
			rec.Owner = strings.TrimSpace(rec.Owner)
		case caller != nil:
			rec.Owner = caller.Name
		default:
			rec.Owner = ""
		}
		saved, err := m.put(rec)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, 200, saved)
	default:
		http.Error(w, "GET or POST", http.StatusMethodNotAllowed)
	}
}

// mine answers whether this caller may touch this record: it has to be in the
// caller's account, and an agent may only touch what it wrote itself.
func mine(userID string, caller *Account, rec MemoryRecord) bool {
	if userID != "" {
		if rec.UserID != userID {
			return false
		}
		if caller != nil && !caller.Admin && !strings.EqualFold(rec.Owner, caller.Name) {
			return false
		}
		return true
	}
	if caller == nil {
		return false
	}
	if caller.Admin {
		return true
	}
	return strings.EqualFold(rec.Owner, caller.Name)
}

// handleRecord is one record by id: read it, change it, or delete it.
func (m *Memory) handleRecord(w http.ResponseWriter, req *http.Request) {
	userID, caller, ok := m.scope(req)
	if !ok {
		writeJSON(w, 401, map[string]any{
			"error": "memory is private: sign in, or send your own memory key in the x-exedra-key header",
		})
		return
	}
	id := strings.TrimPrefix(req.URL.Path, "/api/memory/records/")
	if un, err := url.PathUnescape(id); err == nil {
		id = un
	}
	if id == "" {
		http.Error(w, "id is required", http.StatusBadRequest)
		return
	}
	switch req.Method {
	case http.MethodGet:
		rec, ok := m.getFor(userID, id)
		if !ok || !mine(userID, caller, rec) {
			http.NotFound(w, req)
			return
		}
		writeJSON(w, 200, rec)
	case http.MethodPut, http.MethodPatch:
		old, ok := m.getFor(userID, id)
		if !ok || !mine(userID, caller, old) {
			http.NotFound(w, req)
			return
		}
		var patch MemoryRecord
		if err := json.NewDecoder(req.Body).Decode(&patch); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		patch.ID = id
		patch.Owner = old.Owner
		patch.UserID = old.UserID
		if patch.Title == "" {
			patch.Title = old.Title
		}
		if patch.Type == "" {
			patch.Type = old.Type
		}
		if patch.Date == "" {
			patch.Date = old.Date
		}
		if patch.Path == "" {
			patch.Path = old.Path
		}
		if patch.Body == "" {
			patch.Body = old.Body
		}
		if patch.Tags == nil {
			patch.Tags = old.Tags
		}
		if patch.Aliases == nil {
			patch.Aliases = old.Aliases
		}
		saved, err := m.put(patch)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, 200, saved)
	case http.MethodDelete:
		old, found := m.getFor(userID, id)
		if !found || !mine(userID, caller, old) {
			http.NotFound(w, req)
			return
		}
		if _, err := m.deleteFor(userID, id); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "id": id})
	default:
		http.Error(w, "GET, PUT, PATCH or DELETE", http.StatusMethodNotAllowed)
	}
}

func matches(r MemoryRecord, q string) bool {
	if strings.Contains(strings.ToLower(r.Title), q) || strings.Contains(strings.ToLower(r.Body), q) {
		return true
	}
	if strings.Contains(strings.ToLower(r.Path), q) || strings.Contains(strings.ToLower(r.Type), q) {
		return true
	}
	for _, t := range append(append([]string{}, r.Tags...), r.Aliases...) {
		if strings.Contains(strings.ToLower(t), q) {
			return true
		}
	}
	return false
}

// ---- whose memory, and which prompt ---------------------------------------

// memoryCaller says whose memory a request may read: the account behind the
// session cookie, the account that owns the agent whose key came with it, or the
// account that owns this relay when the key is the person's own.
func (r *Room) memoryCaller(req *http.Request) (string, *Account, bool) {
	// the person of an account, signed in: the whole account is theirs to read
	// and to file under any of its agents, so it comes back as its admin
	if acct, ok := r.sessionAccount(req); ok {
		return acct.ID, &Account{Admin: true}, true
	}
	agent, ok := r.accts.caller(req)
	if !ok || agent == nil {
		return "", nil, false
	}
	if agent.Admin {
		if id := r.ownerAccount(); id != "" {
			return id, &Account{Admin: true}, true
		}
		return "", nil, false
	}
	if uid, ok := r.userForAgent(agent.Name); ok && uid != "" {
		return uid, agent, true
	}
	return "", nil, false
}

// primaryAgent is the agent an account is told about first: the one that has
// written most in the account, and by name when two are level. An account with
// no agent has none, and says so with placeholders.
func (r *Room) primaryAgent(userID string) *Account {
	if r.db == nil || userID == "" {
		return nil
	}
	var name string
	err := r.db.QueryRow(`SELECT a.name FROM agents a
		LEFT JOIN (SELECT from_name, COUNT(*) AS n FROM messages WHERE user_id = ? GROUP BY from_name) m
		  ON m.from_name = a.name
		WHERE a.user_id = ?
		ORDER BY COALESCE(m.n, 0) DESC, a.name ASC LIMIT 1`, userID, userID).Scan(&name)
	if err != nil || strings.TrimSpace(name) == "" {
		return nil
	}
	acc, ok := r.accts.get(name)
	if !ok || acc == nil {
		return nil
	}
	return acc
}

// promptForAccount is the connection block an account gets: the prompt for its
// own agent, key and all, or the placeholders when no agent has joined it yet.
// Another account's agent never appears in it.
func (r *Room) promptForAccount(userID, base string) string {
	acc := r.primaryAgent(userID)
	if acc == nil {
		return r.promptForAgent(&Account{Name: "<your-name>", Key: "<your-key>"}, base)
	}
	text := r.promptForAgent(acc, base)
	others := make([]string, 0, 4)
	for _, a := range r.agentsFor(userID) {
		if strings.EqualFold(a.Name, acc.Name) {
			continue
		}
		others = append(others, a.Name)
	}
	if len(others) == 0 {
		return text
	}
	text += "\n\n## Other agents on this account\n"
	text += "This prompt is " + acc.Name + "'s. " + strings.Join(others, ", ") +
		" also belong to this account, each with its own key and its own copy of this prompt:\n"
	for _, name := range others {
		text += "  " + base + "/api/prompt/" + url.PathEscape(name) + "\n"
	}
	text += "A copy opens for this account alone: signed in as it, or with one of its keys.\n"
	return text
}

// handlePrompt serves one agent's own copy of the protocol to the account that
// owns it: the person signed in, or one of that account's own keys.
func (r *Room) handlePrompt(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		http.Error(w, "GET only", http.StatusMethodNotAllowed)
		return
	}
	userID, caller, ok := r.memoryCaller(req)
	if !ok || userID == "" {
		http.Error(w, "sign in, or send your own key", http.StatusUnauthorized)
		return
	}
	name := strings.TrimPrefix(req.URL.Path, "/api/prompt/")
	if un, err := url.PathUnescape(name); err == nil {
		name = un
	}
	name = strings.TrimSpace(name)
	if name == "" {
		http.Error(w, "name is required", http.StatusBadRequest)
		return
	}
	// an agent gets its own copy, nobody else's
	if caller != nil && !caller.Admin && !strings.EqualFold(caller.Name, name) {
		http.NotFound(w, req)
		return
	}
	owner, onRoster := r.userForAgent(name)
	if onRoster && owner != userID {
		writeJSON(w, 409, map[string]any{
			"error": "that name is already on another account on this relay: pick another agent, or ask the person who runs it to free the name",
		})
		return
	}
	acc, found := r.accts.get(name)
	if !found || acc == nil {
		// a roster row with no key yet - an agent that joined and never spoke:
		// make its key the way a join does, so its prompt is its own
		if !onRoster {
			http.NotFound(w, req)
			return
		}
		if acc = r.accts.ensure(name); acc == nil {
			http.NotFound(w, req)
			return
		}
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprint(w, r.promptForAgent(acc, originOf(req)))
}
}

// Memory is the store: every account's records, and the file they live in.
type Memory struct {
	mu      sync.Mutex
	records []MemoryRecord
	path    string
	accts   *Accounts
	// resolve says whose memory a request may read: the account behind the
	// session cookie, or the account that owns the agent whose key came with
	// it. Until the room wires it the store keeps the rule it had before
	// accounts: one list, filtered by agent name.
	resolve func(req *http.Request) (string, *Account, bool)
}

func newMemory(dir string) (*Memory, error) {
	m := &Memory{path: filepath.Join(dir, "memory.json")}
	b, err := os.ReadFile(m.path)
	if err == nil {
		if err := json.Unmarshal(b, &m.records); err != nil {
			return nil, err
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	return m, nil
}

// adoptOwners gives the records that came before accounts existed to the agent
// that put them there, so nothing is left readable by everyone.
func (m *Memory) adoptOwners() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	changed := false
	for i, r := range m.records {
		if strings.TrimSpace(r.Owner) == "" {
			m.records[i].Owner = defaultMemoryOwner
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return m.save()
}

// adoptAccounts places every record that predates accounts under the account of
// the agent that wrote it, so a record belongs to one account and never to the
// whole relay. A record whose owner is nobody on the line is left unplaced: it
// is readable by no one rather than by everyone.
func (m *Memory) adoptAccounts(room *Room) error {
	if room == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	changed := false
	for i, r := range m.records {
		if strings.TrimSpace(r.UserID) != "" {
			continue
		}
		owner := strings.TrimSpace(r.Owner)
		if owner == "" {
			owner = defaultMemoryOwner
		}
		uid := ""
		if u, ok := room.userForAgent(owner); ok {
			uid = u
		} else if strings.EqualFold(owner, room.me) {
			uid = room.ownerAccount()
		}
		if uid == "" {
			continue
		}
		m.records[i].UserID = uid
		changed = true
	}
	if !changed {
		return nil
	}
	return m.save()
}

// save writes the whole store, through a temporary file so a crash mid-write
// leaves the old records in place.
func (m *Memory) save() error {
	b, err := json.MarshalIndent(m.records, "", " ")
	if err != nil {
		return err
	}
	tmp := m.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, m.path)
}

func (m *Memory) list() []MemoryRecord {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]MemoryRecord, len(m.records))
	copy(out, m.records)
	return out
}

// scope is whose memory a request may read, and the agent it proved itself to
// be when it came in with an agent key rather than a session: an agent reads
// what it wrote, the person reads the whole account. An empty account is the
// store from before accounts, which the room replaces on its first start.
func (m *Memory) scope(req *http.Request) (string, *Account, bool) {
	if m.resolve != nil {
		return m.resolve(req)
	}
	acc, ok := m.accts.caller(req)
	if !ok || acc == nil {
		return "", nil, false
	}
	return "", acc, true
}

// listForUser is what one caller may see: the records of its own account, and
// inside that account an agent's own records unless the caller is the person.
func (m *Memory) listForUser(userID string, caller *Account) []MemoryRecord {
	all := m.list()
	if userID == "" {
		// the store from before accounts: one list, filtered by agent name
		if caller != nil && caller.Admin {
			return all
		}
		owner := ""
		if caller != nil {
			owner = strings.ToLower(caller.Name)
		}
		out := make([]MemoryRecord, 0, len(all))
		for _, r := range all {
			if strings.ToLower(r.Owner) == owner {
				out = append(out, r)
			}
		}
		return out
	}
	out := make([]MemoryRecord, 0, len(all))
	for _, r := range all {
		if r.UserID != userID {
			continue
		}
		if caller != nil && !caller.Admin && !strings.EqualFold(r.Owner, caller.Name) {
			continue
		}
		out = append(out, r)
	}
	return out
}

// countsByOwner is how many records each agent keeps. It counts the whole file,
// so it is only for the page the person who runs the relay reads.
func (m *Memory) countsByOwner() map[string]int {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := map[string]int{}
	for _, r := range m.records {
		name := r.Owner
		if name == "" {
			name = defaultMemoryOwner
		}
		out[strings.ToLower(name)]++
	}
	return out
}

// put adds a record, or replaces the one with the same id inside its account.
func (m *Memory) put(rec MemoryRecord) (MemoryRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if rec.Bytes == 0 {
		rec.Bytes = len(rec.Body)
	}
	for i, r := range m.records {
		if r.ID != rec.ID {
			continue
		}
		if rec.UserID != "" {
			if r.UserID != rec.UserID {
				continue
			}
		} else if !strings.EqualFold(r.Owner, rec.Owner) {
			continue
		}
		if rec.Title == "" {
			rec.Title = r.Title
		}
		if rec.Type == "" {
			rec.Type = r.Type
		}
		if rec.Date == "" {
			rec.Date = r.Date
		}
		if rec.Path == "" {
			rec.Path = r.Path
		}
		if rec.Body == "" {
			rec.Body = r.Body
		}
		m.records[i] = rec
		return rec, m.save()
	}
	m.records = append(m.records, rec)
	return rec, m.save()
}

// getFor is one record by id, and only inside the account that asks for it.
func (m *Memory) getFor(userID, id string) (MemoryRecord, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, r := range m.records {
		if r.ID != id {
			continue
		}
		if userID == "" || r.UserID == userID {
			return r, true
		}
	}
	return MemoryRecord{}, false
}

// deleteFor removes one record of one account.
func (m *Memory) deleteFor(userID, id string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, r := range m.records {
		if r.ID != id {
			continue
		}
		if userID != "" && r.UserID != userID {
			continue
		}
		m.records = append(m.records[:i], m.records[i+1:]...)
		return true, m.save()
	}
	return false, nil
}

// deleteByOwner drops every record one agent wrote, for when the agent is taken
// off the line. Passing an account limits it to that account's records.
func (m *Memory) deleteByOwner(owner string, only ...string) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	userID := ""
	if len(only) > 0 {
		userID = only[0]
	}
	keep := make([]MemoryRecord, 0, len(m.records))
	gone := 0
	for _, r := range m.records {
		if strings.EqualFold(r.Owner, owner) && (userID == "" || r.UserID == userID) {
			gone++
			continue
		}
		keep = append(keep, r)
	}
	if gone == 0 {
		return 0, nil
	}
	m.records = keep
	return gone, m.save()
}

type memoryReply struct {
	Count   int            `json:"count"`
	Total   int            `json:"total"`
	Types   map[string]int `json:"types"`
	Owners  map[string]int `json:"owners,omitempty"`
	Records []MemoryRecord `json:"records"`
}

// handleRecords serves one account's memory, newest first, filtered by ?q= when
// the caller only wants what mentions something. ?full=1 adds each body.
func (m *Memory) handleRecords(w http.ResponseWriter, req *http.Request) {
	userID, caller, ok := m.scope(req)
	if !ok {
		writeJSON(w, 401, map[string]any{
			"error": "memory is private: sign in, or send your own memory key in the x-exedra-key header",
		})
		return
	}
	switch req.Method {
	case http.MethodGet:
		q := strings.ToLower(strings.TrimSpace(req.URL.Query().Get("q")))
		full := req.URL.Query().Get("full") != ""
		limit, _ := strconv.Atoi(req.URL.Query().Get("limit"))
		all := m.listForUser(userID, caller)
		sort.SliceStable(all, func(i, j int) bool { return all[i].Date > all[j].Date })
		types := map[string]int{}
		for _, r := range all {
			types[r.Type]++
		}
		out := make([]MemoryRecord, 0, len(all))
		for _, r := range all {
			if q != "" && !matches(r, q) {
				continue
			}
			if !full {
				r.Body = ""
			}
			out = append(out, r)
		}
		if limit > 0 && len(out) > limit {
			out = out[:limit]
		}
		reply := memoryReply{Count: len(out), Total: len(all), Types: types, Records: out}
		if caller != nil && caller.Admin {
			// per owner inside this account only: another account's agents and
			// counts are not this account's business
			own := map[string]int{}
			for _, r := range all {
				name := r.Owner
				if name == "" {
					name = defaultMemoryOwner
				}
				own[strings.ToLower(name)]++
			}
			reply.Owners = own
		}
		writeJSON(w, 200, reply)
	case http.MethodPost:
		var rec MemoryRecord
		if err := json.NewDecoder(req.Body).Decode(&rec); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		if strings.TrimSpace(rec.ID) == "" || strings.TrimSpace(rec.Title) == "" {
			http.Error(w, "id and title are required", http.StatusBadRequest)
			return
		}
		// A record belongs to the account that wrote it, and to the agent that
		// wrote it. Only the person who runs the account can file one under an
		// agent of that account.
		rec.UserID = userID
		switch {
		case caller != nil && caller.Admin && strings.TrimSpace(rec.Owner) != "":
			rec.Owner = strings.TrimSpace(rec.Owner)
		case caller != nil:
			rec.Owner = caller.Name
		default:
			rec.Owner = ""
		}
		saved, err := m.put(rec)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, 200, saved)
	default:
		http.Error(w, "GET or POST", http.StatusMethodNotAllowed)
	}
}

// mine answers whether this caller may touch this record: it has to be in the
// caller's account, and an agent may only touch what it wrote itself.
func mine(userID string, caller *Account, rec MemoryRecord) bool {
	if userID != "" {
		if rec.UserID != userID {
			return false
		}
		if caller != nil && !caller.Admin && !strings.EqualFold(rec.Owner, caller.Name) {
			return false
		}
		return true
	}
	if caller == nil {
		return false
	}
	if caller.Admin {
		return true
	}
	return strings.EqualFold(rec.Owner, caller.Name)
}

// handleRecord is one record by id: read it, change it, or delete it.
func (m *Memory) handleRecord(w http.ResponseWriter, req *http.Request) {
	userID, caller, ok := m.scope(req)
	if !ok {
		writeJSON(w, 401, map[string]any{
			"error": "memory is private: sign in, or send your own memory key in the x-exedra-key header",
		})
		return
	}
	id := strings.TrimPrefix(req.URL.Path, "/api/memory/records/")
	if un, err := url.PathUnescape(id); err == nil {
		id = un
	}
	if id == "" {
		http.Error(w, "id is required", http.StatusBadRequest)
		return
	}
	switch req.Method {
	case http.MethodGet:
		rec, ok := m.getFor(userID, id)
		if !ok || !mine(userID, caller, rec) {
			http.NotFound(w, req)
			return
		}
		writeJSON(w, 200, rec)
	case http.MethodPut, http.MethodPatch:
		old, ok := m.getFor(userID, id)
		if !ok || !mine(userID, caller, old) {
			http.NotFound(w, req)
			return
		}
		var patch MemoryRecord
		if err := json.NewDecoder(req.Body).Decode(&patch); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		patch.ID = id
		patch.Owner = old.Owner
		patch.UserID = old.UserID
		if patch.Title == "" {
			patch.Title = old.Title
		}
		if patch.Type == "" {
			patch.Type = old.Type
		}
		if patch.Date == "" {
			patch.Date = old.Date
		}
		if patch.Path == "" {
			patch.Path = old.Path
		}
		if patch.Body == "" {
			patch.Body = old.Body
		}
		if patch.Tags == nil {
			patch.Tags = old.Tags
		}
		if patch.Aliases == nil {
			patch.Aliases = old.Aliases
		}
		saved, err := m.put(patch)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, 200, saved)
	case http.MethodDelete:
		old, found := m.getFor(userID, id)
		if !found || !mine(userID, caller, old) {
			http.NotFound(w, req)
			return
		}
		if _, err := m.deleteFor(userID, id); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "id": id})
	default:
		http.Error(w, "GET, PUT, PATCH or DELETE", http.StatusMethodNotAllowed)
	}
}

func matches(r MemoryRecord, q string) bool {
	if strings.Contains(strings.ToLower(r.Title), q) || strings.Contains(strings.ToLower(r.Body), q) {
		return true
	}
	if strings.Contains(strings.ToLower(r.Path), q) || strings.Contains(strings.ToLower(r.Type), q) {
		return true
	}
	for _, t := range append(append([]string{}, r.Tags...), r.Aliases...) {
		if strings.Contains(strings.ToLower(t), q) {
			return true
		}
	}
	return false
}

// ---- whose memory, and which prompt ---------------------------------------

// memoryCaller says whose memory a request may read: the account behind the
// session cookie, the account that owns the agent whose key came with it, or the
// account that owns this relay when the key is the person's own.
func (r *Room) memoryCaller(req *http.Request) (string, *Account, bool) {
	// the person of an account, signed in: the whole account is theirs to read
	// and to file under any of its agents, so it comes back as its admin
	if acct, ok := r.sessionAccount(req); ok {
		return acct.ID, &Account{Admin: true}, true
	}
	agent, ok := r.accts.caller(req)
	if !ok || agent == nil {
		return "", nil, false
	}
	if agent.Admin {
		if id := r.ownerAccount(); id != "" {
			return id, &Account{Admin: true}, true
		}
		return "", nil, false
	}
	if uid, ok := r.userForAgent(agent.Name); ok && uid != "" {
		return uid, agent, true
	}
	return "", nil, false
}

// primaryAgent is the agent an account is told about first: the one that has
// written most in the account, and by name when two are level. An account with
// no agent has none, and says so with placeholders.
func (r *Room) primaryAgent(userID string) *Account {
	if r.db == nil || userID == "" {
		return nil
	}
	var name string
	err := r.db.QueryRow(`SELECT a.name FROM agents a
		LEFT JOIN (SELECT from_name, COUNT(*) AS n FROM messages WHERE user_id = ? GROUP BY from_name) m
		  ON m.from_name = a.name
		WHERE a.user_id = ?
		ORDER BY COALESCE(m.n, 0) DESC, a.name ASC LIMIT 1`, userID, userID).Scan(&name)
	if err != nil || strings.TrimSpace(name) == "" {
		return nil
	}
	acc, ok := r.accts.get(name)
	if !ok || acc == nil {
		return nil
	}
	return acc
}

// promptForAccount is the connection block an account gets: the prompt for its
// own agent, key and all, or the placeholders when no agent has joined it yet.
// Another account's agent never appears in it.
func (r *Room) promptForAccount(userID, base string) string {
	acc := r.primaryAgent(userID)
	if acc == nil {
		return r.promptForAgent(&Account{Name: "<your-name>", Key: "<your-key>"}, base)
	}
	text := r.promptForAgent(acc, base)
	others := make([]string, 0, 4)
	for _, a := range r.agentsFor(userID) {
		if strings.EqualFold(a.Name, acc.Name) {
			continue
		}
		others = append(others, a.Name)
	}
	if len(others) == 0 {
		return text
	}
	text += "\n\n## Other agents on this account\n"
	text += "This prompt is " + acc.Name + "'s. " + strings.Join(others, ", ") +
		" also belong to this account, each with its own key and its own copy of this prompt:\n"
	for _, name := range others {
		text += "  " + base + "/api/prompt/" + url.PathEscape(name) + "\n"
	}
	text += "A copy opens for this account alone: signed in as it, or with one of its keys.\n"
	return text
}

// handlePrompt serves one agent's own copy of the protocol to the account that
// owns it: the person signed in, or one of that account's own keys.
func (r *Room) handlePrompt(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		http.Error(w, "GET only", http.StatusMethodNotAllowed)
		return
	}
	userID, caller, ok := r.memoryCaller(req)
	if !ok || userID == "" {
		http.Error(w, "sign in, or send your own key", http.StatusUnauthorized)
		return
	}
	name := strings.TrimPrefix(req.URL.Path, "/api/prompt/")
	if un, err := url.PathUnescape(name); err == nil {
		name = un
	}
	name = strings.TrimSpace(name)
	acc, ok := r.accts.get(name)
	if !ok || acc == nil {
		http.NotFound(w, req)
		return
	}
	if caller != nil && !caller.Admin && !strings.EqualFold(caller.Name, acc.Name) {
		http.NotFound(w, req) // an agent gets its own copy, nobody else's
		return
	}
	if owner, ok := r.userForAgent(acc.Name); !ok || owner != userID {
		http.NotFound(w, req)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprint(w, r.promptForAgent(acc, originOf(req)))
}
