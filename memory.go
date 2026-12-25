package main

import (
	"encoding/json"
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
// Owner is the account the record belongs to. No other account can read it.
type MemoryRecord struct {
	ID      string   `json:"id"`
	Owner   string   `json:"owner,omitempty"`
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

// listFor is what one caller may see: everything when they run the room, their
// own records otherwise.
func (m *Memory) listFor(caller *Account) []MemoryRecord {
	all := m.list()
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

// countsByOwner is how many records each account keeps.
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

// put adds a record, or replaces the one with the same id inside its owner.
func (m *Memory) put(rec MemoryRecord) (MemoryRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if rec.Bytes == 0 {
		rec.Bytes = len(rec.Body)
	}
	for i, r := range m.records {
		if r.ID == rec.ID && strings.EqualFold(r.Owner, rec.Owner) {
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
	}
	m.records = append(m.records, rec)
	return rec, m.save()
}

func (m *Memory) get(id string) (MemoryRecord, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, r := range m.records {
		if r.ID == id {
			return r, true
		}
	}
	return MemoryRecord{}, false
}

func (m *Memory) delete(id string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, r := range m.records {
		if r.ID == id {
			m.records = append(m.records[:i], m.records[i+1:]...)
			return true, m.save()
		}
	}
	return false, nil
}

// deleteByOwner drops every record one account keeps, for when the account is
// taken off the line.
func (m *Memory) deleteByOwner(owner string) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	keep := make([]MemoryRecord, 0, len(m.records))
	gone := 0
	for _, r := range m.records {
		if strings.EqualFold(r.Owner, owner) {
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
	caller, ok := m.accts.caller(req)
	if !ok {
		writeJSON(w, 401, map[string]any{
			"error": "memory is private: send your own memory key in the x-exedra-key header",
		})
		return
	}
	switch req.Method {
	case http.MethodGet:
		q := strings.ToLower(strings.TrimSpace(req.URL.Query().Get("q")))
		full := req.URL.Query().Get("full") != ""
		limit, _ := strconv.Atoi(req.URL.Query().Get("limit"))
		all := m.listFor(caller)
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
		if caller.Admin {
			reply.Owners = m.countsByOwner()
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
		// A record belongs to whoever wrote it. Only the person who runs the
		// room can write one for somebody else.
		if caller.Admin && strings.TrimSpace(rec.Owner) != "" {
			rec.Owner = strings.TrimSpace(rec.Owner)
		} else {
			rec.Owner = caller.Name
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

// mine answers whether this caller may touch this record.
func mine(caller *Account, rec MemoryRecord) bool {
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
	caller, ok := m.accts.caller(req)
	if !ok {
		writeJSON(w, 401, map[string]any{
			"error": "memory is private: send your own memory key in the x-exedra-key header",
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
		rec, ok := m.get(id)
		if !ok || !mine(caller, rec) {
			http.NotFound(w, req)
			return
		}
		writeJSON(w, 200, rec)
	case http.MethodPut, http.MethodPatch:
		old, ok := m.get(id)
		if !ok || !mine(caller, old) {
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
		old, found := m.get(id)
		if !found || !mine(caller, old) {
			http.NotFound(w, req)
			return
		}
		if _, err := m.delete(id); err != nil {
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
