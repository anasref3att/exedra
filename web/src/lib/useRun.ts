import { useCallback, useEffect, useRef, useState } from 'react';
import { acceptRun, approveRun, fetchProjectThread, fetchRun, postProjectMessage, startRun, stopRun } from './api';
import type { Run, ThreadMessage } from './types';

const LIVE_STATUSES = new Set(['planning', 'running']);

/** The relay that shipped before this page spoke a flatter shape
 *  ({state, task, owner}). Reading it here keeps an old server from rendering a
 *  blank panel while the run endpoints are being replaced. */
/** The relay answers {run: ...}; an empty body or a bare object is read the
 *  same way, so a start that worked never looks like a start that failed. */
function pickRun(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== 'object') return null;
  const wrapped = (body as { run?: unknown }).run;
  if (wrapped && typeof wrapped === 'object') return wrapped as Record<string, unknown>;
  if (wrapped === null) return null;
  const bare = body as Record<string, unknown>;
  return typeof bare.status === 'string' || typeof bare.state === 'string' ? bare : null;
}

function normalise(run: Record<string, unknown> | null | undefined): Run | null {
  if (!run) return null;
  // "idle" is the relay saying there is no run on this project; it is not a
  // state the page has anything to show.
  if (run.status === 'idle') return null;
  if (typeof run.status === 'string') return run as unknown as Run;
  const legacy = run.state;
  if (legacy === 'idle' || legacy === undefined) return null;
  const status: Run['status'] =
    legacy === 'running' ? 'running' : legacy === 'waiting' ? 'review' : legacy === 'stopped' ? 'stopped' : legacy === 'done' ? 'done' : 'planning';
  return {
    status,
    manager: (run.owner as string) || undefined,
    worker: (run.owner as string) || undefined,
    currentTaskId: (run.task as string) || null,
    currentAgent: (run.owner as string) || null,
    currentAction: (run.title as string) || null,
    startedAt: (run.startedAt as string) || (run.started_at as string) || undefined,
    reason: (run.reason as string) || undefined,
    log: [],
  };
}

/** One project's run, polled while it is live. Nothing is simulated here: what
 *  the panel shows is what GET /api/app/run answered, and an empty answer is
 *  shown as an empty answer. */
export function useRun(relayUrl: string, projectId: string, onChanged?: () => void) {
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const lastSignal = useRef<string>('');
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const read = useCallback(async () => {
    try {
      const res = await fetchRun(relayUrl, projectId);
      const next = normalise(pickRun(res));
      setRun(next);
      setError(null);
      // The page re-reads the document whenever the run moves on: a new status,
      // a different task, or a task that just finished. That is what ticks a
      // task on the card without a reload.
      const signal = next
        ? [next.status, next.currentTaskId || '', next.progress?.done ?? '', next.progress?.total ?? '', (next.log || []).length].join('|')
        : '';
      const wasLive = LIVE_STATUSES.has(lastSignal.current.split('|')[0] || '');
      const isLive = !!next && LIVE_STATUSES.has(next.status);
      if (signal !== lastSignal.current) {
        lastSignal.current = signal;
        // A pull on every mount would be noise; a pull while a run is moving,
        // or as it leaves the line, is what keeps the card honest.
        if (isLive || wasLive) changed.current?.();
      }
    } catch (failure) {
      // A project the relay has not caught up with yet answers 404 on the read.
      // That is not a run that failed, so it does not get the start's red line.
      const status = (failure as { status?: number }).status;
      const unknown = status === 404 || /no project called/i.test(String((failure as Error).message || ''));
      setError(unknown ? null : (failure as Error).message);
    } finally {
      setLoaded(true);
    }
  }, [relayUrl, projectId]);

  useEffect(() => {
    lastSignal.current = '';
    void read();
  }, [read]);

  // Poll while a run is live, and for a while after a start attempt, so a plan
  // that lands a moment later still reaches the page.
  const [watchUntil, setWatchUntil] = useState(0);
  useEffect(() => {
    const live = !!run && LIVE_STATUSES.has(run.status);
    if (!live && Date.now() > watchUntil) return;
    const timer = setInterval(() => void read(), 2500);
    return () => clearInterval(timer);
  }, [run, read, watchUntil]);

  const act = useCallback(
    async (fn: () => Promise<{ run: Run | null }>) => {
      setBusy(true);
      try {
        const res = await fn();
        const next = normalise(pickRun(res));
        setRun(next);
        setError(null);
        lastSignal.current = next ? [next.status, next.currentTaskId || '', next.progress?.done ?? ''].join('|') : '';
        changed.current?.();
      } catch (failure) {
        setError((failure as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  return {
    run,
    error,
    busy,
    loaded,
    refresh: read,
    start: (manager: string, worker: string) => {
      // A project made a moment ago can still be missing from the relay's own
      // list. That is not a refusal: one retry a few seconds in settles it, and
      // nothing is shown while the answer is in doubt.
      setWatchUntil(Date.now() + 90_000);
      setBusy(true);
      setError(null);
      const attempt = () => startRun(relayUrl, projectId, { manager, worker });
      const go = async () => {
        try {
          let res: { run: Run | null };
          try {
            res = await attempt();
          } catch (failure) {
            const status = (failure as { status?: number }).status;
            const unknown = status === 404 || /no project called/i.test(String((failure as Error).message || ''));
            if (!unknown) throw failure;
            await new Promise((resolve) => setTimeout(resolve, 5000));
            res = await attempt();
          }
          const next = normalise(pickRun(res));
          setRun(next);
          setError(null);
          lastSignal.current = next ? [next.status, next.currentTaskId || '', next.progress?.done ?? ''].join('|') : '';
          changed.current?.();
        } catch (failure) {
          setError((failure as Error).message);
        } finally {
          setBusy(false);
        }
      };
      return go();
    },
    approve: () => act(() => approveRun(relayUrl, projectId)),
    accept: () => act(() => acceptRun(relayUrl, projectId)),
    stop: () => act(() => stopRun(relayUrl, projectId)),
  };
}

/** The project's own thread: what he says to the manager, and what the manager
 *  says back. Polled, newest last. */
export function useProjectThread(relayUrl: string, projectId: string, intervalMs = 4000) {
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const read = useCallback(async () => {
    try {
      const res = await fetchProjectThread(relayUrl, projectId);
      setMessages(res.messages || []);
      setError(null);
    } catch (failure) {
      setError((failure as Error).message);
    }
  }, [relayUrl, projectId]);

  useEffect(() => {
    void read();
    const timer = setInterval(() => void read(), intervalMs);
    return () => clearInterval(timer);
  }, [read, intervalMs]);

  const send = useCallback(
    async (text: string, files?: File[]) => {
      setSending(true);
      try {
        await postProjectMessage(relayUrl, projectId, text, files);
        await read();
        return true;
      } catch (failure) {
        setError((failure as Error).message);
        return false;
      } finally {
        setSending(false);
      }
    },
    [relayUrl, projectId, read],
  );

  return { messages, error, sending, send, refresh: read };
}
