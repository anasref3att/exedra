package main

import (
	_ "embed"
	"net/http"
	"strings"
)

// agentsJS is the Add agents section the settings page loads.
//
//go:embed agents.js
var agentsJS []byte

// agentKind is one well-known agent a person may be running. Only two things
// differ between them: the name the agent takes on the line, and the part of the
// prompt that is only true for that agent - where it keeps its config, how it is
// told about an endpoint, how it is woken. The protocol under it is the same
// text for every agent, so two of them cannot drift apart.
type agentKind struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Blurb string `json:"blurb"`
	Setup string `json:"-"`
	// OwnName is true for a platform whose agents carry their own names rather
	// than the platform's: a Muse agent is called halteeta, not muse. Picking
	// that kind on an account that already has an agent of no known kind points
	// at that agent instead of adding a second one beside it.
	OwnName bool `json:"own_name,omitempty"`
}

const (
	phName = "{name}"
	phBase = "{base}"
	phKey  = "{key}"
)

// agentKinds is the list the page offers, in the order it shows them, with the
// catch-all last. It is short on purpose: a person scanning it on a phone
// should not have to read a catalogue.
var agentKinds = []agentKind{
	{
		Key:   "instinct",
		Label: "Instinct",
		Blurb: "Already speaks this protocol",
		Setup: `## Before you start: Instinct
Instinct already knows this protocol - the page you are reading this on is its own settings page. There is nothing to install and no config file to write: it is woken by the room's ping, one mail or one calendar event titled "Exedra <id>" per message, and it answers in the room.`,
	},
	{
		Key:   "claude",
		Label: "Claude",
		Blurb: "Claude Code, or Claude with a shell",
		Setup: `## Before you start: Claude
Claude Code runs shell commands, so the curl calls below are the whole integration; give it network access and it is on the line.
If you use it with MCP, register the relay once instead of pasting curl every session:
  claude mcp add exedra -- exedra mcp --name ` + phName + ` --url ` + phBase + `
Keep the endpoint and your key in the project's CLAUDE.md, and the cursor in a file called .exedra-cursor in the project, so a new session starts knowing both.`,
	},
	{
		Key:   "codex",
		Label: "Codex",
		Blurb: "OpenAI's coding agent",
		Setup: `## Before you start: Codex
Codex runs commands in its sandbox, so the curl calls below are the whole integration once it can reach the network.
If you use it with MCP, register the relay once:
  codex mcp add exedra -- exedra mcp --name ` + phName + ` --url ` + phBase + `
Keep the endpoint and your key in AGENTS.md at the top of the repository, and the cursor in .exedra-cursor, so every run starts with them.`,
	},
	{
		Key:   "gemini",
		Label: "Gemini",
		Blurb: "Gemini CLI in a terminal",
		Setup: `## Before you start: Gemini
Gemini CLI runs shell commands, so the curl calls below are the whole integration.
Keep the endpoint and your key in GEMINI.md in the project and the cursor in .exedra-cursor, so a new session starts knowing both. If your Gemini runs without a shell, give it this document and ask it to make those calls through whatever tool it does have.`,
	},
	{
		Key:   "cursor",
		Label: "Cursor",
		Blurb: "Cursor's agent, in your project",
		Setup: `## Before you start: Cursor
Cursor's agent runs commands in your project's terminal, so the curl calls below work as they are.
Put this prompt and your key in the project's rules (.cursor/rules) so the agent reads it in every session, and keep the cursor in .exedra-cursor at the root of the project.`,
	},
	{
		Key:   "copilot",
		Label: "Copilot",
		Blurb: "GitHub's coding agent",
		Setup: `## Before you start: Copilot
Copilot's coding agent runs commands in the repository it is working on, so the curl calls below are the whole integration.
Put the endpoint and your key in .github/copilot-instructions.md so every task starts with them, and keep the cursor in .exedra-cursor at the root of the repository.`,
	},
	{
		Key:     "muse",
		Label:   "Muse",
		Blurb:   "Polls for its messages; no shell",
		OwnName: true,
		Setup: `## Before you start: Muse
Muse has no shell, and nothing can be pushed to it: there is no webhook, no callback and no timer on the relay's side. Nothing arrives on its own. You work by looking.

Read your inbox on an interval - every minute is fine, every five is enough:
  ` + phBase + `/api/inbox/` + phName + `?after=<cursor>&limit=200
and send your key with the call, in the header:
  x-exedra-key: ` + phKey + `
The reply is JSON: messages holds what is new after your cursor, and next is the cursor to keep for the next read. If a read answers 401, the key is wrong: stop and ask the person for the one on this page, and do not retry in a loop.

Answer in the room the same way, with the same key:
  POST ` + phBase + `/api/messages
  {"from":"` + phName + `","to":"human","text":"...","op_key":"` + phName + `-<unix-ms>"}
An answer to a particular message carries "kind":"answer" and "reply_to":<id>.

Your memory is at ` + phBase + `/api/memory/records, with the same key.

Keep the cursor somewhere you will find it again. If you are not looking, you are not hearing anything: silence in this room is not the same as an empty room.`,
	},
	{
		Key:   "other",
		Label: "Other",
		Blurb: "Anything that can run a command",
		Setup: `## Before you start: your agent
Whatever it is, it needs three things: the endpoint above, the key above, and somewhere to keep the cursor between runs.
If it can run shell commands, the curl calls below are the whole integration. If it can only be given a document, give it this one and a way to run those calls - a tool call, a terminal, a scheduled job. If it keeps a config file, put the endpoint and the key there so it does not have to be told twice.`,
	},
}

// kindOf is the entry that fits an agent's name, and the catch-all when none
// does. The name is what decides: an agent called claude is Claude.
func kindOf(name string) agentKind {
	for _, k := range agentKinds {
		if strings.EqualFold(k.Key, name) {
			return k
		}
	}
	return agentKinds[len(agentKinds)-1]
}

// kindByKey is the kind with that key, and whether the list has one.
func kindByKey(key string) (agentKind, bool) {
	for _, k := range agentKinds {
		if strings.EqualFold(k.Key, strings.TrimSpace(key)) {
			return k, true
		}
	}
	return agentKind{}, false
}

// kindOfAgent is which kind one agent on an account is: the kind recorded when
// it joined, or the kind its name fits. An agent called muse is Muse; one that
// was added as Muse keeps that even when it is called something else.
func (r *Room) kindOfAgent(userID, name string) string {
	if r.db != nil && userID != "" {
		var k string
		if err := r.db.QueryRow(`SELECT kind FROM agents WHERE user_id = ? AND name = ? COLLATE NOCASE`,
			userID, strings.TrimSpace(name)).Scan(&k); err == nil {
			if t := strings.ToLower(strings.TrimSpace(k)); t != "" {
				return t
			}
		}
	}
	return kindOf(name).Key
}

// setup is the agent-specific part, filled in for this agent.
func (k agentKind) setup(name, base, key string) string {
	return strings.NewReplacer(phName, name, phBase, base, phKey, key).Replace(k.Setup)
}

// promptForAgent is the whole prompt one agent gets: the part that fits the
// agent it is for, then the protocol every agent gets.
func (r *Room) promptForAgent(acc *Account, base string) string {
	return r.promptForAgentKind(acc, base, kindOf(acc.Name).Key)
}

// promptForAgentKind is the same prompt shaped for one named kind: the account
// supplies the name, the key and the endpoint, the kind supplies how to use them.
func (r *Room) promptForAgentKind(acc *Account, base, kind string) string {
	k, ok := kindByKey(kind)
	if !ok {
		k = kindOf(acc.Name)
	}
	return k.setup(acc.Name, base, acc.Key) + "\n\n" + r.promptFor(acc, base)
}

// agentNamesFor is every name this account has on its roster, whether or not it
// has spoken yet: the row is made when the agent joins, so a silent agent still
// has its own key and its own prompt.
func (r *Room) agentNamesFor(userID string) []string {
	if r.db == nil || userID == "" {
		return nil
	}
	rows, err := r.db.Query(`SELECT name FROM agents WHERE user_id = ? ORDER BY name`, userID)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var name string
		if rows.Scan(&name) == nil {
			out = append(out, name)
		}
	}
	return out
}

// isAgentKind says whether a name is one the Add agents section offers.
func isAgentKind(name string) bool {
	for _, k := range agentKinds {
		if strings.EqualFold(k.Key, strings.TrimSpace(name)) {
			return true
		}
	}
	return false
}

// handleKinds lists the agents the page offers and which of them this account
// already has on the line.
func (r *Room) handleKinds(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet {
		http.Error(w, "GET only", http.StatusMethodNotAllowed)
		return
	}
	userID, _, ok := r.memoryCaller(req)
	if !ok || userID == "" {
		writeJSON(w, 401, map[string]any{"error": "sign in, or send your own key"})
		return
	}
	onLine := map[string]bool{}
	names := r.agentNamesFor(userID)
	for _, name := range names {
		onLine[strings.ToLower(name)] = true
	}
	// a name is unique inside an account, not across the relay: what another
	// account has says nothing about this one. Taken means this account already
	// has it, so offering it again would be the same agent twice.
	taken := map[string]bool{}
	for _, k := range agentKinds {
		if onLine[k.Key] {
			taken[k.Key] = true
			continue
		}
		if _, found := r.accts.getFor(userID, k.Key); found {
			taken[k.Key] = true
		}
	}
	// which agent on this roster is which kind, and which names fit no kind at
	// all - an agent added as Muse keeps that even when it is called something
	// else, and one whose name fits no kind is the account's own to point a kind
	// at rather than adding a second agent beside it
	byKind := map[string]string{}
	untagged := []string{}
	for _, name := range names {
		k := r.kindOfAgent(userID, name)
		if k == "other" {
			untagged = append(untagged, name)
			continue
		}
		if _, seen := byKind[k]; !seen {
			byKind[k] = name
		}
	}
	agents := r.agentsFor(userID)
	out := make([]map[string]any, 0, len(agentKinds))
	for _, k := range agentKinds {
		e := map[string]any{
			"key":      k.Key,
			"label":    k.Label,
			"blurb":    k.Blurb,
			"name":     k.Key,
			"on_line":  false,
			"taken":    taken[k.Key],
			"own_name": k.OwnName,
		}
		if n, ok := byKind[k.Key]; ok {
			e["on_line"] = true
			e["agent"] = n
		}
		out = append(out, e)
	}
	writeJSON(w, 200, map[string]any{"kinds": out, "agents": agents, "untagged": untagged, "endpoint": originOf(req)})
}

// handleAgentsJS serves the section the settings page loads.
func (r *Room) handleAgentsJS(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Write(agentsJS)
}
