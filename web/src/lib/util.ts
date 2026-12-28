import { useEffect, useRef, useState } from 'react';
import type { AgentColor } from './types';

/** Join class names, dropping anything falsy. */
export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');

let counter = 0;
export const uid = (prefix = 'id') => {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
};

export const clamp = (n: number, min = 0, max = 100) => Math.max(min, Math.min(max, n));

export const timeAgo = (iso?: string | null) => {
  if (!iso) return 'never';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

/** A due date, said the way a person would: "Jan 3" inside this year, and
 *  "Jan 3, 2027" once it lands in another one. */
export const dueLabel = (iso?: string | null) => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(
    undefined,
    sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' },
  );
};

export const clockTime = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '';

export const initials = (name = '') =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] || '')
    .join('')
    .toUpperCase();

/** The five avatar tints. Deliberately grey: the interface carries no colour
 *  that is not a state. */
export const AGENT_TINTS: Record<AgentColor, string> = {
  cyan: '#E6E7EA',
  violet: '#C2C4C9',
  amber: '#A2A5AB',
  emerald: '#85888F',
  coral: '#6B6E75',
};

export const agentColor = (color?: AgentColor) => (color ? AGENT_TINTS[color] : undefined);

const NAME_TINTS = ['#E6E7EA', '#C2C4C9', '#A2A5AB', '#85888F', '#6B6E75'];

/** A stable tint per name, so the same agent keeps the same dot everywhere. */
export const tintFor = (name = '') => {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return NAME_TINTS[hash % NAME_TINTS.length];
};

export const relayBase = (url?: string) => String(url || location.origin).replace(/\/+$/, '');

const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const ARABIC_ONE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LATIN = /[A-Za-z]/g;
const STRONG = /[A-Za-z\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

/** Direction is decided per string, never per row: a string that opens in
 *  Arabic is an Arabic string, and Latin only wins when it opens in Latin and
 *  dominates. See DESIGN.md, "Direction of a mixed string". */
/** A project, a task or an agent can arrive from the relay without the field a
 *  card wants to print. Direction is never the place a view dies: a missing
 *  string is simply left to right. */
export const directionOf = (text?: string | null): 'rtl' | 'ltr' => {
  const value = typeof text === 'string' ? text : '';
  if (!value) return 'ltr';
  const arabic = (value.match(ARABIC) || []).length;
  if (!arabic) return 'ltr';
  const latin = (value.match(LATIN) || []).length;
  const first = value.match(STRONG);
  const opensArabic = !!(first && ARABIC_ONE.test(first[0]));
  return opensArabic || arabic > latin ? 'rtl' : 'ltr';
};

export const bytesLabel = (n: number) => `${Math.round(n / 100) / 10}k`;

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

export function downloadText(filename: string, text: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => (typeof window === 'undefined' ? false : window.matchMedia(query).matches));
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    mq.addEventListener('change', onChange);
    onChange();
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

export function useClickOutside(onOutside: () => void) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onOutside();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onOutside]);
  return ref;
}
