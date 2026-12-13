import { closeSync, existsSync, fsyncSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

/** Same ceiling as the previous in-Library atomic writer. */
export const MAX_STATE_BYTES = 128 * 1024 * 1024;

/** Write one JSON snapshot atomically: exclusive temp file, fsync, rename, best-effort unlink. */
export function atomicWriteJson(file: string, state: unknown): void {
  const json = JSON.stringify(state);
  if (Buffer.byteLength(json) > MAX_STATE_BYTES) throw new Error('Library state exceeds 128 MiB; export and remove books first');
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temporary, 'wx');
    try { writeFileSync(fd, json, 'utf8'); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporary, file);
  } finally { if (existsSync(temporary)) unlinkSync(temporary); }
}
