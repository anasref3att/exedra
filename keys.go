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
	// A key that came before keys were per account is the one an agent is
	// already using, so it is the one that wins: it is filed under the account
	// its name speaks for, and a copy made under another id is dropped. The
	// account is the one the room's own messages carry, because that is the id
	// the page and the prompt resolve to.
	for _, acc := range r.accts.list() {
		if acc.Admin || strings.EqualFold(acc.Name, r.me) || acc.Owner != "" {
			continue
		}
		owner := r.ownerOfMessages(acc.Name)
		if owner == "" {
			if uid, ok := r.userForAgent(acc.Name); ok {
				owner = uid
			}
		}
		if owner == "" {
			continue
		}
		if r.accts.setOwnerOf(acc.Name, owner) {
			log.Printf("exedra: key %q filed under its account %s", acc.Name, owner)
		}
		for _, dup := range r.accts.list() {
			if !strings.EqualFold(dup.Name, acc.Name) || dup.Owner == "" || !strings.EqualFold(dup.Owner, owner) {
				continue
			}
			if dup.Key == acc.Key {
				continue
			}
			if r.accts.dropKey(dup.Owner, dup.Name) {
				log.Printf("exedra: dropped a second key for %q under %s", dup.Name, owner)
			}
		}
	}
	// One name, several keys: the oldest is the one the agent is already using,
	// so it is the one that stays, filed under the account the name speaks for.
	// The newer copies were made by a boot, not by a person, and are dropped.
	seen := map[string]bool{}
	for _, acc := range r.accts.list() {
		low := strings.ToLower(acc.Name)
		if acc.Admin || strings.EqualFold(acc.Name, r.me) || seen[low] {
			continue
		}
		seen[low] = true
		same := r.accts.allNamed(acc.Name)
		if len(same) < 2 {
			continue
		}
		keep := same[0]
		for _, e := range same[1:] {
			if e.Created < keep.Created || (e.Created == keep.Created && e.Owner == "" && keep.Owner != "") {
				keep = e
			}
		}
		owner := r.ownerOfMessages(keep.Name)
		if owner == "" {
			if uid, ok := r.userForAgent(keep.Name); ok {
				owner = uid
			}
		}
		if owner == "" {
			continue
		}
		for _, e := range same {
			if e.Key == keep.Key {
				continue
			}
			if r.accts.dropKey(e.Owner, e.Name) {
				log.Printf("exedra: dropped a later key for %q", e.Name)
			}
		}
		if r.accts.refileKey(keep.Name, keep.Key, owner) {
			log.Printf("exedra: key %q kept as the one in use, under %s", keep.Name, owner)
		}
	}
	// and the dead ones
	for _, acc := range r.accts.list() {
		if acc.Admin || strings.EqualFold(acc.Name, r.me) {
			continue
		}
		if acc.Owner != "" {
			if r.userExists(acc.Owner) {
				continue
			}
			// Its account id is gone, but the key may still be the one an agent
			// is using: file it where the room says it belongs rather than
			// throwing it away.
			owner := r.ownerOfMessages(acc.Name)
			if owner == "" {
				if uid, ok := r.userForAgent(acc.Name); ok {
					owner = uid
				}
			}
			if owner != "" && r.userExists(owner) {
				if _, taken := r.accts.getFor(owner, acc.Name); !taken {
					if r.accts.refileKey(acc.Name, acc.Key, owner) {
						log.Printf("exedra: key %q refiled under %s: its old account is gone", acc.Name, owner)
					}
					continue
				}
			}
			if !isAgentKind(acc.Name) {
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

// ownerOfMessages is the account the room files this name's messages under. A
// key that was in use before names were per account belongs to that account.
func (r *Room) ownerOfMessages(name string) string {
	if strings.TrimSpace(name) == "" {
		return ""
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := len(r.msgs) - 1; i >= 0; i-- {
		if strings.EqualFold(r.msgs[i].From, name) && strings.TrimSpace(r.msgs[i].UserID) != "" {
			return r.msgs[i].UserID
		}
	}
	return ""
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
	if r.files != nil {
		out["files"] = r.files.removeByOwner(id)
	}
	return out
}
