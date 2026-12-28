import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../ui/kit';
import { FILE_LIFETIME, formatSize, kindOf, refuseReason, voiceFileName } from '../lib/uploads';
import type { Attachment } from '../lib/types';

/** One file waiting to go with the next message: the file itself, a local URL
 *  for its preview, and a stable key for React. */
export interface Pending {
  key: string;
  file: File;
  preview: string | null;
}

let counter = 0;
const nextKey = () => `pend-${Date.now().toString(36)}-${(counter += 1)}`;

/** What the composer is holding, with the relay's limits checked before a byte
 *  goes up. `add` returns the sentence that refused the set, or null. */
export function usePending() {
  const [pending, setPending] = useState<Pending[]>([]);
  // The check needs the current list at the moment of the call, not whatever
  // the state updater sees later, so the list is mirrored here.
  const list = useRef<Pending[]>([]);
  list.current = pending;

  const add = useCallback((files: File[]): string | null => {
    if (!files.length) return null;
    const refusal = refuseReason(list.current.map((item) => ({ size: item.file.size })), files);
    if (refusal) return refusal;
    const added = files.map((file) => ({
      key: nextKey(),
      file,
      preview: file.type.startsWith('image/') || file.type.startsWith('audio/') ? URL.createObjectURL(file) : null,
    }));
    list.current = [...list.current, ...added];
    setPending(list.current);
    return null;
  }, []);

  const remove = useCallback((key: string) => {
    const gone = list.current.find((item) => item.key === key);
    if (gone?.preview) URL.revokeObjectURL(gone.preview);
    list.current = list.current.filter((item) => item.key !== key);
    setPending(list.current);
  }, []);

  const clear = useCallback(() => {
    list.current.forEach((item) => item.preview && URL.revokeObjectURL(item.preview));
    list.current = [];
    setPending([]);
  }, []);

  return { pending, add, remove, clear, files: pending.map((item) => item.file) };
}

/** Photo, voice and file, side by side in the composer. Not a menu: three
 *  controls a thumb can find on a phone. */
export function AttachControls({
  onFiles,
  disabled,
  compact,
}: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const photoInput = useRef<HTMLInputElement | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [recording]);

  useEffect(() => () => {
    recorder.current?.stream.getTracks().forEach((track) => track.stop());
  }, []);

  const take = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (files.length) onFiles(files);
  };

  const startRecording = async () => {
    setVoiceError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setVoiceError('This browser cannot record. Attach a voice file instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunks.current = [];
      rec.ondataavailable = (event) => {
        if (event.data.size) chunks.current.push(event.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        const type = rec.mimeType || 'audio/webm';
        const blob = new Blob(chunks.current, { type });
        if (blob.size) {
          const file = new File([blob], voiceFileName(type), { type });
          onFiles([file]);
        }
        setRecording(false);
        setSeconds(0);
      };
      recorder.current = rec;
      rec.start();
      setRecording(true);
      setSeconds(0);
    } catch (failure) {
      setVoiceError((failure as Error).message || 'The microphone was refused.');
    }
  };

  const stopRecording = () => {
    recorder.current?.stop();
  };

  const size = compact ? 15 : 16;
  const button = 'flex h-9 w-9 items-center justify-center rounded-[9px] border text-[var(--dim)] hover:text-[var(--ink)] disabled:opacity-40';

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={take} aria-label="Attach a photo" />
      <input ref={fileInput} type="file" multiple hidden onChange={take} aria-label="Attach a file" />
      <button
        type="button"
        className={button}
        style={{ borderColor: 'var(--line)' }}
        onClick={() => photoInput.current?.click()}
        disabled={disabled || recording}
        aria-label="Attach a photo"
        title="Photo"
      >
        <Icon name="photo" size={size} />
      </button>
      <button
        type="button"
        className={button}
        style={{
          borderColor: recording ? 'color-mix(in srgb, var(--bad) 45%, transparent)' : 'var(--line)',
          color: recording ? 'var(--bad)' : undefined,
        }}
        onClick={() => (recording ? stopRecording() : void startRecording())}
        disabled={disabled}
        aria-label={recording ? 'Stop recording' : 'Record a voice note'}
        title={recording ? 'Stop recording' : 'Voice note'}
      >
        <Icon name={recording ? 'stop' : 'mic'} size={size} />
      </button>
      {recording && (
        <span className="mono text-[10.5px] text-[var(--bad)]">
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')} recording
        </span>
      )}
      <button
        type="button"
        className={button}
        style={{ borderColor: 'var(--line)' }}
        onClick={() => fileInput.current?.click()}
        disabled={disabled || recording}
        aria-label="Attach a file"
        title="File"
      >
        <Icon name="file" size={size} />
      </button>
      {voiceError && (
        <span className="text-[10.5px] leading-snug" style={{ color: 'var(--bad)' }}>
          {voiceError}
        </span>
      )}
      {!recording && !voiceError && (
        <span className="hidden text-[10.5px] text-[var(--faint)] sm:inline" aria-hidden>
          photo · voice · file
        </span>
      )}
    </div>
  );
}

/** What is about to go up, above the field: a thumbnail for a photo, a player
 *  for a voice note, a name and a size for anything else. */
export function PendingStrip({ pending, onRemove }: { pending: Pending[]; onRemove: (key: string) => void }) {
  if (!pending.length) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-2">
      {pending.map((item) => {
        const kind = kindOf(item.file.type);
        return (
          <div
            className="relative flex max-w-full items-center gap-2 rounded-[10px] border px-2 py-1.5"
            style={{ borderColor: 'var(--line)', background: 'var(--bg)' }}
            key={item.key}
          >
            {kind === 'image' && item.preview ? (
              <img src={item.preview} alt="" className="h-9 w-9 rounded-[6px] object-cover" />
            ) : kind === 'audio' && item.preview ? (
              <audio src={item.preview} controls className="h-8 max-w-[190px]" />
            ) : (
              <Icon name={kind === 'audio' ? 'mic' : 'file'} size={15} className="text-[var(--faint)]" />
            )}
            <span className="min-w-0">
              <span className="block max-w-[150px] truncate text-[11.5px]">{item.file.name}</span>
              <span className="mono block text-[10px] text-[var(--faint)]">{formatSize(item.file.size)}</span>
            </span>
            <button
              type="button"
              onClick={() => onRemove(item.key)}
              aria-label={`Remove ${item.file.name}`}
              className="rounded p-1 text-[var(--faint)] hover:text-[var(--ink)]"
            >
              <Icon name="close" size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** Whether a file is still there. The relay keeps uploads for a day and then
 *  answers 410; the answer is cached per url so a poll does not re-ask. */
const fileState = new Map<string, 'ok' | 'expired' | 'unavailable'>();

function useFileState(url: string) {
  const [state, setState] = useState<'ok' | 'expired' | 'unavailable' | 'checking'>(
    fileState.get(url) || 'checking',
  );
  useEffect(() => {
    const known = fileState.get(url);
    if (known) {
      setState(known);
      return;
    }
    let alive = true;
    fetch(url, { method: 'HEAD', credentials: 'same-origin' })
      .then((res) => {
        const verdict = res.status === 410 ? 'expired' : res.ok ? 'ok' : 'unavailable';
        fileState.set(url, verdict);
        if (alive) setState(verdict);
      })
      .catch(() => {
        fileState.set(url, 'unavailable');
        if (alive) setState('unavailable');
      });
    return () => {
      alive = false;
    };
  }, [url]);
  const expire = useCallback(() => {
    fileState.set(url, 'expired');
    setState('expired');
  }, [url]);
  return { state, expire };
}

/** A file that is no longer there says so, in the message's own place, instead
 *  of showing a broken picture or a link that leads nowhere. */
function Gone({ name, size }: { name: string; size: number }) {
  return (
    <div
      className="flex max-w-full items-center gap-2 rounded-[10px] border px-2 py-1.5 text-[11.5px]"
      style={{ borderColor: 'var(--line)', background: 'var(--bg)', color: 'var(--dim)' }}
    >
      <Icon name="file" size={14} className="text-[var(--faint)]" />
      <span className="min-w-0">
        <span className="block max-w-[170px] truncate">{name}</span>
        <span className="mono block text-[10px] text-[var(--faint)]">
          {formatSize(size)} · removed after {FILE_LIFETIME}
        </span>
      </span>
    </div>
  );
}

function OneAttachment({ file }: { file: Attachment }) {
  const { state, expire } = useFileState(file.url);
  const kind = kindOf(file.mime);
  if (state === 'expired') return <Gone name={file.name} size={file.size} />;

  if (kind === 'image') {
    return (
      <a href={file.url} target="_blank" rel="noreferrer" aria-label={`Open ${file.name}`}>
        <img
          src={file.url}
          alt={file.name}
          onError={expire}
          className="max-h-[220px] w-auto max-w-[280px] rounded-[10px] border object-cover"
          style={{ borderColor: 'var(--line)' }}
        />
      </a>
    );
  }
  if (kind === 'audio') {
    return (
      <div
        className="flex w-[268px] max-w-full flex-col gap-1 rounded-[10px] border px-2 py-1.5"
        style={{ borderColor: 'var(--line)', background: 'var(--bg)' }}
      >
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--dim)]">
          <Icon name="mic" size={13} className="shrink-0 text-[var(--faint)]" />
          <span className="min-w-0 flex-1 truncate">{file.name}</span>
          <span className="mono shrink-0 text-[10px] text-[var(--faint)]">{formatSize(file.size)}</span>
        </span>
        <audio src={file.url} controls onError={expire} className="h-8 w-full" />
      </div>
    );
  }
  return (
    <a
      href={file.url}
      target="_blank"
      rel="noreferrer"
      className="flex max-w-full items-center gap-2 rounded-[10px] border px-2 py-1.5 text-[11.5px] hover:text-[var(--ink)]"
      style={{ borderColor: 'var(--line)', background: 'var(--bg)', color: 'var(--dim)' }}
    >
      <Icon name="file" size={14} className="text-[var(--faint)]" />
      <span className="max-w-[170px] truncate">{file.name}</span>
      <span className="mono text-[10px] text-[var(--faint)]">{formatSize(file.size)}</span>
      <Icon name="download" size={12} className="text-[var(--faint)]" />
    </a>
  );
}

/** A file that came with a message: the photo itself, a player for a voice
 *  note, a named chip for everything else. */
export function AttachmentList({ attachments, mine }: { attachments?: Attachment[]; mine?: boolean }) {
  if (!attachments || !attachments.length) return null;
  return (
    <div className={`mt-1.5 flex flex-col gap-1.5 ${mine ? 'items-end' : 'items-start'}`}>
      {attachments.map((file) => (
        <OneAttachment file={file} key={file.id} />
      ))}
    </div>
  );
}
