// A small zip reader, enough for the data a Playwright HTML report embeds. Entries are
// read into memory by name and never written to disk by name, so an entry's path can't
// escape anywhere. The archive is untrusted: every offset is checked, and an entry that
// claims or inflates to more than the limit is refused.
import { inflateRawSync } from "node:zlib";

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
/** Above any report seen so far (the largest file in the saved runs is 23 MB). */
export const DEFAULT_MAX_ENTRY_BYTES = 256 * 1024 * 1024;

export class ZipError extends Error {}

export interface ZipEntry {
  name: string;
  /** Size once inflated, as the archive declares it. */
  size: number;
  /** Inflates the entry. Throws ZipError if it is over the limit or damaged. */
  read(): Buffer;
}

export function readZip(buf: Buffer, maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES): Map<string, ZipEntry> {
  // The end record is the last 22 bytes, plus a comment of up to 65535 bytes.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("not a zip archive: no end record");
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || at === 0xffffffff) throw new ZipError("zip64 archives aren't supported");

  const entries = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== CENTRAL) throw new ZipError("damaged zip directory");
    const method = buf.readUInt16LE(at + 10);
    const packed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const next = at + 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    if (next > buf.length) throw new ZipError("damaged zip directory");
    const name = buf.toString("utf8", at + 46, at + 46 + nameLength);
    at = next;

    entries.set(name, {
      name,
      size,
      read() {
        if (size > maxEntryBytes) throw new ZipError(`${name}: ${size} bytes is over the ${maxEntryBytes}-byte limit`);
        if (local + 30 > buf.length || buf.readUInt32LE(local) !== LOCAL) throw new ZipError(`${name}: damaged entry`);
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        if (start + packed > buf.length) throw new ZipError(`${name}: damaged entry`);
        const data = buf.subarray(start, start + packed);
        if (method === 0) return Buffer.from(data);
        if (method !== 8) throw new ZipError(`${name}: compression method ${method} isn't supported`);
        try {
          // The limit applies to what comes out, whatever size the archive declared.
          return inflateRawSync(data, { maxOutputLength: Math.min(maxEntryBytes, Math.max(size, 1)) });
        } catch (e) {
          throw new ZipError(`${name}: can't inflate (${e instanceof Error ? e.message : String(e)})`);
        }
      },
    });
  }
  return entries;
}
