import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApp } from '../store/AppStore';
import { useRun, useProjectThread } from '../lib/useRun';
import { useRelayAgents } from '../lib/hooks';
import { RunPanel } from '../components/RunPanel';
import { Button, EmptyState, Icon, Label, PageHeader, Progress, Avatar } from '../ui/kit';
import { ConfirmDialog, Modal } from '../ui/overlays';
import { copyText, cx, directionOf, dueLabel, tintFor, uid } from '../lib/util';
import type { Memory, Project, RelayAgent, Task } from '../lib/types';

const OWNER_ANY = 'any';

const ownerName = (agents: RelayAgent[], id: string) =>
  !id || id === OWNER_ANY ? 'any available agent' : agents.find((agent) => agent.name === id)?.name || id;

function buildPrompt({
  project,
  tasks,
  memories,
  agents,
  extra,
}: {
  project: Project;
  tasks: Task[];
  memories: Memory[];
  agents: RelayAgent[];
  extra?: string;
}) {
  const lines: string[] = [];
  lines.push(`Project: ${project.name}`);
  lines.push(`Goal: ${project.goal}`);
  lines.push('');
  lines.push('Remaining tasks:');
  if (!tasks.length) lines.push('- (none left, every task is ticked)');
  tasks.forEach((task) => lines.push(`- [ ] ${task.title} — owner: ${ownerName(agents, task.agentId)}`));
  if (memories.length) {
    lines.push('');
    lines.push('Relevant memory:');
    memories
      .slice(0, 4)
      .forEach((memory) => lines.push(`- ${memory.title} (${memory.confidence}% confidence): ${memory.body}`));
  }
  if (extra) {
    lines.push('');
    lines.push(`Note: ${extra}`);
  }
  lines.push('');
  lines.push(
    'Instructions: work the tasks above in order. When a task is finished, tick it off on the project, write a one-line completion note with the time, and push the outcome to Collective Memory. Ask me before changing the goal.',
  );
  return lines.join('\n');
}

function TaskCheck({ done, onClick, working, color }: { done: boolean; onClick: () => void; working: boolean; color: string }) {
  return (
    <button
      onClick={onClick}
      aria-label={done ? 'Mark as not done' : 'Mark as done'}
      className="relative mt-[1px] flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] border transition-colors"
      style={{
        borderColor: done ? color : 'var(--line-strong)',
        background: done ? color : 'transparent',
        boxShadow: done ? `0 0 12px color-mix(in srgb, ${color} 45%, transparent)` : 'none',
      }}
    >
      <AnimatePresence>
        {done && (
          <motion.span
            initial={{ scale: 0.4, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.4, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 500, damping: 22 }}
            style={{ color: 'var(--bg)' }}
          >
            <Icon name="check" size={12} stroke={2.6} />
          </motion.span>
        )}
        {working && !done && (
          <motion.span
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="pulse-ring absolute inset-0 rounded-[5px]"
            style={{ boxShadow: `0 0 0 1px ${color}` }}
          />
        )}
      </AnimatePresence>
    </button>
  );
}

function TaskRow({
  project,
  task,
  relayAgents,
  onInject,
  workingAgent,
}: {
  project: Project;
  task: Task;
  relayAgents: RelayAgent[];
  onInject: (taskId: string) => void;
  workingAgent?: string | null;
}) {
  const { state, actions } = useApp();
  const agent = state.agents.find((candidate) => candidate.id === task.agentId) || relayAgents.find((candidate) => candidate.name === task.agentId);
  const tint = (agent && 'color' in agent && agent.color && tintFor(agent.name)) || 'var(--accent)';
  const working = !!workingAgent && workingAgent !== '';
  const role = task.agentId && task.agentId === project.leader ? 'leader' : task.agentId && task.agentId === project.worker ? 'worker' : '';
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(task.title);
  const direction = directionOf(task.title);

  return (
    <div
      className={cx('border-t px-3 py-2.5 transition-colors sm:px-4', working && 'bg-[color-mix(in_srgb,var(--accent)_5%,transparent)]')}
      style={{ borderColor: 'var(--line)' }}
    >
      <div className="flex items-start gap-[10px]" dir={direction} data-task-row>
        <TaskCheck
          done={task.done}
          working={working}
          color={tint}
          onClick={() =>
            task.done
              ? actions.untickTask(project.id, task.id)
              : actions.tickTask(project.id, task.id, (agent && 'id' in agent && agent.id) || 'any')
          }
        />
        <div className="min-w-0 flex-1">
          {editing ? (
            <div className="flex items-center gap-1.5">
              <input
                className="field !py-1 !text-[12.5px]"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                autoFocus
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    actions.updateTask(project.id, task.id, { title: title.trim() || task.title });
                    setEditing(false);
                  }
                  if (event.key === 'Escape') setEditing(false);
                }}
              />
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  actions.updateTask(project.id, task.id, { title: title.trim() || task.title });
                  setEditing(false);
                }}
              >
                Save
              </Button>
            </div>
          ) : (
            <button
              onDoubleClick={() => setEditing(true)}
              onClick={() =>
                task.done
                  ? actions.untickTask(project.id, task.id)
                  : actions.tickTask(project.id, task.id, (agent && 'id' in agent && agent.id) || 'any')
              }
              className="block w-full"
              style={{ textAlign: 'start' }}
            >
              <span
                className="text-[12.5px] leading-snug transition-all"
                style={{
                  color: task.done ? 'var(--faint)' : 'var(--ink)',
                  textDecoration: task.done ? 'line-through' : 'none',
                  textDecorationThickness: '1px',
                  textDecorationColor: 'color-mix(in srgb, var(--faint) 70%, transparent)',
                }}
              >
                {task.title}
              </span>
            </button>
          )}
          {task.done && task.completedAt && (
            <div className="mt-1 flex items-start gap-1.5 text-[10.5px] leading-snug text-[var(--faint)]">
              <Icon name="check" size={10} className="mt-[2px] shrink-0" style={{ color: tint }} />
              <span>
                {task.note || 'Ticked off.'} <span className="mono">· {new Date(task.completedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
              </span>
            </div>
          )}
          {working && (
            <div className="mt-1 text-[10.5px] text-[var(--accent)]" dir="auto">
              {workingAgent} is working on it…
            </div>
          )}
        </div>
        <div
          className="flex shrink-0 items-center gap-1"
          style={direction === 'rtl' ? { marginRight: 'auto' } : undefined}
        >
          {role && (
            <span className="mono shrink-0 text-[9.5px] uppercase tracking-wide text-[var(--faint)]" aria-label={`Owned by the ${role}`}>
              {role}
            </span>
          )}
          <select
            value={task.agentId}
            onChange={(event) => actions.updateTask(project.id, task.id, { agentId: event.target.value })}
            className="max-w-[112px] rounded-md border bg-transparent px-1.5 py-[3px] text-[10.5px] text-[var(--dim)] outline-none"
            style={{ borderColor: 'var(--line)' }}
            aria-label="Task owner"
          >
            <option value={OWNER_ANY}>Any available</option>
            {relayAgents.map((relayAgent) => (
              <option value={relayAgent.name} key={relayAgent.name}>
                {relayAgent.name}
              </option>
            ))}
          </select>
          <button
            onClick={() => onInject(task.id)}
            className="rounded p-1 text-[var(--faint)] hover:text-[var(--ink)]"
            aria-label="Inject this task"
            title="Inject this task"
          >
            <Icon name="bolt" size={13} />
          </button>
          <button
            onClick={() => actions.deleteTask(project.id, task.id)}
            className="rounded p-1 text-[var(--faint)] hover:text-[var(--bad)]"
            aria-label="Delete task"
          >
            <Icon name="trash" size={13} />
          </button>
        </div>
      </div>
    </div>
  );
}

function ProjectCard({
  project,
  highlight,
  onInject,
  relayAgents,
  onRefreshDoc,
}: {
  project: Project;
  highlight: boolean;
  onInject: (projectId: string, taskId?: string) => void;
  relayAgents: RelayAgent[];
  onRefreshDoc: () => void;
}) {
  const { state, actions } = useApp();
  const run = useRun(state.settings.relayUrl, project.id, onRefreshDoc);
  const thread = useProjectThread(state.settings.relayUrl, project.id);
  const [draft, setDraft] = useState('');
  const [owner, setOwner] = useState(project.worker || OWNER_ANY);
  const [confirming, setConfirming] = useState(false);

  const done = project.tasks.filter((task) => task.done).length;
  const percent = project.tasks.length ? (done / project.tasks.length) * 100 : 0;
  const lead = state.agents.find((agent) => agent.id === project.owner);
  const team = useMemo(() => {
    const names: string[] = [];
    // The pair already on the project comes first, so a saved name always has
    // an option of its own even before the roster answers.
    [project.leader, project.worker].forEach((name) => {
      if (name && !names.includes(name)) names.push(name);
    });
    relayAgents.forEach((agent) => agent.name && !names.includes(agent.name) && names.push(agent.name));
    state.agents.forEach((agent) => agent.name && !names.includes(agent.name) && names.push(agent.name));
    return names;
  }, [relayAgents, state.agents, project.leader, project.worker]);

  // A new task goes to the project's worker unless someone picks otherwise.
  useEffect(() => {
    setOwner((current) => (current === OWNER_ANY && project.worker ? project.worker : current));
  }, [project.worker]);
  const status = run.run?.status;
  const live = status === 'planning' || status === 'running';

  const addTask = () => {
    const title = draft.trim();
    if (!title) return;
    actions.addTask(project.id, {
      id: uid('task'),
      title,
      agentId: owner,
      done: false,
      completedAt: null,
      note: '',
    });
    setDraft('');
  };

  const start = () => {
    const online = relayAgents.filter((agent) => agent.online).map((agent) => agent.name);
    const everyone = relayAgents.map((agent) => agent.name);
    const manager = project.leader || online[0] || everyone[0] || '';
    const worker = project.worker || online[1] || online[0] || everyone[1] || everyone[0] || '';
    if (!manager || !worker) {
      actions.toast('A run needs two agents', 'Add a manager and a worker on the roster first.', 'amber');
      return;
    }
    void run.start(manager, worker);
  };

  return (
    <motion.section
      layout
      className="card overflow-hidden"
      style={
        highlight
          ? { borderColor: 'color-mix(in srgb, var(--accent) 45%, transparent)', boxShadow: '0 0 0 3px color-mix(in srgb, var(--accent) 8%, transparent)' }
          : undefined
      }
    >
      <div className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="truncate text-[15px] font-semibold tracking-[-0.01em]" dir={directionOf(project.name)}>
                {project.name}
              </h3>
              {live && (
                <span className="chip !h-[19px] !text-[10px] !text-[var(--accent)]">
                  {status === 'planning' ? 'planning' : 'running'}
                </span>
              )}
            </div>
            <p className="mt-1 max-w-[560px] text-[12px] leading-relaxed text-[var(--dim)]" dir="auto">
              {project.goal}
            </p>
            <div
              className="mt-2.5 grid gap-2.5 rounded-[10px] border p-2.5 sm:grid-cols-2"
              style={{ borderColor: 'var(--line)', background: 'var(--bg)' }}
            >
              {([
                ['leader', 'Leader', 'Splits the work, sets the tasks and reviews before anything is delivered.'],
                ['worker', 'Worker', 'Executes the tasks and reports the result.'],
              ] as const).map(([field, label, duty]) => (
                <div key={field} className="min-w-0">
                  <Label>{label}</Label>
                  <select
                    className="field mt-1 !py-1 !text-[12px]"
                    value={project[field] || ''}
                    onChange={(event) => actions.updateProject(project.id, { [field]: event.target.value || null })}
                    aria-label={`Project ${field}`}
                  >
                    <option value="">unassigned</option>
                    {team.map((name) => (
                      <option value={name} key={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[10.5px] leading-snug text-[var(--faint)]">{duty}</p>
                </div>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-[10.5px] text-[var(--faint)]">
              {lead && !project.leader && (
                <span className="flex items-center gap-1.5">
                  <Avatar agent={lead} size={15} /> {lead.name} leads
                </span>
              )}
              {project.due && (
                <span className="mono">
                  due {dueLabel(project.due)}
                </span>
              )}
              <span className="mono">
                {project.tasks.length} {project.tasks.length === 1 ? 'task' : 'tasks'}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" onClick={() => onInject(project.id)} icon="bolt">
              <span className="hidden sm:inline">Inject prompt</span>
            </Button>
            {live ? (
              <Button size="sm" onClick={() => void run.stop()} disabled={run.busy}>
                Stop
              </Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                disabled={project.tasks.length > 0 && done === project.tasks.length}
                onClick={start}
              >
                Run project
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setConfirming(true)} aria-label="Delete project">
              <Icon name="trash" size={14} />
            </Button>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-2.5">
          <Progress value={percent} height={5} />
          <span className="mono num shrink-0 text-[11px] text-[var(--dim)]">
            {done}/{project.tasks.length}
          </span>
        </div>
      </div>

      {!run.run && run.error && (
        <div className="border-t px-3 py-2.5 text-[11.5px] sm:px-4" style={{ borderColor: 'var(--line)', color: 'var(--bad)' }}>
          The relay did not start the run: {run.error}
        </div>
      )}

      {run.run && (
        <RunPanel
          project={project}
          run={run.run}
          error={run.error}
          busy={run.busy}
          thread={thread.messages}
          onApprove={() => void run.approve()}
          onAccept={() => void run.accept()}
          onStop={() => void run.stop()}
          onRefresh={() => void run.refresh()}
          onSay={thread.send}
          sending={thread.sending}
        />
      )}

      <div>
        {project.tasks.map((task) => (
          <TaskRow
            project={project}
            task={task}
            relayAgents={relayAgents}
            onInject={(taskId) => onInject(project.id, taskId)}
            workingAgent={run.run?.currentTaskId === task.id ? run.run?.currentAgent || '' : ''}
            key={task.id}
          />
        ))}
        {project.tasks.length === 0 && (
          <div className="border-t px-4 py-3 text-[12px] text-[var(--faint)]" style={{ borderColor: 'var(--line)' }}>
            No tasks yet. Add one below.
          </div>
        )}
      </div>

      <div className="flex items-center gap-1.5 border-t px-3 py-2.5 sm:px-4" style={{ borderColor: 'var(--line)' }}>
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && addTask()}
          placeholder="Add a task"
          className="field !h-8 !py-1 !text-[12px]"
          aria-label={`Add task to ${project.name}`}
          dir="auto"
        />
        <select
          value={owner}
          onChange={(event) => setOwner(event.target.value)}
          className="h-8 shrink-0 rounded-md border bg-transparent px-1.5 text-[11px] text-[var(--dim)] outline-none"
          style={{ borderColor: 'var(--line)' }}
          aria-label="New task owner"
        >
          <option value={OWNER_ANY}>Any available</option>
          {relayAgents.map((relayAgent) => (
            <option value={relayAgent.name} key={relayAgent.name}>
              {relayAgent.name}
            </option>
          ))}
        </select>
        <Button size="sm" onClick={addTask} disabled={!draft.trim()} aria-label="Add task">
          <Icon name="plus" size={14} />
        </Button>
      </div>

      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => actions.deleteProject(project.id)}
        title={`Delete ${project.name}?`}
        body="The project and its tasks go. Memories that came out of it stay in the vault."
      />
    </motion.section>
  );
}

function NewProjectDialog({ open, onClose, relayAgents }: { open: boolean; onClose: () => void; relayAgents: RelayAgent[] }) {
  const { actions } = useApp();
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [owner, setOwner] = useState(OWNER_ANY);
  const [due, setDue] = useState(new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10));
  const [tasks, setTasks] = useState('');

  useEffect(() => {
    if (!open) return;
    setName('');
    setGoal('');
    setTasks('');
    setOwner(OWNER_ANY);
  }, [open]);

  const create = () => {
    if (!name.trim()) return;
    const list: Task[] = tasks
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((title) => ({ id: uid('task'), title, agentId: OWNER_ANY, done: false, completedAt: null, note: '' }));
    actions.addProject({
      id: uid('prj'),
      name: name.trim(),
      goal: goal.trim() || 'No goal written yet.',
      owner,
      due: new Date(due).toISOString(),
      createdAt: new Date().toISOString(),
      tasks: list,
    });
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      kicker="New project"
      title="What is the room building?"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={create} disabled={!name.trim()}>
            Create project
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
        <div>
          <Label className="mb-1.5">Name</Label>
          <input className="field" value={name} onChange={(event) => setName(event.target.value)} placeholder="Relay v0.4" />
        </div>
        <div>
          <Label className="mb-1.5">Goal</Label>
          <textarea
            className="field min-h-[70px] resize-y"
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
            placeholder="One sentence the agents can check work against."
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label className="mb-1.5">Owner</Label>
            <select className="field" value={owner} onChange={(event) => setOwner(event.target.value)}>
              <option value={OWNER_ANY}>Any available</option>
              {relayAgents.map((agent) => (
                <option value={agent.name} key={agent.name}>
                  {agent.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label className="mb-1.5">Due</Label>
            <input type="date" className="field" value={due} onChange={(event) => setDue(event.target.value)} />
          </div>
        </div>
        <div>
          <Label className="mb-1.5">Tasks, one per line</Label>
          <textarea
            className="field min-h-[80px] resize-y"
            value={tasks}
            onChange={(event) => setTasks(event.target.value)}
            placeholder={'Write the schema\nWire the list view\nShip the phone pass'}
          />
        </div>
      </div>
    </Modal>
  );
}

function InjectPromptDialog({
  open,
  onClose,
  projectId,
  taskId,
  label = 'Inject project prompt',
}: {
  open: boolean;
  onClose: () => void;
  projectId?: string;
  taskId?: string;
  label?: string;
}) {
  const { state, actions } = useApp();
  const { agents: relayAgents } = useRelayAgents(state.settings.relayUrl);
  const [selected, setSelected] = useState(projectId || state.projects[0]?.id);
  const [checked, setChecked] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!open) return;
    const id = projectId || state.projects[0]?.id;
    setSelected(id);
    const project = state.projects.find((candidate) => candidate.id === id);
    const open_ = (project?.tasks || []).filter((task) => !task.done);
    setChecked(Object.fromEntries(open_.map((task) => [task.id, taskId ? task.id === taskId : true])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId, taskId]);

  const project = state.projects.find((candidate) => candidate.id === selected);
  const pending = (project?.tasks || []).filter((task) => !task.done);
  const chosen = pending.filter((task) => checked[task.id]);

  const memories = useMemo(() => {
    if (!project) return [];
    const words = `${project.name} ${project.goal}`
      .toLowerCase()
      .split(/\W+/)
      .filter((word) => word.length > 3);
    const scored = state.memories
      .map((memory) => ({
        memory,
        score: words.filter((word) =>
          `${memory.title} ${memory.body} ${memory.tags.join(' ')}`.toLowerCase().includes(word),
        ).length,
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score);
    return (scored.length ? scored.map((entry) => entry.memory) : state.memories).slice(0, 3);
  }, [project, state.memories]);

  const text = project ? buildPrompt({ project, tasks: chosen, memories, agents: relayAgents }) : '';

  const copy = async () => {
    const ok = await copyText(text);
    actions.toast(
      ok ? 'Prompt copied' : 'Copy failed',
      ok ? 'Paste it into any agent.' : 'Select the text and copy it manually.',
      ok ? 'emerald' : 'coral',
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      kicker={label}
      title={project ? project.name : 'Pick a project'}
      width={620}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button onClick={copy} icon="copy">
            Copy embedded prompt
          </Button>
        </>
      }
    >
      {state.projects.length === 0 ? (
        <p className="text-[13px] text-[var(--dim)]">Create a project first, then it can be injected into a thread.</p>
      ) : (
        <div className="space-y-4">
          <div>
            <Label className="mb-1.5">Project</Label>
            <select
              className="field"
              value={selected}
              onChange={(event) => {
                setSelected(event.target.value);
                const next = state.projects.find((candidate) => candidate.id === event.target.value);
                setChecked(
                  Object.fromEntries((next?.tasks || []).filter((task) => !task.done).map((task) => [task.id, true])),
                );
              }}
            >
              {state.projects.map((candidate) => (
                <option value={candidate.id} key={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <Label>Tasks to include</Label>
              <button
                className="text-[11px] text-[var(--dim)] hover:text-[var(--ink)]"
                onClick={() =>
                  setChecked(Object.fromEntries(pending.map((task) => [task.id, chosen.length !== pending.length])))
                }
              >
                {chosen.length === pending.length ? 'Clear all' : 'Select all'}
              </button>
            </div>
            <div className="space-y-1">
              {pending.length === 0 && <div className="text-[12px] text-[var(--faint)]">No pending tasks. The prompt will say so.</div>}
              {pending.map((task) => (
                <label
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-[color-mix(in_srgb,var(--ink)_4%,transparent)]"
                  key={task.id}
                >
                  <input
                    type="checkbox"
                    checked={!!checked[task.id]}
                    onChange={(event) => setChecked((current) => ({ ...current, [task.id]: event.target.checked }))}
                    className="h-3.5 w-3.5"
                  />
                  <span className="flex-1 text-[12.5px]">{task.title}</span>
                  <span className="text-[10.5px] text-[var(--faint)]">{ownerName(relayAgents, task.agentId)}</span>
                </label>
              ))}
            </div>
          </div>
          <div>
            <Label className="mb-1.5">Context block</Label>
            <pre
              className="mono max-h-[220px] overflow-auto whitespace-pre-wrap rounded-[10px] border p-3 text-[11px] leading-relaxed text-[var(--dim)]"
              style={{ borderColor: 'var(--line)', background: 'var(--bg)' }}
            >
              {text}
            </pre>
          </div>
        </div>
      )}
    </Modal>
  );
}

export function ProjectsPage() {
  const { state, actions } = useApp();
  const { agents: relayAgents } = useRelayAgents(state.settings.relayUrl);
  const [search, setSearch] = useSearchParams();
  const [inject, setInject] = useState<{ projectId: string; taskId?: string } | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const focus = search.get('focus');
  const creating = search.get('new') === '1';

  useEffect(() => {
    if (!focus) return;
    setHighlight(focus);
    const node = document.getElementById(`project-${focus}`);
    node?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const timer = setTimeout(() => setHighlight(null), 2200);
    return () => clearTimeout(timer);
  }, [focus]);

  const done = state.projects.reduce((sum, project) => sum + project.tasks.filter((task) => task.done).length, 0);
  const total = state.projects.reduce((sum, project) => sum + project.tasks.length, 0);

  return (
    <div className="space-y-4">
      <PageHeader
        kicker="Projects and agent tasks"
        title="Work with owners, not a backlog."
        action={
          <div className="flex items-center gap-2">
            <span className="mono num hidden text-[11px] text-[var(--faint)] sm:block">
              {done}/{total} ticked
            </span>
            <Button variant="primary" size="sm" onClick={() => setSearch({ new: '1' })} icon="plus">
              New project
            </Button>
          </div>
        }
      />
      {state.projects.length === 0 && (
        <EmptyState
          icon="projects"
          title="No projects yet"
          body="A project is a goal, a list of tasks, and the agents who own them."
          action={
            <Button variant="primary" onClick={() => setSearch({ new: '1' })}>
              Create the first one
            </Button>
          }
        />
      )}
      <div className="space-y-4">
        {state.projects.map((project) => (
          <div id={`project-${project.id}`} key={project.id}>
            <ProjectCard
              project={project}
              highlight={highlight === project.id}
              relayAgents={relayAgents}
              onRefreshDoc={() => actions.pullFromRelay({ quiet: true })}
              onInject={(projectId, taskId) => setInject({ projectId, taskId })}
            />
          </div>
        ))}
      </div>
      <NewProjectDialog
        open={creating}
        onClose={() => setSearch({}, { replace: true })}
        relayAgents={relayAgents}
      />
      <InjectPromptDialog
        open={!!inject}
        onClose={() => setInject(null)}
        projectId={inject?.projectId}
        taskId={inject?.taskId}
        label={inject?.taskId ? 'Inject task prompt' : 'Inject project prompt'}
      />
    </div>
  );
}
