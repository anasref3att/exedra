/** What a message can carry, in the relay's own numbers. The page refuses a
 *  file before it starts uploading rather than after the relay has taken it. */

export const MAX_FILE_BYTES = 40 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 40 * 1024 * 1024;
export const MAX_FILES = 6;

/** The relay keeps an uploaded file for a day, then answers 410 for it. */
export const FILE_LIFETIME = '24 hours';

/** A size a person can read: "820 KB", "4.7 MB". */
export const formatSize = (bytes: number) => {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  const mb = n / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
};

/** The first thing that would be refused, said in one sentence, or null when
 *  the set is fine. `already` is what the composer is holding. */
export function refuseReason(already: Array<{ size: number }>, incoming: File[]): string | null {
  const count = already.length + incoming.length;
  if (count > MAX_FILES) {
    return `One message carries ${MAX_FILES} files at most, and this would make ${count}.`;
  }
  for (const file of incoming) {
    if (file.size > MAX_FILE_BYTES) {
      return `"${file.name}" is ${formatSize(file.size)}. One file can be ${formatSize(MAX_FILE_BYTES)} at most.`;
    }
  }
  const total = already.reduce((sum, file) => sum + file.size, 0) + incoming.reduce((sum, file) => sum + file.size, 0);
  if (total > MAX_TOTAL_BYTES) {
    return `These add up to ${formatSize(total)}. One message carries ${formatSize(MAX_TOTAL_BYTES)} at most.`;
  }
  return null;
}

/** A recording gets a name a person can recognise later, with the extension
 *  the browser actually recorded. */
export function voiceFileName(mime: string, at = new Date()) {
  const stamp = at.toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const ext = mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'm4a' : 'webm';
  return `voice-note-${stamp}.${ext}`;
}

/** Photos are shown, sound is played, everything else is a file to open. */
export const kindOf = (mime = '') => {
  if (mime.startsWith('image/')) return 'image' as const;
  if (mime.startsWith('audio/')) return 'audio' as const;
  return 'file' as const;
};
