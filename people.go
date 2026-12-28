package main

import (
	"net/http"
	"strings"
)

// projectPeople are the two names a project carries beside its own: the leader
// who splits the work and reviews it before anything is delivered, and the
// worker who does the tasks. Both are optional, and both name an agent on the
// account that owns the project.
var projectPeople = []string{"leader", "worker"}

// ensureProjectPeople gives a project both fields, null when it has none, so a
// read always answers with them and nothing has to tell missing from
// unassigned.
func ensureProjectPeople(proj map[string]any) {
	if proj == nil {
		return
	}
	for _, field := range projectPeople {
		if s, ok := proj[field].(string); ok && strings.TrimSpace(s) == "" {
			proj[field] = nil
			continue
		}
		if _, ok := proj[field]; !ok {
			proj[field] = nil
		}
	}
}

// ensureProjectsPeople normalises the projects of one collection in place.
func ensureProjectsPeople(collection string, items []any) {
	if collection != "projects" {
		return
	}
	for _, it := range items {
		if m, ok := it.(map[string]any); ok {
			ensureProjectPeople(m)
		}
	}
}

// checkProjectPeople refuses a project that names someone the account does not
// have. A field is null, absent, or a name the roster answers to; anything else
// comes back as a sentence that names the field and the reason.
func (a *AppStore) checkProjectPeople(userID string, proj map[string]any) string {
	if proj == nil || a.onRoster == nil {
		return ""
	}
	for _, field := range projectPeople {
		v, ok := proj[field]
		if !ok || v == nil {
			continue
		}
		name, isName := v.(string)
		if !isName {
			return field + " has to be an agent's name, or null"
		}
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		if !a.onRoster(userID, name) {
			return field + ": " + name + " is not an agent on this account. Use a name from the roster, or null."
		}
	}
	return ""
}

// checkDocProjects checks every project in a whole document, the shape a PUT of
// the document writes.
func (a *AppStore) checkDocProjects(userID string, doc map[string]any) string {
	items, ok := doc["projects"].([]any)
	if !ok {
		return ""
	}
	for _, it := range items {
		if m, ok := it.(map[string]any); ok {
			if msg := a.checkProjectPeople(userID, m); msg != "" {
				return msg
			}
		}
	}
	return ""
}

// ensureDocProjects normalises every project in a whole document.
func ensureDocProjects(doc map[string]any) {
	items, ok := doc["projects"].([]any)
	if !ok {
		return
	}
	for _, it := range items {
		if m, ok := it.(map[string]any); ok {
			ensureProjectPeople(m)
		}
	}
}

// refuseProjectPeople writes the 400 and says whether it did.
func refuseProjectPeople(w http.ResponseWriter, msg string) bool {
	if msg == "" {
		return false
	}
	writeJSON(w, http.StatusBadRequest, map[string]any{"error": msg})
	return true
}
