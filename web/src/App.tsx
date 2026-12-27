import { Component, useEffect } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppStore, useApp } from './store/AppStore';
import { ShellLayout } from './shell/Shell';
import { AgoraPage } from './pages/Agora';
import { CouncilPage } from './pages/Council';
import { ProjectsPage } from './pages/Projects';
import { MemoryPage } from './pages/Memory';
import { RosterPage } from './pages/Roster';
import { WorkflowsPage } from './pages/Workflows';
import { SettingsPage, ACCENTS } from './pages/Settings';
import type { AccentName } from './pages/Settings';

/** Theme, accent and motion live on the document element, the way the
 *  stylesheet expects them. */
function ThemeSync({ children }: { children: ReactNode }) {
  const { state } = useApp();
  const settings = state.settings;
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', settings.theme);
    root.setAttribute('data-motion', settings.motion === 'reduced' ? 'low' : 'full');
    const accent = ACCENTS[(settings.accent as AccentName) || 'chalk'] || ACCENTS.chalk;
    const day = settings.theme === 'daylight';
    root.style.setProperty('--accent', (day && accent.day) || accent.value);
    root.style.setProperty('--accent-ink', (day && accent.dayInk) || accent.ink);
    root.style.setProperty('color-scheme', day ? 'light' : 'dark');
  }, [settings.theme, settings.accent, settings.motion]);
  return <>{children}</>;
}

/** One view failing must not take the room with it. */
class ViewError extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('view error', error, info);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
        <div className="label mb-2">View error</div>
        <h2 className="text-[18px] font-semibold tracking-[-0.02em]">This view stopped rendering.</h2>
        <p className="mt-2 max-w-[380px] text-[12.5px] leading-relaxed text-[var(--dim)]">
          The rest of the room is intact. Reload the page, or go back to the Agora and carry on.
        </p>
        <div className="mt-4 flex gap-2">
          <button className="btn" onClick={() => window.location.reload()}>
            Reload
          </button>
          <a className="btn btn-primary" href="/">
            Back to the Agora
          </a>
        </div>
        <pre
          className="mono mt-4 max-w-[520px] overflow-auto rounded-lg border p-2 text-left text-[10.5px] text-[var(--faint)]"
          style={{ borderColor: 'var(--line)' }}
        >
          {String(this.state.error.message || this.state.error)}
        </pre>
      </div>
    );
  }
}

const page = (element: ReactNode) => <ViewError>{element}</ViewError>;

export function App() {
  return (
    <AppStore>
      <ThemeSync>
        <Routes>
          <Route element={<ShellLayout />}>
            <Route path="/" element={page(<AgoraPage />)} />
            <Route path="/council" element={page(<CouncilPage />)} />
            <Route path="/projects" element={page(<ProjectsPage />)} />
            <Route path="/memory" element={page(<MemoryPage />)} />
            <Route path="/roster" element={page(<RosterPage />)} />
            <Route path="/workflows" element={page(<WorkflowsPage />)} />
            <Route path="/settings" element={page(<SettingsPage />)} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </ThemeSync>
    </AppStore>
  );
}
