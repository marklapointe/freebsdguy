/**
 * Image content hashing for the manifest.
 *
 * New entries carry sha256 of the original upload. Entries written before that carry only an md5
 * (read-only legacy field); they gain a sha256 of their STORED file on load, so dedupe compares
 * sha256 alone and no md5 code remains. A migrated hash is of the stored file, so it matches an
 * upload only when that upload is byte-identical to it.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Largest decoded image the engine accepts (same cap as multipart uploads). */
export { DEFAULT_MAX_BYTES as MAX_IMAGE_BYTES } from './upload-options.ts';

/** Unique stored name for a converted image; the random part comes from node:crypto. */
export function newImageFilename(): string {
    return `${Date.now()}-${crypto.randomInt(1_000_000_000)}.webp`;
}

/** Content hash for manifest entries. */
export function hashImage(buffer: Buffer): string {
    return crypto.createHash('sha256').update(buffer).digest('hex');
}

interface LegacyEntry {
    filename?: string;
    md5?: string;
    sha256?: string;
    storedSize?: number;
}

/** A stored image larger than this is not read into memory for migration. */
const MAX_STORED_BYTES = 64 * 1024 * 1024;

// Hashes computed this process, by path + mtime + size, so a listing does not re-read every file.
const migrated = new Map<string, { sha256: string; size: number }>();
// Entries already reported unreadable, so the log carries each one once.
const warned = new Set<string>();

function hashStoredFile(file: string): { sha256: string; size: number } {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_STORED_BYTES) throw new Error(`not a regular file of at most ${MAX_STORED_BYTES} bytes`);
    const key = `${file}|${st.mtimeMs}|${st.size}`;
    let hit = migrated.get(key);
    if (!hit) {
        hit = { sha256: hashImage(fs.readFileSync(file)), size: st.size };
        migrated.set(key, hit);
    }
    return hit;
}

/**
 * Fill sha256 (and storedSize, since legacy size is the original upload's) from the stored file for
 * entries that have only an md5. A missing or unreadable file is skipped and logged once. The result
 * lives in memory and reaches disk with the next manifest save.
 */
export function migrateLegacyEntries<T extends Record<string, LegacyEntry>>(imagesDir: string, manifest: T): T {
    for (const key of Object.keys(manifest)) {
        const entry = manifest[key];
        if (!entry || entry.sha256 || !entry.md5) continue;
        const name = path.basename(entry.filename || key);
        try {
            const h = hashStoredFile(`${imagesDir}${path.sep}${name}`); // name is a basename: no traversal
            entry.sha256 = h.sha256;
            entry.storedSize = h.size;
        } catch (e) {
            if (warned.has(`${imagesDir}|${key}`)) continue;
            warned.add(`${imagesDir}|${key}`);
            console.warn(`[images] cannot migrate ${key}: stored file unreadable (${String(e)}). Re-upload it or remove the entry from metadata.json.`);
        }
    }
    return manifest;
}
