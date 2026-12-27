import { AnimatePresence, motion } from 'framer-motion';
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Button, Icon, Label } from './kit';
import type { Toast } from '../store/AppStore';
import { tintFor } from '../lib/util';

export function Modal({
  open,
  onClose,
  title,
  kicker,
  children,
  footer,
  width = 520,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  kicker?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center p-0 sm:items-center sm:p-6">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-black/60 backdrop-blur-[2px]"
          />
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={typeof title === 'string' ? title : undefined}
            initial={{ opacity: 0, y: 24, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.99 }}
            transition={{ type: 'spring', stiffness: 320, damping: 30 }}
            className="glass relative z-10 max-h-[92vh] w-full overflow-hidden rounded-t-[18px] sm:rounded-[18px]"
            style={{ maxWidth: width, boxShadow: '0 30px 90px -30px rgba(0,0,0,0.8)' }}
          >
            <div className="flex items-start justify-between gap-4 border-b px-5 py-4" style={{ borderColor: 'var(--line)' }}>
              <div>
                {kicker && <Label className="mb-1.5">{kicker}</Label>}
                <h3 className="text-[16px] font-semibold tracking-[-0.01em]">{title}</h3>
              </div>
              <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close">
                <Icon name="close" size={16} />
              </Button>
            </div>
            <div className="max-h-[calc(92vh-140px)] overflow-y-auto px-5 py-4">{children}</div>
            {footer && (
              <div className="flex items-center justify-end gap-2 border-t px-5 py-3" style={{ borderColor: 'var(--line)' }}>
                {footer}
              </div>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

export function Sheet({
  open,
  onClose,
  title,
  kicker,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  kicker?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[70]">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-black/55"
          />
          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-label={typeof title === 'string' ? title : undefined}
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 300, damping: 32 }}
            className="absolute right-0 top-0 flex h-full w-full flex-col border-l sm:max-w-[420px]"
            style={{ background: 'var(--panel)', borderColor: 'var(--line)' }}
          >
            <div className="flex items-start justify-between gap-4 border-b px-5 py-4" style={{ borderColor: 'var(--line)' }}>
              <div>
                {kicker && <Label className="mb-1.5">{kicker}</Label>}
                <h3 className="text-[15px] font-semibold leading-snug">{title}</h3>
              </div>
              <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close">
                <Icon name="close" size={16} />
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
            {footer && (
              <div
                className="flex flex-wrap items-center justify-end gap-2 border-t px-5 py-3"
                style={{ borderColor: 'var(--line)' }}
              >
                {footer}
              </div>
            )}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  body,
  confirmLabel = 'Delete',
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: ReactNode;
  body?: ReactNode;
  confirmLabel?: string;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      width={420}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              onConfirm();
              onClose();
            }}
            style={{ borderColor: 'color-mix(in srgb, var(--bad) 45%, transparent)', color: 'var(--bad)' }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="text-[13px] leading-relaxed text-[var(--dim)]">{body}</p>
    </Modal>
  );
}

export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: string) => void }) {
  return (
    <div className="pointer-events-none fixed bottom-[84px] right-3 z-[80] flex w-[calc(100%-24px)] max-w-[340px] flex-col gap-2 sm:bottom-5 sm:right-5">
      <AnimatePresence initial={false}>
        {toasts.map((toast) => {
          const tint = tintFor(toast.tone || '');
          return (
            <motion.div
              initial={{ opacity: 0, y: 14, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={{ type: 'spring', stiffness: 380, damping: 30 }}
              className="glass pointer-events-none overflow-hidden rounded-[12px] pl-3 pr-2 py-2.5"
              style={{ borderColor: 'var(--line)' }}
              key={toast.id}
            >
              <div className="flex items-start gap-3">
                <span
                  className="mt-[6px] h-[7px] w-[7px] shrink-0 rounded-full"
                  style={{ background: tint, boxShadow: `0 0 12px ${tint}` }}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-medium leading-tight">{toast.title}</div>
                  {toast.body && <div className="mt-1 text-[11.5px] leading-snug text-[var(--dim)]">{toast.body}</div>}
                </div>
                <button
                  onClick={() => onDismiss(toast.id)}
                  className="pointer-events-auto rounded p-1 text-[var(--faint)] hover:text-[var(--ink)]"
                  aria-label="Dismiss"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
