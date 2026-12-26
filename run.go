package main

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// handleWorkflowRun runs one workflow for real. Every step becomes a message to
// the agent that owns it, and the message ids are kept on the workflow, so a run
// can be checked against what the agents actually answered.
func (r *Room) handleWorkflowRun(w http.ResponseWriter, req *http.Request) {
	rest := strings.TrimPrefix(req.URL.Path, "/api/app/workflows/")
	id, tail, _ := strings.Cut(rest, "/")
	if un, err := url.PathUnescape(id); err == nil {
		id = un
	}
	id = strings.TrimSpace(id)
	if tail != "run" {
		// the workflows document belongs to the account that owns the relay
		r.withAccount(r.app.handleCollection)(w, req)
		return
	}
	if req.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	acc, ok := r.accts.caller(req)
	if !ok {
		writeJSON(w, 401, map[string]any{"error": "running a workflow needs x-exedra-key, the key of the account that runs it"})
		return
	}
	r.app.mu.Lock()
	var wf map[string]any
	for _, it := range r.app.collection("workflows") {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		if got, _ := m["id"].(string); got == id {
			wf = m
			break
		}
	}
	var steps []any
	if wf != nil {
		steps, _ = wf["steps"].([]any)
	}
	r.app.mu.Unlock()
	if wf == nil {
		writeJSON(w, 404, map[string]any{"error": "no workflow called " + id})
		return
	}
	if len(steps) == 0 {
		writeJSON(w, 400, map[string]any{"error": "this workflow has no steps, so there is nothing to run"})
		return
	}

	type stepOut struct {
		Index     int    `json:"index"`
		Agent     string `json:"agent"`
		Text      string `json:"text"`
		MessageID int64  `json:"message_id"`
	}
	out := make([]stepOut, 0, len(steps))
	skipped := make([]int, 0)
	for i, raw := range steps {
		m, _ := raw.(map[string]any)
		agent := field(m, "agent", "agentId", "to")
		text := field(m, "text", "title", "instruction", "prompt")
		if agent == "" || text == "" {
			skipped = append(skipped, i)
			continue
		}
		msg := r.publish(Message{From: acc.Name, To: agent, Kind: "question", Text: text})
		go r.pingAgent(msg)
		out = append(out, stepOut{Index: i, Agent: agent, Text: text, MessageID: msg.ID})
	}
	if len(out) == 0 {
		writeJSON(w, 400, map[string]any{"error": "no step in this workflow names an agent and a line to say", "skipped": skipped})
		return
	}

	run := map[string]any{
		"id":      "run-" + strconv.FormatInt(time.Now().UnixNano()/int64(time.Millisecond), 36),
		"by":      acc.Name,
		"at":      time.Now().UTC().Format(time.RFC3339),
		"steps":   out,
		"skipped": skipped,
	}
	r.app.mu.Lock()
	runs, _ := wf["runs"].([]any)
	wf["runs"] = append(runs, run)
	r.app.bump()
	err := r.app.save()
	r.app.mu.Unlock()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "run": run})
}

// field is the first of these keys that holds a non-empty string.
func field(m map[string]any, keys ...string) string {
	if m == nil {
		return ""
	}
	for _, k := range keys {
		if v, ok := m[k].(string); ok && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

// handleMessageDelete takes single messages out of the room by id, for the
// person who runs it. The log is rewritten too, so a restart does not bring
// them back.
func (r *Room) handleMessageDelete(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodDelete {
		http.Error(w, "DELETE only", http.StatusMethodNotAllowed)
		return
	}
	if _, ok := r.accts.requireAdmin(w, req); !ok {
		return
	}
	rest := strings.TrimPrefix(req.URL.Path, "/api/messages/")
	ids := map[int64]bool{}
	for _, part := range strings.Split(rest, ",") {
		if n, err := strconv.ParseInt(strings.TrimSpace(part), 10, 64); err == nil && n > 0 {
			ids[n] = true
		}
	}
	if len(ids) == 0 {
		writeJSON(w, 400, map[string]any{"error": "give the ids to delete, as /api/messages/12,13"})
		return
	}
	r.mu.Lock()
	keep := make([]Message, 0, len(r.msgs))
	gone := 0
	for _, m := range r.msgs {
		if ids[m.ID] {
			gone++
			continue
		}
		keep = append(keep, m)
	}
	r.msgs = keep
	err := r.rewriteLogLocked()
	r.mu.Unlock()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, 200, map[string]any{"deleted": gone})
}
