import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { fetchMemoryRecords } from '../lib/api';
import { useApp } from '../store/AppStore';
import { Button, EmptyState, Icon, Label } from '../ui/kit';
import { Sheet } from '../ui/overlays';
import { bytesLabel, useMediaQuery } from '../lib/util';
import type { MemoryRecord } from '../lib/types';

const TYPE_LABEL: Record<string, string> = {
  'timeline-daily': 'Timeline',
  decision: 'Decision',
  workstream: 'Workstream',
  person: 'Person',
  preference: 'Preference',
  fact: 'Fact',
  project: 'Project',
  organization: 'Organization',
  'trusted-person': 'Trusted person',
  'comms-chat': 'Chat',
  procedure: 'Procedure',
};

const TYPE_TINT: Record<string, string> = {
  'timeline-daily': 'var(--m-1)',
  decision: 'var(--m-2)',
  workstream: 'var(--m-3)',
  person: 'var(--m-4)',
  preference: 'var(--bad)',
  fact: 'var(--cool)',
  project: 'var(--m-5)',
  organization: 'var(--m-6)',
  'trusted-person': 'var(--m-3)',
  'comms-chat': 'var(--m-4)',
  procedure: 'var(--m-5)',
};

const OTHER_TINTS = ['var(--m-2)', 'var(--m-4)', 'var(--m-5)', 'var(--m-6)'];

const typeLabel = (type?: string) => TYPE_LABEL[type || ''] || type || 'Record';

const typeTint = (type?: string) => {
  if (type && TYPE_TINT[type]) return TYPE_TINT[type];
  let hash = 0;
  for (let i = 0; i < (type || '').length; i += 1) hash = (hash * 31 + (type || '').charCodeAt(i)) % 997;
  return OTHER_TINTS[hash % OTHER_TINTS.length];
};

const recordBytes = (record?: MemoryRecord) => record?.body?.length || 0;

const GOLDEN_ANGLE = 2.399963;

interface GraphNode {
  rec: MemoryRecord;
  type: string;
  color: string;
  r: number;
  x: number;
  y: number;
}

interface GraphCluster {
  type: string;
  label: string;
  count: number;
  x: number;
  y: number;
  color: string;
}

/** Records grouped into their types: one cluster per type, one dot per record,
 *  dot size from the record's own size. */
function layoutGraph(records: MemoryRecord[], narrow: boolean) {
  const groups = new Map<string, MemoryRecord[]>();
  records.forEach((record) => {
    const type = record.type || 'fact';
    if (!groups.has(type)) groups.set(type, []);
    groups.get(type)!.push(record);
  });
  const ordered = [...groups.entries()].sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
  );
  const columns = Math.min(narrow ? 3 : 4, ordered.length);
  const cellW = narrow ? 140 : 250;
  const cellH = narrow ? 128 : 150;
  const rows = Math.max(1, Math.ceil(ordered.length / columns));
  const width = columns * cellW;
  const height = rows * cellH;
  const biggest = records.reduce((max, record) => Math.max(max, recordBytes(record)), 1);
  const nodes: GraphNode[] = [];
  const clusters: GraphCluster[] = [];

  ordered.forEach(([type, group], index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const cx = column * cellW + cellW / 2;
    const cy = row * cellH + cellH / 2 + (narrow ? 8 : 10);
    const spread = Math.min(cellW, cellH) / 2 - (narrow ? 18 : 24);
    const color = typeTint(type);
    clusters.push({
      type,
      label: typeLabel(type),
      count: group.length,
      x: column * cellW + cellW / 2,
      y: row * cellH + (narrow ? 13 : 16),
      color,
    });
    const sorted = [...group].sort((a, b) => recordBytes(b) - recordBytes(a));
    sorted.forEach((record, position) => {
      const angle = position * GOLDEN_ANGLE + index * 0.7;
      const radius = sorted.length === 1 ? 0 : spread * Math.sqrt((position + 0.4) / sorted.length);
      const dot = 2.4 + (narrow ? 5.2 : 6.6) * Math.sqrt(recordBytes(record) / biggest);
      nodes.push({
        rec: record,
        type,
        color,
        r: dot,
        x: cx + Math.cos(angle) * radius,
        y: cy + Math.sin(angle) * radius,
      });
    });
  });

  return { width, height, nodes, clusters };
}

function MemoryGraph({
  records,
  visibleIds,
  onOpen,
  onType,
  activeType,
}: {
  records: MemoryRecord[];
  visibleIds: Set<string>;
  onOpen: (record: MemoryRecord) => void;
  onType: (type: string) => void;
  activeType: string;
}) {
  const narrow = !useMediaQuery('(min-width: 720px)');
  const [hover, setHover] = useState<string | null>(null);
  const { width, height, nodes, clusters } = useMemo(() => layoutGraph(records, narrow), [records, narrow]);

  if (!records.length) return null;
  const dimmed = (record: MemoryRecord) => visibleIds && !visibleIds.has(record.id);

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 px-4 pb-1 pt-3.5">
        <Label>His memory</Label>
        <span className="mono ml-auto text-[10px] text-[var(--faint)]">
          {records.length} records · {clusters.length} types · dot size is record size
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="block w-full"
        role="img"
        aria-label={`Memory graph: ${records.length} records grouped into ${clusters.length} types`}
      >
        {clusters.map((cluster) => (
          <g key={`cluster-${cluster.type}`}>
            <text
              x={cluster.x}
              y={cluster.y}
              textAnchor="middle"
              style={{
                fill: cluster.color,
                fillOpacity: 1,
                fontSize: narrow ? 9 : 10.5,
                letterSpacing: '0.06em',
                textTransform: 'uppercase',
                cursor: 'pointer',
              }}
              onClick={() => onType(activeType === cluster.type ? 'All' : cluster.type)}
            >
              {cluster.label} {cluster.count}
            </text>
            {nodes
              .filter((node) => node.type === cluster.type)
              .map((node) => (
                <line
                  x1={cluster.x}
                  y1={cluster.y + (narrow ? 4 : 5)}
                  x2={node.x}
                  y2={node.y}
                  style={{ stroke: cluster.color, strokeOpacity: dimmed(node.rec) ? 0.07 : 0.22, strokeWidth: 0.7 }}
                  key={`link-${node.rec.id}`}
                />
              ))}
          </g>
        ))}
        {nodes.map((node) => {
          const faded = dimmed(node.rec);
          const active = hover === node.rec.id;
          return (
            <g
              role="button"
              tabIndex={0}
              aria-label={`${node.rec.title}, ${typeLabel(node.rec.type)}`}
              onClick={() => !faded && onOpen(node.rec)}
              onKeyDown={(event) => {
                if (!faded && (event.key === 'Enter' || event.key === ' ')) {
                  event.preventDefault();
                  onOpen(node.rec);
                }
              }}
              onMouseEnter={() => setHover(node.rec.id)}
              onMouseLeave={() => setHover((current) => (current === node.rec.id ? null : current))}
              onFocus={() => setHover(node.rec.id)}
              onBlur={() => setHover((current) => (current === node.rec.id ? null : current))}
              style={{ cursor: faded ? 'default' : 'pointer' }}
              key={node.rec.id}
            >
              <circle cx={node.x} cy={node.y} r={Math.max(node.r + 5, 9)} fill="transparent" />
              <circle
                cx={node.x}
                cy={node.y}
                r={active ? node.r + 1.6 : node.r}
                style={{
                  fill: node.color,
                  fillOpacity: faded ? 0.22 : active ? 1 : 0.92,
                  stroke: active ? 'var(--ink)' : node.color,
                  strokeOpacity: active ? 0.9 : 0,
                  strokeWidth: 1,
                }}
              >
                <title>{`${node.rec.title} · ${typeLabel(node.rec.type)} · ${bytesLabel(recordBytes(node.rec))}`}</title>
              </circle>
            </g>
          );
        })}
      </svg>
      <div className="flex min-h-[26px] items-center gap-2 border-t px-4 py-1.5" style={{ borderColor: 'var(--line)' }}>
        {hover ? (
          (() => {
            const node = nodes.find((candidate) => candidate.rec.id === hover);
            return node ? (
              <>
                <span className="h-[6px] w-[6px] shrink-0 rounded-full" style={{ background: node.color }} />
                <span className="truncate text-[11.5px]">{node.rec.title}</span>
                <span className="mono ml-auto shrink-0 text-[10px] text-[var(--faint)]">
                  {typeLabel(node.rec.type)} · {bytesLabel(recordBytes(node.rec))}
                </span>
              </>
            ) : null;
          })()
        ) : (
          <span className="text-[10.5px] text-[var(--faint)]">Click a dot to read the record. Click a type to filter the list.</span>
        )}
      </div>
    </div>
  );
}

const INLINE = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\n]+\*|\[\[[^\]]+\]\]|\[[^\]]+\]\([^)]+\))/g;

/** The small subset of Markdown a record body uses. */
function inlineMarkdown(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = INLINE.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${index++}`;
    if (token.startsWith('**') || token.startsWith('__')) {
      out.push(
        <strong style={{ color: 'var(--ink)', fontWeight: 600 }} key={key}>
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`')) {
      out.push(
        <code
          className="mono rounded px-1 py-[1px] text-[0.9em]"
          style={{ background: 'color-mix(in srgb, var(--ink) 8%, transparent)' }}
          key={key}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('[[')) {
      out.push(
        <span style={{ color: 'var(--accent)' }} key={key}>
          {token.slice(2, -2)}
        </span>,
      );
    } else if (token.startsWith('[')) {
      const link = /\[([^\]]+)\]\(([^)]+)\)/.exec(token);
      if (link) {
        out.push(
          <a
            href={link[2]}
            target="_blank"
            rel="noreferrer noopener"
            style={{ color: 'var(--accent)', textDecoration: 'underline', textUnderlineOffset: 2 }}
            key={key}
          >
            {link[1]}
          </a>,
        );
      }
    } else {
      out.push(
        <em style={{ color: 'var(--ink)' }} key={key}>
          {token.slice(1, -1)}
        </em>,
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Markdown({ text }: { text?: string }) {
  const lines = String(text || '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const out: ReactNode[] = [];
  let cursor = 0;
  let keyIndex = 0;
  const flushParagraph = (buffer: string[]) => {
    if (!buffer.length) return;
    out.push(
      <p className="mb-3 text-[13.5px] leading-[1.75]" style={{ color: 'var(--dim)' }} key={`p-${keyIndex++}`}>
        {inlineMarkdown(buffer.join(' '), `p${keyIndex}`)}
      </p>,
    );
    buffer.length = 0;
  };
  const paragraph: string[] = [];

  while (cursor < lines.length) {
    const line = lines[cursor];
    if (/^```/.test(line)) {
      flushParagraph(paragraph);
      const code: string[] = [];
      cursor += 1;
      while (cursor < lines.length && !/^```/.test(lines[cursor])) {
        code.push(lines[cursor]);
        cursor += 1;
      }
      cursor += 1;
      out.push(
        <pre
          className="mono mb-3 overflow-x-auto rounded-[10px] border p-3 text-[11.5px] leading-relaxed"
          style={{ borderColor: 'var(--line)', background: 'var(--bg)', color: 'var(--dim)' }}
          key={`code-${keyIndex++}`}
        >
          {code.join('\n')}
        </pre>,
      );
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph(paragraph);
      const size = heading[1].length === 1 ? 'text-[17px]' : heading[1].length === 2 ? 'text-[14.5px]' : 'text-[13px]';
      out.push(
        <div
          className={`${size} mb-2 mt-4 font-semibold tracking-[-0.01em] first:mt-0`}
          style={{ color: 'var(--ink)' }}
          key={`h-${keyIndex++}`}
        >
          {inlineMarkdown(heading[2], `h${keyIndex}`)}
        </div>,
      );
      cursor += 1;
      continue;
    }
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      flushParagraph(paragraph);
      out.push(<div className="my-4 h-px" style={{ background: 'var(--line)' }} key={`hr-${keyIndex++}`} />);
      cursor += 1;
      continue;
    }
    if (/^\s*>/.test(line)) {
      flushParagraph(paragraph);
      const quote: string[] = [];
      while (cursor < lines.length && /^\s*>/.test(lines[cursor])) {
        quote.push(lines[cursor].replace(/^\s*>\s?/, ''));
        cursor += 1;
      }
      out.push(
        <blockquote
          className="mb-3 border-l-2 pl-3 text-[13px] leading-relaxed"
          style={{ borderColor: 'var(--line-strong)', color: 'var(--dim)' }}
          key={`q-${keyIndex++}`}
        >
          {inlineMarkdown(quote.join(' '), `q${keyIndex}`)}
        </blockquote>,
      );
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      flushParagraph(paragraph);
      const items: string[] = [];
      while (cursor < lines.length && /^\s*[-*+]\s+/.test(lines[cursor])) {
        items.push(lines[cursor].replace(/^\s*[-*+]\s+/, ''));
        cursor += 1;
        while (cursor < lines.length && /^\s{2,}\S/.test(lines[cursor]) && !/^\s*[-*+]\s+/.test(lines[cursor])) {
          items[items.length - 1] += ` ${lines[cursor].trim()}`;
          cursor += 1;
        }
      }
      out.push(
        <ul className="mb-3 space-y-1.5" key={`ul-${keyIndex++}`}>
          {items.map((item, index) => (
            <li className="flex gap-2 text-[13px] leading-[1.7]" style={{ color: 'var(--dim)' }} key={index}>
              <span className="mt-[7px] h-[3px] w-[3px] shrink-0 rounded-full" style={{ background: 'var(--faint)' }} />
              <span>{inlineMarkdown(item, `li${keyIndex}-${index}`)}</span>
            </li>
          ))}
        </ul>,
      );
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      flushParagraph(paragraph);
      const items: string[] = [];
      while (cursor < lines.length && /^\s*\d+[.)]\s+/.test(lines[cursor])) {
        items.push(lines[cursor].replace(/^\s*\d+[.)]\s+/, ''));
        cursor += 1;
      }
      out.push(
        <ol className="mb-3 space-y-1.5" key={`ol-${keyIndex++}`}>
          {items.map((item, index) => (
            <li className="flex gap-2 text-[13px] leading-[1.7]" style={{ color: 'var(--dim)' }} key={index}>
              <span className="mono w-[14px] shrink-0 text-[10.5px]" style={{ color: 'var(--faint)' }}>
                {index + 1}
              </span>
              <span>{inlineMarkdown(item, `oli${keyIndex}-${index}`)}</span>
            </li>
          ))}
        </ol>,
      );
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && cursor + 1 < lines.length && /^\s*\|[\s:-]+\|\s*$/.test(lines[cursor + 1])) {
      flushParagraph(paragraph);
      const cells = (row: string) =>
        row
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((cell) => cell.trim());
      const head = cells(line);
      cursor += 2;
      const body: string[][] = [];
      while (cursor < lines.length && /^\s*\|.*\|\s*$/.test(lines[cursor])) {
        body.push(cells(lines[cursor]));
        cursor += 1;
      }
      out.push(
        <div className="mb-3 overflow-x-auto" key={`t-${keyIndex++}`}>
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr>
                {head.map((cell, index) => (
                  <th
                    className="border-b px-2 py-1.5 text-left font-medium"
                    style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}
                    key={index}
                  >
                    {inlineMarkdown(cell, `th${keyIndex}-${index}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td
                      className="border-b px-2 py-1.5 align-top"
                      style={{ borderColor: 'var(--line)', color: 'var(--dim)' }}
                      key={cellIndex}
                    >
                      {inlineMarkdown(cell, `td${keyIndex}-${rowIndex}-${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (!line.trim()) {
      flushParagraph(paragraph);
      cursor += 1;
      continue;
    }
    paragraph.push(line.trim());
    cursor += 1;
  }
  flushParagraph(paragraph);
  return <>{out}</>;
}

const plainSummary = (body?: string) =>
  String(body || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`|[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const longDate = (date?: string) =>
  date ? new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';

function RecordSheet({ record, onClose }: { record: MemoryRecord | null; onClose: () => void }) {
  return (
    <Sheet
      open={!!record}
      onClose={onClose}
      kicker={record ? `${typeLabel(record.type)} · ${longDate(record.date)}` : ''}
      title={record?.title || ''}
    >
      {record && (
        <div>
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            {(record.tags || []).slice(0, 8).map((tag) => (
              <span className="chip !h-[20px] !text-[10px]" key={tag}>
                {tag}
              </span>
            ))}
          </div>
          <div
            className="mb-4 flex items-center gap-3 border-b pb-2.5 text-[10.5px] text-[var(--faint)]"
            style={{ borderColor: 'var(--line)' }}
          >
            <span className="mono truncate">{record.path}</span>
            <span className="mono ml-auto shrink-0">{bytesLabel(recordBytes(record))}</span>
          </div>
          <article className="pb-6">
            <Markdown text={record.body} />
          </article>
        </div>
      )}
    </Sheet>
  );
}

function MemoryBrowser() {
  const { state } = useApp();
  const relayUrl = state.settings.relayUrl;
  const [search, setSearch] = useSearchParams();
  const [records, setRecords] = useState<MemoryRecord[] | null>(null);
  const [meta, setMeta] = useState<{ total: number; types: Record<string, number> }>({ total: 0, types: {} });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [activeType, setActiveType] = useState('All');
  const [open, setOpen] = useState<MemoryRecord | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchMemoryRecords(relayUrl);
      setRecords(res.records || []);
      setMeta({ total: res.total || (res.records || []).length, types: res.types || {} });
    } catch (failure) {
      setRecords(null);
      setError((failure as Error).message);
    } finally {
      setLoading(false);
    }
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    void load();
  }, [relayUrl]);

  const focus = search.get('focus');
  useEffect(() => {
    if (!focus || !records) return;
    const found = records.find((record) => record.id === focus);
    if (found) setOpen(found);
  }, [focus, records]);

  const types = useMemo(() => Object.keys(meta.types).sort((a, b) => meta.types[b] - meta.types[a]), [meta.types]);

  const shown = useMemo(() => {
    let list = [...(records || [])];
    if (activeType !== 'All') list = list.filter((record) => record.type === activeType);
    const needle = query.trim().toLowerCase();
    if (needle) {
      list = list.filter((record) =>
        `${record.title} ${record.body} ${(record.tags || []).join(' ')} ${(record.aliases || []).join(' ')} ${record.path}`
          .toLowerCase()
          .includes(needle),
      );
    }
    return list.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.title.localeCompare(b.title)));
  }, [records, activeType, query]);

  const visibleIds = useMemo(() => new Set(shown.map((record) => record.id)), [shown]);

  if (error) {
    return (
      <div className="card p-4">
        <div className="flex items-center gap-2">
          <span className="h-[6px] w-[6px] rounded-full" style={{ background: 'var(--bad)' }} />
          <Label>Memory</Label>
        </div>
        <p className="mt-2 text-[12.5px] text-[var(--dim)]">Could not read the memory from the relay: {error}</p>
        <div className="mt-3">
          <Button onClick={load} icon="refresh">
            Try again
          </Button>
        </div>
      </div>
    );
  }

  if (!records) {
    return (
      <div className="card p-6 text-center">
        <div className="mono text-[11px] text-[var(--faint)]">{loading ? 'loading memory…' : 'no records'}</div>
      </div>
    );
  }

  if (records.length === 0) {
    return (
      <EmptyState
        icon="memory"
        title="No records yet"
        body="Records appear here as they are written, newest first, searchable to the body."
      />
    );
  }

  const totalBytes = records.reduce((sum, record) => sum + recordBytes(record), 0);
  const newest = records.reduce((latest, record) => (record.date > latest ? record.date : latest), records[0].date);
  const oldest = records.reduce((earliest, record) => (record.date < earliest ? record.date : earliest), records[0].date);

  return (
    <div className="space-y-3">
      <div className="card flex flex-wrap items-center gap-3 p-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-[13px]">
            {records.length} records · {Math.round(totalBytes / 1024)} kB · {oldest} to {newest}
          </div>
          <div className="mt-0.5 text-[10.5px] text-[var(--faint)]">
            Live on the relay · every word of every body is searchable
          </div>
        </div>
        <Button size="sm" variant="ghost" onClick={load} disabled={loading} icon="refresh">
          {loading ? 'Loading' : 'Reload'}
        </Button>
      </div>

      <MemoryGraph
        records={records}
        visibleIds={visibleIds}
        onOpen={setOpen}
        onType={setActiveType}
        activeType={activeType}
      />

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div
          className="flex flex-1 items-center gap-2 rounded-[10px] border px-3"
          style={{ borderColor: 'var(--line)', background: 'var(--panel)' }}
        >
          <Icon name="search" size={14} className="text-[var(--faint)]" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search titles, bodies, tags"
            className="h-[38px] w-full bg-transparent text-[13px] outline-none placeholder:text-[var(--faint)]"
            aria-label="Search the memory"
          />
          {query && (
            <button onClick={() => setQuery('')} className="text-[var(--faint)] hover:text-[var(--ink)]" aria-label="Clear search">
              <Icon name="close" size={13} />
            </button>
          )}
        </div>
        <span className="mono text-[10.5px] text-[var(--faint)]">{shown.length} shown</span>
      </div>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by type">
        {['All', ...types].map((type) => (
          <button
            onClick={() => setActiveType(type)}
            aria-pressed={activeType === type}
            className="chip transition-colors"
            style={
              activeType === type
                ? {
                    borderColor: 'color-mix(in srgb, var(--accent) 50%, transparent)',
                    color: 'var(--ink)',
                    background: 'color-mix(in srgb, var(--accent) 10%, transparent)',
                  }
                : undefined
            }
            key={type}
          >
            {type === 'All' ? 'All' : typeLabel(type)}
            <span className="mono num text-[9.5px]" style={{ color: activeType === type ? 'var(--ink)' : 'var(--faint)' }}>
              {type === 'All' ? records.length : meta.types[type]}
            </span>
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <EmptyState icon="memory" title="Nothing matches" body="Try another word, or clear the type filter." />
      ) : (
        <div className="card divide-y overflow-hidden" style={{ borderColor: 'var(--line)' }}>
          {shown.map((record) => (
            <button
              onClick={() => setOpen(record)}
              className="block w-full px-4 py-3 text-left transition-colors hover:bg-[color-mix(in_srgb,var(--ink)_3%,transparent)]"
              style={{ borderColor: 'var(--line)' }}
              key={record.id}
            >
              <div className="flex items-center gap-2">
                <span className="mono text-[10px] text-[var(--faint)]">{record.date}</span>
                <span className="chip !h-[18px] !px-1.5 !text-[9.5px]">{typeLabel(record.type)}</span>
                <span className="ml-auto text-[10px] text-[var(--faint)]">{bytesLabel(recordBytes(record))}</span>
              </div>
              <div className="mt-1 text-[13px] font-medium leading-snug">{record.title}</div>
              <div className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-[var(--dim)]">
                {plainSummary(record.body).slice(0, 220)}
              </div>
            </button>
          ))}
        </div>
      )}

      <RecordSheet
        record={open}
        onClose={() => {
          setOpen(null);
          if (search.get('focus')) setSearch({}, { replace: true });
        }}
      />
    </div>
  );
}

export function MemoryPage() {
  return (
    <div className="space-y-4">
      <div>
        <Label className="mb-1.5">Memory</Label>
        <h1 className="text-[22px] font-semibold tracking-[-0.025em]">His memory, live.</h1>
        <p className="mt-1 max-w-[620px] text-[12.5px] text-[var(--dim)]">
          Every record he keeps, drawn as a graph and listed underneath. The dots and the list are the same records, read
          from the relay.
        </p>
      </div>
      <MemoryBrowser />
    </div>
  );
}
