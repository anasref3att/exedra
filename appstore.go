package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// AppStore is the shared state the full interface keeps beside the room:
// agents, memories, projects, threads, workflows and settings. The relay is the
// only writer, so two browsers opened on it always agree.
type AppStore struct {
	mu   sync.Mutex
	dir  string
	path string
	doc  map[string]any
	// one document per account: the file on disk is the first account's, every
	// other account gets its own file beside it
	docs    map[string]map[string]any
	ownerID string
	// cur is the document the current request works on, and curUser its owner
	cur     map[string]any
	curUser string
	// onProjects tells the room the projects document changed, so a box ticked
	// by hand moves a run along the same way an agent's marker does
	onProjects func(id string)
	// onRoster says whether a name is an agent this account has, so a project
	// cannot be given a leader or a worker that is not on the roster.
	onRoster func(userID, name string) bool
}

func newAppStore(dir string) (*AppStore, error) {
	a := &AppStore{path: filepath.Join(dir, "app.json"), doc: map[string]any{}, docs: map[string]map[string]any{}, dir: dir}
	b, err := os.ReadFile(a.path)
	if err == nil {
		if err := json.Unmarshal(b, &a.doc); err != nil {
			return nil, err
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	if _, ok := a.doc["revision"]; !ok {
		a.doc["revision"] = float64(0)
	}
	return a, nil
}

// setOwner names the account that owns the document that was here before
// accounts existed. It is the account that claimed the relay, and it is set
// before the relay answers a single request: whoever opens the page first must
// not be able to take the person's document by being first.
func (a *AppStore) setOwner(userID string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return
	}
	a.ownerID = userID
	delete(a.docs, userID)
}

// docFor is the document one account reads and writes. The first account takes
// the file that was here before accounts; anyone else starts empty.
func (a *AppStore) use(userID string) map[string]any {
	d := a.docFor(userID)
	a.cur = d
	a.curUser = userID
	return d
}

func (a *AppStore) docFor(userID string) map[string]any {
	if d, ok := a.docs[userID]; ok {
		return d
	}
	if a.ownerID == "" {
		a.ownerID = userID
	}
	d := map[string]any{"revision": float64(0)}
	if userID == a.ownerID {
		d = a.doc
	} else if b, err := os.ReadFile(filepath.Join(a.dir, "app-"+userID+".json")); err == nil {
		var loaded map[string]any
		if json.Unmarshal(b, &loaded) == nil {
			d = loaded
		}
	}
	if _, ok := d["revision"]; !ok {
		d["revision"] = float64(0)
	}
	a.docs[userID] = d
	return d
}

func (a *AppStore) saveDoc(userID string) error {
	d := a.docs[userID]
	b, err := json.Marshal(d)
	if err != nil {
		return err
	}
	path := a.path
	if userID != a.ownerID {
		path = filepath.Join(a.dir, "app-"+userID+".json")
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (a *AppStore) save() error {
	if a.cur != nil && a.curUser != "" {
		return a.saveDoc(a.curUser)
	}
	b, err := json.Marshal(a.doc)
	if err != nil {
		return err
	}
	tmp := a.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, a.path)
}

func (a *AppStore) revision() int {
	doc := a.doc
	if a.cur != nil {
		doc = a.cur
	}
	if f, ok := doc["revision"].(float64); ok {
		return int(f)
	}
	return 0
}

func (a *AppStore) bump() int {
	n := a.revision() + 1
	if a.cur != nil {
		a.cur["revision"] = float64(n)
		return n
	}
	a.doc["revision"] = float64(n)
	return n
}

func (a *AppStore) collection(name string) []any {
	doc := a.doc
	if a.cur != nil {
		doc = a.cur
	}
	if v, ok := doc[name].([]any); ok {
		return v
	}
	return []any{}
}

// handleApp is the whole document: read it, or replace it in one call.
func (a *AppStore) handleApp(userID string, w http.ResponseWriter, req *http.Request) {
	switch req.Method {
	case http.MethodGet:
		a.mu.Lock()
		defer a.mu.Unlock()
		a.use(userID)
		ensureDocProjects(a.cur)
		writeJSON(w, 200, a.cur)
	case http.MethodPut, http.MethodPost:
		var doc map[string]any
		if err := json.NewDecoder(req.Body).Decode(&doc); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		if msg := a.checkDocProjects(userID, doc); refuseProjectPeople(w, msg) {
			return
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		a.use(userID)
		ensureDocProjects(doc)
		if _, ok := doc["revision"]; !ok {
			doc["revision"] = a.revision()
		}
		a.cur = doc
		a.docs[userID] = doc
		rev := a.bump()
		if err := a.save(); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		if a.onProjects != nil {
			go a.onProjects("")
		}
		writeJSON(w, 200, map[string]any{"ok": true, "revision": rev})
	default:
		http.Error(w, "GET or PUT", http.StatusMethodNotAllowed)
	}
}

// handleCollection is one list inside the document: projects, workflows,
// threads, agents or memories. POST adds, PATCH merges, DELETE removes.
func (a *AppStore) handleCollection(userID string, w http.ResponseWriter, req *http.Request) {
	rest := strings.TrimPrefix(req.URL.Path, "/api/app/")
	name, id, _ := strings.Cut(rest, "/")
	if name == "" {
		http.Error(w, "collection is required", http.StatusBadRequest)
		return
	}

	if id == "" && req.Method == http.MethodGet {
		a.mu.Lock()
		defer a.mu.Unlock()
		a.use(userID)
		items := a.collection(name)
		ensureProjectsPeople(name, items)
		writeJSON(w, 200, map[string]any{
			"revision":   a.revision(),
			"collection": name,
			"items":      items,
		})
		return
	}

	if req.Method == http.MethodPost && id == "" {
		var item map[string]any
		if err := json.NewDecoder(req.Body).Decode(&item); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		newID, _ := item["id"].(string)
		if strings.TrimSpace(newID) == "" {
			http.Error(w, "id is required", http.StatusBadRequest)
			return
		}
		if msg := a.checkProjectPeople(userID, item); refuseProjectPeople(w, msg) {
			return
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		a.use(userID)
		ensureProjectPeople(item)
		items := a.collection(name)
		replaced := false
		for i, it := range items {
			if m, ok := it.(map[string]any); ok {
				if got, _ := m["id"].(string); got == newID {
					items[i] = item
					replaced = true
				}
			}
		}
		if !replaced {
			items = append(items, item)
		}
		if a.cur != nil {
			a.cur[name] = items
		} else {
			a.doc[name] = items
		}
		rev := a.bump()
		if err := a.save(); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, 201, map[string]any{"ok": true, "revision": rev, "item": item})
		return
	}

	if id == "" {
		http.Error(w, "id is required", http.StatusBadRequest)
		return
	}

	a.mu.Lock()
	defer a.mu.Unlock()
	a.use(userID)
	items := a.collection(name)
	idx := -1
	for i, it := range items {
		if m, ok := it.(map[string]any); ok {
			if got, _ := m["id"].(string); got == id {
				idx = i
			}
		}
	}

	switch req.Method {
	case http.MethodGet:
		if idx < 0 {
			http.NotFound(w, req)
			return
		}
		if m, ok := items[idx].(map[string]any); ok {
			ensureProjectPeople(m)
		}
		writeJSON(w, 200, items[idx])
	case http.MethodPatch, http.MethodPut:
		if idx < 0 {
			http.NotFound(w, req)
			return
		}
		var patch map[string]any
		if err := json.NewDecoder(req.Body).Decode(&patch); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		cur, _ := items[idx].(map[string]any)
		merged := map[string]any{}
		for k, v := range cur {
			merged[k] = v
		}
		for k, v := range patch {
			if k == "id" {
				continue
			}
			merged[k] = v
		}
		merged["id"] = id
		if msg := a.checkProjectPeople(userID, merged); refuseProjectPeople(w, msg) {
			return
		}
		ensureProjectPeople(merged)
		items[idx] = merged
		if a.cur != nil {
			a.cur[name] = items
		} else {
			a.doc[name] = items
		}
		rev := a.bump()
		if err := a.save(); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "revision": rev, "item": merged})
	case http.MethodDelete:
		if idx < 0 {
			http.NotFound(w, req)
			return
		}
		a.doc[name] = append(items[:idx], items[idx+1:]...)
		rev := a.bump()
		if err := a.save(); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "revision": rev, "deleted": id})
	default:
		http.Error(w, "GET, POST, PATCH or DELETE", http.StatusMethodNotAllowed)
	}
}
