package main

import (
	"log"
	"strings"
)

// acctKey is how one key entry is filed: inside the account that owns it. A
// name is unique inside an account, not across the relay, so two accounts can
// each have an agent called claude and neither key opens the other's memory.
func acctKey(owner, name string) string {
	return strings.ToLower(strings.TrimSpace(owner)) + "|" + strings.ToLower(strings.TrimSpace(name))
}

// onRosterOf says whether this account has this agent on its roster.
func (r *Room) onRosterOf(userID, name string) bool {
	if r.db == nil || strings.TrimSpace(userID) == "" || strings.TrimSpace(name) == "" {
		return false
	}
	var one int
	err := r.db.QueryRow(`SELECT 1 FROM agents WHERE user_id = ? AND name = ? COLLATE NOCASE LIMIT 1`,
		userID, strings.TrimSpace(name)).Scan(&one)
	return err == nil
}

// userExists says whether an account is still on the relay.
func (r *Room) userExists(id string) bool {
	if r.db == nil || strings.TrimSpace(id) == "" {
		return false
	}
	var one int
	return r.db.QueryRow(`SELECT 1 FROM users WHERE id = ?`, id).Scan(&one) == nil
}

// adoptAccountKeys files every key under the account it belongs to, and takes
// out the keys whose account is gone. A dead key must not survive the account
// it belonged to: a prompt built from one is a prompt nobody can use.
func (r *Room) adoptAccountKeys() {
	if r.accts == nil {
		return
	}
	if id := r.ownerAccount(); id != "" {
		r.accts.setOwnerOf(r.me, id)
	}
	for _, acc := range r.accts.list() {
		if acc.Admin || strings.EqualFold(acc.Name, r.me) {
			continue
		}
		if acc.Owner != "" {
			continue
		}
		// the shape the book had before keys were per account: the roster says
		// whose it is
		if uid, ok := r.userForAgent(acc.Name); ok && uid != "" {
			if r.accts.setOwnerOf(acc.Name, uid) {
				log.Printf("exedra: key %q filed under its account %s", acc.Name, uid)
			}
		}
	}
	// and now the dead ones
	for _, acc := range r.accts.list() {
		if acc.Admin || strings.EqualFold(acc.Name, r.me) {
			continue
		}
		if acc.Owner != "" {
			if r.userExists(acc.Owner) {
				continue
			}
			if r.accts.dropKey(acc.Owner, acc.Name) {
				log.Printf("exedra: dropped the key %q: its account %s is gone", acc.Name, acc.Owner)
			}
			continue
		}
		// A key named after one of the agent kinds, with no account and no
		// roster row behind it, is what the Add agents flow leaves when an
		// account is deleted. Nothing can use it, and the next person to pick
		// that kind would be handed it. Only that shape is dropped here: every
		// other key is left exactly where it is.
		if !isAgentKind(acc.Name) {
			continue
		}
		if _, ok := r.userForAgent(acc.Name); ok {
			continue
		}
		if r.accts.dropKey("", acc.Name) {
			log.Printf("exedra: dropped the key %q: no account and no roster row behind it", acc.Name)
		}
	}
}

// purgeAccount takes one account off the relay by its id: its messages, its
// memory, its agents, its rows and its keys. Nothing here matches on a name.
func (r *Room) purgeAccount(id string) map[string]any {
	id = strings.TrimSpace(id)
	out := map[string]any{"id": id}
	if id == "" {
		out["error"] = "give the account id"
		return out
	}
	if id == r.ownerAccount() {
		out["error"] = "the account that owns this relay cannot be removed"
		return out
	}
	if r.db != nil && !r.userExists(id) {
		out["error"] = "no account with that id"
		return out
	}
	r.mu.Lock()
	keep := make([]Message, 0, len(r.msgs))
	gone := 0
	for _, m := range r.msgs {
		if m.UserID == id {
			gone++
			continue
		}
		keep = append(keep, m)
	}
	r.msgs = keep
	err := r.rewriteLogLocked()
	r.mu.Unlock()
	out["messages"] = gone
	if err != nil {
		out["error"] = "the messages could not be rewritten: " + err.Error()
	}
	if r.memory != nil {
		if n, err := r.memory.deleteByUserID(id); err != nil {
			out["error"] = "the memory could not be rewritten: " + err.Error()
		} else {
			out["records"] = n
		}
	}
	if r.db != nil {
		rows := map[string]int{}
		for _, t := range []string{"sessions", "messages", "agents", "projects", "tasks", "memories", "workflows", "reactions", "runs"} {
			res, err := r.db.Exec(`DELETE FROM `+t+` WHERE user_id = ?`, id)
			if err != nil {
				out["error"] = err.Error()
				continue
			}
			if n, e := res.RowsAffected(); e == nil {
				rows[t] = int(n)
			}
		}
		if _, err := r.db.Exec(`DELETE FROM users WHERE id = ?`, id); err != nil {
			out["error"] = err.Error()
		}
		out["rows"] = rows
	}
	out["keys"] = r.accts.removeByOwner(id)
	return out
}
