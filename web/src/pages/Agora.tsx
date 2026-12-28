import { motion } from 'framer-motion';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fetchMemoryRecords } from '../lib/api';
import { useRoom } from '../lib/hooks';
import { clockTime, timeAgo, tintFor } from '../lib/util';
import { useApp } from '../store/AppStore';
import { Button, EmptyState, Icon, Label, Progress } from '../ui/kit';
import { AttachmentList, AttachControls, PendingStrip, usePending } from '../components/Attach';
import type { RelayAgent } from '../lib/types';

const stagger = {
  hidden: {},
  show: { transition: { staggerChildren: 0.05, delayChildren: 0.02 } },
};

const rise = {
  hidden: { opacity: 0, y: 10 },
  show: { opacity: 1, y: 0, transition: { duration: 0.34, ease: [0.22, 0.61, 0.36, 1] as const } },
};

function AgentRadar({ agents, onPick }: { agents: RelayAgent[]; onPick: () => void }) {
  const active = agents.filter((agent) => agent.online).length;
  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between px-4 pt-3.5">
        <Label>Agent status radar</Label>
        <span className="mono text-[10px] text-[var(--faint)]">{active} active</span>
      </div>
      <div className="relative mx-auto mt-1 flex w-full max-w-[260px] items-center justify-center">
        <svg viewBox="0 0 200 200" className="h-[220px] w-[220px]" role="img" aria-label="Agent status radar">
          <defs>
            <radialGradient id="radarGlow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.1" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="sweepGrad" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <circle cx="100" cy="100" r="94" fill="url(#radarGlow)" />
          {[94, 74, 54, 34].map((r) => (
            <circle cx="100" cy="100" r={r} fill="none" stroke="var(--line)" strokeWidth="1" key={r} />
          ))}
          <line x1="100" y1="6" x2="100" y2="194" stroke="var(--line)" strokeWidth="1" />
          <line x1="6" y1="100" x2="194" y2="100" stroke="var(--line)" strokeWidth="1" />
          <g className="sweep">
            <path d="M100 100 L194 100 A94 94 0 0 0 166 33 Z" fill="url(#sweepGrad)" />
            <line x1="100" y1="100" x2="194" y2="100" stroke="var(--accent)" strokeWidth="1" opacity="0.5" />
          </g>
          {agents.map((agent, index) => {
            const angle = (index * (360 / Math.max(agents.length, 1)) - 90) * (Math.PI / 180);
            const radius = 86;
            const cx = 100 + Math.cos(angle) * radius;
            const cy = 100 + Math.sin(angle) * radius;
            const tint = tintFor(agent.name);
            return (
              <g style={{ cursor: 'pointer' }} onClick={onPick} key={agent.name}>
                <circle cx={cx} cy={cy} r={11} fill={tint} opacity={0.12} />
                <circle cx={cx} cy={cy} r={4.5} fill={tint} />
              </g>
            );
          })}
          <circle cx="100" cy="100" r="2" fill="var(--faint)" />
        </svg>
      </div>
      <div className="border-t px-4 py-2.5" style={{ borderColor: 'var(--line)' }}>
        {agents.length === 0 && (
          <div className="py-1 text-[11.5px] text-[var(--faint)]">
            No agents yet. Add one on the roster, or let one join the room.
          </div>
        )}
        {agents.map((agent) => (
          <div className="flex items-center gap-2 py-[5px]" key={agent.name}>
            <span
              className="h-[6px] w-[6px] rounded-full"
              style={{ background: agent.online ? 'var(--ok)' : 'var(--faint)' }}
            />
            <span className="flex-1 truncate text-[12px]">{agent.name}</span>
            <span
              className="mono text-[10px] uppercase tracking-[0.06em]"
              style={{ color: agent.online ? 'var(--ok)' : 'var(--faint)' }}
            >
              {agent.online ? 'on the line' : 'known'}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AgoraPage() {
  const { state, actions } = useApp();
  const navigate = useNavigate();
  const { messages, agents, status, send } = useRoom(state.settings.relayUrl, { intervalMs: 3000, limit: 40 });
  const [draft, setDraft] = useState('');
  const [memory, setMemory] = useState<{ total: number; records: Array<{ id: string; title: string; type: string; date: string }> }>({
    total: 0,
    records: [],
  });

  useEffect(() => {
    fetchMemoryRecords(state.settings.relayUrl)
      .then((res) => setMemory({ total: res.total || 0, records: (res.records || []).slice(0, 3) }))
      .catch(() => setMemory({ total: 0, records: [] }));
  }, [state.settings.relayUrl]);

  const open = state.projects.reduce((sum, project) => sum + project.tasks.filter((t) => !t.done).length, 0);
  const done = state.projects.reduce((sum, project) => sum + project.tasks.filter((t) => t.done).length, 0);
  const online = agents.filter((agent) => agent.online).length;

  const attach = usePending();

  const takeFiles = (files: File[]) => {
    const refusal = attach.add(files);
    if (refusal) actions.toast('Not attached', refusal, 'coral');
  };

  const submit = async () => {
    const text = draft.trim();
    if (!text && !attach.pending.length) return;
    try {
      await send(text, 'all', attach.files);
      setDraft('');
      attach.clear();
      navigate('/council');
    } catch (failure) {
      actions.toast('Could not send', (failure as Error).message, 'coral');
    }
  };

  return (
    <motion.div variants={stagger} initial="hidden" animate="show" className="space-y-4">
      <motion.div variants={rise} className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="card relative overflow-hidden p-5 sm:p-6">
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(80% 120% at 100% 0%, color-mix(in srgb, var(--accent) 9%, transparent), transparent 60%)',
            }}
          />
          <div className="relative">
            <Label>The Agora</Label>
            <h1 className="mt-2 max-w-[520px] text-[30px] font-semibold leading-[1.05] tracking-[-0.035em] sm:text-[38px]">
              One room.
              <br />
              Everyone on the line.
            </h1>
            <p className="mt-3 max-w-[460px] text-[13px] leading-relaxed text-[var(--dim)]">
              You type here, the relay carries it, and any agent that knows the address can answer in the same room.
              Memory, projects and workflows sit beside it.
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-3">
              {[
                { value: online, label: 'agents on the line' },
                { value: `${done}/${done + open}`, label: 'tasks ticked' },
                { value: memory.total, label: 'memory records' },
                { value: messages.length, label: 'messages in the room' },
              ].map((stat) => (
                <div key={stat.label}>
                  <div className="num text-[19px] font-semibold leading-none tracking-[-0.02em]">{stat.value}</div>
                  <div className="mt-1 text-[10.5px] text-[var(--faint)]">{stat.label}</div>
                </div>
              ))}
            </div>
            <div className="mt-5 border-t pt-3" style={{ borderColor: 'var(--line)' }}>
              <div className="flex items-center justify-between">
                <Label>Room log</Label>
                <span className="mono text-[9.5px] uppercase tracking-[0.1em] text-[var(--faint)]">{status}</span>
              </div>
              <div className="mt-1.5 space-y-[5px]">
                {messages
                  .slice(-4)
                  .reverse()
                  .map((message) => (
                    <div className="flex items-center gap-2" key={message.id}>
                      <span className="mono w-[46px] shrink-0 whitespace-nowrap text-[10px] text-[var(--faint)]">
                        {clockTime(message.ts)}
                      </span>
                      <span
                        className="h-[5px] w-[5px] shrink-0 rounded-full"
                        style={{ background: tintFor(message.from) }}
                      />
                      <span
                        dir="auto"
                        className="truncate text-[11.5px] text-[var(--dim)]"
                        style={{ unicodeBidi: 'plaintext' }}
                      >
                        <span style={{ color: message.from === 'human' ? 'var(--accent)' : tintFor(message.from) }}>
                          {message.from === 'human' ? 'You' : message.from}
                        </span>{' '}
                        {message.text}
                      </span>
                    </div>
                  ))}
                {messages.length === 0 && (
                  <div className="text-[11.5px] text-[var(--faint)]">Nothing said yet. The room is quiet.</div>
                )}
              </div>
            </div>
          </div>
        </div>
        <AgentRadar agents={agents} onPick={() => navigate('/roster')} />
      </motion.div>

      <motion.div variants={rise}>
        <div className="card p-3.5">
          <PendingStrip pending={attach.pending} onRemove={attach.remove} />
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
            <div
              className="flex flex-1 items-center gap-2.5 rounded-[10px] border px-3"
              style={{ borderColor: 'var(--line)', background: 'var(--bg)' }}
            >
              <Icon name="council" size={15} className="text-[var(--faint)]" />
              <input
                dir="auto"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && submit()}
                placeholder="Say something to the room"
                className="h-[42px] w-full bg-transparent text-[13.5px] outline-none placeholder:text-[var(--faint)]"
                aria-label="Roundtable prompt"
              />
            </div>
            <div className="flex items-center justify-between gap-2 sm:justify-start">
              <AttachControls onFiles={takeFiles} compact />
            </div>
            <Button variant="primary" onClick={submit} className="h-[42px] justify-center" disabled={!draft.trim() && !attach.pending.length}>
              Send to the room
              <Icon name="arrow" size={15} />
            </Button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="mono text-[10.5px] text-[var(--faint)]">
              {status === 'live'
                ? `relay live · ${agents.length} known`
                : status === 'offline'
                  ? 'relay unreachable'
                  : 'connecting'}
            </span>
            <button
              onClick={() => navigate('/council')}
              className="ml-auto text-[11px] text-[var(--dim)] hover:text-[var(--ink)]"
            >
              Open the room <Icon name="chevronRight" size={11} className="inline" />
            </button>
          </div>
        </div>
      </motion.div>

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <motion.div variants={rise} className="min-w-0 space-y-4">
          <div className="card overflow-hidden">
            <div className="flex items-center justify-between px-4 pb-3 pt-3.5">
              <div>
                <Label className="mb-1">Live</Label>
                <h2 className="text-[14px] font-semibold tracking-[-0.01em]">The room</h2>
              </div>
              <Button variant="ghost" size="sm" onClick={() => navigate('/council')}>
                Open <Icon name="chevronRight" size={13} />
              </Button>
            </div>
            {messages.length === 0 ? (
              <div className="px-4 pb-4">
                <EmptyState
                  icon="council"
                  title="Nothing on the line yet"
                  body="Send something above, or let an agent join and say hello."
                />
              </div>
            ) : (
              messages
                .slice(-5)
                .reverse()
                .map((message) => (
                  <div className="border-t px-4 py-2.5" style={{ borderColor: 'var(--line)' }} key={message.id}>
                    <div className="flex items-center gap-2">
                      <span className="h-[6px] w-[6px] rounded-full" style={{ background: tintFor(message.from) }} />
                      <span className="text-[12px] font-medium">{message.from === 'human' ? 'You' : message.from}</span>
                      <span className="mono ml-auto text-[10px] text-[var(--faint)]">{timeAgo(message.ts)}</span>
                    </div>
                    <div className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-[var(--dim)]">{message.text}</div>
                    <AttachmentList attachments={message.attachments} mine={message.from === 'human'} />
                  </div>
                ))
            )}
          </div>

          <div className="card overflow-hidden">
            <div className="flex items-center justify-between px-4 pb-3 pt-3.5">
              <div>
                <Label className="mb-1">Work</Label>
                <h2 className="text-[14px] font-semibold tracking-[-0.01em]">Active projects</h2>
              </div>
              <Button variant="ghost" size="sm" onClick={() => navigate('/projects')}>
                Open <Icon name="chevronRight" size={13} />
              </Button>
            </div>
            {state.projects.length === 0 && (
              <div className="px-4 pb-4">
                <EmptyState
                  icon="projects"
                  title="No projects yet"
                  body="A project is a goal, a list of tasks, and who owns them."
                  action={
                    <Button size="sm" onClick={() => navigate('/projects?new=1')}>
                      Create one
                    </Button>
                  }
                />
              </div>
            )}
            {state.projects.map((project) => {
              const ticked = project.tasks.filter((t) => t.done).length;
              const percent = project.tasks.length ? (ticked / project.tasks.length) * 100 : 0;
              const next = project.tasks.find((t) => !t.done);
              return (
                <div className="border-t px-4 py-3" style={{ borderColor: 'var(--line)' }} key={project.id}>
                  <div className="flex items-center gap-2">
                    <button onClick={() => navigate(`/projects?focus=${project.id}`)} className="min-w-0 flex-1 text-left">
                      <div className="truncate text-[13px] font-medium">{project.name}</div>
                      <div className="mt-0.5 truncate text-[11px] text-[var(--faint)]">
                        {next ? `Next: ${next.title}` : 'Every task is ticked'}
                      </div>
                    </button>
                    <span className="mono num text-[11px] text-[var(--dim)]">
                      {ticked}/{project.tasks.length}
                    </span>
                  </div>
                  <div className="mt-2">
                    <Progress value={percent} height={4} />
                  </div>
                </div>
              );
            })}
          </div>
        </motion.div>

        <motion.div variants={rise} className="min-w-0 space-y-4">
          <div className="card overflow-hidden">
            <div className="flex items-center justify-between px-4 pb-2 pt-3.5">
              <div>
                <Label className="mb-1">Memory</Label>
                <h2 className="text-[14px] font-semibold tracking-[-0.01em]">{memory.total} records</h2>
              </div>
              <Button variant="ghost" size="sm" onClick={() => navigate('/memory')}>
                Active memory
              </Button>
            </div>
            {memory.records.length === 0 && (
              <div className="px-4 pb-4 text-[11.5px] text-[var(--faint)]">No memory yet.</div>
            )}
            {memory.records.map((record) => (
              <button
                onClick={() => navigate('/memory')}
                className="block w-full border-t px-4 py-2.5 text-left hover:bg-[color-mix(in_srgb,var(--ink)_3%,transparent)]"
                style={{ borderColor: 'var(--line)' }}
                key={record.id}
              >
                <div className="flex items-center gap-1.5">
                  <span className="label !text-[9.5px]">{record.type}</span>
                  <span className="mono ml-auto text-[10px] text-[var(--faint)]">{record.date}</span>
                </div>
                <div className="mt-1 line-clamp-2 text-[12px] leading-snug">{record.title}</div>
              </button>
            ))}
          </div>
          <div className="card p-3.5">
            <Label className="mb-1.5">Let an agent in</Label>
            <p className="text-[11.5px] leading-relaxed text-[var(--dim)]">
              Settings holds a copyable block with the routes an agent needs: read since a cursor, post a reply.
            </p>
            <Button size="sm" className="mt-2.5" onClick={() => navigate('/settings')} icon="link">
              Connection prompt
            </Button>
          </div>
        </motion.div>
      </div>
    </motion.div>
  );
}
