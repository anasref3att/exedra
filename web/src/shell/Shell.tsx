import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useApp } from '../store/AppStore';
import { Icon, Label, Logo, Progress, StatusDot, Wordmark } from '../ui/kit';
import { Toasts } from '../ui/overlays';
import { useRelayAgents } from '../lib/hooks';
import { cx, tintFor, useClickOutside, useMediaQuery } from '../lib/util';
import type { RelayAgent } from '../lib/types';

export interface NavItemDef {
  to: string;
  label: string;
  icon: string;
  kicker: string;
}

export const NAV_ITEMS: NavItemDef[] = [
  { to: '/', label: 'Agora', icon: 'agora', kicker: 'The room today' },
  { to: '/council', label: 'Council', icon: 'council', kicker: 'Agents in session' },
  { to: '/projects', label: 'Projects', icon: 'projects', kicker: 'Work with owners' },
  { to: '/memory', label: 'Memory', icon: 'memory', kicker: 'What the room knows' },
  { to: '/roster', label: 'Roster', icon: 'roster', kicker: 'Who is in the room' },
  { to: '/workflows', label: 'Workflows', icon: 'workflows', kicker: 'Pipelines and handoffs' },
  { to: '/settings', label: 'Settings', icon: 'settings', kicker: 'Keys, memory, look' },
];

const PRIMARY = NAV_ITEMS.slice(0, 4);
const SECONDARY = NAV_ITEMS.slice(4);

function NavRow({ item, collapsed }: { item: NavItemDef; collapsed: boolean }) {
  return (
    <NavLink
      to={item.to}
      end={item.to === '/'}
      title={collapsed ? item.label : undefined}
      className={({ isActive }) =>
        cx(
          'group relative mb-0.5 flex items-center gap-2.5 rounded-[9px] px-2 py-[7px] text-[13px] transition-colors',
          collapsed && 'justify-center px-0 py-2',
          isActive ? 'text-[var(--ink)]' : 'text-[var(--dim)] hover:text-[var(--ink)]',
        )
      }
    >
      {({ isActive }) => (
        <>
          {isActive && (
            <motion.span
              layoutId="nav-active"
              className="absolute inset-0 rounded-[9px]"
              style={{ background: 'color-mix(in srgb, var(--ink) 7%, transparent)', boxShadow: 'inset 0 0 0 1px var(--line)' }}
              transition={{ type: 'spring', stiffness: 400, damping: 34 }}
            />
          )}
          <span className="relative flex items-center gap-2.5">
            <Icon name={item.icon} size={16} className={isActive ? 'text-[var(--accent)]' : ''} />
            {!collapsed && <span>{item.label}</span>}
          </span>
        </>
      )}
    </NavLink>
  );
}

function Sidebar({ collapsed, setCollapsed }: { collapsed: boolean; setCollapsed: (value: boolean) => void }) {
  const { state } = useApp();
  const { agents } = useRelayAgents(state.settings.relayUrl);
  const online = agents.filter((agent) => agent.online).length;

  return (
    <aside
      className="fixed left-0 top-0 z-40 hidden h-full flex-col border-r transition-[width] duration-200 md:flex"
      style={{ width: collapsed ? 68 : 244, borderColor: 'var(--line)', background: 'var(--bg)' }}
    >
      <div
        className={cx('flex h-[56px] items-center gap-2.5 border-b px-4', collapsed && 'justify-center px-0')}
        style={{ borderColor: 'var(--line)' }}
      >
        <span style={{ color: 'var(--ink)' }}>
          <Logo size={22} />
        </span>
        {!collapsed && (
          <div className="min-w-0">
            <Wordmark size={12.5} className="text-[var(--ink)]" />
            <div className="mt-1.5 text-[10px] leading-none text-[var(--faint)]">your agents, one room</div>
          </div>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-2.5 py-3">
        {!collapsed && <Label className="mb-2 px-2">Room</Label>}
        {PRIMARY.map((item) => (
          <NavRow item={item} collapsed={collapsed} key={item.to} />
        ))}
        {!collapsed && <Label className="mb-2 mt-5 px-2">Agents</Label>}
        {collapsed && <div className="my-2 h-px" style={{ background: 'var(--line)' }} />}
        {SECONDARY.map((item) => (
          <NavRow item={item} collapsed={collapsed} key={item.to} />
        ))}
      </nav>

      <div className="border-t px-2.5 py-3" style={{ borderColor: 'var(--line)' }}>
        {!collapsed && (
          <div
            className="mb-3 rounded-[10px] border px-2.5 py-2"
            style={{ borderColor: 'var(--line)', background: 'var(--panel)' }}
          >
            <div className="flex items-center justify-between">
              <span className="label">On the line</span>
              <span className="mono num text-[11px] text-[var(--dim)]">
                {online}/{agents.length}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1">
              {agents.length === 0 && <span className="text-[10.5px] text-[var(--faint)]">nobody yet</span>}
              {agents.slice(0, 6).map((agent) => (
                <span
                  className="relative flex h-5 w-5 items-center justify-center rounded-full text-[8.5px] font-semibold uppercase"
                  style={{
                    background: `color-mix(in srgb, ${tintFor(agent.name)} 24%, transparent)`,
                    boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${tintFor(agent.name)} 55%, transparent)`,
                    color: 'var(--ink)',
                  }}
                  title={agent.name}
                  key={agent.name}
                >
                  {agent.name.slice(0, 2)}
                </span>
              ))}
            </div>
          </div>
        )}
        <button
          onClick={() => setCollapsed(!collapsed)}
          className="btn btn-ghost w-full justify-start px-2 text-[12px]"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          <Icon name={collapsed ? 'chevronRight' : 'chevronLeft'} size={15} />
          {!collapsed && <span>Collapse</span>}
        </button>
      </div>
    </aside>
  );
}

function PresenceMenu({ agents, onClose }: { agents: RelayAgent[]; onClose: () => void }) {
  const ref = useClickOutside(onClose);
  return (
    <motion.div
      ref={ref}
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      className="glass absolute right-0 top-[42px] z-50 w-[268px] overflow-hidden rounded-[12px] p-1.5"
      style={{ boxShadow: '0 24px 60px -20px rgba(0,0,0,0.7)' }}
    >
      <div className="px-2 py-1.5">
        <Label>Roster presence</Label>
      </div>
      {agents.length === 0 && (
        <div className="px-2 py-3 text-[12px] text-[var(--dim)]">No agent has joined the relay yet.</div>
      )}
      {agents.map((agent) => (
        <div className="flex items-center gap-2.5 rounded-lg px-2 py-1.5" key={agent.name}>
          <span
            className="flex h-6 w-6 items-center justify-center rounded-full text-[9px] font-semibold uppercase"
            style={{ background: `color-mix(in srgb, ${tintFor(agent.name)} 24%, transparent)`, color: 'var(--ink)' }}
          >
            {agent.name.slice(0, 2)}
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12.5px]">{agent.name}</div>
            <div className="text-[10.5px] text-[var(--faint)]">{agent.last ? new Date(agent.last).toLocaleString() : ''}</div>
          </div>
          <span
            className="mono text-[10px] uppercase tracking-[0.08em]"
            style={{ color: agent.online ? 'var(--ok)' : 'var(--faint)' }}
          >
            {agent.online ? 'on the line' : 'known'}
          </span>
        </div>
      ))}
    </motion.div>
  );
}

function ProjectsMenu({ onClose }: { onClose: () => void }) {
  const { state } = useApp();
  const navigate = useNavigate();
  const ref = useClickOutside(onClose);
  return (
    <motion.div
      ref={ref}
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      className="glass absolute right-0 top-[42px] z-50 w-[300px] overflow-hidden rounded-[12px] p-1.5"
      style={{ boxShadow: '0 24px 60px -20px rgba(0,0,0,0.7)' }}
    >
      <div className="px-2 py-1.5">
        <Label>Active projects</Label>
      </div>
      {state.projects.length === 0 && <div className="px-2 py-3 text-[12px] text-[var(--dim)]">No projects yet.</div>}
      {state.projects.map((project) => {
        const done = project.tasks.filter((t) => t.done).length;
        const percent = project.tasks.length ? (done / project.tasks.length) * 100 : 0;
        return (
          <button
            onClick={() => {
              onClose();
              navigate(`/projects?focus=${project.id}`);
            }}
            className="w-full rounded-lg px-2 py-2 text-left"
            key={project.id}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[12.5px]">{project.name}</span>
              <span className="mono num text-[10.5px] text-[var(--faint)]">
                {done}/{project.tasks.length}
              </span>
            </div>
            <div className="mt-1.5">
              <Progress value={percent} height={3} />
            </div>
          </button>
        );
      })}
      <div className="mt-1 border-t pt-1" style={{ borderColor: 'var(--line)' }}>
        <button
          onClick={() => {
            onClose();
            navigate('/projects');
          }}
          className="w-full rounded-lg px-2 py-1.5 text-left text-[12px] text-[var(--dim)] hover:text-[var(--ink)]"
        >
          Open all projects
        </button>
      </div>
    </motion.div>
  );
}

function TopBar({ onMenu }: { onMenu: () => void }) {
  const { state, actions, sync } = useApp();
  const { agents } = useRelayAgents(state.settings.relayUrl);
  const location = useLocation();
  const navigate = useNavigate();
  const current =
    NAV_ITEMS.find((item) => (item.to === '/' ? location.pathname === '/' : location.pathname.startsWith(item.to))) ||
    NAV_ITEMS[0];
  const [presenceOpen, setPresenceOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const online = agents.filter((agent) => agent.online).length;

  return (
    <header
      className="glass sticky top-0 z-30 flex h-[56px] items-center gap-2 border-b px-4 sm:gap-3 sm:px-6"
      style={{ borderColor: 'var(--line)' }}
    >
      <button className="btn btn-ghost h-8 w-8 px-0 md:hidden" onClick={onMenu} aria-label="Open menu">
        <Icon name="menu" size={17} />
      </button>
      <span className="md:hidden" style={{ color: 'var(--ink)' }}>
        <Logo size={19} title="Exedra" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="label hidden sm:block">{current.kicker}</div>
        <div className="truncate text-[13.5px] font-medium tracking-[-0.01em]">{current.label}</div>
      </div>
      <button
        onClick={actions.openPalette}
        className="hidden h-8 items-center gap-2 rounded-lg border px-2.5 text-[12px] text-[var(--faint)] transition-colors hover:text-[var(--ink)] sm:flex"
        style={{ borderColor: 'var(--line)', background: 'color-mix(in srgb, var(--ink) 3%, transparent)' }}
      >
        <Icon name="search" size={13} />
        <span>Search or jump</span>
        <span className="mono rounded border px-1 py-[1px] text-[10px]" style={{ borderColor: 'var(--line)' }}>
          ⌘K
        </span>
      </button>
      <button className="btn btn-ghost h-8 w-8 px-0 sm:hidden" onClick={actions.openPalette} aria-label="Search">
        <Icon name="search" size={16} />
      </button>
      <button
        onClick={() => navigate('/settings')}
        title={
          sync.status === 'offline'
            ? `Relay unreachable: ${sync.error || 'no answer'}`
            : `Saved on the relay, revision ${sync.revision}`
        }
        className="flex h-8 items-center gap-1.5 rounded-lg border px-2 text-[11px]"
        style={{ borderColor: sync.status === 'offline' ? 'color-mix(in srgb, var(--bad) 35%, transparent)' : 'var(--line)' }}
      >
        <span
          className="h-[5px] w-[5px] rounded-full"
          style={{
            background:
              sync.status === 'synced'
                ? 'var(--ok)'
                : sync.status === 'saving' || sync.status === 'loading'
                  ? 'var(--warn)'
                  : 'var(--bad)',
          }}
        />
        <span className="hidden text-[var(--dim)] sm:inline">
          {sync.status === 'synced'
            ? 'relay'
            : sync.status === 'saving'
              ? 'saving'
              : sync.status === 'loading'
                ? 'syncing'
                : 'local'}
        </span>
      </button>
      <div className="relative">
        <button
          onClick={() => {
            setProjectsOpen(false);
            setPresenceOpen((open) => !open);
          }}
          className="flex h-8 items-center gap-1.5 rounded-lg border px-2 text-[11.5px]"
          style={{ borderColor: 'var(--line)' }}
          aria-label="Active agents online"
        >
          <StatusDot status={online ? 'debating' : 'idle'} size={6} />
          <span className="mono num text-[11px] text-[var(--dim)]">{online}</span>
          <span className="hidden text-[var(--faint)] sm:inline">active</span>
        </button>
        <AnimatePresence>{presenceOpen && <PresenceMenu agents={agents} onClose={() => setPresenceOpen(false)} />}</AnimatePresence>
      </div>
      <div className="relative hidden sm:block">
        <button
          onClick={() => {
            setPresenceOpen(false);
            setProjectsOpen((open) => !open);
          }}
          className="flex h-8 items-center gap-1.5 rounded-lg border px-2 text-[11.5px] text-[var(--dim)] hover:text-[var(--ink)]"
          style={{ borderColor: 'var(--line)' }}
        >
          <Icon name="projects" size={13} />
          <span className="hidden md:inline">{state.projects.length} projects</span>
          <Icon name="chevronDown" size={12} />
        </button>
        <AnimatePresence>{projectsOpen && <ProjectsMenu onClose={() => setProjectsOpen(false)} />}</AnimatePresence>
      </div>
    </header>
  );
}

function BottomTabs({ onMore }: { onMore: () => void }) {
  const location = useLocation();
  const moreActive = SECONDARY.some((item) => location.pathname.startsWith(item.to));
  return (
    <nav
      className="glass fixed bottom-0 left-0 right-0 z-40 flex h-[62px] items-stretch border-t pb-[env(safe-area-inset-bottom)] md:hidden"
      style={{ borderColor: 'var(--line)' }}
    >
      {PRIMARY.map((item) => {
        const active = item.to === '/' ? location.pathname === '/' : location.pathname.startsWith(item.to);
        return (
          <NavLink
            to={item.to}
            className="flex flex-1 flex-col items-center justify-center gap-1"
            style={{ color: active ? 'var(--ink)' : 'var(--faint)' }}
            key={item.to}
          >
            <Icon name={item.icon} size={18} />
            <span className="text-[9.5px] tracking-[0.02em]">{item.label}</span>
            <span className="h-[2px] w-4 rounded-full" style={{ background: active ? 'var(--accent)' : 'transparent' }} />
          </NavLink>
        );
      })}
      <button
        onClick={onMore}
        className="flex flex-1 flex-col items-center justify-center gap-1"
        style={{ color: moreActive ? 'var(--ink)' : 'var(--faint)' }}
        aria-label="More"
      >
        <Icon name="more" size={18} />
        <span className="text-[9.5px]">More</span>
        <span className="h-[2px] w-4 rounded-full" style={{ background: moreActive ? 'var(--accent)' : 'transparent' }} />
      </button>
    </nav>
  );
}

function MoreSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[60] md:hidden">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-black/60"
            onClick={onClose}
          />
          <motion.div
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', stiffness: 320, damping: 34 }}
            className="glass absolute bottom-0 left-0 right-0 rounded-t-[18px] p-3 pb-[calc(76px+env(safe-area-inset-bottom))]"
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full" style={{ background: 'var(--line-strong)' }} />
            {SECONDARY.map((item) => (
              <button
                onClick={() => {
                  onClose();
                  navigate(item.to);
                }}
                className="flex w-full items-center gap-3 rounded-[10px] px-3 py-3 text-left text-[14px]"
                key={item.to}
              >
                <Icon name={item.icon} size={17} className="text-[var(--dim)]" />
                <span>{item.label}</span>
                <Icon name="chevronRight" size={14} className="ml-auto text-[var(--faint)]" />
              </button>
            ))}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

interface PaletteEntry {
  group: string;
  label: string;
  hint?: string;
  color?: string;
  run: () => void;
}

function CommandPalette() {
  const { state, actions, runtime } = useApp();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);
  const open = runtime.paletteOpen;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (runtime.paletteOpen) actions.closePalette();
        else actions.openPalette();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [runtime.paletteOpen, actions]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setCursor(0);
    const timer = setTimeout(() => input.current?.focus(), 40);
    return () => clearTimeout(timer);
  }, [open]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const all: PaletteEntry[] = [
      ...NAV_ITEMS.map((item) => ({
        group: 'Go to',
        label: item.label,
        hint: item.kicker,
        run: () => navigate(item.to),
      })),
      { group: 'Go to', label: 'New project', hint: 'Projects', run: () => navigate('/projects?new=1') },
      ...state.agents.map((agent) => ({
        group: 'Agents',
        label: agent.name,
        hint: agent.role || 'agent',
        color: tintFor(agent.name),
        run: () => navigate(`/roster?focus=${agent.id}`),
      })),
      ...state.projects.map((project) => ({
        group: 'Projects',
        label: project.name,
        hint: `${project.tasks.filter((t) => t.done).length}/${project.tasks.length} done`,
        run: () => navigate(`/projects?focus=${project.id}`),
      })),
      ...state.memories.slice(0, 30).map((memory) => ({
        group: 'Memory',
        label: memory.title,
        hint: memory.tags.join(' · '),
        run: () => navigate(`/memory?focus=${memory.id}`),
      })),
    ];
    const needle = query.trim().toLowerCase();
    if (!needle) return all.filter((entry) => ['Go to', 'Agents'].includes(entry.group)).slice(0, 10);
    return all.filter((entry) => `${entry.label} ${entry.hint || ''}`.toLowerCase().includes(needle)).slice(0, 12);
  }, [query, state, navigate]);

  useEffect(() => setCursor(0), [query]);

  const choose = (entry: PaletteEntry) => {
    entry.run();
    actions.closePalette();
  };

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[90] flex items-start justify-center p-4 pt-[12vh]">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-black/60 backdrop-blur-[2px]"
            onClick={actions.closePalette}
          />
          <motion.div
            initial={{ opacity: 0, y: -10, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ type: 'spring', stiffness: 380, damping: 32 }}
            className="glass relative z-10 w-full max-w-[560px] overflow-hidden rounded-[14px]"
            style={{ boxShadow: '0 40px 100px -30px rgba(0,0,0,0.85)' }}
          >
            <div className="flex items-center gap-2.5 border-b px-3.5" style={{ borderColor: 'var(--line)' }}>
              <Icon name="search" size={15} className="text-[var(--faint)]" />
              <input
                ref={input}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setCursor((c) => Math.min(entries.length - 1, c + 1));
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    setCursor((c) => Math.max(0, c - 1));
                  } else if (event.key === 'Enter' && entries[cursor]) {
                    choose(entries[cursor]);
                  } else if (event.key === 'Escape') {
                    actions.closePalette();
                  }
                }}
                placeholder="Jump to a page, agent, project or memory"
                className="h-[46px] w-full bg-transparent text-[13.5px] outline-none placeholder:text-[var(--faint)]"
              />
              <span className="mono rounded border px-1 py-[1px] text-[10px] text-[var(--faint)]" style={{ borderColor: 'var(--line)' }}>
                esc
              </span>
            </div>
            <div className="max-h-[52vh] overflow-y-auto p-1.5">
              {entries.length === 0 && (
                <div className="px-3 py-6 text-center text-[12.5px] text-[var(--dim)]">Nothing matches "{query}".</div>
              )}
              {entries.map((entry, index) => (
                <button
                  onMouseEnter={() => setCursor(index)}
                  onClick={() => choose(entry)}
                  className="flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left"
                  style={{ background: index === cursor ? 'color-mix(in srgb, var(--ink) 7%, transparent)' : 'transparent' }}
                  key={`${entry.group}-${entry.label}-${index}`}
                >
                  <span className="h-[6px] w-[6px] shrink-0 rounded-full" style={{ background: entry.color || 'var(--faint)' }} />
                  <span className="min-w-0 flex-1 truncate text-[12.5px]">{entry.label}</span>
                  <span className="hidden truncate text-[10.5px] text-[var(--faint)] sm:block">{entry.hint}</span>
                  <span className="mono text-[9.5px] uppercase tracking-[0.08em] text-[var(--faint)]">{entry.group}</span>
                </button>
              ))}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

function ScrollToTop() {
  const location = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);
  return null;
}

export function ShellLayout() {
  const { toasts, actions } = useApp();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('exedra.sidebar') === '1');
  const [moreOpen, setMoreOpen] = useState(false);
  const location = useLocation();
  const wide = useMediaQuery('(min-width: 768px)');

  useEffect(() => {
    localStorage.setItem('exedra.sidebar', collapsed ? '1' : '0');
  }, [collapsed]);

  return (
    <div className="min-h-full">
      <ScrollToTop />
      <Sidebar collapsed={collapsed} setCollapsed={setCollapsed} />
      <div style={{ paddingLeft: wide ? (collapsed ? 68 : 244) : 0 }} className="transition-[padding] duration-200">
        <TopBar onMenu={() => setMoreOpen(true)} />
        <main className="mx-auto w-full max-w-[1280px] px-4 pb-[92px] pt-5 sm:px-6 md:pb-12">
          <AnimatePresence mode="wait">
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.22, ease: [0.22, 0.61, 0.36, 1] }}
              key={location.pathname}
            >
              <Outlet />
            </motion.div>
          </AnimatePresence>
        </main>
      </div>
      <BottomTabs onMore={() => setMoreOpen(true)} />
      <MoreSheet open={moreOpen} onClose={() => setMoreOpen(false)} />
      <CommandPalette />
      <Toasts toasts={toasts} onDismiss={actions.dismissToast} />
    </div>
  );
}
