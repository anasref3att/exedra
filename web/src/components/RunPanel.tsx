import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Icon, Label } from '../ui/kit';
import { AttachmentList, AttachControls, PendingStrip, usePending } from './Attach';
import { clockTime, timeAgo, tintFor } from '../lib/util';
import type { Project, ProposedTask, Run, RunStatus, ThreadMessage } from '../lib/types';

const STATUS_LABEL: Record<RunStatus, string> = {
  planning: 'Planning',
  running: 'Running',
  review: 'In review',
  done: 'Finished',
  stopped: 'Stopped',
};

const STATUS_TINT: Record<RunStatus, string> = {
  planning: 'var(--warn)',
  running: 'var(--ok)',
  review: 'var(--warn)',
  done: 'var(--ok)',
  stopped: 'var(--faint)',
};

const proposalOf = (run: Run): ProposedTask[] => run.proposal || run.proposedTasks || run.tasks || [];

function proposalOwner(task: ProposedTask) {
  return task.owner || task.agentId || '';
}

export function RunPanel({
  project,
  run,
  error,
  busy,
  thread,
  onApprove,
  onAccept,
  onStop,
  onRefresh,
  onSay,
  sending,
}: {
  project: Project;
  run: Run;
  error: string | null;
  busy: boolean;
  thread: ThreadMessage[];
  onApprove: () => void;
  onAccept: () => void;
  onStop: () => void;
  onRefresh: () => void;
  onSay: (text: string, files?: File[]) => Promise<boolean>;
  sending: boolean;
}) {
  const status = run.status;
  // A project can arrive at Run with its tasks already written. Those are the
  // plan: the panel shows them, and approving starts them. The manager's own
  // list takes over the moment it sends one.
  const fromProject = (project.tasks || []).map((task) => ({ id: task.id, title: task.title, owner: task.agentId }));
  const proposed = proposalOf(run);
  const usingProject = status === 'planning' && proposed.length === 0 && fromProject.length > 0;
  const proposal = usingProject ? fromProject : proposed;
  const log = run.log || [];
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [localNote, setLocalNote] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const attach = usePending();
  const composer = useRef<HTMLInputElement | null>(null);
  const logBox = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setEdits(Object.fromEntries(proposal.map((task) => [task.id, task.title])));
    // Only when the proposal itself changes, not on every poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proposal.map((task) => `${task.id}:${task.title}`).join('|')]);

  useEffect(() => {
    if (logBox.current) logBox.current.scrollTop = logBox.current.scrollHeight;
  }, [log.length]);

  const currentTask = useMemo(
    () => project.tasks.find((task) => task.id === run.currentTaskId) || null,
    [project.tasks, run.currentTaskId],
  );
  const currentTitle =
    currentTask?.title || proposal.find((task) => task.id === run.currentTaskId)?.title || run.currentTaskId || '';

  // What is new since he last wrote in this thread: anything after his own
  // latest message is the manager answering him.
  const lastOwn = useMemo(() => {
    const own = thread.filter((message) => message.from === 'human' || message.from === 'you');
    return own.length ? new Date(own[own.length - 1].at).getTime() : 0;
  }, [thread]);

  const commitEdit = async (task: ProposedTask) => {
    const next = (edits[task.id] || '').trim();
    if (!next || next === task.title) return;
    await onSay(`Change: "${task.title}" → "${next}"`);
  };

  const say = async () => {
    const text = draft.trim();
    if (!text && !attach.pending.length) return;
    const ok = await onSay(text, attach.files);
    if (ok) {
      setDraft('');
      attach.clear();
    }
  };

  const takeFiles = (files: File[]) => {
    const refusal = attach.add(files);
    if (refusal) setLocalNote(refusal);
  };

  return (
    <section className="border-t px-3 py-3 sm:px-4" style={{ borderColor: 'var(--line)' }} aria-label="Run">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5">
          <span className="h-[6px] w-[6px] rounded-full" style={{ background: STATUS_TINT[status] }} />
          <Label>{STATUS_LABEL[status] || status}</Label>
        </span>
        {(run.manager || run.worker) && (
          <span className="mono text-[10.5px] text-[var(--faint)]">
            {run.manager || 'manager'} → {run.worker || 'worker'}
          </span>
        )}
        {run.startedAt && <span className="mono text-[10px] text-[var(--faint)]">started {timeAgo(run.startedAt)}</span>}
        <div className="ml-auto flex items-center gap-1.5">
          <button
            onClick={onRefresh}
            className="rounded p-1 text-[var(--faint)] hover:text-[var(--ink)]"
            aria-label="Refresh the run"
          >
            <Icon name="refresh" size={13} />
          </button>
          {(status === 'planning' || status === 'running') && (
            <Button size="sm" variant="ghost" onClick={onStop} disabled={busy}>
              Stop
            </Button>
          )}
        </div>
      </div>

      {error && (
        <p className="mt-2 text-[11.5px] leading-relaxed" style={{ color: 'var(--bad)' }}>
          {error}
        </p>
      )}

      {status === 'running' && (
        <div className="mt-2.5 flex items-start gap-2.5">
          <span
            className="mt-0.5 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full text-[9px] font-semibold uppercase"
            style={{
              background: `color-mix(in srgb, ${tintFor(run.currentAgent || '')} 24%, transparent)`,
              boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${tintFor(run.currentAgent || '')} 60%, transparent)`,
              color: 'var(--ink)',
            }}
          >
            {(run.currentAgent || '?').slice(0, 2)}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] leading-snug" dir="auto">
              {run.currentAgent ? (
                <>
                  <span className="font-medium">{run.currentAgent}</span> is working on{' '}
                  <span className="font-medium">{currentTitle || 'a task the server has not named'}</span>
                </>
              ) : (
                <span className="text-[var(--faint)]">The server has not said who is working yet.</span>
              )}
            </div>
            <div className="mt-0.5 text-[11px] leading-snug text-[var(--dim)]" dir="auto">
              {run.currentAction || 'No action reported yet.'}
            </div>
          </div>
        </div>
      )}

      {status === 'planning' && (
        <div className="mt-2.5">
          <div className="flex items-center justify-between">
            <Label>Proposed tasks</Label>
            <span className="mono text-[10px] text-[var(--faint)]">{proposal.length || 'none yet'}</span>
          </div>
          {usingProject && (
            <p className="mt-1 text-[10.5px] leading-snug text-[var(--faint)]">
              These are the tasks already on the project. Approve and start runs them; the manager may still revise the
              list from the thread.
            </p>
          )}
          {proposal.length === 0 ? (
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-[var(--dim)]">
              {project.tasks.length === 0
                ? 'The manager has not sent a task list yet. What it proposes lands here and in the thread below.'
                : 'The manager has not sent its own list yet. Add the tasks on the project, or wait for it here.'}
            </p>
          ) : (
            <div className="mt-1.5 space-y-1">
              {proposal.map((task, index) => (
                <div className="flex items-start gap-2" key={task.id}>
                  <span className="mono mt-[7px] w-[16px] shrink-0 text-[10px] text-[var(--faint)]">{index + 1}</span>
                  <input
                    className="field !py-1 !text-[12.5px]"
                    value={edits[task.id] ?? task.title}
                    onChange={(event) => setEdits((current) => ({ ...current, [task.id]: event.target.value }))}
                    onBlur={() => void commitEdit(task)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void commitEdit(task);
                    }}
                    aria-label={`Proposed task ${index + 1}`}
                    dir="auto"
                  />
                  {proposalOwner(task) && (
                    <span className="mt-[7px] shrink-0 text-[10.5px] text-[var(--faint)]">{proposalOwner(task)}</span>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" onClick={onApprove} disabled={busy}>
              Approve and start
            </Button>
            <Button size="sm" variant="ghost" onClick={() => composer.current?.focus()}>
              Ask for changes
            </Button>
            <span className="text-[10.5px] text-[var(--faint)]">
              Editing a line sends the change to the manager and nothing starts until you approve.
            </span>
          </div>
        </div>
      )}

      {(status === 'review' || status === 'done') && (
        <div className="mt-2.5 rounded-[10px] border p-2.5" style={{ borderColor: 'var(--line)' }}>
          <Label>Review</Label>
          <p className="mt-1 text-[12px] leading-relaxed text-[var(--dim)]" dir="auto">
            {run.review?.summary || run.review?.note || run.reason || 'The server has not sent a review note yet.'}
          </p>
          {status === 'review' && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button size="sm" variant="primary" onClick={onAccept} disabled={busy}>
                Accept the work
              </Button>
              <Button size="sm" variant="ghost" onClick={() => composer.current?.focus()}>
                Ask for changes
              </Button>
              <span className="text-[10.5px] text-[var(--faint)]">
                Accepting closes the run as finished. Anything you want changed, say here first.
              </span>
            </div>
          )}
          {status === 'done' && (
            <p className="mt-1.5 text-[10.5px] text-[var(--faint)]">Accepted. The run is finished.</p>
          )}
        </div>
      )}

      {status === 'stopped' && (
        <p className="mt-2 text-[11.5px] leading-relaxed text-[var(--dim)]">
          Stopped{run.reason ? `: ${run.reason}` : '.'} The tasks that were ticked stay ticked.
        </p>
      )}

      <div className="mt-3 border-t pt-2.5" style={{ borderColor: 'var(--line)' }}>
        <div className="flex items-center justify-between">
          <Label>Manager and worker</Label>
          <span className="mono text-[10px] text-[var(--faint)]">{log.length} lines</span>
        </div>
        <div ref={logBox} className="mt-1.5 max-h-[160px] space-y-1 overflow-y-auto">
          {log.length === 0 && (
            <div className="text-[11.5px] text-[var(--faint)]">No traffic reported yet.</div>
          )}
          {log.slice(-40).map((entry, index) => (
            <div className="flex items-start gap-2 text-[11.5px]" key={`${entry.at}-${index}`}>
              <span className="mono w-[36px] shrink-0 text-[10px] text-[var(--faint)]">{clockTime(entry.at)}</span>
              <span className="shrink-0 text-[10.5px] text-[var(--faint)]">
                {entry.from} → {entry.to}
              </span>
              <span className="min-w-0 flex-1 leading-snug text-[var(--dim)]" dir="auto">
                {entry.text}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-3 border-t pt-2.5" style={{ borderColor: 'var(--line)' }}>
        <div className="flex items-center justify-between">
          <Label>Project thread</Label>
          <span className="mono text-[10px] text-[var(--faint)]">{thread.length} messages</span>
        </div>
        <div className="mt-1.5 max-h-[220px] space-y-2 overflow-y-auto">
          {thread.length === 0 && (
            <div className="text-[11.5px] text-[var(--faint)]">Nothing said on this project yet.</div>
          )}
          {thread.map((message, index) => {
            const mine = message.from === 'human' || message.from === 'you';
            const fresh = !mine && lastOwn > 0 && new Date(message.at).getTime() > lastOwn;
            return (
              <div key={`${message.id ?? index}`}>
                <div className="flex items-center gap-2">
                  <span className="text-[11.5px] font-medium">{mine ? 'You' : message.from}</span>
                  <span className="mono text-[10px] text-[var(--faint)]">{clockTime(message.at)}</span>
                  {fresh && <span className="chip !h-[16px] !px-1.5 !text-[9px]">new</span>}
                </div>
                <div className="mt-0.5 text-[12px] leading-relaxed text-[var(--dim)]" dir="auto">
                  {message.text}
                </div>
                <AttachmentList attachments={message.attachments} mine={mine} />
              </div>
            );
          })}
        </div>
        <PendingStrip pending={attach.pending} onRemove={attach.remove} />
        {localNote && (
          <p className="mb-1 text-[10.5px] leading-snug" style={{ color: 'var(--bad)' }}>
            {localNote}
          </p>
        )}
        <div className="mt-2">
          <AttachControls onFiles={takeFiles} disabled={sending} compact />
        </div>
        <div className="mt-1.5 flex items-center gap-2">
          <input
            ref={composer}
            className="field !h-8 !py-1 !text-[12px]"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void say();
            }}
            placeholder="Tell the manager what to change"
            aria-label="Message the manager"
            dir="auto"
          />
          <Button size="sm" onClick={() => void say()} disabled={(!draft.trim() && !attach.pending.length) || sending} aria-label="Send to the manager">
            <Icon name="send" size={13} />
          </Button>
        </div>
      </div>
    </section>
  );
}
