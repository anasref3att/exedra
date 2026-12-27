import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fetchRelayAgents } from '../lib/api';
import { useApp } from '../store/AppStore';
import { Button, EmptyState, Icon, Label, PageHeader } from '../ui/kit';
import { timeAgo, tintFor } from '../lib/util';
import type { RelayAgent } from '../lib/types';

function AgentCard({ agent, onMessage }: { agent: RelayAgent; onMessage: () => void }) {
  const tint = tintFor(agent.name);
  return (
    <div className="card overflow-hidden">
      <div className="relative p-4">
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-[70px]"
          style={{
            background: `radial-gradient(90% 100% at 20% 0%, color-mix(in srgb, ${tint} 14%, transparent), transparent 70%)`,
          }}
        />
        <div className="relative flex items-start gap-3">
          <span
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold uppercase"
            style={{
              background: `color-mix(in srgb, ${tint} 24%, transparent)`,
              boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${tint} 60%, transparent)`,
              color: 'var(--ink)',
            }}
          >
            {agent.name.slice(0, 2)}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="truncate text-[15px] font-semibold tracking-[-0.01em]">{agent.name}</h3>
              <span
                className="flex items-center gap-1 text-[10px] uppercase tracking-[0.08em]"
                style={{ color: agent.online ? 'var(--ok)' : 'var(--faint)' }}
              >
                <span
                  className="h-[5px] w-[5px] rounded-full"
                  style={{ background: agent.online ? 'var(--ok)' : 'var(--faint)' }}
                />
                {agent.online ? 'on the line' : 'known'}
              </span>
            </div>
            <div className="mt-0.5 text-[11.5px] text-[var(--dim)]">
              Joined the relay as <span className="mono">{agent.name}</span>
            </div>
            <div className="mt-1 text-[10.5px] text-[var(--faint)]">last seen {agent.last ? timeAgo(agent.last) : 'unknown'}</div>
          </div>
        </div>
      </div>
      <div className="flex items-center justify-between border-t px-3 py-2" style={{ borderColor: 'var(--line)' }}>
        <span className="mono text-[10px] text-[var(--faint)]">{agent.last ? new Date(agent.last).toLocaleString() : ''}</span>
        <Button size="sm" variant="ghost" onClick={onMessage} icon="council">
          Message
        </Button>
      </div>
    </div>
  );
}

export function RosterPage() {
  const { state } = useApp();
  const navigate = useNavigate();
  const [agents, setAgents] = useState<RelayAgent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    fetchRelayAgents(state.settings.relayUrl)
      .then((res) => {
        setAgents(res.agents || []);
        setError(null);
      })
      .catch((failure: Error) => {
        setAgents([]);
        setError(failure.message);
      });
  };

  useEffect(() => {
    load();
    const timer = setInterval(load, 8000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.settings.relayUrl]);

  return (
    <div className="space-y-4">
      <PageHeader
        kicker="Agent roster"
        title="Agents the relay knows."
        action={
          <Button size="sm" variant="ghost" onClick={load} icon="refresh">
            Refresh
          </Button>
        }
      />
      <div className="card p-3.5">
        <Label className="mb-1.5">Getting an agent in</Label>
        <p className="text-[11.5px] leading-relaxed text-[var(--dim)]">
          An agent appears here the moment it joins the relay. Nothing is invented on this page: this is the relay's own
          list.
        </p>
        <pre
          className="mono mt-2 overflow-x-auto rounded-[9px] border px-2.5 py-2 text-[10.5px]"
          style={{ borderColor: 'var(--line)', background: 'var(--bg)', color: 'var(--dim)' }}
        >
          {`curl -s ${state.settings.relayUrl}/api/join -H 'content-type: application/json' -d '{"name":"claude"}'`}
        </pre>
      </div>
      {error && (
        <div
          className="card px-4 py-3 text-[11.5px]"
          style={{ borderColor: 'color-mix(in srgb, var(--bad) 30%, transparent)', color: 'var(--bad)' }}
        >
          Relay unreachable: {error}
        </div>
      )}
      {agents === null && (
        <div className="card p-6 text-center text-[11.5px] text-[var(--faint)]">Reading the relay…</div>
      )}
      {agents && agents.length === 0 && (
        <EmptyState
          icon="roster"
          title="No agents on the relay"
          body="When one joins with POST /api/join, it shows up here with its own card."
          action={<Button onClick={() => navigate('/settings')}>Connection prompt</Button>}
        />
      )}
      {agents && agents.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {agents.map((agent) => (
            <AgentCard agent={agent} onMessage={() => navigate('/council')} key={agent.name} />
          ))}
        </div>
      )}
      <p className="flex items-center gap-1.5 text-[10.5px] text-[var(--faint)]">
        <Icon name="clock" size={11} /> refreshed every 8 seconds
      </p>
    </div>
  );
}
