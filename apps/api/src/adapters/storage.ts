import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';

export interface ObjectStorage { readonly name: string; put(prefix: string, ext: string, data: Buffer): Promise<string>; get(key: string): Promise<Buffer> }

/** Local-disk object storage (dev). Keys are server-generated UUIDs: no user-controlled paths. */
export class LocalStorage implements ObjectStorage {
  readonly name = 'local';
  constructor(private root = path.resolve(config.STORAGE_LOCAL_DIR)) {}
  private resolve(key: string) {
    if (!/^[a-z-]+\/[0-9a-f-]{36}\.(pdf|png|jpg)$/.test(key)) throw new Error('invalid storage key');
    const p = path.resolve(this.root, key);
    if (!p.startsWith(this.root + path.sep)) throw new Error('path traversal');
    return p;
  }
  async put(prefix: string, ext: string, data: Buffer) {
    const key = `${prefix}/${randomUUID()}.${ext}`;
    const p = this.resolve(key);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, data, { mode: 0o600 });
    return key;
  }
  async get(key: string) { return readFile(this.resolve(key)); }
}
export const storage: ObjectStorage = new LocalStorage();

/** Magic-byte sniffing: the declared MIME type is never trusted. */
export function sniffMime(buf: Buffer): { mime: string; ext: 'pdf' | 'png' | 'jpg' } | null {
  if (buf.subarray(0, 5).toString() === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  return null;
}
