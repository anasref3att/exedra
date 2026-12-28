import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchRelayAgents, fetchRoomState, postRoomMessage } from './api';
import type { RelayAgent, RelayMessage } from './types';

export type RoomStatus = 'connecting' | 'live' | 'offline';

/** The room, read forward from a cursor. The relay is polled because the
 *  browser cannot set the header a stream needs; nothing here invents a
 *  message. */
export function useRoom(relayUrl: string, { intervalMs = 2500, limit = 200 } = {}) {
  const [messages, setMessages] = useState<RelayMessage[]>([]);
  const [agents, setAgents] = useState<RelayAgent[]>([]);
  const [status, setStatus] = useState<RoomStatus>('connecting');
  const [error, setError] = useState<string | null>(null);
  const cursor = useRef(0);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    cursor.current = 0;
    setMessages([]);
    setStatus('connecting');

    const tick = async () => {
      try {
        const state = await fetchRoomState(relayUrl, cursor.current, limit);
        if (!alive.current) return;
        if (Array.isArray(state.messages) && state.messages.length) {
          cursor.current = state.messages[state.messages.length - 1].id;
          setMessages((current) => {
            const seen = new Set(current.map((m) => m.id));
            return [...current, ...state.messages.filter((m) => !seen.has(m.id))];
          });
        } else if (typeof state.next === 'number' && state.next > cursor.current) {
          cursor.current = state.next;
        }
        setAgents(state.agents || []);
        setStatus('live');
        setError(null);
      } catch (failure) {
        if (!alive.current) return;
        setStatus('offline');
        setError((failure as Error).message);
      }
    };

    tick();
    const timer = setInterval(tick, intervalMs);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [relayUrl, intervalMs, limit]);

  const send = useCallback(
    async (text: string, to = 'all', files?: File[]) => {
      const message = await postRoomMessage(relayUrl, { from: 'human', to, text, files });
      setMessages((current) => (current.some((m) => m.id === message.id) ? current : [...current, message]));
      cursor.current = Math.max(cursor.current, message.id);
      return message;
    },
    [relayUrl],
  );

  return { messages, agents, status, error, send };
}

/** The relay's own roster, refreshed on a timer. */
export function useRelayAgents(relayUrl: string, intervalMs = 8000) {
  const [agents, setAgents] = useState<RelayAgent[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const tick = () =>
      fetchRelayAgents(relayUrl)
        .then((res) => {
          if (!alive) return;
          setAgents(res.agents || []);
          setError(null);
        })
        .catch((failure: Error) => {
          if (alive) setError(failure.message);
        });
    tick();
    const timer = setInterval(tick, intervalMs);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [relayUrl, intervalMs]);

  return { agents, error, refresh: () => setAgents((current) => current) };
}
