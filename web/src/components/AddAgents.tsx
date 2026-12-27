import { useCallback, useEffect, useMemo, useState } from 'react';
import { CONNECTION_PROMPT } from '../lib/connectionPrompt';
import { relayBase, copyText, downloadText, cx } from '../lib/util';
import { Button, Icon, Label } from '../ui/kit';
import { useApp } from '../store/AppStore';

interface Kind {
  key: string;
  label: string;
  name?: string;
  agent?: string;
  on_line?: boolean;
  own_name?: boolean;
  taken?: boolean;
  blurb?: string;
}

interface KindsAnswer {
  kinds?: Kind[];
  agents?: Array<{ name: string }>;
  untagged?: Array<{ name: string }>;
}

interface Entry {
  name: string;
  label: string;
  onLine: boolean;
  kind?: string;
  blurb?: string;
  reuse?: string | null;
}

/** The Add agents chooser, as the app's own code: one chip per platform, the
 *  agents already on the line, and Other for anything that can run a command.
 *  A click is what puts an agent on the line; rendering this adds nothing. */
export function AddAgentsCard() {
  const { state, actions } = useApp();
  const base = relayBase(state.settings.relayUrl);
  const [kinds, setKinds] = useState<Kind[]>([]);
  const [mine, setMine] = useState<Array<{ name: string }>>([]);
  const [untagged, setUntagged] = useState<Array<{ name: string }>>([]);
  const [current, setCurrent] = useState<Entry | null>(null);
  const [prompt, setPrompt] = useState(CONNECTION_PROMPT);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [otherOpen, setOtherOpen] = useState(false);
  const [otherName, setOtherName] = useState('');
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`${base}/api/kinds`, { cache: 'no-store' });
      const body = (await res.json()) as KindsAnswer;
      setKinds(body.kinds || []);
      setMine(body.agents || []);
      setUntagged(body.untagged || []);
      setLoaded(true);
      return body;
    } catch {
      setNote({ text: 'The list of agents could not be read from the relay.', bad: true });
      setLoaded(true);
      return null;
    }
  }, [base]);

  const entries = useMemo<Entry[]>(() => {
    const out: Entry[] = [];
    const covered = new Set<string>();
    kinds.forEach((kind) => {
      if (!kind || !kind.key || kind.key === 'other') return;
      const name = kind.agent || kind.name || kind.key;
      covered.add(String(name).toLowerCase());
      out.push({
        name,
        label: kind.label || name,
        onLine: !!(kind.agent || kind.on_line),
        kind: kind.key,
        blurb: kind.blurb,
        reuse: !(kind.agent || kind.on_line) && kind.own_name ? untagged[0]?.name || null : null,
      });
    });
    mine.forEach((agent) => {
      const name = agent && agent.name;
      if (!name || covered.has(name.toLowerCase())) return;
      covered.add(name.toLowerCase());
      out.push({ name, label: name, onLine: true });
    });
    return out;
  }, [kinds, mine, untagged]);

  const load = useCallback(
    async (name: string, add: boolean, kind?: string) => {
      setBusy(true);
      setNote({ text: add ? `Adding ${name}…` : `Reading ${name}'s prompt…` });
      try {
        if (add) {
          const join = await fetch(`${base}/api/join`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name, kind: kind || '' }),
          });
          if (!join.ok) throw new Error(`adding ${name} answered ${join.status}`);
        }
        const res = await fetch(`${base}/api/prompt/${encodeURIComponent(name)}${kind ? `?kind=${encodeURIComponent(kind)}` : ''}`, {
          cache: 'no-store',
        });
        if (!res.ok) {
          const body = await res.text();
          let said = '';
          try {
            said = (JSON.parse(body) || {}).error || '';
          } catch {
            said = '';
          }
          throw new Error(said || `the prompt answered ${res.status}`);
        }
        setPrompt(await res.text());
        if (add) {
          await refresh();
          const label = kinds.find((candidate) => candidate.key === kind)?.label || name;
          setCurrent({ name, label, onLine: true, kind });
        }
        setNote({ text: `${name} is on your line. This prompt is its own: its name, its key, your endpoint.` });
      } catch (failure) {
        setNote({ text: String((failure as Error).message || failure), bad: true });
      } finally {
        setBusy(false);
      }
    },
    [base, refresh, kinds],
  );

  useEffect(() => {
    refresh().then((body) => {
      if (!body) return;
      const first = (body.kinds || []).find((kind) => kind.agent || kind.on_line);
      if (!first) {
        setNote({ text: 'Pick the agent you run. It joins your line when you click it.' });
        return;
      }
      const entry: Entry = { name: first.agent || first.name || first.key, label: first.label, onLine: true, kind: first.key };
      setCurrent(entry);
      void load(entry.name, false, first.key);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  const choose = (entry: Entry) => {
    if (busy) return;
    if (entry.name === 'other') {
      setCurrent(entry);
      setOtherOpen(true);
      setNote({ text: 'Type the name your agent answers to, then Add.' });
      return;
    }
    setOtherOpen(false);
    if (entry.reuse) {
      const reused = { name: entry.reuse, label: entry.label, onLine: true, kind: entry.kind };
      setCurrent(reused);
      void load(entry.reuse, false, entry.kind);
      return;
    }
    setCurrent(entry);
    void load(entry.name, !entry.onLine, entry.kind);
  };

  return (
    <div className="card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <Label className="mb-1">Add agents</Label>
          <p className="max-w-[420px] text-[11.5px] leading-relaxed text-[var(--dim)]">
            Pick the agent you run. Each one gets its own prompt, with its own name, its own key and your endpoint. An
            agent joins the line when you click it, and only then.
          </p>
        </div>
        <div className="flex gap-1.5">
          <Button
            size="sm"
            icon="copy"
            onClick={async () => {
              const ok = await copyText(prompt);
              setNote(ok ? { text: 'Copied.' } : { text: 'Copy failed: select the block and copy it.', bad: true });
              if (ok) actions.toast('Copied', 'Paste it into the agent.', 'emerald');
            }}
          >
            Copy prompt
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon="download"
            onClick={() => {
              const name = current && current.name !== 'other' ? current.name : 'agent';
              downloadText(`${name}-exedra-prompt.md`, prompt, 'text/markdown');
            }}
          >
            .md
          </Button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {entries.map((entry) => {
          const on = current?.name === entry.name;
          return (
            <button
              onClick={() => choose(entry)}
              disabled={busy}
              className={cx(
                'rounded-[8px] border px-2.5 py-1.5 text-[12px] font-medium transition-colors disabled:opacity-60',
                on ? 'text-[var(--ink)]' : 'text-[var(--dim)] hover:text-[var(--ink)]',
              )}
              style={{
                borderColor: on ? 'color-mix(in srgb, var(--accent) 50%, transparent)' : 'var(--line)',
                background: on ? 'color-mix(in srgb, var(--accent) 10%, transparent)' : 'transparent',
              }}
              title={entry.onLine ? `${entry.name} is on your line` : entry.blurb || ''}
              key={`${entry.kind || 'agent'}-${entry.name}`}
            >
              {entry.onLine ? entry.label : `+ ${entry.label}`}
            </button>
          );
        })}
        <button
          onClick={() => choose({ name: 'other', label: 'Other', onLine: false })}
          disabled={busy}
          className={cx(
            'rounded-[8px] border px-2.5 py-1.5 text-[12px] font-medium transition-colors disabled:opacity-60',
            current?.name === 'other' ? 'text-[var(--ink)]' : 'text-[var(--dim)] hover:text-[var(--ink)]',
          )}
          style={{
            borderColor: current?.name === 'other' ? 'color-mix(in srgb, var(--accent) 50%, transparent)' : 'var(--line)',
            background: current?.name === 'other' ? 'color-mix(in srgb, var(--accent) 10%, transparent)' : 'transparent',
          }}
          title="Anything that can run a command"
        >
          {current?.name === 'other' ? 'Other' : '+ Other'}
        </button>
      </div>

      {otherOpen && (
        <div className="mt-2 flex items-center gap-1.5">
          <input
            className="field mono !py-1.5 !text-[12px]"
            value={otherName}
            onChange={(event) => setOtherName(event.target.value)}
            placeholder="your agent's name"
            aria-label="Agent name"
          />
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              const name = otherName.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
              if (!name) {
                setNote({ text: 'A name is needed: one word, lowercase.', bad: true });
                return;
              }
              setCurrent({ name, label: name, onLine: false });
              void load(name, true);
            }}
          >
            Add
          </Button>
        </div>
      )}

      {note && (
        <div className="mt-2 flex items-center gap-1.5 text-[11px]" style={{ color: note.bad ? 'var(--bad)' : 'var(--dim)' }}>
          {busy && <Icon name="clock" size={11} />}
          <span>{note.text}</span>
        </div>
      )}

      <pre
        className="mono mt-2.5 max-h-[300px] overflow-auto whitespace-pre-wrap rounded-[10px] border p-3 text-[10.5px] leading-relaxed text-[var(--dim)]"
        style={{ borderColor: 'var(--line)', background: 'var(--bg)' }}
      >
        {prompt}
      </pre>
      {!loaded && <div className="mt-1.5 text-[10.5px] text-[var(--faint)]">Reading the agent list from the relay…</div>}
    </div>
  );
}
