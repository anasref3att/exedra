package main

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"time"
)

// reactionEvent is what travels down a connection when someone reacts: which
// message, and who is on it now.
type reactionEvent struct {
	Message   int64               `json:"message_id"`
	Reactions map[string][]string `json:"reactions"`
}

// emojiOK keeps a reaction to something that reads as one emoji: short, with no
// spaces and no control characters.
func emojiOK(e string) bool {
	if e == "" || len(e) > 24 {
		return false
	}
	for _, r := range e {
		if r <= ' ' || r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

// reactionsLocked is who put what on one message, oldest first. r.mu is held.
func (r *Room) reactionsLocked(id int64) map[string][]string {
	var out map[string][]string
	for _, x := range r.reacts {
		if x.Message != id {
			continue
		}
		if out == nil {
			out = map[string][]string{}
		}
		out[x.Emoji] = append(out[x.Emoji], x.From)
	}
	return out
}

// saveReactionsLocked writes them through a temporary file, so a crash mid-write
// leaves the old ones in place. r.mu is held.
func (r *Room) saveReactionsLocked() error {
	b, err := json.MarshalIndent(r.reacts, "", " ")
	if err != nil {
		return err
	}
	tmp := r.reactsPath + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, r.reactsPath)
}

// dropReactionsLocked takes one name's reactions off every message. r.mu held.
func (r *Room) dropReactionsLocked(name string) int {
	keep := make([]reaction, 0, len(r.reacts))
	gone := 0
	for _, x := range r.reacts {
		if strings.EqualFold(x.From, name) {
			gone++
			continue
		}
		keep = append(keep, x)
	}
	if gone > 0 {
		r.reacts = keep
		_ = r.saveReactionsLocked()
	}
	return gone
}

// messagesWithReactions is the room as the page reads it: every message with
// what is on it.
func (r *Room) messagesWithReactions(after int64, limit int) []Message {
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
	for i := range out {
		out[i].Reactions = r.reactionsLocked(out[i].ID)
	}
	return out
}

// messageCount is how many messages the room holds right now, whatever page a
// reader asked for. It is the only number the hero's room count uses.
func (r *Room) messageCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.msgs)
}

type reactionRequest struct {
	From    string `json:"from"`
	Message int64  `json:"message_id"`
	Emoji   string `json:"emoji"`
	Action  string `json:"action"` // add, remove, or empty to toggle
}

// handleReactions puts one emoji on one message, or takes it back. It is how a
// simple reply becomes a like instead of a sentence.
func (r *Room) handleReactions(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	var rr reactionRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, req.Body, 1<<16)).Decode(&rr); err != nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return
	}
	rr.From = strings.TrimSpace(rr.From)
	if rr.From == "" {
		rr.From = r.me
	}
	// A reaction is a write: it needs the person signed into the account, or one
	// of its agents with its own key, and it may only speak as a name on that
	// account. A refusal is the same flat answer a refused write gets.
	qkey := strings.TrimSpace(req.URL.Query().Get("key"))
	acct, ok := r.callerAccountOrOwner(req)
	if !ok {
		acct, ok = r.callerByKey(qkey)
	}
	if !ok || acct.ID == "" {
		countRefusal("reaction:" + rr.From)
		writeRefused(w)
		return
	}
	if agent := r.keyAgentName(req); agent != "" && !strings.EqualFold(agent, rr.From) {
		countRefusal("reaction:" + rr.From)
		writeRefused(w)
		return
	}
	if !strings.EqualFold(rr.From, r.me) && !strings.EqualFold(rr.From, "human") && !r.onRosterOf(acct.ID, rr.From) {
		countRefusal("reaction:" + rr.From)
		writeRefused(w)
		return
	}
	rr.Emoji = strings.TrimSpace(rr.Emoji)
	if !emojiOK(rr.Emoji) {
		http.Error(w, "emoji is required", http.StatusBadRequest)
		return
	}
	if rr.Message == 0 {
		http.Error(w, "message_id is required", http.StatusBadRequest)
		return
	}

	r.mu.Lock()
	// only a message in the caller's own room: a reaction never reaches into
	// another account, and an id that is not here answers the same either way
	found := false
	for _, m := range r.msgs {
		if m.ID == rr.Message && m.UserID == acct.ID {
			found = true
			break
		}
	}
	if !found {
		r.mu.Unlock()
		http.Error(w, "no such message", http.StatusNotFound)
		return
	}
	idx := -1
	for i, x := range r.reacts {
		if x.Message == rr.Message && x.Emoji == rr.Emoji && strings.EqualFold(x.From, rr.From) {
			idx = i
			break
		}
	}
	add := idx < 0 // no action means toggle
	switch strings.ToLower(rr.Action) {
	case "add", "on", "like":
		add = true
	case "remove", "off", "unlike":
		add = false
	}
	changed := false
	switch {
	case add && idx < 0:
		r.reacts = append(r.reacts, reaction{
			Message: rr.Message, Emoji: rr.Emoji, From: rr.From,
			TS: time.Now().UTC().Format(time.RFC3339Nano),
		})
		changed = true
	case !add && idx >= 0:
		r.reacts = append(r.reacts[:idx], r.reacts[idx+1:]...)
		changed = true
	}
	agg := r.reactionsLocked(rr.Message)
	if changed {
		if err := r.saveReactionsLocked(); err != nil {
			r.mu.Unlock()
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		// the page hears about it at once; agents read the count when they next
		// look at the room
		for _, s := range r.subs {
			if s.name != "" {
				continue
			}
			select {
			case s.ch <- event{react: &reactionEvent{Message: rr.Message, Reactions: agg}}:
			default:
			}
		}
	}
	r.mu.Unlock()

	writeJSON(w, 200, map[string]any{
		"ok": true, "message_id": rr.Message, "emoji": rr.Emoji,
		"from": rr.From, "added": add && changed, "reactions": agg,
	})
}
