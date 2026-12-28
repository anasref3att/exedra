import { motion } from 'framer-motion';
import type { CSSProperties, ReactNode } from 'react';
import type { Agent, AgentStatus } from '../lib/types';
import { agentColor, cx, initials, tintFor } from '../lib/util';

// The icon set: one path per name, drawn on a 24 unit grid, 1.6 stroke.
export const ICONS: Record<string, string> = {
  agora: 'M4 6h6v6H4zM14 6h6v6h-6zM4 16h6v4H4zM14 16h6v4h-6z',
  council: 'M4 5h16v11H9l-5 4z',
  projects: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  memory: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7a5 5 0 100 10 5 5 0 000-10z',
  roster: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.5a3.5 3.5 0 010 7M18 14c2 .8 3 2.9 3 6',
  workflows: 'M5 4v6a3 3 0 003 3h8a3 3 0 013 3v4M5 20v-4M16 4h4v4h-4z',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4v6M7 14v6',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M4 12.5l5 5L20 6.5',
  chevronRight: 'M9 5l7 7-7 7',
  chevronDown: 'M5 9l7 7 7-7',
  chevronLeft: 'M15 5l-7 7 7 7',
  send: 'M4 12l16-8-6 16-2.5-6.5z',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  pin: 'M12 3v8M8 11h8l-1.5 4h-5zM12 15v6',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  edit: 'M4 20h4L20 8l-4-4L4 16z',
  merge: 'M6 4v5a4 4 0 004 4h8M18 9l3 4-3 4M6 20v-4',
  play: 'M7 4l13 8-13 8z',
  pause: 'M8 5v14M16 5v14',
  bolt: 'M13 3L5 14h6l-1 7 8-11h-6z',
  link: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7L11 7M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7L13 17',
  download: 'M12 4v11M7 12l5 5 5-5M4 20h16',
  filter: 'M4 6h16M7 12h10M10 18h4',
  sun: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M6 6L4.5 4.5M19.5 19.5L18 18M6 18l-1.5 1.5M19.5 4.5L18 6M12 8a4 4 0 100 8 4 4 0 000-8z',
  moon: 'M20 14a8 8 0 01-10-10 8.5 8.5 0 1010 10z',
  volume: 'M4 9h3l4-4v14l-4-4H4zM16 8a5 5 0 010 8',
  menu: 'M4 7h16M4 12h16M4 17h16',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4v6M7 14v6',
  spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  refresh: 'M4 12a8 8 0 0113.7-5.7L20 8M20 4v4h-4M20 12a8 8 0 01-13.7 5.7L4 16M4 20v-4h4',
  clock: 'M12 4a8 8 0 100 16 8 8 0 000-16zM12 8v4.5l3 1.5',
  command: 'M9 6a3 3 0 10-3 3h3V6zM15 6a3 3 0 113 3h-3V6zM9 18a3 3 0 11-3-3h3v3zM15 18a3 3 0 103-3h-3v3zM9 9h6v6H9z',
  photo: 'M4 6h16v12H4zM9 11.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3M4.5 17l5-5 4 4 2.5-2.5 3.5 3.5',
  mic: 'M12 4a2.5 2.5 0 00-2.5 2.5v5a2.5 2.5 0 005 0v-5A2.5 2.5 0 0012 4zM6.5 11a5.5 5.5 0 0011 0M12 16.5V20M9 20h6',
  file: 'M7 3h7l4 4v14H7zM14 3v4h4',
  stop: 'M7 7h10v10H7z',
};

export type IconName = keyof typeof ICONS | string;

export function Icon({
  name,
  size = 16,
  className = '',
  stroke = 1.6,
  style,
}: {
  name: IconName;
  size?: number;
  className?: string;
  stroke?: number;
  style?: CSSProperties;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <path d={ICONS[name] || ICONS.spark} />
    </svg>
  );
}

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'ghost';
  size?: 'md' | 'sm' | 'icon';
  icon?: IconName;
};

export function Button({ variant = 'default', size = 'md', icon, children, className, ...rest }: ButtonProps) {
  const cls = cx(
    'btn',
    variant === 'primary' && 'btn-primary',
    variant === 'ghost' && 'btn-ghost',
    size === 'sm' && 'h-8 px-2.5 text-[12px] rounded-lg',
    size === 'icon' && 'h-9 w-9 px-0',
    className,
  );
  return (
    <button className={cls} {...rest}>
      {icon && <Icon name={icon} size={size === 'sm' ? 14 : 15} />}
      {children}
    </button>
  );
}

export function Label({ children, className }: { children?: ReactNode; className?: string }) {
  return <div className={cx('label', className)}>{children}</div>;
}

export function Avatar({
  agent,
  size = 32,
  active = false,
  ring = true,
}: {
  agent?: Pick<Agent, 'name' | 'color'>;
  size?: number;
  active?: boolean;
  ring?: boolean;
}) {
  const tint = agentColor(agent?.color) || 'var(--accent)';
  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center rounded-full"
      style={{
        width: size,
        height: size,
        background: `color-mix(in srgb, ${tint} 22%, transparent)`,
        boxShadow: ring ? `inset 0 0 0 1px color-mix(in srgb, ${tint} 55%, transparent)` : 'none',
        color: 'var(--ink)',
        fontSize: Math.round(size * 0.38),
        fontWeight: 600,
        letterSpacing: '0.02em',
      }}
      title={agent?.name}
    >
      {initials(agent?.name || '?')}
      {active && (
        <span className="pulse-ring absolute inset-0 rounded-full" style={{ boxShadow: `0 0 0 1px ${tint}` }} />
      )}
    </span>
  );
}

const STATUS_TINT: Record<string, string> = {
  idle: 'var(--faint)',
  debating: '#E6E7EA',
  executing: '#A2A5AB',
  writing: '#85888F',
};

export function StatusDot({ status, size = 7 }: { status?: AgentStatus; size?: number }) {
  const tint = (status && STATUS_TINT[status]) || 'var(--faint)';
  return (
    <span className="relative inline-flex" style={{ width: size, height: size }}>
      <span className="absolute inset-0 rounded-full" style={{ background: tint, opacity: status === 'idle' ? 0.6 : 1 }} />
      {status !== 'idle' && (
        <span className="pulse-ring absolute inset-0 rounded-full" style={{ background: tint, opacity: 0.4 }} />
      )}
    </span>
  );
}

export function Progress({
  value,
  color = 'var(--accent)',
  height = 4,
  className,
}: {
  value: number;
  color?: string;
  height?: number;
  className?: string;
}) {
  return (
    <div
      className={cx('w-full overflow-hidden rounded-full', className)}
      style={{ height, background: 'color-mix(in srgb, var(--ink) 9%, transparent)' }}
      role="progressbar"
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <motion.div
        initial={false}
        animate={{ width: `${Math.max(0, Math.min(100, value))}%` }}
        transition={{ type: 'spring', stiffness: 120, damping: 20 }}
        style={{ height, background: color, borderRadius: 99 }}
      />
    </div>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  className,
}: {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div
      className={cx('inline-flex rounded-[10px] border p-0.5', className)}
      style={{ borderColor: 'var(--line)', background: 'var(--bg)' }}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            onClick={() => onChange(option.value)}
            className="relative rounded-lg px-3 py-[5px] text-[12px] transition-colors"
            style={{ color: active ? 'var(--ink)' : 'var(--faint)' }}
            key={option.value}
          >
            {active && (
              <motion.span
                layoutId={undefined}
                className="absolute inset-0 rounded-lg"
                style={{ background: 'var(--raised)', boxShadow: 'inset 0 0 0 1px var(--line)' }}
              />
            )}
            <span className="relative">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function EmptyState({
  icon = 'spark',
  title,
  body,
  action,
}: {
  icon?: IconName;
  title: string;
  body?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      className="flex flex-col items-center justify-center rounded-[14px] border border-dashed px-6 py-12 text-center"
      style={{ borderColor: 'var(--line)' }}
    >
      <span className="mb-3 text-[var(--faint)]">
        <Icon name={icon} size={22} />
      </span>
      <div className="text-[13.5px] font-medium">{title}</div>
      {body && <div className="mt-1.5 max-w-[320px] text-[12px] leading-relaxed text-[var(--dim)]">{body}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function PageHeader({
  kicker,
  title,
  action,
  className,
}: {
  kicker?: ReactNode;
  title: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx('mb-3 flex items-end justify-between gap-3', className)} data-proj-head>
      <div>
        {kicker && <Label className="mb-1.5">{kicker}</Label>}
        <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h2>
      </div>
      {action}
    </div>
  );
}

const LOGO_OUTER = 'M 13.55 45.98 A 22 22 0 1 1 50.45 45.98';
const LOGO_INNER = 'M 21.62 40.82 A 11.5 11.5 0 1 1 42.38 40.82';

export function Logo({ size = 22, className = '', title }: { size?: number; className?: string; title?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className={className}
      role={title ? 'img' : 'presentation'}
      aria-label={title || undefined}
      aria-hidden={title ? undefined : 'true'}
      fill="none"
    >
      <path d={LOGO_OUTER} stroke="currentColor" strokeWidth="5.6" strokeLinecap="butt" />
      <path d={LOGO_INNER} stroke="currentColor" strokeWidth="5.6" strokeLinecap="butt" />
    </svg>
  );
}

export function Wordmark({ className = '', size = 13 }: { className?: string; size?: number }) {
  return (
    <span
      className={className}
      style={{ fontSize: size, fontWeight: 600, letterSpacing: '0.28em', lineHeight: 1, textIndent: '0.28em' }}
    >
      EXEDRA
    </span>
  );
}

export const tintStyle = (name: string): CSSProperties => ({ color: tintFor(name) });
