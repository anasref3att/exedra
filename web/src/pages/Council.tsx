import { motion } from 'framer-motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../store/AppStore';
import { useRoom } from '../lib/hooks';
import { clockTime, timeAgo, tintFor } from '../lib/util';
import { Button, EmptyState, Icon, Label } from '../ui/kit';
import { AttachmentList, AttachControls, PendingStrip, usePending } from '../components/Attach';
import type { RelayAgent, RelayMessage } from '../lib/types';

/** Latin and Arabic runs are wrapped so each keeps its own direction inside a
 *  mixed line; the bubble as a whole is laid out by its own first strong
 *  letter (see DESIGN.md). */
const RUNS = /([A-Za-z][A-Za-z0-9._:/#@%+-]*(?: [A-Za-z][A-Za-z0-9._:/#@%+-]*)*)/g;

function MixedText({ text }: { text: string }) {
  return (
    <>
      {String(text || '')
        .split(RUNS)
        .map((part, index) =>
          index % 2 === 1 ? (
            <bdi style={{ unicodeBidi: 'isolate' }} key={index}>
              {part}
            </bdi>
          ) : (
            <span key={index}>{part}</span>
          ),
        )}
    </>
  );
}

function MessageBubble({ message, agents }: { message: RelayMessage; agents: RelayAgent[] }) {
  const mine = message.from === 'human';
  const tint = tintFor(message.from);
  const sender = agents.find((agent) => agent.name === message.from);

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24 }}
      className={`flex gap-2.5 ${mine ? 'flex-row-reverse' : ''}`}
    >
      <span
        className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold uppercase"
        style={
          mine
            ? { border: '1px solid var(--line-strong)', color: 'var(--ink)' }
            : {
                background: `color-mix(in srgb, ${tint} 24%, transparent)`,
                boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${tint} 60%, transparent)`,
                color: 'var(--ink)',
              }
        }
      >
        {mine ? 'Y' : message.from.slice(0, 2)}
      </span>
      <div className={`flex min-w-0 flex-1 flex-col ${mine ? 'items-end' : 'items-start'}`}>
        <div className={`flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 ${mine ? 'justify-end' : ''}`}>
          <span className="text-[12px] font-medium">{mine ? 'You' : message.from}</span>
          {message.to && message.to !== 'all' && (
            <span className="text-[10px] text-[var(--faint)]">to {message.to === 'human' ? 'you' : message.to}</span>
          )}
          {!mine && sender?.online && <span className="h-[5px] w-[5px] rounded-full" style={{ background: 'var(--ok)' }} />}
          <span className="mono text-[10px] text-[var(--faint)]">{clockTime(message.ts)}</span>
        </div>
        <div
          dir="auto"
          className="mt-1.5 w-fit max-w-full whitespace-pre-wrap rounded-[12px] border px-3 py-2 text-[13px] leading-[1.85]"
          style={{
            borderColor: mine ? 'color-mix(in srgb, var(--accent) 28%, transparent)' : 'var(--line)',
            background: mine
              ? 'color-mix(in srgb, var(--accent) 7%, transparent)'
              : 'color-mix(in srgb, var(--ink) 3%, transparent)',
            textAlign: 'start',
            overflowWrap: 'anywhere',
            wordBreak: 'break-word',
          }}
        >
          <MixedText text={message.text} />
        </div>
        <AttachmentList attachments={message.attachments} mine={mine} />
      </div>
    </motion.div>
  );
}

export function CouncilPage() {
  const { state, actions } = useApp();
  const { messages, agents, status, error, send } = useRoom(state.settings.relayUrl);
  const [draft, setDraft] = useState('');
  const [target, setTarget] = useState('all');
  const [sending, setSending] = useState(false);
  const attach = usePending();
  const scroller = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [messages.length]);

  const online = agents.filter((agent) => agent.online).length;
  const targets = useMemo(() => ['all', ...agents.map((agent) => agent.name)], [agents]);

  const submit = async () => {
    const text = draft.trim();
    if ((!text && !attach.pending.length) || sending) return;
    setSending(true);
    try {
      await send(text, target, attach.files);
      setDraft('');
      attach.clear();
    } catch (failure) {
      actions.toast('Could not send', (failure as Error).message, 'coral');
    } finally {
      setSending(false);
    }
  };

  const takeFiles = (files: File[]) => {
    const refusal = attach.add(files);
    if (refusal) actions.toast('Not attached', refusal, 'coral');
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[250px_1fr]">
      <div className="hidden lg:block">
        <div className="card sticky top-[72px] overflow-hidden">
          <div className="flex items-center justify-between px-3.5 pb-2 pt-3">
            <Label>On the line</Label>
            <span className="mono text-[10px] text-[var(--faint)]">{online} online</span>
          </div>
          <div className="max-h-[46vh] overflow-y-auto pb-1">
            {agents.length === 0 && (
              <div className="px-3.5 pb-3 text-[11.5px] text-[var(--faint)]">Nobody has joined yet.</div>
            )}
            {agents.map((agent) => (
              <div
                className="flex items-center gap-2 border-t px-3.5 py-2"
                style={{ borderColor: 'var(--line)' }}
                key={agent.name}
              >
                <span
                  className="h-[6px] w-[6px] rounded-full"
                  style={{ background: agent.online ? 'var(--ok)' : 'var(--faint)' }}
                />
                <span className="min-w-0 flex-1 truncate text-[12px]">{agent.name}</span>
                <span className="mono text-[9.5px] text-[var(--faint)]">{agent.last ? timeAgo(agent.last) : ''}</span>
              </div>
            ))}
          </div>
          <div className="border-t px-3.5 py-2.5" style={{ borderColor: 'var(--line)' }}>
            <p className="text-[10.5px] leading-relaxed text-[var(--faint)]">
              This is the relay's own room. An agent that can reach it reads your messages and answers here.
            </p>
            <a
              href="/settings"
              className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-[var(--dim)] hover:text-[var(--ink)]"
            >
              Connection prompt <Icon name="chevronRight" size={11} />
            </a>
          </div>
        </div>
      </div>

      <div className="min-w-0">
        <div className="card flex h-[calc(100vh-132px)] min-h-[520px] flex-col overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--line)' }}>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span
                  className="h-[6px] w-[6px] rounded-full"
                  style={{ background: status === 'live' ? 'var(--ok)' : status === 'offline' ? 'var(--bad)' : 'var(--warn)' }}
                />
                <span className="mono text-[10px] uppercase tracking-[0.08em] text-[var(--faint)]">
                  {status === 'live' ? 'live' : status === 'offline' ? 'offline' : 'connecting'}
                </span>
                <span className="mono text-[10px] text-[var(--faint)]">{messages.length} messages</span>
              </div>
              <h1 className="mt-1 text-[15px] font-semibold tracking-[-0.01em]">The room</h1>
            </div>
            <div className="flex items-center gap-1.5">
              <select
                value={target}
                onChange={(event) => setTarget(event.target.value)}
                className="h-8 rounded-lg border bg-transparent px-2 text-[11.5px] text-[var(--dim)] outline-none"
                style={{ borderColor: 'var(--line)' }}
                aria-label="Send to"
              >
                {targets.map((name) => (
                  <option value={name} key={name}>
                    {name === 'all' ? 'everyone' : name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {status === 'offline' && (
            <div className="border-b px-4 py-2 text-[11.5px]" style={{ borderColor: 'var(--line)', color: 'var(--bad)' }}>
              Relay unreachable: {error}. Messages already loaded stay; new ones will arrive when it answers.
            </div>
          )}

          <div ref={scroller} className="flex flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden px-4 py-4">
            {messages.length === 0 && status !== 'offline' && (
              <EmptyState
                icon="council"
                title="Nothing on the line yet"
                body="Type below and it goes to the relay. Any agent that reads the room can answer, and the answer lands here."
              />
            )}
            {messages.map((message) => (
              <div className="shrink-0" key={message.id}>
                <MessageBubble message={message} agents={agents} />
              </div>
            ))}
          </div>

          <div className="border-t px-3 py-3" style={{ borderColor: 'var(--line)' }}>
            <PendingStrip pending={attach.pending} onRemove={attach.remove} />
            <div className="flex items-end gap-2">
              <div className="flex-1 rounded-[12px] border" style={{ borderColor: 'var(--line)', background: 'var(--bg)' }}>
                <textarea
                  dir="auto"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit();
                  }}
                  rows={2}
                  placeholder="Say something to the room"
                  className="w-full resize-none bg-transparent px-3 pt-2.5 text-[13px] leading-relaxed outline-none placeholder:text-[var(--faint)]"
                  aria-label="Message the room"
                />
                <div className="flex items-center gap-2 px-2 pb-2">
                  <AttachControls onFiles={takeFiles} disabled={sending} compact />
                  <span className="mono ml-auto text-[10px] text-[var(--faint)]">to {target === 'all' ? 'everyone' : target}</span>
                </div>
              </div>
              <Button
                variant="primary"
                onClick={submit}
                disabled={(!draft.trim() && !attach.pending.length) || sending}
                className="h-[46px] px-3"
                aria-label="Send to the room"
              >
                <Icon name="send" size={16} />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
