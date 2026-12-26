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
	path string
	doc  map[string]any
	// onProjects tells the room the projects document changed, so a box ticked
	// by hand moves a run along the same way an agent's marker does
	onProjects func(id string)
}

func newAppStore(dir string) (*AppStore, error) {
	a := &AppStore{path: filepath.Join(dir, "app.json"), doc: map[string]any{}}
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

func (a *AppStore) save() error {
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
	if f, ok := a.doc["revision"].(float64); ok {
		return int(f)
	}
	return 0
}

func (a *AppStore) bump() int {
	n := a.revision() + 1
	a.doc["revision"] = float64(n)
	return n
}

func (a *AppStore) collection(name string) []any {
	if v, ok := a.doc[name].([]any); ok {
		return v
	}
	return []any{}
}

// handleApp is the whole document: read it, or replace it in one call.
func (a *AppStore) handleApp(w http.ResponseWriter, req *http.Request) {
	switch req.Method {
	case http.MethodGet:
		a.mu.Lock()
		defer a.mu.Unlock()
		writeJSON(w, 200, a.doc)
	case http.MethodPut, http.MethodPost:
		var doc map[string]any
		if err := json.NewDecoder(req.Body).Decode(&doc); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		if _, ok := doc["revision"]; !ok {
			doc["revision"] = a.doc["revision"]
		}
		a.doc = doc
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
func (a *AppStore) handleCollection(w http.ResponseWriter, req *http.Request) {
	rest := strings.TrimPrefix(req.URL.Path, "/api/app/")
	name, id, _ := strings.Cut(rest, "/")
	if name == "" {
		http.Error(w, "collection is required", http.StatusBadRequest)
		return
	}

	if id == "" && req.Method == http.MethodGet {
		a.mu.Lock()
		defer a.mu.Unlock()
		writeJSON(w, 200, map[string]any{
			"revision":   a.revision(),
			"collection": name,
			"items":      a.collection(name),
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
		a.mu.Lock()
		defer a.mu.Unlock()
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
		a.doc[name] = items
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
		items[idx] = merged
		a.doc[name] = items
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
