import { useCallback, useEffect, useRef, useState } from 'react';
import { approveRun, fetchProjectThread, fetchRun, postProjectMessage, startRun, stopRun } from './api';
import type { Run, ThreadMessage } from './types';

const LIVE_STATUSES = new Set(['planning', 'running']);

/** The relay that shipped before this page spoke a flatter shape
 *  ({state, task, owner}). Reading it here keeps an old server from rendering a
 *  blank panel while the run endpoints are being replaced. */
function normalise(run: Record<string, unknown> | null | undefined): Run | null {
  if (!run) return null;
  if (typeof run.status === 'string') return run as unknown as Run;
  const legacy = run.state;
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
  const lastStatus = useRef<string | null>(null);
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const read = useCallback(async () => {
    try {
      const res = await fetchRun(relayUrl, projectId);
      const next = normalise(res.run as unknown as Record<string, unknown> | null);
      setRun(next);
      setError(null);
      const status = next?.status || null;
      if (status !== lastStatus.current) {
        lastStatus.current = status;
        changed.current?.();
      }
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setLoaded(true);
    }
  }, [relayUrl, projectId]);

  useEffect(() => {
    lastStatus.current = null;
    void read();
  }, [read]);

  useEffect(() => {
    if (!run || !LIVE_STATUSES.has(run.status)) return;
    const timer = setInterval(() => void read(), 2500);
    return () => clearInterval(timer);
  }, [run, read]);

  const act = useCallback(
    async (fn: () => Promise<{ run: Run | null }>) => {
      setBusy(true);
      try {
        const res = await fn();
        const next = normalise(res.run as unknown as Record<string, unknown> | null);
        setRun(next);
        setError(null);
        lastStatus.current = next?.status || null;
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
    start: (manager: string, worker: string) => act(() => startRun(relayUrl, projectId, { manager, worker })),
    approve: () => act(() => approveRun(relayUrl, projectId)),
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
    async (text: string) => {
      setSending(true);
      try {
        await postProjectMessage(relayUrl, projectId, text);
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
