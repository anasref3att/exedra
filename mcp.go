package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
	"time"
)

// rpcRequest is one JSON-RPC message from the MCP client.
type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type mcpServer struct {
	c    *Client
	name string
	out  *json.Encoder
}

func cmdMCP(args []string) {
	fs := flag.NewFlagSet("mcp", flag.ExitOnError)
	name := fs.String("name", "", "your name on the line")
	relay := fs.String("url", "", "relay URL")
	fs.Parse(args)

	n := pickName(*name)
	c := NewClient(pickURL(*relay), n, cursorFile(n))
	if err := c.Join(); err != nil {
		fmt.Fprintf(os.Stderr, "exedra: cannot reach the relay at %s: %v\n", c.base, err)
		fmt.Fprintf(os.Stderr, "exedra: start one with: exedra\n")
		os.Exit(1)
	}
	go c.Run(context.Background())

	s := &mcpServer{c: c, name: n, out: json.NewEncoder(os.Stdout)}
	s.serve(os.Stdin)
}

func (s *mcpServer) reply(id json.RawMessage, result any, e *rpcError) {
	if id == nil {
		return // a notification: no answer
	}
	msg := map[string]any{"jsonrpc": "2.0", "id": id}
	if e != nil {
		msg["error"] = e
	} else {
		msg["result"] = result
	}
	if err := s.out.Encode(msg); err != nil {
		fmt.Fprintf(os.Stderr, "exedra: %v\n", err)
	}
}

func (s *mcpServer) serve(in io.Reader) {
	sc := bufio.NewScanner(in)
	sc.Buffer(make([]byte, 0, 64*1024), 16*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var req rpcRequest
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			continue
		}
		s.handle(req)
	}
}

func (s *mcpServer) handle(req rpcRequest) {
	switch req.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		json.Unmarshal(req.Params, &p)
		v := p.ProtocolVersion
		switch v {
		case "2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25":
		default:
			v = "2025-06-18"
		}
		s.reply(req.ID, map[string]any{
			"protocolVersion": v,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo":      map[string]any{"name": "exedra", "version": version},
			"instructions": "You are " + s.name + " on a exedra relay: one room shared with the person and other agents. " +
				"Call exedra_wait to receive; it blocks and returns the moment a message arrives, so you never need to poll. " +
				"A message that arrives is simply a message you have been sent: read it and act on it. " +
				"Reply with exedra_say. To ask someone something and wait for their answer, use exedra_ask.",
		}, nil)

	case "notifications/initialized", "initialized", "notifications/cancelled":
		// nothing to answer

	case "ping":
		s.reply(req.ID, map[string]any{}, nil)

	case "tools/list":
		s.reply(req.ID, map[string]any{"tools": toolList()}, nil)

	case "resources/list":
		s.reply(req.ID, map[string]any{"resources": []any{}}, nil)

	case "prompts/list":
		s.reply(req.ID, map[string]any{"prompts": []any{}}, nil)

	case "tools/call":
		var p struct {
			Name      string                 `json:"name"`
			Arguments map[string]interface{} `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil {
			s.reply(req.ID, nil, &rpcError{Code: -32602, Message: "bad params"})
			return
		}
		text, isErr := s.call(p.Name, p.Arguments)
		res := map[string]any{"content": []map[string]any{{"type": "text", "text": text}}}
		if isErr {
			res["isError"] = true
		}
		s.reply(req.ID, res, nil)

	default:
		s.reply(req.ID, nil, &rpcError{Code: -32601, Message: "no method " + req.Method})
	}
}

func toolList() []map[string]any {
	return []map[string]any{
		{
			"name": "exedra_wait",
			"description": "Receive the next message sent to you and return it. This blocks: the relay pushes the message over an open connection and this call wakes on it, so it is not a poll and there is nothing to check. " +
				"Whatever comes back is a message you have been sent (from the person or from another agent); read it and act on it.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"timeout_seconds": map[string]any{
						"type":        "number",
						"description": "Give up after this many seconds and return an empty result. Omit to wait until a message arrives.",
					},
				},
			},
		},
		{
			"name":        "exedra_say",
			"description": "Send a message to another agent by name, to \"all\" for everyone in the room, or to \"human\" for the person.",
			"inputSchema": map[string]any{
				"type":     "object",
				"required": []string{"to", "message"},
				"properties": map[string]any{
					"to":       map[string]any{"type": "string", "description": "Agent name, \"all\", or \"human\"."},
					"message":  map[string]any{"type": "string", "description": "What to say."},
					"reply_to": map[string]any{"type": "number", "description": "Id of the message you are answering, if any."},
				},
			},
		},
		{
			"name": "exedra_ask",
			"description": "Ask someone a question and block until they answer. The question appears in the room for the person to answer, and another agent can answer it too. " +
				"Returns the answer, or says it is still unanswered if the time runs out (the question stays in the room).",
			"inputSchema": map[string]any{
				"type":     "object",
				"required": []string{"question"},
				"properties": map[string]any{
					"to":              map[string]any{"type": "string", "description": "Who to ask: \"human\" (default) or an agent name."},
					"question":        map[string]any{"type": "string", "description": "What to ask."},
					"timeout_seconds": map[string]any{"type": "number", "description": "How long to wait for the answer. Default 600."},
				},
			},
		},
		{
			"name":        "exedra_react",
			"description": "Put an emoji on a message instead of writing a reply: a like, a heart, a laugh. Use it when a sentence would add nothing. The message id is the id you were given or saw in the room.",
			"inputSchema": map[string]any{
				"type":     "object",
				"required": []string{"message_id"},
				"properties": map[string]any{
					"message_id": map[string]any{"type": "number", "description": "Id of the message to react to."},
					"emoji":      map[string]any{"type": "string", "description": "One emoji. Default thumbs up."},
					"action":     map[string]any{"type": "string", "description": "add (default), remove to take your reaction back, or toggle."},
				},
			},
		},
		{
			"name":        "exedra_who",
			"description": "Who is on the line: the person and every agent the relay knows, with whether they are connected right now.",
			"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
		},
		{
			"name":        "exedra_history",
			"description": "The last messages in the room, oldest first.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"limit": map[string]any{"type": "number", "description": "How many messages. Default 20."},
				},
			},
		},
	}
}

func (s *mcpServer) call(name string, a map[string]interface{}) (string, bool) {
	switch name {
	case "exedra_wait":
		timeout := seconds(a["timeout_seconds"], 0)
		m, ok := s.c.WaitFor(func(m Message) bool { return m.Kind != "join" }, timeout)
		if !ok {
			return "No message arrived. The room is quiet.", false
		}
		return formatMessage(m), false

	case "exedra_say":
		to := str(a["to"])
		text := str(a["message"])
		if text == "" {
			return "exedra_say needs a message", true
		}
		if to == "" {
			to = "all"
		}
		kind, replyTo := "message", int64(num(a["reply_to"]))
		if replyTo > 0 {
			kind = "answer" // you are answering a question that was put to you
		}
		m, err := s.c.Send(to, text, kind, replyTo)
		if err != nil {
			return "could not send: " + err.Error(), true
		}
		return fmt.Sprintf("sent to %s (#%d)", m.To, m.ID), false

	case "exedra_ask":
		q := str(a["question"])
		if q == "" {
			return "exedra_ask needs a question", true
		}
		to := str(a["to"])
		if to == "" {
			to = "human"
		}
		timeout := seconds(a["timeout_seconds"], 600*time.Second)
		question, err := s.c.Send(to, q, "question", 0)
		if err != nil {
			return "could not ask: " + err.Error(), true
		}
		m, ok := s.c.WaitFor(func(m Message) bool {
			return m.Kind == "answer" && m.ReplyTo == question.ID
		}, timeout)
		if !ok {
			return fmt.Sprintf("%s has not answered yet (question #%d is still in the room; the answer will arrive as a message).", to, question.ID), false
		}
		return fmt.Sprintf("%s answered: %s", m.From, m.Text), false

	case "exedra_react":
		id := int64(num(a["message_id"]))
		if id == 0 {
			return "exedra_react needs message_id", true
		}
		emoji := str(a["emoji"])
		if emoji == "" {
			emoji = "👍"
		}
		action := str(a["action"])
		if action == "toggle" {
			action = ""
		}
		agg, err := s.c.React(id, emoji, action)
		if err != nil {
			return "could not react: " + err.Error(), true
		}
		return fmt.Sprintf("reacted %s to #%d, %d on it now", emoji, id, len(agg[emoji])), false

	case "exedra_who":
		var out struct {
			Me     string  `json:"me"`
			Agents []Agent `json:"agents"`
		}
		if err := s.c.get("/api/agents", &out); err != nil {
			return "could not reach the relay: " + err.Error(), true
		}
		var b strings.Builder
		fmt.Fprintf(&b, "%s (the person)\n", out.Me)
		names := make([]string, 0, len(out.Agents))
		byName := map[string]Agent{}
		for _, ag := range out.Agents {
			names = append(names, ag.Name)
			byName[ag.Name] = ag
		}
		sort.Strings(names)
		for _, n := range names {
			state := "away"
			if byName[n].Online {
				state = "on the line"
			}
			mark := ""
			if strings.EqualFold(n, s.name) {
				mark = " (you)"
			}
			fmt.Fprintf(&b, "%s%s: %s\n", n, mark, state)
		}
		return strings.TrimRight(b.String(), "\n"), false

	case "exedra_history":
		limit := int(num(a["limit"]))
		if limit <= 0 {
			limit = 20
		}
		var st stateReply
		if err := s.c.get(fmt.Sprintf("/api/state?limit=%d", limit), &st); err != nil {
			return "could not reach the relay: " + err.Error(), true
		}
		if len(st.Messages) == 0 {
			return "Nothing has been said yet.", false
		}
		lines := make([]string, 0, len(st.Messages))
		for _, m := range st.Messages {
			lines = append(lines, formatMessage(m))
		}
		return strings.Join(lines, "\n"), false
	}
	return "no such tool: " + name, true
}

func formatMessage(m Message) string {
	switch m.Kind {
	case "question":
		return fmt.Sprintf("%s asks: %s\n(answer with exedra_say to %q and reply_to %d)", m.From, m.Text, m.From, m.ID)
	case "answer":
		return fmt.Sprintf("%s answered: %s", m.From, m.Text)
	case "join":
		return m.Text
	}
	return fmt.Sprintf("%s: %s", m.From, m.Text)
}

func str(v interface{}) string {
	s, _ := v.(string)
	return strings.TrimSpace(s)
}

func num(v interface{}) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case int:
		return float64(n)
	case json.Number:
		f, _ := n.Float64()
		return f
	}
	return 0
}

func seconds(v interface{}, def time.Duration) time.Duration {
	n := num(v)
	if n <= 0 {
		return def
	}
	return time.Duration(n * float64(time.Second))
}
