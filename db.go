package main

import (
	"strings"
	"bufio"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

// The database is one file on the same volume the room log already lives on.
// Every table carries user_id and every index leads with it, so a query that
// forgets the owner is a mistake you can see.
const schemaSQL = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users (
	id            TEXT PRIMARY KEY,
	email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
	password_hash TEXT NOT NULL,
	created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
	token_hash TEXT PRIMARY KEY,
	user_id    TEXT NOT NULL,
	created_at TEXT NOT NULL,
	last_seen  TEXT NOT NULL,
	expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS messages (
	id        INTEGER PRIMARY KEY,
	user_id   TEXT NOT NULL,
	ts        TEXT NOT NULL,
	from_name TEXT NOT NULL,
	to_name   TEXT NOT NULL,
	kind      TEXT NOT NULL,
	text      TEXT NOT NULL,
	reply_to  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS messages_user ON messages(user_id, id);

CREATE TABLE IF NOT EXISTS agents (
	id        INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id   TEXT NOT NULL,
	name      TEXT NOT NULL,
	last_seen TEXT NOT NULL DEFAULT '',
	kind      TEXT NOT NULL DEFAULT '',
	UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS projects (
	user_id    TEXT NOT NULL,
	id         TEXT NOT NULL,
	name       TEXT NOT NULL DEFAULT '',
	goal       TEXT NOT NULL DEFAULT '',
	owner      TEXT NOT NULL DEFAULT 'any',
	status     TEXT NOT NULL DEFAULT 'live',
	due        TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL DEFAULT '',
	PRIMARY KEY(user_id, id)
);

CREATE TABLE IF NOT EXISTS tasks (
	user_id      TEXT NOT NULL,
	id           TEXT NOT NULL,
	project_id   TEXT NOT NULL,
	title        TEXT NOT NULL DEFAULT '',
	done         INTEGER NOT NULL DEFAULT 0,
	done_by      TEXT NOT NULL DEFAULT '',
	completed_at TEXT NOT NULL DEFAULT '',
	note         TEXT NOT NULL DEFAULT '',
	agent_id     TEXT NOT NULL DEFAULT 'any',
	position     INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY(user_id, id)
);
CREATE INDEX IF NOT EXISTS tasks_project ON tasks(user_id, project_id, position);

CREATE TABLE IF NOT EXISTS memories (
	user_id TEXT NOT NULL,
	id      TEXT NOT NULL,
	kind    TEXT NOT NULL DEFAULT '',
	owner   TEXT NOT NULL DEFAULT '',
	text    TEXT NOT NULL DEFAULT '',
	ts      TEXT NOT NULL DEFAULT '',
	PRIMARY KEY(user_id, id)
);

CREATE TABLE IF NOT EXISTS workflows (
	user_id TEXT NOT NULL,
	id      TEXT NOT NULL,
	body    TEXT NOT NULL DEFAULT '',
	PRIMARY KEY(user_id, id)
);

CREATE TABLE IF NOT EXISTS reactions (
	user_id    TEXT NOT NULL,
	message_id INTEGER NOT NULL,
	emoji      TEXT NOT NULL,
	from_name  TEXT NOT NULL,
	ts         TEXT NOT NULL,
	PRIMARY KEY(user_id, message_id, from_name, emoji)
);

CREATE TABLE IF NOT EXISTS agent_writes (
	agent TEXT NOT NULL,
	state TEXT NOT NULL,
	at    TEXT NOT NULL,
	path  TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS runs (
	user_id       TEXT NOT NULL,
	project_id    TEXT NOT NULL,
	task_id       TEXT NOT NULL DEFAULT '',
	title         TEXT NOT NULL DEFAULT '',
	owner         TEXT NOT NULL DEFAULT '',
	state         TEXT NOT NULL DEFAULT '',
	reason        TEXT NOT NULL DEFAULT '',
	started_at    TEXT NOT NULL DEFAULT '',
	dispatched_at TEXT NOT NULL DEFAULT '',
	PRIMARY KEY(user_id, project_id)
);
`

// legacyOwner is the owner every row that existed before accounts carries. The
// first sign-up claims them all in the same transaction that creates the user.
const legacyOwner = "legacy"

func openDB(dir string) (*sql.DB, error) {
	path := filepath.Join(dir, "exedra.db")
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schemaSQL); err != nil {
		db.Close()
		return nil, err
	}
	// a relay that was already running has an agents table without the kind
	// column: add it once, and take the duplicate-column error as "done"
	if _, err := db.Exec(`ALTER TABLE agents ADD COLUMN kind TEXT NOT NULL DEFAULT ''`); err != nil &&
		!strings.Contains(strings.ToLower(err.Error()), "duplicate column") {
		db.Close()
		return nil, err
	}
	return db, nil
}

func dbMeta(db *sql.DB, key string) string {
	var v string
	_ = db.QueryRow(`SELECT value FROM meta WHERE key = ?`, key).Scan(&v)
	return v
}

func dbSetMeta(tx *sql.Tx, key, value string) error {
	_, err := tx.Exec(`INSERT INTO meta(key, value) VALUES(?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, value)
	return err
}

// importLegacy copies what the server already holds into the database under the
// legacy owner, once. It is a copy: the files stay the source of truth until the
// switch, and a later catch-up pass runs inside the same transaction as the
// switch, so nothing written in between is lost.
func importLegacy(db *sql.DB, dir string) (map[string]int, error) {
	counts := map[string]int{}
	if dbMeta(db, "legacy_imported") != "" {
		return counts, nil
	}
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	// messages
	if f, err := os.Open(filepath.Join(dir, "room.jsonl")); err == nil {
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 0, 1<<20), 1<<22)
		for sc.Scan() {
			var m Message
			if json.Unmarshal(sc.Bytes(), &m) != nil || m.ID == 0 {
				continue
			}
			if _, err := tx.Exec(`INSERT OR REPLACE INTO messages(id, user_id, ts, from_name, to_name, kind, text, reply_to)
				VALUES(?,?,?,?,?,?,?,?)`, m.ID, legacyOwner, m.TS, m.From, m.To, m.Kind, m.Text, m.ReplyTo); err != nil {
				f.Close()
				return nil, err
			}
			counts["messages"]++
		}
		f.Close()
	}

	// the shared document: agents, projects with their tasks, memories, workflows
	if b, err := os.ReadFile(filepath.Join(dir, "app.json")); err == nil {
		var doc map[string]any
		if json.Unmarshal(b, &doc) == nil {
			for _, it := range listOf(doc, "agents") {
				name := asStr(it["name"])
				if name == "" {
					continue
				}
				if _, err := tx.Exec(`INSERT OR IGNORE INTO agents(user_id, name, last_seen) VALUES(?,?,?)`,
					legacyOwner, name, asStr(it["last"])); err != nil {
					return nil, err
				}
				counts["agents"]++
			}
			for _, it := range listOf(doc, "projects") {
				id := asStr(it["id"])
				if id == "" {
					continue
				}
				if _, err := tx.Exec(`INSERT OR REPLACE INTO projects(user_id, id, name, goal, owner, status, due, created_at)
					VALUES(?,?,?,?,?,?,?,?)`, legacyOwner, id, asStr(it["name"]), asStr(it["goal"]),
					orDefault(asStr(it["owner"]), "any"), orDefault(asStr(it["status"]), "live"), asStr(it["due"]), asStr(it["createdAt"])); err != nil {
					return nil, err
				}
				counts["projects"]++
				for i, t := range listOf(it, "tasks") {
					tid := asStr(t["id"])
					if tid == "" {
						continue
					}
					done := 0
					if b, ok := t["done"].(bool); ok && b {
						done = 1
					}
					if _, err := tx.Exec(`INSERT OR REPLACE INTO tasks(user_id, id, project_id, title, done, done_by, completed_at, note, agent_id, position)
						VALUES(?,?,?,?,?,?,?,?,?,?)`, legacyOwner, tid, id, asStr(t["title"]), done,
						asStr(t["doneBy"]), asStr(t["completedAt"]), asStr(t["note"]), orDefault(asStr(t["agentId"]), "any"), i); err != nil {
						return nil, err
					}
					counts["tasks"]++
				}
			}
			for _, it := range listOf(doc, "memories") {
				id := asStr(it["id"])
				if id == "" {
					continue
				}
				body, _ := json.Marshal(it)
				if _, err := tx.Exec(`INSERT OR REPLACE INTO memories(user_id, id, kind, owner, text, ts) VALUES(?,?,?,?,?,?)`,
					legacyOwner, id, asStr(it["type"]), asStr(it["owner"]), string(body), asStr(it["createdAt"])); err != nil {
					return nil, err
				}
				counts["memories"]++
			}
			for _, it := range listOf(doc, "workflows") {
				id := asStr(it["id"])
				if id == "" {
					continue
				}
				body, _ := json.Marshal(it)
				if _, err := tx.Exec(`INSERT OR REPLACE INTO workflows(user_id, id, body) VALUES(?,?,?)`,
					legacyOwner, id, string(body)); err != nil {
					return nil, err
				}
				counts["workflows"]++
			}
		}
	}

	// the memory records file
	if b, err := os.ReadFile(filepath.Join(dir, "memory.json")); err == nil {
		var doc map[string]any
		if json.Unmarshal(b, &doc) == nil {
			for _, it := range listOf(doc, "records") {
				id := asStr(it["id"])
				if id == "" {
					continue
				}
				body, _ := json.Marshal(it)
				if _, err := tx.Exec(`INSERT OR REPLACE INTO memories(user_id, id, kind, owner, text, ts) VALUES(?,?,?,?,?,?)`,
					legacyOwner, id, asStr(it["type"]), asStr(it["owner"]), string(body), asStr(it["createdAt"])); err != nil {
					return nil, err
				}
				counts["memories"]++
			}
		}
	}

	// reactions
	if b, err := os.ReadFile(filepath.Join(dir, "reactions.json")); err == nil {
		var rs []map[string]any
		if json.Unmarshal(b, &rs) == nil {
			for _, r := range rs {
				mid, _ := r["message"].(float64)
				if mid == 0 {
					continue
				}
				if _, err := tx.Exec(`INSERT OR REPLACE INTO reactions(user_id, message_id, emoji, from_name, ts) VALUES(?,?,?,?,?)`,
					legacyOwner, int64(mid), asStr(r["emoji"]), asStr(r["from"]), asStr(r["ts"])); err != nil {
					return nil, err
				}
				counts["reactions"]++
			}
		}
	}

	if err := dbSetMeta(tx, "legacy_imported", time.Now().UTC().Format(time.RFC3339)); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return counts, nil
}

// claimLegacy hands every legacy row to the first account, inside the same
// transaction that creates it. After this no row carries the legacy owner.
func claimLegacy(tx *sql.Tx, userID string) (map[string]int, error) {
	tables := []string{"messages", "agents", "projects", "tasks", "memories", "workflows", "reactions", "runs", "sessions"}
	out := map[string]int{}
	for _, t := range tables {
		res, err := tx.Exec(`UPDATE `+t+` SET user_id = ? WHERE user_id = ?`, userID, legacyOwner)
		if err != nil {
			return nil, err
		}
		n, _ := res.RowsAffected()
		out[t] = int(n)
	}
	return out, nil
}

// dbCounts is what the migration reports: how many rows each table holds, by owner.
func dbCounts(db *sql.DB, userID string) (map[string]map[string]int, error) {
	out := map[string]map[string]int{}
	var accounts int
	if err := db.QueryRow(`SELECT COUNT(*) FROM users WHERE id = ?`, userID).Scan(&accounts); err != nil {
		return nil, err
	}
	out["users"] = map[string]int{"accounts": accounts}
	for _, t := range []string{"sessions", "messages", "agents", "projects", "tasks", "memories", "workflows", "reactions", "runs"} {
		rows, err := db.Query(`SELECT user_id, COUNT(*) FROM `+t+` WHERE user_id = ? GROUP BY user_id`, userID)
		if err != nil {
			return nil, err
		}
		m := map[string]int{}
		for rows.Next() {
			var owner string
			var n int
			if err := rows.Scan(&owner, &n); err != nil {
				rows.Close()
				return nil, err
			}
			m[owner] = n
		}
		rows.Close()
		out[t] = m
	}
	return out, nil
}

func listOf(doc map[string]any, key string) []map[string]any {
	raw, _ := doc[key].([]any)
	out := make([]map[string]any, 0, len(raw))
	for _, it := range raw {
		if m, ok := it.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

func asStr(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func orDefault(s, fallback string) string {
	if s == "" {
		return fallback
	}
	return s
}

var _ = fmt.Sprintf
