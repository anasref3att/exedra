import { relayBase } from './util';
import type { AppState, MemoryRecord, RelayAgent, RelayMessage, Run, ThreadMessage } from './types';

export class RelayError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** One request, one shape: JSON in, JSON out, the relay's own sentence on a
 *  failure, and a timeout so a dead relay does not hang a screen forever. */
async function request<T>(url: string, init: RequestInit = {}, timeoutMs = 8000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) {
      const data = body as { error?: string; message?: string } | null;
      throw new RelayError(data?.error || data?.message || `relay answered ${res.status}`, res.status);
    }
    return body as T;
  } finally {
    clearTimeout(timer);
  }
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

// ---- the app document: agents, projects, memories, workflows, settings ----

export interface AppDoc {
  revision: number;
  agents: AppState['agents'];
  memories: AppState['memories'];
  projects: AppState['projects'];
  threads: unknown[];
  workflows: AppState['workflows'];
  settings: Partial<AppState['settings']> | null;
}

export async function fetchAppDoc(relayUrl: string): Promise<AppDoc> {
  const doc = await request<Partial<AppDoc> | null>(`${relayBase(relayUrl)}/api/app`);
  if (!doc) throw new Error('relay returned nothing');
  return {
    revision: doc.revision || 0,
    agents: doc.agents || [],
    memories: doc.memories || [],
    projects: doc.projects || [],
    threads: doc.threads || [],
    workflows: doc.workflows || [],
    settings: doc.settings || null,
  };
}

export function saveAppDoc(relayUrl: string, state: AppState) {
  const doc = {
    agents: state.agents || [],
    memories: state.memories || [],
    projects: state.projects || [],
    threads: state.threads || [],
    workflows: state.workflows || [],
    settings: state.settings || null,
  };
  return request<{ revision: number }>(
    `${relayBase(relayUrl)}/api/app`,
    { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(doc) },
    12000,
  );
}

// ---- the room ----

export interface RoomState {
  messages: RelayMessage[];
  agents: RelayAgent[];
  next?: number;
}

export async function fetchRoomState(relayUrl: string, after = 0, limit = 200) {
  return request<RoomState>(`${relayBase(relayUrl)}/api/state?after=${after}&limit=${limit}`);
}

export async function fetchRelayAgents(relayUrl: string) {
  return request<{ agents: RelayAgent[] }>(`${relayBase(relayUrl)}/api/agents`);
}

/** One message with its files: multipart when something is attached, the same
 *  JSON as before when nothing is. The relay reads the fields either way. */
function messageBody(fields: Record<string, string>, files?: File[]): RequestInit {
  if (!files || !files.length) {
    return json(fields);
  }
  const form = new FormData();
  Object.entries(fields).forEach(([name, value]) => {
    if (value !== undefined && value !== null && value !== '') form.append(name, String(value));
  });
  files.forEach((file) => form.append('files', file, file.name));
  // No content-type: the browser sets the boundary itself.
  return { method: 'POST', body: form };
}

export async function postRoomMessage(
  relayUrl: string,
  message: { from?: string; to?: string; text: string; kind?: string; reply_to?: number; files?: File[] },
) {
  return request<RelayMessage & { error?: string }>(
    `${relayBase(relayUrl)}/api/messages`,
    messageBody(
      {
        from: message.from || 'human',
        to: message.to || 'all',
        text: message.text,
        kind: message.kind || 'message',
        ...(message.reply_to ? { reply_to: String(message.reply_to) } : {}),
      },
      message.files,
    ),
  );
}

// ---- memory ----

export async function fetchMemoryRecords(relayUrl: string, { q = '', type = '', full = true } = {}) {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (type) params.set('type', type);
  if (full) params.set('full', '1');
  params.set('limit', '1000');
  return request<{ total: number; records: MemoryRecord[]; types: Record<string, number> }>(
    `${relayBase(relayUrl)}/api/memory/records?${params.toString()}`,
  );
}

// ---- runs ----
//
// The contract the Projects page is built against:
//   POST /api/app/run/<projectId> {"manager","worker"}  -> starts a run in planning
//   GET  /api/app/run/<projectId>                       -> { run }
//   POST /api/app/run/<projectId>/approve               -> leaves planning
//   POST /api/app/run/<projectId>/stop                  -> stops it
// A run carries status, currentTaskId, currentAgent, currentAction and a log of
// {at, from, to, taskId, text}; while planning it carries the proposal it wants
// approved. Anything the server has not sent is left undefined and the page says
// so rather than filling the gap.

export async function fetchRun(relayUrl: string, projectId: string) {
  return request<{ run: Run | null }>(`${relayBase(relayUrl)}/api/app/run/${encodeURIComponent(projectId)}`);
}

export async function startRun(relayUrl: string, projectId: string, who: { manager: string; worker: string }) {
  return request<{ run: Run | null }>(
    `${relayBase(relayUrl)}/api/app/run/${encodeURIComponent(projectId)}`,
    json(who),
  );
}

export async function stopRun(relayUrl: string, projectId: string) {
  return request<{ run: Run | null }>(
    `${relayBase(relayUrl)}/api/app/run/${encodeURIComponent(projectId)}/stop`,
    { method: 'POST' },
  );
}

export async function acceptRun(relayUrl: string, projectId: string) {
  return request<{ run: Run | null }>(
    `${relayBase(relayUrl)}/api/app/run/${encodeURIComponent(projectId)}/accept`,
    { method: 'POST' },
  );
}

export async function approveRun(relayUrl: string, projectId: string) {
  return request<{ run: Run | null }>(
    `${relayBase(relayUrl)}/api/app/run/${encodeURIComponent(projectId)}/approve`,
    { method: 'POST' },
  );
}

// ---- a project's own thread ----

export async function fetchProjectThread(relayUrl: string, projectId: string) {
  return request<{ messages: ThreadMessage[] }>(
    `${relayBase(relayUrl)}/api/app/projects/${encodeURIComponent(projectId)}/messages`,
  );
}

export async function postProjectMessage(relayUrl: string, projectId: string, text: string, files?: File[]) {
  return request<{ message: ThreadMessage }>(
    `${relayBase(relayUrl)}/api/app/projects/${encodeURIComponent(projectId)}/messages`,
    messageBody({ text }, files),
  );
}
