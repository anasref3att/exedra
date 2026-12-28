export type AgentStatus = 'idle' | 'debating' | 'executing' | 'writing';
export type AgentColor = 'cyan' | 'violet' | 'amber' | 'emerald' | 'coral';

export interface Agent {
  id: string;
  name: string;
  role?: string;
  color?: AgentColor;
  status?: AgentStatus;
  checkOff?: boolean;
  personality?: string;
  createdAt?: string;
}

export interface Task {
  id: string;
  title: string;
  agentId: string;
  done: boolean;
  completedAt: string | null;
  note: string;
  doneBy?: string;
  fromThread?: string;
}

export interface Project {
  id: string;
  name: string;
  goal: string;
  owner: string;
  /** The pair a project runs on: the leader plans and reviews, the worker
   *  executes. An agent name, or null when nobody is assigned yet. */
  leader?: string | null;
  worker?: string | null;
  due: string;
  createdAt: string;
  tasks: Task[];
}

export interface Memory {
  id: string;
  title: string;
  body: string;
  tags: string[];
  confidence: number;
  agents: string[];
  pinned: boolean;
  createdAt: string;
  source?: string;
  type?: string;
  date?: string;
}

export type StepKind = 'agent' | 'checkoff' | 'memory';

export interface WorkflowStep {
  id: string;
  kind: StepKind;
  agentId?: string;
  label: string;
}

export interface Workflow {
  id: string;
  name: string;
  template: boolean;
  steps: WorkflowStep[];
  updatedAt: string;
}

export interface Connection {
  key?: string;
  status?: string;
  testedAt?: string;
  testing?: boolean;
}

export interface Settings {
  theme: string;
  accent: string;
  motion: string;
  relayUrl: string;
  connections?: Record<string, Connection>;
}

export interface AppState {
  agents: Agent[];
  projects: Project[];
  memories: Memory[];
  /** Round tables kept from the older build; carried through untouched. */
  threads: unknown[];
  workflows: Workflow[];
  settings: Settings;
  version: number;
}

export interface SyncState {
  status: 'starting' | 'loading' | 'saving' | 'synced' | 'offline';
  revision: number;
  lastAt: string | null;
  error: string | null;
}

export interface RelayAgent {
  name: string;
  online: boolean;
  last?: string;
}

/** A file that went up with a message. `url` is absolute and already carries
 *  the reader's access: the page's cookie opens it, another account gets 401. */
export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
}

export interface RelayMessage {
  id: number;
  ts: string;
  from: string;
  to: string;
  kind: string;
  text: string;
  reply_to?: number;
  attachments?: Attachment[];
}

export interface MemoryRecord {
  id: string;
  title: string;
  body: string;
  type: string;
  date: string;
  tags?: string[];
  aliases?: string[];
  path: string;
}

/** One line of a run: who sent what to whom, and about which task. */
export interface RunLogEntry {
  at: string;
  from: string;
  to: string;
  taskId?: string;
  text: string;
}

export interface ProposedTask {
  id: string;
  title: string;
  owner?: string;
  agentId?: string;
}

export type RunStatus = 'planning' | 'running' | 'review' | 'done' | 'stopped';

/** The run the server reports for one project. Everything but status is optional:
 *  a server that has not sent a field yet leaves it undefined, and the page says
 *  so instead of inventing a value. */
export interface Run {
  status: RunStatus;
  manager?: string;
  worker?: string;
  currentTaskId?: string | null;
  currentAgent?: string | null;
  currentAction?: string | null;
  startedAt?: string;
  updatedAt?: string;
  log?: RunLogEntry[];
  proposal?: ProposedTask[];
  proposedTasks?: ProposedTask[];
  tasks?: ProposedTask[];
  review?: { summary?: string; note?: string } | null;
  progress?: { done?: number; total?: number };
  reason?: string;
}

export interface ThreadMessage {
  id?: string | number;
  at: string;
  from: string;
  to?: string;
  text: string;
  taskId?: string;
  attachments?: Attachment[];
}
