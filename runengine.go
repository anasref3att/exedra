package main

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

// A run is one project walked by two agents: a manager who plans the work and
// hands it out, and a worker who does it. The relay is the third party in the
// thread: it dispatches, records every step, and ticks a box only when one of
// the two actually says the step is done.
//
// Nothing here writes a line an agent did not write. If an agent goes quiet the
// run says which task is waiting and on whom, and stays that way.

// runLogEntry is one line of the run's history, as the thread carried it.
type runLogEntry struct {
	At     string `json:"at"`
	From   string `json:"from"`
	To     string `json:"to"`
	TaskID string `json:"taskId"`
	Text   string `json:"text"`
}

// runSub is one step under a task. A task with no steps is a step of its own.
type runSub struct {
	Title string `json:"title"`
	Done  bool   `json:"done"`
}

// runTask is one task in the plan the manager wrote.
type runTask struct {
	ID    string   `json:"id"`
	Title string   `json:"title"`
	Done  bool     `json:"done"`
	Subs  []runSub `json:"subs,omitempty"`
}

// projectRun is the whole state of one project's run.
type projectRun struct {
	User      string `json:"user"`
	Project   string `json:"project"`
	Manager   string `json:"manager"`
	Worker    string `json:"worker"`
	Status    string `json:"status"` // planning, running, review, done, stopped
	Task      string `json:"currentTaskId"`
	Title     string `json:"currentTaskTitle,omitempty"`
	Agent     string `json:"currentAgent"`
	Action    string `json:"currentAction"`
	StartedAt string `json:"startedAt"`
	UpdatedAt string `json:"updatedAt"`
	Approved  string `json:"approvedAt,omitempty"`
	Ended     string `json:"endedAt,omitempty"`
	// Awaiting is who the run is waiting on, and for what. It is never a guess:
	// it is the last thing the thread asked for.
	Awaiting    string `json:"awaiting,omitempty"`
	AwaitingFor string `json:"awaitingFor,omitempty"`
	Since       string `json:"awaitingSince,omitempty"`
	Nudged      bool   `json:"nudged,omitempty"`
	PlanVersion int    `json:"planVersion,omitempty"`
	// SinceReview counts the tasks finished since the manager last looked at
	// the work. She revises every third one, so the run hands her a batch
	// instead of every single task.
	SinceReview int `json:"sinceReview,omitempty"`
	// Stamp names this run and no other. Every task the relay writes for it
	// carries the stamp, so a title match can never bind to an older run's
	// task, and a new run never inherits one.
	Stamp string    `json:"runStamp,omitempty"`
	Tasks []runTask `json:"tasks,omitempty"`
	// Human holds the task ids he changed himself. His version wins: the
	// manager's next plan never overwrites one of these.
	Human map[string]bool `json:"human,omitempty"`
	Log   []runLogEntry   `json:"log"`
}

func runKey(userID, project string) string { return userID + "|" + project }

// reviewEvery is how many finished tasks the manager looks at before the run
// moves on: she revises every third one, and the whole run at the end.
const reviewEvery = 3

func runQuietWindow() time.Duration {
	if v := strings.TrimSpace(os.Getenv("EXEDRA_RUN_QUIET_SECONDS")); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return time.Duration(n) * time.Second
		}
	}
	return 3 * time.Minute
}

// activeRun is the run a project has, when it has one.
func (r *Room) activeRun(userID, project string) *projectRun {
	r.mu.Lock()
	defer r.mu.Unlock()
	run := r.runsLocked()[runKey(userID, project)]
	if run == nil {
		return nil
	}
	cp := *run
	cp.Log = append([]runLogEntry{}, run.Log...)
	cp.Tasks = append([]runTask{}, run.Tasks...)
	return &cp
}

func (r *Room) runsLocked() map[string]*projectRun {
	if r.runs == nil {
		r.runs = map[string]*projectRun{}
	}
	return r.runs
}

func (r *Room) loadRuns() {
	if r.runPath == "" {
		return
	}
	b, err := os.ReadFile(r.runPath)
	if err != nil {
		return
	}
	var rows []*projectRun
	if json.Unmarshal(b, &rows) != nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, run := range rows {
		if run == nil || run.User == "" || run.Project == "" || run.Status == "" {
			continue
		}
		r.runsLocked()[runKey(run.User, run.Project)] = run
	}
}

func (r *Room) saveRunsLocked() {
	if r.runPath == "" {
		return
	}
	rows := make([]*projectRun, 0, len(r.runs))
	for _, run := range r.runs {
		rows = append(rows, run)
	}
	b, err := json.Marshal(rows)
	if err != nil {
		return
	}
	tmp := r.runPath + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return
	}
	os.Rename(tmp, r.runPath)
}

// appendRunLog keeps the tail of a run's history: a long run must not grow
// without end, and the last lines are the ones that explain the state.
func appendRunLog(log []runLogEntry, e runLogEntry) []runLogEntry {
	log = append(log, e)
	if len(log) > 400 {
		log = log[len(log)-400:]
	}
	return log
}

func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

func nowRFC() string { return time.Now().UTC().Format(time.RFC3339) }

// runView is the run as the page reads it: the five fields the interface is
// built on, then what it takes to say honestly who is holding the run up.
func (r *Room) runView(userID, project string) map[string]any {
	run := r.activeRun(userID, project)
	now := time.Now()
	if run == nil {
		return map[string]any{
			"status": "idle", "currentTaskId": "", "currentAgent": "", "currentAction": "",
			"startedAt": "", "log": []runLogEntry{}, "project": project,
			"manager": "", "worker": "", "tasks": []runTask{},
			"proposal": []map[string]string{}, "review": map[string]string{"summary": ""},
			"progress": map[string]int{"done": 0, "total": 0},
		}
	}
	done, total := 0, len(run.Tasks)
	for _, t := range run.Tasks {
		if t.Done {
			done++
		}
	}
	proposal := make([]map[string]string, 0, len(run.Tasks))
	for _, t := range run.Tasks {
		owner := run.Worker
		if run.Human[t.ID] {
			owner = "you"
		}
		proposal = append(proposal, map[string]string{"id": t.ID, "title": t.Title, "owner": owner})
	}
	summary := ""
	if run.Status == "review" || run.Status == "done" {
		steps := 0
		for _, t := range run.Tasks {
			steps += len(t.Subs)
		}
		summary = fmt.Sprintf("%d tasks and %d steps, all ticked", len(run.Tasks), steps)
		if last := lastAgentReport(run); last != "" {
			summary += ". " + last
		}
	}
	out := map[string]any{
		"status":        run.Status,
		"currentTaskId": run.Task,
		"currentAgent":  run.Agent,
		"currentAction": run.Action,
		"startedAt":     run.StartedAt,
		"log":           run.Log,
		"project":       run.Project,
		"manager":       run.Manager,
		"worker":        run.Worker,
		"updatedAt":     run.UpdatedAt,
		"planVersion":   run.PlanVersion,
		"tasks":         run.Tasks,
		"proposal":      proposal,
		"review":        map[string]string{"summary": summary},
		"progress":      map[string]int{"done": done, "total": total},
	}
	if run.Approved != "" {
		out["approvedAt"] = run.Approved
	}
	if run.Ended != "" {
		out["endedAt"] = run.Ended
	}
	if run.Awaiting != "" {
		out["awaiting"] = run.Awaiting
		out["awaitingFor"] = run.AwaitingFor
		out["awaitingSince"] = run.Since
		if since, err := time.Parse(time.RFC3339, run.Since); err == nil {
			out["quietSeconds"] = int(now.Sub(since).Seconds())
		}
	}
	if len(run.Human) > 0 {
		ids := make([]string, 0, len(run.Human))
		for id := range run.Human {
			ids = append(ids, id)
		}
		out["keptFromYou"] = ids
	}
	return out
}

// lastAgentReport is the last line an agent wrote in the run, so the review
// summary says what was actually said instead of a shape the relay invented.
func lastAgentReport(run *projectRun) string {
	for i := len(run.Log) - 1; i >= 0; i-- {
		e := run.Log[i]
		if strings.EqualFold(e.From, "relay") || strings.EqualFold(e.From, run.User) || strings.EqualFold(e.From, "human") {
			continue
		}
		text := strings.TrimSpace(e.Text)
		// the relay's own bookkeeping is not something an agent said
		switch {
		case text == "", text == "task done", text == "task blocked":
			continue
		case strings.HasPrefix(text, "#task-"), strings.HasPrefix(text, "#sub-"),
			strings.HasPrefix(text, "dispatch:"), strings.HasPrefix(text, "plan v"),
			strings.HasPrefix(text, "nudge:"):
			continue
		}
		line := strings.SplitN(text, "\n", 2)[0]
		return e.From + ": " + clip(line, 160)
	}
	return ""
}

// setAwaiting records who the run is waiting on. action is what the page shows
// as the current action; forWhat is the short reason a nudge would repeat.
func (r *Room) setAwaiting(userID, project, agent, forWhat, action string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	run := r.runsLocked()[runKey(userID, project)]
	if run == nil {
		return
	}
	run.Awaiting = agent
	run.AwaitingFor = forWhat
	run.Since = nowRFC()
	run.Nudged = false
	run.Agent = agent
	if action != "" {
		run.Action = action
	}
	run.UpdatedAt = nowRFC()
	r.saveRunsLocked()
}

// postRun is one line from the relay into a project's own thread.
func (r *Room) postRun(userID, project, to, text string) Message {
	m := r.sendOnce("", Message{From: "relay", To: to, Kind: "message", Text: text, UserID: userID, Project: project})
	// a task handed to an agent is a ping like any other: nothing in a project
	// thread wakes an agent by itself
	go r.pingTask(userID, project, to, text)
	return m
}

// projectMessages is one project's thread: its own messages, never the room's.
func (r *Room) projectMessages(userID, project string, after int64, limit int) []Message {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]Message, 0, limit)
	for _, m := range r.msgs {
		if m.UserID != userID || m.Project != project || m.ID <= after {
			continue
		}
		out = append(out, m)
	}
	if len(out) > limit {
		out = out[len(out)-limit:]
	}
	return out
}

// handleProjectRun is the run of one project: read it, start it, stop it,
// approve the plan, accept the result.
func (r *Room) handleProjectRun(w http.ResponseWriter, req *http.Request) {
	acct, ok := r.callerAccountOrOwner(req)
	if !ok {
		writeJSON(w, 401, map[string]any{"error": "sign in, or send your agent key"})
		return
	}
	rest := strings.TrimPrefix(req.URL.Path, "/api/app/run/")
	project, action, _ := strings.Cut(rest, "/")
	if un, err := url.PathUnescape(project); err == nil {
		project = un
	}
	project = strings.TrimSpace(project)
	if project == "" {
		writeJSON(w, 400, map[string]any{"error": "project is required: /api/app/run/<projectId>"})
		return
	}
	if r.app.projectFor(acct.ID, project) == nil {
		writeJSON(w, 404, map[string]any{"error": "no project called " + project + " in this account"})
		return
	}
	switch {
	case req.Method == http.MethodGet && action == "":
		writeJSON(w, 200, r.runView(acct.ID, project))
	case req.Method == http.MethodPost && action == "":
		r.startRun(w, req, acct.ID, project)
	case req.Method == http.MethodPost && action == "stop":
		r.stopRun(w, req, acct.ID, project)
	case req.Method == http.MethodPost && action == "approve":
		r.approveRun(w, req, acct.ID, project)
	case req.Method == http.MethodPost && action == "accept":
		r.acceptRun(w, req, acct.ID, project)
	default:
		writeJSON(w, 404, map[string]any{"error": "no such run action: " + action})
	}
}

// startRun puts a project into planning: the manager writes the plan with him
// before anything runs. Nothing is dispatched to the worker here.
func (r *Room) startRun(w http.ResponseWriter, req *http.Request, userID, project string) {
	var body struct {
		Manager string `json:"manager"`
		Worker  string `json:"worker"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, req.Body, 8192)).Decode(&body)
	manager := strings.TrimSpace(body.Manager)
	worker := strings.TrimSpace(body.Worker)
	if manager == "" || worker == "" {
		writeJSON(w, 400, map[string]any{"error": "manager and worker are both required: {\"manager\":\"<agent>\",\"worker\":\"<agent>\"}"})
		return
	}
	if strings.EqualFold(manager, worker) {
		writeJSON(w, 400, map[string]any{"error": "a run needs two different agents: one plans, one works"})
		return
	}
	if strings.EqualFold(manager, r.me) || strings.EqualFold(worker, r.me) {
		writeJSON(w, 400, map[string]any{"error": "a run is walked by two agents; you are the one it answers to"})
		return
	}
	if !r.onRosterOf(userID, manager) {
		writeJSON(w, 400, map[string]any{"error": "no agent called " + manager + " on this account: add it to the roster and connect it first"})
		return
	}
	if !r.onRosterOf(userID, worker) {
		writeJSON(w, 400, map[string]any{"error": "no agent called " + worker + " on this account: add it to the roster and connect it first"})
		return
	}
	key := runKey(userID, project)
	r.mu.Lock()
	cur := r.runsLocked()[key]
	if cur != nil {
		switch cur.Status {
		case "planning", "running":
			status := cur.Status
			r.mu.Unlock()
			writeJSON(w, 409, map[string]any{"error": "a run is already going on this project: " + status})
			return
		case "review":
			r.mu.Unlock()
			writeJSON(w, 409, map[string]any{"error": "the run is waiting for your review: accept it, or stop it and start again"})
			return
		}
	}
	now := nowRFC()
	run := &projectRun{
		User: userID, Project: project, Manager: manager, Worker: worker,
		Stamp:  "run-" + strconv.FormatInt(time.Now().UnixNano(), 36),
		Status: "planning", StartedAt: now, UpdatedAt: now,
		Action: "planning: waiting for the manager to write the plan",
		Log:    []runLogEntry{},
	}
	r.runsLocked()[key] = run
	r.saveRunsLocked()
	r.mu.Unlock()

	proj := r.app.projectFor(userID, project)
	if who := r.keyAgentName(req); who != "" {
		r.mu.Lock()
		if run := r.runsLocked()[key]; run != nil {
			run.Log = appendRunLog(run.Log, runLogEntry{At: nowRFC(), From: who, To: "relay", Text: "started the run"})
			r.saveRunsLocked()
		}
		r.mu.Unlock()
	}
	seed := r.seedPlanTasks(userID, project)
	if len(seed) > 0 {
		r.mu.Lock()
		if run := r.runsLocked()[key]; run != nil && len(run.Tasks) == 0 {
			run.Tasks = seed
			run.UpdatedAt = nowRFC()
			r.saveRunsLocked()
		}
		r.mu.Unlock()
	}
	r.postRun(userID, project, manager, planningKickoff(proj, manager, worker, seed))
	r.setAwaiting(userID, project, manager, "writing the plan", "planning: waiting for "+manager+" to write the plan")
	writeJSON(w, 200, r.runView(userID, project))
}

// approveRun is him saying the plan is right: planning becomes running, and the
// first task goes to the manager.
func (r *Room) approveRun(w http.ResponseWriter, req *http.Request, userID, project string) {
	if !r.personOnly(w, req) {
		return
	}

	key := runKey(userID, project)
	// a run that started before the project's tasks were read as its plan still
	// gets them here, so what he approves is the list the project already has
	seed := r.seedPlanTasks(userID, project)
	r.mu.Lock()
	run := r.runsLocked()[key]
	if run == nil {
		r.mu.Unlock()
		writeJSON(w, 409, map[string]any{"error": "no run on this project: start one first"})
		return
	}
	if len(run.Tasks) == 0 && len(seed) > 0 {
		run.Tasks = seed
	}
	if run.Status != "planning" {
		status := run.Status
		r.mu.Unlock()
		writeJSON(w, 409, map[string]any{"error": "this run is not in planning, it is " + status})
		return
	}
	if len(run.Tasks) == 0 {
		r.mu.Unlock()
		writeJSON(w, 409, map[string]any{"error": "the plan has no tasks yet: let the manager write it first"})
		return
	}
	run.Status = "running"
	run.Approved = nowRFC()
	run.UpdatedAt = run.Approved
	for i := range run.Tasks {
		run.Tasks[i].Done = false
		for j := range run.Tasks[i].Subs {
			run.Tasks[i].Subs[j].Done = false
		}
	}
	first := firstRunTask(run)
	if first != nil {
		run.Task = first.ID
		run.Title = first.Title
	}
	run.Log = appendRunLog(run.Log, runLogEntry{At: run.Approved, From: r.me, To: "relay", TaskID: run.Task, Text: "approved the plan; the run starts"})
	r.saveRunsLocked()
	plan := *run
	r.mu.Unlock()

	r.mirrorPlan(userID, project, &plan)
	if first != nil {
		r.dispatchTask(userID, project, first, "")
	}
	writeJSON(w, 200, r.runView(userID, project))
}

// acceptRun closes a run that is in review: he looked at the work and took it.
func (r *Room) acceptRun(w http.ResponseWriter, req *http.Request, userID, project string) {
	if !r.personOnly(w, req) {
		return
	}

	key := runKey(userID, project)
	r.mu.Lock()
	run := r.runsLocked()[key]
	if run == nil {
		r.mu.Unlock()
		writeJSON(w, 409, map[string]any{"error": "no run on this project"})
		return
	}
	if run.Status != "review" {
		status := run.Status
		r.mu.Unlock()
		writeJSON(w, 409, map[string]any{"error": "this run is not in review, it is " + status})
		return
	}
	run.Status = "done"
	run.Ended = nowRFC()
	run.UpdatedAt = run.Ended
	run.Awaiting, run.AwaitingFor, run.Agent, run.Action = "", "", "", "accepted"
	run.Log = appendRunLog(run.Log, runLogEntry{At: run.Ended, From: r.me, To: "relay", TaskID: run.Task, Text: "accepted the run"})
	manager := run.Manager
	r.saveRunsLocked()
	r.mu.Unlock()
	r.postRun(userID, project, manager, "He accepted the run on \""+projectName(r.app.projectFor(userID, project))+"\". It is closed.")
	writeJSON(w, 200, r.runView(userID, project))
}

// stopRun stops a run wherever it is and leaves the state readable.
func (r *Room) stopRun(w http.ResponseWriter, req *http.Request, userID, project string) {
	if !r.personOnly(w, req) {
		return
	}

	key := runKey(userID, project)
	r.mu.Lock()
	run := r.runsLocked()[key]
	if run == nil || (run.Status != "planning" && run.Status != "running" && run.Status != "review") {
		r.mu.Unlock()
		writeJSON(w, 409, map[string]any{"error": "no run is active on this project"})
		return
	}
	was := run.Status
	run.Status = "stopped"
	run.Ended = nowRFC()
	run.UpdatedAt = run.Ended
	run.Awaiting, run.AwaitingFor, run.Agent = "", "", ""
	run.Action = "stopped"
	run.Log = appendRunLog(run.Log, runLogEntry{At: run.Ended, From: r.me, To: "relay", TaskID: run.Task, Text: "stopped the run"})
	manager, worker := run.Manager, run.Worker
	r.saveRunsLocked()
	r.mu.Unlock()
	r.postRun(userID, project, manager, "He stopped the run (it was "+was+"). Nothing more is dispatched.")
	if !strings.EqualFold(worker, manager) {
		r.postRun(userID, project, worker, "He stopped the run (it was "+was+"). Nothing more is dispatched.")
	}
	writeJSON(w, 200, r.runView(userID, project))
}

// personOnly answers the request itself when the caller is not the person
// signed in. Approving a plan, accepting the work and stopping a run are his
// authority: an agent key does not carry it, whoever holds the key.
func (r *Room) personOnly(w http.ResponseWriter, req *http.Request) bool {
	if _, ok := r.sessionAccount(req); ok {
		return true
	}
	writeJSON(w, 403, map[string]any{"error": "this one is his, not an agent's: approve, accept and stop need the person signed in. An agent key cannot do it."})
	return false
}

// firstRunTask is the next task with nothing done on it.
func firstRunTask(run *projectRun) *runTask {
	for i := range run.Tasks {
		if !run.Tasks[i].Done {
			return &run.Tasks[i]
		}
	}
	return nil
}

// dispatchTask hands one task to the worker, with its steps in order. The
// manager wrote the plan and reviews the result; it does not walk the task, so
// the run never reads as the manager working on it.
func (r *Room) dispatchTask(userID, project string, task *runTask, notes string) {
	proj := r.app.projectFor(userID, project)
	r.mu.Lock()
	run := r.runsLocked()[runKey(userID, project)]
	if run == nil || run.Status != "running" {
		r.mu.Unlock()
		return
	}
	manager, worker := run.Manager, run.Worker
	run.Task = task.ID
	run.Title = task.Title
	run.Agent = worker
	run.Action = "working on \"" + task.Title + "\""
	run.Awaiting = worker
	run.AwaitingFor = "doing \"" + task.Title + "\""
	run.Since = nowRFC()
	run.Nudged = false
	run.UpdatedAt = run.Since
	run.Log = appendRunLog(run.Log, runLogEntry{At: run.Since, From: "relay", To: worker, TaskID: task.ID, Text: "dispatch: " + task.Title})
	r.saveRunsLocked()
	r.mu.Unlock()
	r.postRun(userID, project, worker, dispatchTaskText(proj, task, manager, worker, notes))
	// the manager hears about it as planning, and comes back for the review
	r.postRun(userID, project, manager, "Planning: task "+task.ID+" (\""+task.Title+"\") is with "+worker+" now. Nothing for you to run; review it when "+worker+" reports it done.")
}

// seedPlanTasks is the run's starting plan: the tasks the project already
// carries, so a project with a list starts from it instead of from nothing.
func (r *Room) seedPlanTasks(userID, project string) []runTask {
	proj := r.app.projectFor(userID, project)
	raw, _ := proj["tasks"].([]any)
	out := make([]runTask, 0, len(raw))
	for i, t := range raw {
		title, id := "", ""
		if s, ok := t.(string); ok {
			title = strings.TrimSpace(s)
		} else if m, ok := t.(map[string]any); ok {
			title = strings.TrimSpace(taskTitle(m))
			id = strings.TrimSpace(taskID(m))
		}
		if title == "" {
			continue
		}
		if id == "" {
			id = "task-" + strconv.Itoa(i+1)
		}
		out = append(out, runTask{ID: id, Title: title})
	}
	return out
}

// planningKickoff asks the manager for the plan, in a block the relay can read.
// When the project already has tasks they come with it, and the manager is
// asked to review and revise that list rather than start from nothing.
func planningKickoff(proj map[string]any, manager, worker string, seeded []runTask) string {
	name := projectName(proj)
	var b strings.Builder
	b.WriteString("You are the project manager for \"" + name + "\". " + worker + " does the work.\n\n")
	if goal := projectGoal(proj); goal != "" {
		b.WriteString("Goal: " + goal + "\n")
	}
	if d, ok := proj["due"].(string); ok && d != "" {
		b.WriteString("Due: " + d + "\n")
	}
	if len(seeded) > 0 {
		b.WriteString("\nThe project already has this task list, and it is where the plan starts. Review it and revise it: keep what is right, fix what is wrong, add what is missing and take out what does not belong. Send the whole list back inside a block that starts with #plan and ends with #end, one task per line with its steps indented under it, keeping each task's id in front of it so the task is edited instead of added twice:\n\n")
		b.WriteString("#plan\n")
		for _, t := range seeded {
			b.WriteString("- [" + t.ID + "] " + t.Title + "\n")
		}
		b.WriteString("#end\n\n")
		b.WriteString("Nothing runs until he approves, and what he approves is this list, so it is the only thing that has to be right.\n")
	} else {
		b.WriteString("\nPlan the work with him before anything runs. Write the task list: one task per line, its steps indented under it, inside a block that starts with #plan and ends with #end:\n\n")
		b.WriteString("#plan\n- First task\n  - first step\n  - second step\n- Second task\n  - first step\n#end\n\n")
		b.WriteString("When you revise a plan, keep a task's id in front of it, like \"- [task-abc123] First task\", so the same task is edited instead of added twice.\n")
	}
	b.WriteString("Nothing executes until he approves. He answers in this thread; when he asks for a change, send the whole plan again the same way and it replaces the last one. If he edits a task himself, his version wins.\n")
	b.WriteString("\nAnswer in this project's own thread, not the room:\n")
	b.WriteString("  POST /api/app/projects/" + projectID(proj) + "/messages with {\"from\":\"" + manager + "\",\"to\":\"human\",\"text\":\"...\"} and your x-exedra-key.\n")
	b.WriteString("A plan posted to the room is taken too, but the thread is where this project's work is read. One short line about what you are proposing, then the block.")
	return b.String()
}

// dispatchTaskText is the task, its steps, and the two markers that end it.
func dispatchTaskText(proj map[string]any, task *runTask, manager, worker, notes string) string {
	var b strings.Builder
	b.WriteString(worker + ", task " + task.ID + " is yours: \"" + task.Title + "\". " + manager + " wrote the plan and reviews the result.\n\n")
	if strings.TrimSpace(notes) != "" {
		b.WriteString("She sent it back with these notes:\n\n" + strings.TrimSpace(notes) + "\n\n")
	}
	if len(task.Subs) > 0 {
		b.WriteString("Its steps, in order:\n")
		for i, s := range task.Subs {
			b.WriteString("  " + strconv.Itoa(i+1) + ". " + s.Title + "\n")
		}
		b.WriteString("\nDo them in order. Mark each one finished, on its own line, with #sub-" + task.ID + "-<n> done, n being the step's number.\n")
	} else {
		b.WriteString("It has no steps under it: do the task itself.\n")
	}
	b.WriteString("\nEverything goes in this project's own thread (POST /api/app/projects/" + projectID(proj) + "/messages), not the room.\n")
	b.WriteString("\nWhen the task is really done, put this line on its own line in your reply to the thread:\n")
	b.WriteString("#task-" + task.ID + " done\n")
	b.WriteString("If something real blocks it, say what in one line and end with #task-" + task.ID + " blocked.\n")
	if goal := projectGoal(proj); goal != "" {
		b.WriteString("\nProject goal, to keep it in view: " + goal)
	}
	return b.String()
}

// checkRun is called for every message that lands in a project's thread, and
// for the room: a manager that answers in the room must not stall its run.
func (r *Room) checkRun(m Message) {
	if strings.EqualFold(m.From, "relay") {
		return
	}
	if m.Project == "" {
		r.planFromRoom(m)
		return
	}
	r.noteAndAdvance(m)
}

// noteAndAdvance records the message in the run and moves the run on by what it
// says, never by what the relay wishes it said.
func (r *Room) noteAndAdvance(m Message) {
	key := runKey(m.UserID, m.Project)
	now := nowRFC()
	r.mu.Lock()
	run := r.runsLocked()[key]
	if run == nil || (run.Status != "planning" && run.Status != "running") {
		r.mu.Unlock()
		return
	}
	run.Log = appendRunLog(run.Log, runLogEntry{At: now, From: m.From, To: m.To, TaskID: run.Task, Text: clip(m.Text, 4000)})
	run.UpdatedAt = now
	status, task := run.Status, run.Task
	manager, worker := run.Manager, run.Worker
	r.saveRunsLocked()
	r.mu.Unlock()

	human := strings.EqualFold(m.From, r.me) || strings.EqualFold(m.From, "human")
	if status == "planning" {
		switch {
		case human:
			r.setAwaiting(m.UserID, m.Project, manager, "answering you about the plan", "planning: "+manager+" is answering you")
			if !strings.EqualFold(m.To, manager) && !strings.EqualFold(m.To, "all") {
				r.postRun(m.UserID, m.Project, manager, "He answered in this thread:\n\n"+clip(m.Text, 4000)+"\n\nRevise the plan if it needs it and send it again in a #plan block.")
			}
		case strings.EqualFold(m.From, manager):
			if plan, ok := parsePlan(m.Text); ok && len(plan) > 0 {
				r.applyPlan(m.UserID, m.Project, plan, manager)
				return
			}
			r.setAwaiting(m.UserID, m.Project, manager, "the plan, in a #plan block", "planning: waiting for "+manager+" to put the plan in a #plan block")
		}
		return
	}

	// running
	if human {
		switch {
		case strings.EqualFold(m.To, manager):
			r.setAwaiting(m.UserID, m.Project, manager, "answering you", "answering you")
		case strings.EqualFold(m.To, worker):
			r.setAwaiting(m.UserID, m.Project, worker, "answering you", "answering you")
		}
		return
	}
	// the manager's two answers to a batch: close it and the run moves on, or
	// send it back and the worker takes the task again with her notes
	if strings.EqualFold(m.From, manager) {
		if hasMarker(m.Text, "#task-"+task+" closed") {
			r.closeBatch(m.UserID, m.Project, task, m.From)
			return
		}
		if hasMarker(m.Text, "#task-"+task+" revise") {
			r.sendBack(m.UserID, m.Project, task, reasonAfter(m.Text, "#task-"+task+" revise"), m.From)
			return
		}
	}
	done := "#task-" + task + " done"
	blocked := "#task-" + task + " blocked"
	if strings.EqualFold(m.From, worker) || strings.EqualFold(m.From, manager) {
		if hasMarker(m.Text, done) {
			r.finishTask(m.UserID, m.Project, task, m.From)
			return
		}
		if hasMarker(m.Text, blocked) {
			reason := reasonAfter(m.Text, blocked)
			r.setAwaiting(m.UserID, m.Project, manager, "deciding about the block", "blocked on \""+task+"\": "+reason)
			r.postRun(m.UserID, m.Project, manager, m.From+" reports task "+task+" blocked: "+reason+"\n\nDecide: hand over a fix, or tell him the task cannot be done. The run waits on you.")
			return
		}
		if n, ok := subDone(m.Text, task); ok {
			r.tickSub(m.UserID, m.Project, task, n)
		}
	}
	if strings.EqualFold(m.From, worker) {
		r.setAwaiting(m.UserID, m.Project, manager, "reading the worker's report", "the worker reported; "+manager+" reads it")
		return
	}
	if strings.EqualFold(m.From, manager) {
		if strings.EqualFold(m.To, worker) {
			r.setAwaiting(m.UserID, m.Project, worker, "doing task "+task, "the worker is on \""+r.taskTitle(m.UserID, m.Project, task)+"\"")
			return
		}
		r.setAwaiting(m.UserID, m.Project, manager, "handing task "+task+" to "+worker, "handing \""+r.taskTitle(m.UserID, m.Project, task)+"\" to "+worker)
	}
}

// closeBatch is the manager closing the work she looked at: the count starts
// again, the run moves to the next task, and the last close hands the run to
// him for review.
func (r *Room) closeBatch(userID, project, task, by string) {
	key := runKey(userID, project)
	now := nowRFC()
	r.mu.Lock()
	run := r.runsLocked()[key]
	if run == nil || run.Status != "running" {
		r.mu.Unlock()
		return
	}
	run.Log = appendRunLog(run.Log, runLogEntry{At: now, From: by, To: "relay", TaskID: task, Text: "closed"})
	run.SinceReview = 0
	next := firstRunTask(run)
	var snapshot projectRun
	if next == nil {
		run.Status = "review"
		run.Task = ""
		run.Agent = ""
		run.Action = "review: every task is done, waiting for you"
		run.Awaiting = r.me
		run.AwaitingFor = "your review of the run"
		run.Since = now
		run.Nudged = true
	} else {
		run.Task = next.ID
		run.Title = next.Title
	}
	snapshot = *run
	snapshot.Tasks = append([]runTask(nil), run.Tasks...)
	r.saveRunsLocked()
	manager := run.Manager
	status := run.Status
	r.mu.Unlock()

	r.mirrorPlan(userID, project, &snapshot)
	name := projectName(r.app.projectFor(userID, project))
	if status == "review" {
		r.postRun(userID, project, r.me, "The run on \""+name+"\" is in review: every task is ticked and "+manager+" has closed her last look. Accept it, or tell "+manager+" what to change.")
		return
	}
	if next != nil {
		r.dispatchTask(userID, project, next, "")
	}
}

// sendBack is the manager sending the work back: the task opens again, the
// worker gets it with her notes, and the count starts over.
func (r *Room) sendBack(userID, project, task, notes, by string) {
	key := runKey(userID, project)
	now := nowRFC()
	r.mu.Lock()
	run := r.runsLocked()[key]
	if run == nil || run.Status != "running" {
		r.mu.Unlock()
		return
	}
	var target runTask
	found := false
	for i := range run.Tasks {
		if run.Tasks[i].ID != task {
			continue
		}
		run.Tasks[i].Done = false
		for j := range run.Tasks[i].Subs {
			run.Tasks[i].Subs[j].Done = false
		}
		target = run.Tasks[i]
		found = true
		break
	}
	if !found {
		r.mu.Unlock()
		return
	}
	run.SinceReview = 0
	run.Task = target.ID
	run.Title = target.Title
	run.Log = appendRunLog(run.Log, runLogEntry{At: now, From: by, To: run.Worker, TaskID: task, Text: "sent back: " + clip(notes, 300)})
	var snapshot projectRun
	snapshot = *run
	snapshot.Tasks = append([]runTask(nil), run.Tasks...)
	r.saveRunsLocked()
	r.mu.Unlock()

	r.mirrorPlan(userID, project, &snapshot)
	r.dispatchTask(userID, project, &target, notes)
}

// taskTitle is the title of a task in the run's own plan.
func (r *Room) taskTitle(userID, project, id string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if run := r.runsLocked()[runKey(userID, project)]; run != nil {
		for _, t := range run.Tasks {
			if t.ID == id {
				return t.Title
			}
		}
	}
	return id
}

// subDone reads "#sub-<taskId>-<n> done" out of a message.
func subDone(text, task string) (int, bool) {
	prefix := "#sub-" + task + "-"
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, prefix) || !strings.HasSuffix(line, " done") {
			continue
		}
		n, err := strconv.Atoi(strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(line, prefix), " done")))
		if err == nil && n > 0 {
			return n, true
		}
	}
	return 0, false
}

// tickSub ticks one step of a task, in the run and in the project's mirror.
func (r *Room) tickSub(userID, project, task string, n int) {
	r.mu.Lock()
	run := r.runsLocked()[runKey(userID, project)]
	if run == nil {
		r.mu.Unlock()
		return
	}
	var snapshot projectRun
	for i := range run.Tasks {
		if run.Tasks[i].ID != task {
			continue
		}
		if n-1 < len(run.Tasks[i].Subs) && !run.Tasks[i].Subs[n-1].Done {
			run.Tasks[i].Subs[n-1].Done = true
			run.UpdatedAt = nowRFC()
			r.saveRunsLocked()
		}
		break
	}
	snapshot = *run
	snapshot.Tasks = append([]runTask(nil), run.Tasks...)
	r.mu.Unlock()
	r.mirrorPlan(userID, project, &snapshot)
}

// finishTask ticks a task and hands the next one out. Every third task, and
// every last one, the work goes to the manager first: she revises the batch
// before the run moves on, and she gives the whole run a last look at the end.
func (r *Room) finishTask(userID, project, task, by string) {
	key := runKey(userID, project)
	now := nowRFC()
	r.mu.Lock()
	run := r.runsLocked()[key]
	if run == nil {
		r.mu.Unlock()
		return
	}
	found := false
	for i := range run.Tasks {
		if run.Tasks[i].ID != task {
			continue
		}
		found = true
		run.Tasks[i].Done = true
		for j := range run.Tasks[i].Subs {
			run.Tasks[i].Subs[j].Done = true
		}
		run.Log = appendRunLog(run.Log, runLogEntry{At: now, From: by, To: "relay", TaskID: task, Text: "task done"})
		run.UpdatedAt = now
		break
	}
	if !found {
		r.mu.Unlock()
		return
	}
	run.SinceReview++
	since := run.SinceReview
	next := firstRunTask(run)
	title := run.Title
	var snapshot projectRun
	holdForManager := next == nil || since >= reviewEvery
	if holdForManager {
		run.Agent = run.Manager
		run.Awaiting = run.Manager
		run.Nudged = false
		run.Since = now
		if next == nil {
			run.Action = "the whole run, for " + run.Manager + " to look over"
			run.AwaitingFor = "her last look at the run"
		} else {
			run.Action = "revising the batch: " + strconv.Itoa(since) + " done since her last look"
			run.AwaitingFor = "revising task " + task
		}
	} else {
		run.Task = next.ID
		run.Title = next.Title
	}
	snapshot = *run
	snapshot.Tasks = append([]runTask(nil), run.Tasks...)
	r.saveRunsLocked()
	manager, worker := run.Manager, run.Worker
	r.mu.Unlock()

	r.mirrorPlan(userID, project, &snapshot)
	name := projectName(r.app.projectFor(userID, project))
	cycle := strconv.Itoa(since) + " of " + strconv.Itoa(reviewEvery) + " done since her last look"
	if next == nil {
		r.postRun(userID, project, manager, "Every task in \""+name+"\" is done. This is the last look: read the whole run, then put #task-"+task+" closed on its own line if it stands, or #task-"+task+" revise with your notes above that line and "+worker+" takes it again.")
		return
	}
	if holdForManager {
		r.postRun(userID, project, manager, cycle+": \""+title+"\" is done, and the run waits for you before the next task. Put #task-"+task+" closed on its own line to let it go on, or #task-"+task+" revise with your notes above that line and "+worker+" takes it again.")
		return
	}
	r.postRun(userID, project, manager, cycle+". Task "+next.ID+" is with "+worker+" now; you get the work after the next three.")
	r.dispatchTask(userID, project, next, "")
}

// applyPlan writes the manager's plan into the project, keeping every task he
// changed himself. His version of a task is the one that gets walked.
func (r *Room) applyPlan(userID, project string, plan []runTask, manager string) {
	key := runKey(userID, project)
	r.mu.Lock()
	run := r.runsLocked()[key]
	if run == nil {
		r.mu.Unlock()
		return
	}
	prev := map[string]runTask{}
	byTitle := map[string]string{}
	for _, t := range run.Tasks {
		prev[t.ID] = t
		byTitle[strings.ToLower(strings.TrimSpace(t.Title))] = t.ID
	}
	human := map[string]bool{}
	for id, v := range run.Human {
		human[id] = v
	}
	r.mu.Unlock()

	cur := r.app.taskSnapshot(userID, project)
	// a task the relay wrote, whose title or steps changed since, was changed
	// by him: from here on it is his, and no plan overwrites it
	doc := map[string]map[string]any{}
	for _, t := range cur {
		doc[taskID(t)] = t
	}
	// Only a task this run wrote can be his edit of it. A task carrying another
	// run's stamp is that run's work, and it never binds into this one.
	for _, t := range cur {
		if src, _ := t["source"].(string); src != "manager" {
			continue
		}
		if rid, _ := t["runId"].(string); rid != "" && rid != run.Stamp {
			continue
		}
		id := taskID(t)
		p, ok := prev[id]
		if !ok || !sameRunTask(t, p) {
			human[id] = true
		}
	}

	out := make([]any, 0, len(plan)+len(cur))
	next := make([]runTask, 0, len(plan))
	used := map[string]bool{}
	for _, pt := range plan {
		title := strings.TrimSpace(pt.Title)
		if title == "" {
			continue
		}
		id := strings.TrimSpace(pt.ID)
		if id == "" {
			id = byTitle[strings.ToLower(title)]
		}
		if id != "" && human[id] {
			// his version of this task stands, and it is what runs
			his := docTask(doc[id])
			if his.Title == "" {
				his.Title = title
			}
			his.ID = id
			next = append(next, his)
			owner := ""
			if old, ok := doc[id]; ok {
				owner, _ = old["agentId"].(string)
			}
			out = append(out, hisDoc(his, run.Stamp, owner))
			used[id] = true
			continue
		}
		if id == "" || used[id] {
			id = newTaskID()
		}
		used[id] = true
		t := runTask{ID: id, Title: title, Subs: pt.Subs}
		next = append(next, t)
		owner := ""
		if old, ok := doc[id]; ok {
			owner, _ = old["agentId"].(string)
		}
		out = append(out, runTaskDoc(t, run.Stamp, owner))
	}
	// anything else he owns stays on the page and stays out of the run: a run
	// only ever walks what was written for it
	for _, t := range cur {
		id := taskID(t)
		if used[id] {
			continue
		}
		if src, _ := t["source"].(string); src == "manager" {
			continue
		}
		kept := map[string]any{}
		for k, v := range t {
			kept[k] = v
		}
		out = append(out, kept)
	}
	r.app.setProjectTasks(userID, project, out)

	r.mu.Lock()
	run = r.runsLocked()[key]
	if run == nil {
		r.mu.Unlock()
		return
	}
	run.Tasks = next
	run.Human = human
	run.PlanVersion++
	run.Status = "planning"
	run.UpdatedAt = nowRFC()
	run.Awaiting = r.me
	run.AwaitingFor = "your approval of the plan"
	run.Since = run.UpdatedAt
	run.Nudged = true
	run.Agent = ""
	run.Action = "planning: the plan is written, waiting for you to approve it"
	if t := firstRunTask(run); t != nil {
		run.Task = t.ID
		run.Title = t.Title
	}
	steps := 0
	for _, t := range next {
		steps += len(t.Subs)
	}
	run.Log = appendRunLog(run.Log, runLogEntry{At: run.UpdatedAt, From: "relay", To: r.me, TaskID: run.Task,
		Text: fmt.Sprintf("plan v%d written: %d tasks, %d steps", run.PlanVersion, len(next), steps)})
	snapshot := *run
	snapshot.Tasks = append([]runTask(nil), run.Tasks...)
	r.saveRunsLocked()
	r.mu.Unlock()

	r.mirrorPlan(userID, project, &snapshot)
	kept := ""
	if len(human) > 0 {
		kept = " Your own edits are kept as they are."
	}
	r.postRun(userID, project, r.me, fmt.Sprintf("%s wrote plan v%d: %d tasks, %d steps under them.%s Nothing runs until you approve it. Approve it if it is right, or say what to change here and %s will revise it.",
		manager, snapshot.PlanVersion, len(next), steps, kept, manager))
}

// docTask reads a task out of the project's document.
func docTask(t map[string]any) runTask {
	if t == nil {
		return runTask{}
	}
	out := runTask{ID: taskID(t), Title: taskTitle(t)}
	raw, _ := t["subs"].([]any)
	for _, s := range raw {
		switch v := s.(type) {
		case string:
			if strings.TrimSpace(v) != "" {
				out.Subs = append(out.Subs, runSub{Title: strings.TrimSpace(v)})
			}
		case map[string]any:
			title, _ := v["title"].(string)
			done, _ := v["done"].(bool)
			if strings.TrimSpace(title) != "" {
				out.Subs = append(out.Subs, runSub{Title: strings.TrimSpace(title), Done: done})
			}
		}
	}
	return out
}

// hisDoc writes one of his own tasks back as it stands, marked as his.
func hisDoc(t runTask, runID, owner string) map[string]any {
	out := runTaskDoc(t, runID, owner)
	out["source"] = "you"
	return out
}

// runTaskDoc is a plan task as the project's task list carries it.
func runTaskDoc(t runTask, runID, owner string) map[string]any {
	subs := make([]any, 0, len(t.Subs))
	for _, s := range t.Subs {
		subs = append(subs, map[string]any{"title": s.Title, "done": s.Done})
	}
	// the owner the page put on the task is his, not the plan's: a rewritten
	// task keeps the agent it was already given
	if strings.TrimSpace(owner) == "" {
		owner = "any"
	}
	out := map[string]any{
		"id": t.ID, "title": t.Title, "done": t.Done,
		"agentId": owner, "completedAt": nil, "note": "", "source": "manager",
	}
	if runID != "" {
		out["runId"] = runID
	}
	if len(subs) > 0 {
		out["subs"] = subs
	}
	return out
}

// sameRunTask says whether a task in the document still matches what the relay
// wrote there, so a plan update can tell his edit from the manager's own text.
func sameRunTask(t map[string]any, p runTask) bool {
	if title, _ := t["title"].(string); strings.TrimSpace(title) != strings.TrimSpace(p.Title) {
		return false
	}
	raw, _ := t["subs"].([]any)
	if len(raw) != len(p.Subs) {
		return false
	}
	for i, s := range raw {
		m, ok := s.(map[string]any)
		if !ok {
			if str, ok := s.(string); ok && str == p.Subs[i].Title {
				continue
			}
			return false
		}
		if got, _ := m["title"].(string); strings.TrimSpace(got) != strings.TrimSpace(p.Subs[i].Title) {
			return false
		}
	}
	return true
}

func newTaskID() string {
	return fmt.Sprintf("task-%x%02x", time.Now().UnixNano()&0xfffff, rand.Intn(256))
}

// mirrorPlan keeps the project's task list showing the run's own state. The run
// is the truth; the document is the picture of it.
func (r *Room) mirrorPlan(userID, project string, run *projectRun) {
	if run == nil {
		return
	}
	cur := r.app.taskSnapshot(userID, project)
	out := make([]any, 0, len(run.Tasks)+len(cur))
	written := map[string]bool{}
	for _, t := range run.Tasks {
		written[t.ID] = true
		owner := ""
		for _, old := range cur {
			if taskID(old) == t.ID {
				owner, _ = old["agentId"].(string)
				break
			}
		}
		doc := runTaskDoc(t, run.Stamp, owner)
		if run.Human[t.ID] {
			// his version of this task, so the plan can never claim it back
			doc["source"] = "you"
		}
		for _, old := range cur {
			if taskID(old) != t.ID {
				continue
			}
			if v, ok := old["doneBy"]; ok && t.Done {
				doc["doneBy"] = v
			}
			if v, ok := old["completedAt"]; ok && t.Done {
				doc["completedAt"] = v
			}
			break
		}
		out = append(out, doc)
	}
	for _, old := range cur {
		id := taskID(old)
		if written[id] {
			continue
		}
		src, _ := old["source"].(string)
		if src == "manager" && !run.Human[id] {
			continue
		}
		kept := map[string]any{}
		for k, v := range old {
			kept[k] = v
		}
		if src == "manager" {
			kept["source"] = "you"
		}
		out = append(out, kept)
	}
	r.app.setProjectTasks(userID, project, out)
}

// parsePlan reads a plan out of a manager's message: a #plan block holding
// bullets, or the same block holding JSON.
func parsePlan(text string) ([]runTask, bool) {
	lines := strings.Split(text, "\n")
	var block []string
	start := -1
	for i, l := range lines {
		if strings.TrimSpace(l) == "#plan" {
			start = i
			break
		}
	}
	if start >= 0 {
		for _, l := range lines[start+1:] {
			if strings.TrimSpace(l) == "#end" {
				break
			}
			block = append(block, l)
		}
	} else {
		// no #plan: a fenced block that holds only JSON is still a plan
		in := false
		for _, l := range lines {
			t := strings.TrimSpace(l)
			if strings.HasPrefix(t, "```") {
				in = !in
				continue
			}
			if in {
				block = append(block, l)
			}
		}
	}
	joined := strings.TrimSpace(strings.Join(block, "\n"))
	if joined == "" {
		return nil, false
	}
	if strings.HasPrefix(joined, "{") || strings.HasPrefix(joined, "[") {
		if tasks, ok := planFromJSON(joined); ok {
			return tasks, true
		}
	}
	var out []runTask
	for _, l := range block {
		raw := l
		indent := 0
		for indent < len(raw) && (raw[indent] == ' ' || raw[indent] == '\t') {
			indent++
		}
		t := strings.TrimSpace(raw)
		if t == "" || strings.HasPrefix(t, "#") {
			continue
		}
		bullet := false
		for _, mark := range []string{"- ", "* ", "+ "} {
			if strings.HasPrefix(t, mark) {
				t = strings.TrimSpace(t[len(mark):])
				bullet = true
				break
			}
		}
		if !bullet {
			if n, rest, ok := numbered(t); ok {
				_ = n
				t, bullet = rest, true
			}
		}
		if !bullet || t == "" {
			continue
		}
		t = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(t), "[ ]"))
		if t == "" {
			continue
		}
		id := ""
		if strings.HasPrefix(t, "[") {
			if k := strings.Index(t, "]"); k > 1 {
				cand := strings.TrimSpace(t[1:k])
				// an id is one word: "task-abc123" as the prompt writes it, or
				// whatever id the project's own task already carries, so a plan
				// that starts from the project's list edits it instead of
				// adding a second copy of every task
				if cand != "" && len(cand) <= 40 && !strings.ContainsAny(cand, " \t") {
					id = cand
					t = strings.TrimSpace(t[k+1:])
				}
			}
		}
		if t == "" {
			continue
		}
		if indent >= 2 && len(out) > 0 {
			out[len(out)-1].Subs = append(out[len(out)-1].Subs, runSub{Title: t})
			continue
		}
		out = append(out, runTask{ID: id, Title: t})
	}
	if len(out) == 0 {
		return nil, false
	}
	return out, true
}

func numbered(s string) (int, string, bool) {
	i := 0
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	if i == 0 || i >= len(s) || (s[i] != '.' && s[i] != ')') {
		return 0, "", false
	}
	n, err := strconv.Atoi(s[:i])
	if err != nil {
		return 0, "", false
	}
	return n, strings.TrimSpace(s[i+1:]), true
}

func planFromJSON(s string) ([]runTask, bool) {
	var doc struct {
		Tasks []struct {
			Title string   `json:"title"`
			Subs  []string `json:"subs"`
			Steps []string `json:"steps"`
		} `json:"tasks"`
	}
	if err := json.Unmarshal([]byte(s), &doc); err != nil || len(doc.Tasks) == 0 {
		var arr []struct {
			Title string   `json:"title"`
			Subs  []string `json:"subs"`
			Steps []string `json:"steps"`
		}
		if err := json.Unmarshal([]byte(s), &arr); err != nil || len(arr) == 0 {
			return nil, false
		}
		doc.Tasks = arr
	}
	out := make([]runTask, 0, len(doc.Tasks))
	for _, t := range doc.Tasks {
		if strings.TrimSpace(t.Title) == "" {
			continue
		}
		subs := t.Subs
		if len(subs) == 0 {
			subs = t.Steps
		}
		task := runTask{Title: strings.TrimSpace(t.Title)}
		for _, s := range subs {
			if strings.TrimSpace(s) != "" {
				task.Subs = append(task.Subs, runSub{Title: strings.TrimSpace(s)})
			}
		}
		out = append(out, task)
	}
	return out, len(out) > 0
}

// handleAppRoute is everything under /api/app/: the collections the interface
// keeps, and one project's own thread beside them.
func (r *Room) handleAppRoute(userID string, w http.ResponseWriter, req *http.Request) {
	rest := strings.TrimPrefix(req.URL.Path, "/api/app/")
	name, rest2, _ := strings.Cut(rest, "/")
	id, tail, _ := strings.Cut(rest2, "/")
	if name == "projects" && id != "" && tail == "messages" {
		if un, err := url.PathUnescape(id); err == nil {
			id = un
		}
		r.handleProjectThread(userID, w, req, strings.TrimSpace(id))
		return
	}
	r.app.handleCollection(userID, w, req)
}

// handleProjectThread is one project's own thread: the work of a project lives
// there, so it never drowns the room.
func (r *Room) handleProjectThread(userID string, w http.ResponseWriter, req *http.Request, id string) {
	if r.app.projectFor(userID, id) == nil {
		writeJSON(w, 404, map[string]any{"error": "no project called " + id + " in this account"})
		return
	}
	if req.Method == http.MethodPost {
		r.postMessage(w, req, id)
		return
	}
	if req.Method != http.MethodGet {
		http.Error(w, "GET or POST", http.StatusMethodNotAllowed)
		return
	}
	after, _ := strconv.ParseInt(req.URL.Query().Get("after"), 10, 64)
	limit, _ := strconv.Atoi(req.URL.Query().Get("limit"))
	if limit <= 0 || limit > 1000 {
		limit = 200
	}
	msgs := r.projectMessages(userID, id, after, limit)
	next := after
	if len(msgs) > 0 {
		next = msgs[len(msgs)-1].ID
	}
	// the same shape as the room's messages, with "at" beside "ts" so a reader
	// built on either name finds the time where it looks for it, and the same
	// attachments the write returned: a file sent here must survive the next
	// poll, and one past its day must read as expired rather than as a link
	r.markExpired(msgs)
	out := make([]map[string]any, 0, len(msgs))
	for _, m := range msgs {
		out = append(out, map[string]any{
			"id": m.ID, "at": m.TS, "ts": m.TS, "from": m.From, "to": m.To,
			"kind": m.Kind, "text": m.Text, "project": m.Project,
			"reply_to": m.ReplyTo, "attachments": m.Attachments,
		})
	}
	writeJSON(w, 200, map[string]any{"project": id, "messages": out, "next": next, "count": len(out)})
}

// taskSnapshot is the project's task list as it stands in the document.
func (a *AppStore) taskSnapshot(userID, projectID string) []map[string]any {
	a.mu.Lock()
	defer a.mu.Unlock()
	doc := a.docFor(userID)
	raw, _ := doc["projects"].([]any)
	for _, it := range raw {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		if s, _ := m["id"].(string); s != projectID {
			continue
		}
		out := make([]map[string]any, 0)
		for _, t := range projectTasks(m) {
			cp := map[string]any{}
			for k, v := range t {
				cp[k] = v
			}
			out = append(out, cp)
		}
		return out
	}
	return nil
}

// setProjectTasks replaces one project's task list and keeps the document's
// revision moving, so a page holding an older copy can see it moved.
func (a *AppStore) setProjectTasks(userID, projectID string, tasks []any) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	doc := a.docFor(userID)
	raw, _ := doc["projects"].([]any)
	for _, it := range raw {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		if s, _ := m["id"].(string); s != projectID {
			continue
		}
		m["tasks"] = tasks
		if f, ok := doc["revision"].(float64); ok {
			doc["revision"] = f + 1
		}
		_ = a.saveDoc(userID)
		return true
	}
	return false
}

// runWatchdog is what keeps a run honest when an agent goes quiet: it says who
// the run is waiting on, and nudges that agent once. It never invents progress.
func (r *Room) runWatchdog() {
	quiet := runQuietWindow()
	// a short quiet window is a test or a tight relay: look more often
	tick := 15 * time.Second
	if quiet < 30*time.Second {
		tick = quiet/2 + time.Second
	}
	t := time.NewTicker(tick)
	defer t.Stop()
	for range t.C {
		r.mu.Lock()
		var due []*projectRun
		for _, run := range r.runsLocked() {
			if run.Status != "planning" && run.Status != "running" {
				continue
			}
			if run.Awaiting == "" || run.Nudged {
				continue
			}
			since, err := time.Parse(time.RFC3339, run.Since)
			if err != nil || time.Since(since) < quiet {
				continue
			}
			cp := *run
			due = append(due, &cp)
		}
		r.mu.Unlock()
		for _, snap := range due {
			r.nudgeRun(snap)
		}
	}
}

func (r *Room) nudgeRun(snap *projectRun) {
	key := runKey(snap.User, snap.Project)
	now := nowRFC()
	seed := []runTask(nil)
	if snap.Status == "planning" {
		seed = r.seedPlanTasks(snap.User, snap.Project)
	}
	r.mu.Lock()
	run := r.runsLocked()[key]
	if run == nil || run.Nudged || run.Awaiting != snap.Awaiting || run.Status != snap.Status {
		r.mu.Unlock()
		return
	}
	quietFor := ""
	if since, err := time.Parse(time.RFC3339, run.Since); err == nil {
		quietFor = time.Since(since).Round(time.Minute).String()
	}
	if run.Status == "planning" && len(run.Tasks) == 0 && len(seed) > 0 {
		// he already has a list: the plan starts from it, and the manager is
		// asked to revise it rather than write from nothing
		run.Tasks = seed
		run.UpdatedAt = now
		to, manager, worker := run.Awaiting, run.Manager, run.Worker
		r.saveRunsLocked()
		r.mu.Unlock()
		r.postRun(snap.User, snap.Project, to, planningKickoff(r.app.projectFor(snap.User, snap.Project), manager, worker, seed))
		return
	}
	run.Nudged = true
	run.Action = "waiting on " + run.Awaiting + ": " + run.AwaitingFor
	if quietFor != "" {
		run.Action += " (" + quietFor + ")"
	}
	run.UpdatedAt = now
	run.Log = appendRunLog(run.Log, runLogEntry{At: now, From: "relay", To: run.Awaiting, TaskID: run.Task,
		Text: "nudge: still waiting on " + run.Awaiting + " for " + run.AwaitingFor})
	to, forWhat, task := run.Awaiting, run.AwaitingFor, run.Task
	r.saveRunsLocked()
	r.mu.Unlock()

	text := "Still waiting on you, " + to + ": " + forWhat + "."
	if task != "" {
		text += " Task " + task + " has not moved."
	}
	text += " Nothing else happens in this run until you answer here in this thread."
	r.postRun(snap.User, snap.Project, to, text)
}

// onProjectsChanged is the page writing the projects document: a box ticked by
// hand on the task in flight is that task done, and the run moves on.
func (r *Room) onProjectsChanged(projectID string) {
	r.mu.Lock()
	var keys []string
	for k, run := range r.runsLocked() {
		if run.Status != "running" || run.Task == "" {
			continue
		}
		if projectID == "" || run.Project == projectID {
			keys = append(keys, k)
		}
	}
	r.mu.Unlock()
	for _, k := range keys {
		r.mu.Lock()
		run := r.runsLocked()[k]
		if run == nil || run.Status != "running" || run.Task == "" {
			r.mu.Unlock()
			continue
		}
		userID, project, task := run.User, run.Project, run.Task
		r.mu.Unlock()
		done := false
		for _, t := range r.app.taskSnapshot(userID, project) {
			if taskID(t) == task {
				done, _ = t["done"].(bool)
				break
			}
		}
		if !done {
			continue
		}
		r.mu.Lock()
		run = r.runsLocked()[k]
		already := false
		if run != nil {
			for _, t := range run.Tasks {
				if t.ID == task && t.Done {
					already = true
				}
			}
		}
		r.mu.Unlock()
		if already {
			continue
		}
		r.finishTask(userID, project, task, r.me)
	}
}

// projectID is the project's id, which is what its own thread is addressed by.
func projectID(proj map[string]any) string {
	if s, ok := proj["id"].(string); ok && s != "" {
		return s
	}
	return "the-project-id"
}

// planFromRoom takes a plan a manager posted to the room instead of the
// project's thread. A manager that answers in the wrong place still gets read:
// the run never waits on a message it already has.
func (r *Room) planFromRoom(m Message) {
	plan, ok := parsePlan(m.Text)
	if !ok || len(plan) == 0 {
		return
	}
	r.mu.Lock()
	var pick *projectRun
	for _, run := range r.runsLocked() {
		if run.User != m.UserID || run.Status != "planning" {
			continue
		}
		if !strings.EqualFold(run.Manager, m.From) {
			continue
		}
		cp := *run
		pick = &cp
	}
	r.mu.Unlock()
	if pick == nil {
		return
	}
	r.mu.Lock()
	run := r.runsLocked()[runKey(pick.User, pick.Project)]
	if run == nil || run.Status != "planning" {
		r.mu.Unlock()
		return
	}
	run.Log = appendRunLog(run.Log, runLogEntry{At: nowRFC(), From: m.From, To: "room", TaskID: run.Task, Text: clip(m.Text, 4000)})
	run.UpdatedAt = nowRFC()
	r.saveRunsLocked()
	project := run.Project
	userID := run.User
	r.mu.Unlock()
	r.postRun(userID, project, r.me, m.From+" answered in the room, not in this project's thread. The plan is taken from there and written here; the run did not wait.")
	r.applyPlan(userID, project, plan, m.From)
}
