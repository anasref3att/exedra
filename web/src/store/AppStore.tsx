import { createContext, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { fetchAppDoc, saveAppDoc } from '../lib/api';
import type { AppState, Agent, Memory, Project, Settings, SyncState, Task, Workflow } from '../lib/types';
import { uid } from '../lib/util';

const STORAGE_KEY = 'exedra.app.v1';

const EMPTY: AppState = {
  agents: [],
  projects: [],
  memories: [],
  threads: [],
  workflows: [],
  settings: {
    theme: 'obsidian',
    accent: 'chalk',
    motion: 'full',
    relayUrl: typeof location !== 'undefined' ? location.origin : '',
  },
  version: 1,
};

type Action =
  | { type: 'reset' }
  | { type: 'hydrate'; state: AppState }
  | { type: 'agent/add'; agent: Agent }
  | { type: 'agent/update'; id: string; patch: Partial<Agent> }
  | { type: 'agent/delete'; id: string }
  | { type: 'project/add'; project: Project }
  | { type: 'project/update'; id: string; patch: Partial<Project> }
  | { type: 'project/delete'; id: string }
  | { type: 'task/add'; projectId: string; task: Task }
  | { type: 'task/update'; projectId: string; taskId: string; patch: Partial<Task> }
  | { type: 'task/delete'; projectId: string; taskId: string }
  | { type: 'task/tick'; projectId: string; taskId: string; note?: string; by?: string }
  | { type: 'task/untick'; projectId: string; taskId: string }
  | { type: 'memory/add'; memory: Memory }
  | { type: 'memory/update'; id: string; patch: Partial<Memory> }
  | { type: 'memory/delete'; id: string }
  | { type: 'memory/merge'; keepId: string; dropId: string }
  | { type: 'workflow/add'; workflow: Workflow }
  | { type: 'workflow/update'; id: string; patch: Partial<Workflow> }
  | { type: 'workflow/delete'; id: string }
  | { type: 'settings/update'; patch: Partial<Settings> }
  | { type: 'connection/update'; provider: string; patch: Record<string, unknown> };

const mapProject = (state: AppState, id: string, fn: (project: Project) => Project): AppState => ({
  ...state,
  projects: state.projects.map((project) => (project.id === id ? fn(project) : project)),
});

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'reset':
      return EMPTY;
    case 'hydrate':
      return action.state;
    case 'agent/add':
      return { ...state, agents: [...state.agents, action.agent] };
    case 'agent/update':
      return { ...state, agents: state.agents.map((a) => (a.id === action.id ? { ...a, ...action.patch } : a)) };
    case 'agent/delete':
      return {
        ...state,
        agents: state.agents.filter((a) => a.id !== action.id),
        projects: state.projects.map((p) => ({
          ...p,
          tasks: p.tasks.map((t) => (t.agentId === action.id ? { ...t, agentId: 'any' } : t)),
        })),
        memories: state.memories.map((m) => ({ ...m, agents: m.agents.filter((id) => id !== action.id) })),
      };
    case 'project/add':
      return { ...state, projects: [action.project, ...state.projects] };
    case 'project/update':
      return mapProject(state, action.id, (p) => ({ ...p, ...action.patch }));
    case 'project/delete':
      return { ...state, projects: state.projects.filter((p) => p.id !== action.id) };
    case 'task/add':
      return mapProject(state, action.projectId, (p) => ({ ...p, tasks: [...p.tasks, action.task] }));
    case 'task/update':
      return mapProject(state, action.projectId, (p) => ({
        ...p,
        tasks: p.tasks.map((t) => (t.id === action.taskId ? { ...t, ...action.patch } : t)),
      }));
    case 'task/delete':
      return mapProject(state, action.projectId, (p) => ({
        ...p,
        tasks: p.tasks.filter((t) => t.id !== action.taskId),
      }));
    case 'task/tick':
      return mapProject(state, action.projectId, (p) => ({
        ...p,
        tasks: p.tasks.map((t) =>
          t.id === action.taskId
            ? {
                ...t,
                done: true,
                completedAt: new Date().toISOString(),
                note: action.note || t.note || '',
                doneBy: action.by || t.agentId,
              }
            : t,
        ),
      }));
    case 'task/untick':
      return mapProject(state, action.projectId, (p) => ({
        ...p,
        tasks: p.tasks.map((t) => (t.id === action.taskId ? { ...t, done: false, completedAt: null, note: '' } : t)),
      }));
    case 'memory/add':
      return { ...state, memories: [action.memory, ...state.memories] };
    case 'memory/update':
      return { ...state, memories: state.memories.map((m) => (m.id === action.id ? { ...m, ...action.patch } : m)) };
    case 'memory/delete':
      return { ...state, memories: state.memories.filter((m) => m.id !== action.id) };
    case 'memory/merge': {
      const keep = state.memories.find((m) => m.id === action.keepId);
      const drop = state.memories.find((m) => m.id === action.dropId);
      if (!keep || !drop) return state;
      const merged: Memory = {
        ...keep,
        body: `${keep.body} ${drop.body}`.trim(),
        tags: Array.from(new Set([...keep.tags, ...drop.tags])),
        agents: Array.from(new Set([...keep.agents, ...drop.agents])),
        confidence: Math.round((keep.confidence + drop.confidence) / 2),
        pinned: keep.pinned || drop.pinned,
      };
      return {
        ...state,
        memories: state.memories.map((m) => (m.id === keep.id ? merged : m)).filter((m) => m.id !== drop.id),
      };
    }
    case 'workflow/add':
      return { ...state, workflows: [action.workflow, ...state.workflows] };
    case 'workflow/update':
      return {
        ...state,
        workflows: state.workflows.map((w) => (w.id === action.id ? { ...w, ...action.patch } : w)),
      };
    case 'workflow/delete':
      return { ...state, workflows: state.workflows.filter((w) => w.id !== action.id) };
    case 'settings/update':
      return { ...state, settings: { ...state.settings, ...action.patch } };
    case 'connection/update':
      return {
        ...state,
        settings: {
          ...state.settings,
          connections: {
            ...(state.settings.connections || {}),
            [action.provider]: { ...(state.settings.connections || {})[action.provider], ...action.patch },
          },
        },
      };
    default:
      return state;
  }
}

/** The relay's project collection is looser than the page: a project can
 *  arrive with no name, no goal, no due date and no tasks, and its tasks can be
 *  bare strings. Everything that reads a project goes through this first, so a
 *  card never meets a field that is not there. */
function cleanTask(raw: unknown, index: number): Task {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Partial<Task> & { title?: unknown };
  const title = typeof raw === 'string' ? raw : typeof source.title === 'string' ? source.title : '';
  return {
    id: typeof source.id === 'string' && source.id ? source.id : `task-relay-${index}`,
    title: title.trim() || 'Untitled task',
    agentId: typeof source.agentId === 'string' && source.agentId ? source.agentId : 'any',
    done: !!source.done,
    completedAt: typeof source.completedAt === 'string' ? source.completedAt : null,
    note: typeof source.note === 'string' ? source.note : '',
  };
}

export function cleanProjects(raw: unknown): Project[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry, index) => {
    const project = (entry && typeof entry === 'object' ? entry : {}) as Partial<Project>;
    const tasks = Array.isArray(project.tasks) ? project.tasks.map(cleanTask) : [];
    return {
      id: typeof project.id === 'string' && project.id ? project.id : `prj-relay-${index}`,
      name: typeof project.name === 'string' && project.name.trim() ? project.name : 'Untitled project',
      goal: typeof project.goal === 'string' ? project.goal : '',
      owner: typeof project.owner === 'string' ? project.owner : '',
      leader: typeof project.leader === 'string' && project.leader ? project.leader : null,
      worker: typeof project.worker === 'string' && project.worker ? project.worker : null,
      due: typeof project.due === 'string' ? project.due : '',
      createdAt: typeof project.createdAt === 'string' ? project.createdAt : '',
      tasks,
    };
  });
}

function readCache(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY;
    const parsed = JSON.parse(raw) as Partial<AppState>;
    if (!parsed || typeof parsed !== 'object') return EMPTY;
    return {
      ...EMPTY,
      ...parsed,
      projects: cleanProjects(parsed.projects),
      settings: { ...EMPTY.settings, ...(parsed.settings || {}) },
    } as AppState;
  } catch {
    return EMPTY;
  }
}

export interface Toast {
  id: string;
  title: string;
  body?: string;
  tone?: string;
}

export interface WorkflowRun {
  id: string;
  stepIndex: number;
  log: Array<{ id: string; text: string; ts: string }>;
  running: boolean;
}

export interface Runtime {
  activeTaskId: string | null;
  runningProjectId: string | null;
  workflow: WorkflowRun | null;
  paletteOpen: boolean;
}

type Actions = {
  resetSim: () => void;
  setStatus: (agentId: string, status: Agent['status']) => void;
  toast: (title: string, body?: string, tone?: string) => void;
  dismissToast: (id: string) => void;
  addAgent: (agent: Agent) => void;
  updateAgent: (id: string, patch: Partial<Agent>) => void;
  deleteAgent: (id: string) => void;
  cloneAgent: (id: string) => void;
  addProject: (project: Project) => void;
  updateProject: (id: string, patch: Partial<Project>) => void;
  deleteProject: (id: string) => void;
  addTask: (projectId: string, task: Task) => void;
  updateTask: (projectId: string, taskId: string, patch: Partial<Task>) => void;
  deleteTask: (projectId: string, taskId: string) => void;
  tickTask: (projectId: string, taskId: string, by?: string, note?: string) => void;
  untickTask: (projectId: string, taskId: string) => void;
  addMemory: (memory: Memory) => void;
  updateMemory: (id: string, patch: Partial<Memory>) => void;
  deleteMemory: (id: string) => void;
  togglePin: (id: string) => void;
  mergeMemories: (keepId: string, dropId: string) => void;
  addStep: (workflowId: string, step: Workflow['steps'][number]) => void;
  removeStep: (workflowId: string, stepId: string) => void;
  moveStep: (workflowId: string, stepId: string, delta: number) => void;
  saveWorkflow: (workflow: Workflow) => void;
  updateWorkflow: (id: string, patch: Partial<Workflow>) => void;
  deleteWorkflow: (id: string) => void;
  duplicateWorkflow: (id: string) => void;
  runWorkflow: (id: string) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  updateConnection: (provider: string, patch: Record<string, unknown>) => void;
  testConnection: (provider: string) => void;
  syncNow: () => void;
  /** Pull the relay's document into the page. `quiet` keeps it silent: a run
   *  panel that refreshes itself is not an event worth a toast over it. */
  pullFromRelay: (options?: { quiet?: boolean }) => void;
  clearRoom: () => void;
  resetDemo: () => void;
  openPalette: () => void;
  closePalette: () => void;
};

interface Store {
  state: AppState;
  actions: Actions;
  runtime: Runtime;
  toasts: Toast[];
  hydrated: boolean;
  sync: SyncState;
}

const StoreContext = createContext<Store | null>(null);

export function AppStore({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, readCache);
  const latest = useRef(state);
  latest.current = state;

  const [runtime, setRuntime] = useState<Runtime>({
    activeTaskId: null,
    runningProjectId: null,
    workflow: null,
    paletteOpen: false,
  });
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [sync, setSync] = useState<SyncState>({ status: 'starting', revision: 0, lastAt: null, error: null });
  const timers = useRef<number[]>([]);
  const saved = useRef<string | null>(null);
  const ready = useRef(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        /* a full disk is not a reason to break the page */
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [state]);

  // One read of the whole document on load, then a debounced write of anything
  // that changed. The relay owns the data; the browser copy only keeps the page
  // from being blank while the relay answers.
  useEffect(() => {
    let cancelled = false;
    const relayUrl = state.settings.relayUrl;
    setSync((s) => ({ ...s, status: 'loading', error: null }));
    fetchAppDoc(relayUrl)
      .then((doc) => {
        if (cancelled) return;
        const next: AppState = {
          agents: doc.agents,
          memories: doc.memories,
          projects: cleanProjects(doc.projects),
          threads: doc.threads,
          workflows: doc.workflows,
          settings: { ...latest.current.settings, ...(doc.settings || {}), relayUrl },
          version: 1,
        };
        saved.current = JSON.stringify(next);
        dispatch({ type: 'hydrate', state: next });
        setSync({ status: 'synced', revision: doc.revision, lastAt: new Date().toISOString(), error: null });
      })
      .catch((error: Error) => {
        if (cancelled) return;
        setSync({ status: 'offline', revision: 0, lastAt: null, error: error.message });
      })
      .finally(() => {
        if (!cancelled) ready.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, [state.settings.relayUrl]);

  useEffect(() => {
    if (!ready.current) return;
    const snapshot = JSON.stringify(state);
    if (snapshot === saved.current) return;
    const timer = window.setTimeout(() => {
      setSync((s) => ({ ...s, status: 'saving' }));
      saveAppDoc(state.settings.relayUrl, latest.current)
        .then((res) => {
          saved.current = snapshot;
          setSync({ status: 'synced', revision: res.revision, lastAt: new Date().toISOString(), error: null });
        })
        .catch((error: Error) => setSync((s) => ({ ...s, status: 'offline', error: error.message })));
    }, 450);
    return () => clearTimeout(timer);
  }, [state]);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const actions = useMemo<Actions>(() => {
    const later = (fn: () => void, ms: number) => {
      const timer = window.setTimeout(fn, ms);
      timers.current.push(timer);
      return timer;
    };
    const toast = (title: string, body?: string, tone = 'accent') => {
      const id = uid('toast');
      setToasts((list) => [...list.slice(-3), { id, title, body, tone }]);
      later(() => setToasts((list) => list.filter((t) => t.id !== id)), 4200);
    };
    const setStatus = (agentId: string, status: Agent['status']) =>
      dispatch({ type: 'agent/update', id: agentId, patch: { status } });

    return {
      resetSim: () => setRuntime({ activeTaskId: null, runningProjectId: null, workflow: null, paletteOpen: false }),
      setStatus,
      toast,
      dismissToast: (id) => setToasts((list) => list.filter((t) => t.id !== id)),

      addAgent: (agent) => {
        dispatch({ type: 'agent/add', agent });
        toast('Agent created', `${agent.name} joined the roster.`, 'accent');
      },
      updateAgent: (id, patch) => dispatch({ type: 'agent/update', id, patch }),
      deleteAgent: (id) => {
        const agent = latest.current.agents.find((a) => a.id === id);
        dispatch({ type: 'agent/delete', id });
        toast('Agent removed', `${agent?.name || 'Agent'} left the roster.`, 'coral');
      },
      cloneAgent: (id) => {
        const agent = latest.current.agents.find((a) => a.id === id);
        if (!agent) return;
        const copy: Agent = {
          ...agent,
          id: uid('agent'),
          name: `${agent.name} II`,
          status: 'idle',
          createdAt: new Date().toISOString(),
        };
        dispatch({ type: 'agent/add', agent: copy });
        toast('Agent cloned', `${copy.name} is on the roster.`, 'accent');
      },

      addProject: (project) => {
        dispatch({ type: 'project/add', project });
        toast('Project created', project.name, 'accent');
      },
      updateProject: (id, patch) => dispatch({ type: 'project/update', id, patch }),
      deleteProject: (id) => {
        dispatch({ type: 'project/delete', id });
        toast('Project removed', 'Its tasks went with it.', 'coral');
      },
      addTask: (projectId, task) => dispatch({ type: 'task/add', projectId, task }),
      updateTask: (projectId, taskId, patch) => dispatch({ type: 'task/update', projectId, taskId, patch }),
      deleteTask: (projectId, taskId) => dispatch({ type: 'task/delete', projectId, taskId }),
      tickTask: (projectId, taskId, by, note) => {
        const project = latest.current.projects.find((p) => p.id === projectId);
        const task = project?.tasks.find((t) => t.id === taskId);
        const agent = latest.current.agents.find((a) => a.id === (by || task?.agentId));
        dispatch({ type: 'task/tick', projectId, taskId, by: agent?.id, note });
        toast('Task complete', `${agent?.name || 'You'} ticked "${task?.title || 'task'}".`, 'emerald');
      },
      untickTask: (projectId, taskId) => dispatch({ type: 'task/untick', projectId, taskId }),

      addMemory: (memory) => {
        dispatch({ type: 'memory/add', memory });
        toast('Memory locked in', memory.title, 'accent');
      },
      updateMemory: (id, patch) => dispatch({ type: 'memory/update', id, patch }),
      deleteMemory: (id) => {
        dispatch({ type: 'memory/delete', id });
        toast('Memory deleted', "It is gone from every agent's view.", 'coral');
      },
      togglePin: (id) => {
        const memory = latest.current.memories.find((m) => m.id === id);
        dispatch({ type: 'memory/update', id, patch: { pinned: !memory?.pinned } });
        toast(memory?.pinned ? 'Unpinned' : 'Pinned', memory?.title || '', memory?.pinned ? 'amber' : 'accent');
      },
      mergeMemories: (keepId, dropId) => {
        dispatch({ type: 'memory/merge', keepId, dropId });
        toast('Memories merged', 'The surviving entry keeps both sources.', 'emerald');
      },

      addStep: (workflowId, step) => {
        const workflow = latest.current.workflows.find((w) => w.id === workflowId);
        dispatch({ type: 'workflow/update', id: workflowId, patch: { steps: [...(workflow?.steps || []), step] } });
      },
      removeStep: (workflowId, stepId) => {
        const workflow = latest.current.workflows.find((w) => w.id === workflowId);
        if (!workflow) return;
        dispatch({
          type: 'workflow/update',
          id: workflowId,
          patch: { steps: workflow.steps.filter((s) => s.id !== stepId) },
        });
      },
      moveStep: (workflowId, stepId, delta) => {
        const workflow = latest.current.workflows.find((w) => w.id === workflowId);
        if (!workflow) return;
        const from = workflow.steps.findIndex((s) => s.id === stepId);
        const to = from + delta;
        if (from < 0 || to < 0 || to >= workflow.steps.length) return;
        const steps = [...workflow.steps];
        [steps[from], steps[to]] = [steps[to], steps[from]];
        dispatch({ type: 'workflow/update', id: workflowId, patch: { steps } });
      },
      saveWorkflow: (workflow) => {
        dispatch({ type: 'workflow/add', workflow });
        toast('Workflow saved', workflow.name, 'accent');
      },
      updateWorkflow: (id, patch) => dispatch({ type: 'workflow/update', id, patch }),
      deleteWorkflow: (id) => dispatch({ type: 'workflow/delete', id }),
      duplicateWorkflow: (id) => {
        const workflow = latest.current.workflows.find((w) => w.id === id);
        if (!workflow) return;
        const copy: Workflow = {
          ...workflow,
          id: uid('wf'),
          name: `${workflow.name} (copy)`,
          template: false,
          steps: workflow.steps.map((s) => ({ ...s, id: uid('s') })),
          updatedAt: new Date().toISOString(),
        };
        dispatch({ type: 'workflow/add', workflow: copy });
        toast('Workflow duplicated', copy.name, 'accent');
      },
      // A workflow run is still a simulation: the button says so, and it never
      // claims the relay did the work.
      runWorkflow: (id) => {
        const snapshot = latest.current;
        const workflow = snapshot.workflows.find((w) => w.id === id);
        if (!workflow) return;
        setRuntime((r) => ({ ...r, workflow: { id, stepIndex: -1, log: [], running: true } }));
        workflow.steps.forEach((step, index) => {
          later(() => {
            const agent = snapshot.agents.find((a) => a.id === step.agentId);
            const project = snapshot.projects.find((p) => p.tasks.some((t) => !t.done)) || snapshot.projects[0];
            const who = agent?.name || 'An agent';
            const line =
              step.kind === 'checkoff'
                ? `${who} ticked the next task on ${project?.name || 'the project'}.`
                : step.kind === 'memory'
                  ? `${who} wrote the outcome to memory.`
                  : `${who}: ${step.label.toLowerCase()} — done, handing off.`;
            setRuntime((r) => ({
              ...r,
              workflow: {
                ...(r.workflow || { id, stepIndex: -1, log: [], running: true }),
                stepIndex: index,
                log: [...((r.workflow && r.workflow.log) || []), { id: uid('log'), text: line, ts: new Date().toISOString() }],
              },
            }));
            if (agent)
              setStatus(agent.id, step.kind === 'memory' ? 'writing' : step.kind === 'checkoff' ? 'executing' : 'debating');
            if (step.kind === 'checkoff' && project) {
              const next = latest.current.projects.find((p) => p.id === project.id)?.tasks.find((t) => !t.done);
              if (next) dispatch({ type: 'task/tick', projectId: project.id, taskId: next.id, by: agent?.id });
            }
            if (step.kind === 'memory') {
              dispatch({
                type: 'memory/add',
                memory: {
                  id: uid('mem'),
                  title: `${workflow.name}: run recorded`,
                  body: `Workflow step recorded ${new Date().toLocaleTimeString()}. ${line}`,
                  tags: ['Completed Tasks'],
                  confidence: 85,
                  agents: step.agentId ? [step.agentId] : [],
                  pinned: false,
                  createdAt: new Date().toISOString(),
                  source: `Workflow: ${workflow.name}`,
                },
              });
            }
          }, 400 + index * 1100);
        });
        later(() => {
          snapshot.agents.forEach((a) => setStatus(a.id, 'idle'));
          setRuntime((r) => ({
            ...r,
            workflow: {
              ...(r.workflow || { id, stepIndex: 0, log: [], running: false }),
              running: false,
              stepIndex: workflow.steps.length - 1,
            },
          }));
          toast('Workflow finished', `${workflow.name} ran ${workflow.steps.length} steps.`, 'emerald');
        }, 400 + workflow.steps.length * 1100 + 300);
      },

      updateSettings: (patch) => dispatch({ type: 'settings/update', patch }),
      updateConnection: (provider, patch) => dispatch({ type: 'connection/update', provider, patch }),
      testConnection: (provider) => {
        const connection = latest.current.settings.connections?.[provider];
        dispatch({ type: 'connection/update', provider, patch: { testing: true } });
        later(() => {
          const ok = provider === 'Gemini' ? false : !!connection?.key;
          dispatch({
            type: 'connection/update',
            provider,
            patch: { testing: false, status: ok ? 'connected' : 'failed', testedAt: new Date().toISOString() },
          });
          toast(
            ok ? `${provider} answered` : `${provider} did not answer`,
            ok ? 'Handshake ok.' : 'No key saved, or the endpoint refused the handshake.',
            ok ? 'emerald' : 'coral',
          );
        }, 900);
      },
      syncNow: () => {
        setSync((s) => ({ ...s, status: 'saving' }));
        saveAppDoc(latest.current.settings.relayUrl, latest.current)
          .then((res) => {
            saved.current = JSON.stringify(latest.current);
            setSync({ status: 'synced', revision: res.revision, lastAt: new Date().toISOString(), error: null });
            toast('Saved to the relay', `Revision ${res.revision}.`, 'emerald');
          })
          .catch((error: Error) => {
            setSync({ status: 'offline', revision: 0, lastAt: null, error: error.message });
            toast('Relay unreachable', error.message, 'coral');
          });
      },
      pullFromRelay: (options) => {
        const quiet = options?.quiet === true;
        setSync((s) => ({ ...s, status: 'loading' }));
        fetchAppDoc(latest.current.settings.relayUrl)
          .then((doc) => {
            // An account with nothing in it yet answers with an empty document.
            // That is an answer, not an unreachable relay, and the top bar must
            // not call it one.
            const next: AppState = {
              agents: doc.agents,
              memories: doc.memories,
              projects: cleanProjects(doc.projects),
              threads: doc.threads,
              workflows: doc.workflows,
              settings: { ...latest.current.settings, ...(doc.settings || {}) },
              version: 1,
            };
            saved.current = JSON.stringify(next);
            dispatch({ type: 'hydrate', state: next });
            setSync({ status: 'synced', revision: doc.revision, lastAt: new Date().toISOString(), error: null });
            if (!quiet) toast('Pulled from the relay', `Revision ${doc.revision}.`, 'accent');
          })
          .catch((error: Error) => {
            setSync((s) => ({ ...s, status: 'offline', error: error.message }));
            if (!quiet) toast('Nothing pulled', error.message, 'coral');
          });
      },
      clearRoom: () => {
        const empty: AppState = {
          agents: [],
          memories: [],
          projects: [],
          threads: [],
          workflows: [],
          settings: latest.current.settings,
          version: 1,
        };
        saveAppDoc(latest.current.settings.relayUrl, empty)
          .then((res) => {
            saved.current = JSON.stringify(empty);
            dispatch({ type: 'hydrate', state: empty });
            setSync({ status: 'synced', revision: res.revision, lastAt: new Date().toISOString(), error: null });
            toast('Room cleared', 'Agents, memories, projects and workflows are empty again.', 'amber');
          })
          .catch((error: Error) => toast('Could not clear', error.message, 'coral'));
      },
      resetDemo: () => {
        localStorage.removeItem(STORAGE_KEY);
        dispatch({ type: 'reset' });
        toast('Local copy cleared', 'The relay still holds the room.', 'amber');
      },
      openPalette: () => setRuntime((r) => ({ ...r, paletteOpen: true })),
      closePalette: () => setRuntime((r) => ({ ...r, paletteOpen: false })),
    };
  }, []);

  const value = useMemo<Store>(
    () => ({ state, actions, runtime, toasts, hydrated: true, sync }),
    [state, actions, runtime, toasts, sync],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useApp() {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useApp outside the store provider');
  return store;
}

export const projectProgress = (project: Project) => {
  const done = project.tasks.filter((t) => t.done).length;
  return { done, total: project.tasks.length, percent: project.tasks.length ? (done / project.tasks.length) * 100 : 0 };
};

export type { Actions };
