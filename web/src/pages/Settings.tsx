import { useEffect, useState } from 'react';
import { fetchMemoryRecords } from '../lib/api';
import { useApp } from '../store/AppStore';
import { Button, Icon, Label, Segmented } from '../ui/kit';
import { ConfirmDialog } from '../ui/overlays';
import { AddAgentsCard } from '../components/AddAgents';
import { downloadText } from '../lib/util';

export const ACCENTS = {
  chalk: { label: 'Chalk', value: '#EDEDF0', ink: '#0A0A0C', day: '#1B1C1F', dayInk: '#FFFFFF' },
  graphite: { label: 'Graphite', value: '#9EA1A8', ink: '#0A0A0C', day: '#3D3F45', dayInk: '#FFFFFF' },
  smoke: { label: 'Smoke', value: '#5E6169', ink: '#F3F3F5', day: '#6E7178', dayInk: '#FFFFFF' },
  ember: { label: 'Faint red', value: '#C96A62', ink: '#0A0A0C', day: '#A8514A', dayInk: '#FFFFFF' },
  haze: { label: 'Faint blue', value: '#6E93C8', ink: '#0A0A0C', day: '#4A6FA5', dayInk: '#FFFFFF' },
} as const;

export type AccentName = keyof typeof ACCENTS;

const TABS = [
  { value: 'room', label: 'Room' },
  { value: 'memory', label: 'Memory' },
  { value: 'appearance', label: 'Appearance' },
  { value: 'motion', label: 'Motion' },
] as const;

type TabValue = (typeof TABS)[number]['value'];

function RoomTab() {
  const { state, actions, sync } = useApp();
  const [relayUrl, setRelayUrl] = useState(state.settings.relayUrl);
  const [check, setCheck] = useState<{ status: 'idle' | 'testing' | 'ok' | 'blocked'; text: string }>({
    status: 'idle',
    text: 'Not checked in this session.',
  });

  const test = async () => {
    setCheck({ status: 'testing', text: 'Calling the relay…' });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(`${relayUrl.replace(/\/$/, '')}/api/agents`, { signal: controller.signal });
      const body = await res.json();
      setCheck({
        status: 'ok',
        text: `Reached. ${body.agents?.length ?? 0} agents known to the relay: ${(body.agents || []).map((agent: { name: string }) => agent.name).join(', ') || 'none'}.`,
      });
    } catch {
      setCheck({ status: 'blocked', text: 'The browser could not read the relay from this origin. Check the address and the network.' });
    } finally {
      clearTimeout(timer);
    }
  };

  return (
    <div className="space-y-4">
      <AddAgentsCard />
      <div className="card p-4">
        <div className="mb-1 flex items-center justify-between">
          <Label>Shared state</Label>
          <span
            className="mono text-[10px] uppercase tracking-[0.08em]"
            style={{
              color: sync.status === 'synced' ? 'var(--ok)' : sync.status === 'offline' ? 'var(--bad)' : 'var(--warn)',
            }}
          >
            {sync.status === 'synced'
              ? `saved · revision ${sync.revision}`
              : sync.status === 'saving'
                ? 'saving…'
                : sync.status === 'loading'
                  ? 'loading…'
                  : 'local only'}
          </span>
        </div>
        <p className="mb-2 text-[11.5px] leading-relaxed text-[var(--dim)]">
          Agents, memories, projects, threads and workflows live on the relay, so they follow you between browsers. This
          browser keeps a copy only as a cache.
          {sync.error ? ` Last error: ${sync.error}` : ''}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={actions.syncNow} icon="download">
            Push now
          </Button>
          <Button onClick={() => actions.pullFromRelay()} icon="refresh">
            Pull from relay
          </Button>
        </div>
      </div>
      <div className="card p-4">
        <Label className="mb-1">Exedra relay</Label>
        <p className="mb-2 text-[11.5px] leading-relaxed text-[var(--dim)]">
          The room's engine: the server that holds messages, streams, the app's state and the memory.
        </p>
        <div className="flex flex-col gap-1.5 sm:flex-row">
          <input
            className="field mono !text-[11.5px]"
            value={relayUrl}
            onChange={(event) => setRelayUrl(event.target.value)}
            aria-label="Relay URL"
          />
          <div className="flex gap-1.5">
            <Button onClick={test} disabled={check.status === 'testing'} icon="link">
              {check.status === 'testing' ? 'Testing' : 'Test relay'}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                actions.updateSettings({ relayUrl });
                actions.toast('Relay saved', relayUrl, 'accent');
              }}
            >
              Save
            </Button>
          </div>
        </div>
        <div
          className="mt-2 flex items-start gap-2 rounded-[9px] border px-2.5 py-2 text-[11px] leading-relaxed"
          style={{
            borderColor: 'var(--line)',
            color: check.status === 'ok' ? 'var(--ok)' : check.status === 'blocked' ? 'var(--bad)' : 'var(--dim)',
          }}
        >
          <Icon name={check.status === 'ok' ? 'check' : check.status === 'blocked' ? 'close' : 'clock'} size={12} className="mt-[2px] shrink-0" />
          <span>{check.text}</span>
        </div>
      </div>
    </div>
  );
}

function MemoryTab() {
  const { state, actions } = useApp();
  const [total, setTotal] = useState<number | null>(null);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    fetchMemoryRecords(state.settings.relayUrl, { full: true })
      .then((res) => setTotal(res.total ?? (res.records || []).length))
      .catch(() => setTotal(null));
  }, [state.settings.relayUrl]);

  const exportJson = async () => {
    const res = await fetchMemoryRecords(state.settings.relayUrl, { full: true });
    downloadText('exedra-memory.json', JSON.stringify({ exportedAt: new Date().toISOString(), records: res.records }, null, 2));
    actions.toast('Exported JSON', `${res.total} records.`, 'emerald');
  };

  const exportMarkdown = async () => {
    const res = await fetchMemoryRecords(state.settings.relayUrl, { full: true });
    const blocks = res.records
      .map(
        (record) => `## ${record.title}

${record.body}

- type: ${record.type}
- date: ${record.date}
- tags: ${(record.tags || []).join(', ')}
- path: ${record.path}
`,
      )
      .join('\n');
    downloadText(
      'exedra-memory.md',
      `# His memory

Exported ${new Date().toISOString()} · ${res.total} records

${blocks}`,
      'text/markdown',
    );
    actions.toast('Exported Markdown', `${res.total} records.`, 'emerald');
  };

  return (
    <div className="space-y-4">
      <div className="card p-4">
        <Label className="mb-1">His memory</Label>
        <p className="mb-2 text-[11.5px] leading-relaxed text-[var(--dim)]">
          {total === null ? 'Reading memory…' : `${total} records on the relay, full bodies, searchable from the Memory page.`}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={exportJson} icon="download">
            Export JSON
          </Button>
          <Button onClick={exportMarkdown} icon="download">
            Export Markdown
          </Button>
        </div>
      </div>
      <div className="card p-4">
        <Label className="mb-2">Danger zone</Label>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-[420px] text-[11.5px] leading-relaxed text-[var(--dim)]">
            Clearing empties the room's shared state: agents, memories, projects, threads and workflows on the relay. His
            memory is a separate store and is not touched.
          </p>
          <Button onClick={() => setClearing(true)}>Clear the room</Button>
        </div>
      </div>
      <ConfirmDialog
        open={clearing}
        onClose={() => setClearing(false)}
        onConfirm={actions.clearRoom}
        title="Clear the room?"
        body="Agents, memories, projects, threads and workflows are emptied on the relay for every browser. The memory stays."
        confirmLabel="Clear"
      />
    </div>
  );
}

function AppearanceTab() {
  const { state, actions } = useApp();
  const settings = state.settings;
  const themes = [
    { value: 'obsidian', label: 'Obsidian', bg: '#0b0d14', fg: '#e7e9f0' },
    { value: 'midnight', label: 'Midnight', bg: '#07080d', fg: '#dfe2ea' },
    { value: 'daylight', label: 'Daylight', bg: '#f3f2ee', fg: '#14161c' },
  ];
  return (
    <div className="space-y-4">
      <div className="card p-4">
        <Label className="mb-2">Theme</Label>
        <div className="grid gap-2 sm:grid-cols-3">
          {themes.map((theme) => (
            <button
              onClick={() => actions.updateSettings({ theme: theme.value })}
              className="rounded-[10px] border p-2.5 text-left transition-colors"
              style={{
                borderColor:
                  settings.theme === theme.value ? 'color-mix(in srgb, var(--accent) 55%, transparent)' : 'var(--line)',
              }}
              key={theme.value}
            >
              <div
                className="h-[44px] rounded-md border"
                style={{ background: theme.bg, borderColor: 'rgba(128,128,128,0.25)' }}
              >
                <div className="flex h-full items-center gap-1 px-2">
                  <span className="h-[10px] w-[10px] rounded-full" style={{ background: theme.fg, opacity: 0.9 }} />
                  <span className="h-[3px] w-8 rounded-full" style={{ background: theme.fg, opacity: 0.35 }} />
                </div>
              </div>
              <div className="mt-1.5 text-[12px]">{theme.label}</div>
            </button>
          ))}
        </div>
      </div>
      <div className="card p-4">
        <Label className="mb-2">Accent</Label>
        <div className="flex flex-wrap gap-2">
          {Object.entries(ACCENTS).map(([name, accent]) => (
            <button
              onClick={() => actions.updateSettings({ accent: name })}
              className="flex items-center gap-2 rounded-full border py-1 pl-1 pr-2.5 text-[11.5px]"
              style={{
                borderColor: settings.accent === name ? 'var(--line-strong)' : 'var(--line)',
                color: settings.accent === name ? 'var(--ink)' : 'var(--faint)',
              }}
              key={name}
            >
              <span
                className="h-5 w-5 rounded-full"
                style={{
                  background: accent.value,
                  outline: settings.accent === name ? '2px solid var(--ink)' : 'none',
                  outlineOffset: 1,
                }}
              />
              {accent.label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-[11px] text-[var(--faint)]">
          The accent is used on the primary action and on whatever is live. The mark stays white.
        </p>
      </div>
    </div>
  );
}

function MotionTab() {
  const { state, actions } = useApp();
  const settings = state.settings;
  return (
    <div className="space-y-4">
      <div className="card p-4">
        <Label className="mb-2">Animation intensity</Label>
        <Segmented
          options={[
            { value: 'full', label: 'Full' },
            { value: 'reduced', label: 'Reduced' },
          ]}
          value={settings.motion}
          onChange={(value) => actions.updateSettings({ motion: value })}
        />
        <p className="mt-2 text-[11px] leading-relaxed text-[var(--dim)]">
          Reduced stops the radar sweep, the dashed handoff lines and the pulse rings. Page transitions and the memory
          reader keep their motion so nothing feels broken.
        </p>
      </div>
      <div className="card p-4">
        <Label className="mb-2">This build</Label>
        <div className="grid grid-cols-2 gap-3 text-[11.5px]">
          <div>
            <div className="text-[var(--faint)]">Relay</div>
            <div className="mono truncate">{settings.relayUrl}</div>
          </div>
          <div>
            <div className="text-[var(--faint)]">Cache key</div>
            <div className="mono">exedra.app.v1</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function AccountCard() {
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    fetch('/api/auth/me')
      .then((res) => res.json())
      .then((body) => {
        if (body?.email) setEmail(body.email);
      })
      .catch(() => undefined);
  }, []);
  return (
    <div>
      <Label className="mb-1.5">Account</Label>
      <div className="card flex items-center justify-between gap-3 px-4 py-[14px]">
        <span className="text-[12.5px] leading-[1.4] text-[var(--dim)]">{email || 'Signed in'}</span>
        <button
          onClick={() => {
            fetch('/api/auth/signout', { method: 'POST' }).then(() => location.replace('/signin'));
          }}
          className="shrink-0 rounded-lg border px-3 py-2 text-[11.5px] font-medium text-[var(--dim)]"
          style={{ borderColor: 'var(--line)' }}
        >
          Sign out
        </button>
      </div>
    </div>
  );
}

export function SettingsPage() {
  const [tab, setTab] = useState<TabValue>('room');
  return (
    <div className="space-y-4">
      <div>
        <Label className="mb-1.5">Settings</Label>
        <h1 className="text-[22px] font-semibold tracking-[-0.025em]">The room, his memory, the look.</h1>
      </div>
      <div className="flex gap-1 overflow-x-auto border-b pb-0" style={{ borderColor: 'var(--line)' }}>
        {TABS.map((option) => (
          <button
            onClick={() => setTab(option.value)}
            className="relative shrink-0 px-3 py-2 text-[12.5px]"
            style={{ color: tab === option.value ? 'var(--ink)' : 'var(--faint)' }}
            key={option.value}
          >
            {option.label}
            {tab === option.value && (
              <span className="absolute inset-x-2 -bottom-px h-[2px] rounded-full" style={{ background: 'var(--accent)' }} />
            )}
          </button>
        ))}
      </div>
      <AccountCard />
      {tab === 'room' && <RoomTab />}
      {tab === 'memory' && <MemoryTab />}
      {tab === 'appearance' && <AppearanceTab />}
      {tab === 'motion' && <MotionTab />}
    </div>
  );
}
