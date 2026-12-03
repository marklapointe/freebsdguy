/**
 * Track #2681: image dedup uses sha256 only; md5-only manifest entries are migrated
 * from the stored file on load.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { hashImage, findDuplicate, loadManifest, saveManifest } from '../server/lib/images.ts';

describe('image content hash (#2681)', () => {
    let dir: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdweb-hash-'));
    });
    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const stored = Buffer.from('stored webp bytes');
    const legacy = (filename: string) => ({
        filename,
        originalName: 'a.png',
        md5: 'deadbeefdeadbeefdeadbeefdeadbeef',
        size: 500_000, // a real legacy entry records the ORIGINAL upload's size, not the stored file's
        uploadedAt: 1
    });

    it('hashImage is sha256 hex', () => {
        expect(hashImage(stored)).toBe(crypto.createHash('sha256').update(stored).digest('hex'));
    });

    it('an md5-only entry gains the sha256 of its stored file on load', () => {
        fs.writeFileSync(path.join(dir, 'a.webp'), stored);
        saveManifest(dir, { 'a.webp': legacy('a.webp') });
        const m = loadManifest(dir);
        expect(m['a.webp'].sha256).toBe(hashImage(stored));
    });

    it('a migrated entry is found by dedupe', () => {
        fs.writeFileSync(path.join(dir, 'a.webp'), stored);
        saveManifest(dir, { 'a.webp': legacy('a.webp') });
        const m = loadManifest(dir);
        expect(findDuplicate(m, hashImage(stored), stored.length)?.filename).toBe('a.webp');
        expect(m['a.webp'].storedSize).toBe(stored.length);
        expect(findDuplicate(m, hashImage(Buffer.from('other')), stored.length)).toBeNull();
    });

    it('a missing stored file is skipped and logged', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        saveManifest(dir, { 'gone.webp': legacy('gone.webp') });
        const m = loadManifest(dir);
        expect(m['gone.webp'].sha256).toBeUndefined();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('gone.webp'));
    });

    it('a missing stored file is logged once, not on every load', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        saveManifest(dir, { 'once.webp': legacy('once.webp') });
        loadManifest(dir);
        loadManifest(dir);
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it('entries that already have sha256 are left alone', () => {
        const e = { ...legacy('b.webp'), sha256: 'abc' };
        saveManifest(dir, { 'b.webp': e });
        expect(loadManifest(dir)['b.webp'].sha256).toBe('abc');
    });
});
