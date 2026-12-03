/**
 * Track #2681: /mcp accepts base64 images up to the upload cap plus 40%;
 * other JSON routes keep the small limit.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'node:crypto';
import request from 'supertest';
import { app } from '../server/index.ts';
import { mintToken } from '../server/lib/api-tokens.ts';
import { DEFAULT_MCP_BODY_LIMIT_BYTES, MAX_MCP_BODY_LIMIT_BYTES, resolveMcpBodyLimit } from '../server/lib/body-limit.ts';
import { DEFAULT_MAX_BYTES } from '../server/lib/upload-options.ts';

const MCP_HEADERS = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };

function mcp(pat: string, body: unknown) {
    return request(app).post('/mcp').set({ ...MCP_HEADERS, Authorization: `Bearer ${pat}` }).send(body);
}

// The decode step is not under test (and libvips is absent on some builders): stub sharp.
vi.mock('sharp', () => ({
    default: () => ({
        webp() {
            return this;
        },
        async toFile(out: string) {
            fs.writeFileSync(out, 'webp');
        }
    })
}));

function mintTokenIn(dir: string): string {
    vi.stubEnv('TOKENS_PATH', path.join(dir, 'tokens.json'));
    return mintToken('admin', 'body-limit', 'write').plaintext;
}

function uploadImage(pat: string, filename: string, dataBase64: string) {
    return mcp(pat, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'upload_image', arguments: { filename, dataBase64 } }
    });
}

describe('body limits (#2681)', () => {
    let dir: string;
    let pat: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdweb-body-'));
        pat = mintTokenIn(dir);
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('default limit is the image cap plus about 40%', () => {
        expect(DEFAULT_MCP_BODY_LIMIT_BYTES).toBe(Math.ceil(DEFAULT_MAX_BYTES * 1.4));
        expect(resolveMcpBodyLimit({}, {})).toBe(DEFAULT_MCP_BODY_LIMIT_BYTES);
        expect(resolveMcpBodyLimit({ mcpBodyLimitBytes: 2048 }, {})).toBe(2048);
        expect(resolveMcpBodyLimit({ mcpBodyLimitBytes: 2048 }, { MDWEB_MCP_BODY_LIMIT_BYTES: '4096' })).toBe(4096);
    });

    it('upload_image accepts a 1 MB base64 image', async () => {
        const bytes = Buffer.alloc(800_000);
        for (let i = 0; i < bytes.length; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536));
        const b64 = bytes.toString('base64');
        expect(b64.length).toBeGreaterThan(1_000_000);
        const res = await uploadImage(pat, 'big.png', b64);
        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body)).not.toContain('isError":true');
        expect(JSON.stringify(res.body)).toContain('.webp');
    });

    it('upload_image rejects an image over the 8 MiB cap after decoding', async () => {
        const b64 = Buffer.alloc(DEFAULT_MAX_BYTES + 1, 1).toString('base64');
        expect(b64.length).toBeLessThan(DEFAULT_MCP_BODY_LIMIT_BYTES);
        const res = await uploadImage(pat, 'huge.png', b64);
        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body)).toContain('Image too large');
        expect(JSON.stringify(res.body)).toContain('compress');
    });

    it('an over-cap /mcp body still gets 413', async () => {
        vi.stubEnv('MDWEB_MCP_BODY_LIMIT_BYTES', '200000');
        const res = await uploadImage(pat, 'x.png', 'A'.repeat(300_000));
        expect(res.status).toBe(413);
    });

    it('an anonymous oversized /mcp body is refused before it is parsed', async () => {
        // The server may close the socket after answering, before the whole body is written (EPIPE):
        // that is also a refusal before parsing.
        const res = await request(app)
            .post('/mcp')
            .set(MCP_HEADERS)
            .send({ pad: 'A'.repeat(2_000_000) })
            .catch((e: { code?: string }) => ({ status: e.code === 'EPIPE' || e.code === 'ECONNRESET' ? 401 : 0 }));
        expect([401, 403]).toContain(res.status);
    });

    it('the limit is clamped to a ceiling, and a 413 answers in JSON', async () => {
        expect(resolveMcpBodyLimit({ mcpBodyLimitBytes: 1e12 }, {})).toBe(MAX_MCP_BODY_LIMIT_BYTES);
        expect(resolveMcpBodyLimit({ mcpBodyLimitBytes: 0.5 }, {})).toBe(DEFAULT_MCP_BODY_LIMIT_BYTES);
        expect(resolveMcpBodyLimit(null, { MDWEB_MCP_BODY_LIMIT_BYTES: '0.5' })).toBe(DEFAULT_MCP_BODY_LIMIT_BYTES);
        vi.stubEnv('MDWEB_MCP_BODY_LIMIT_BYTES', '200000');
        const res = await uploadImage(pat, 'x.png', 'A'.repeat(300_000));
        expect(res.status).toBe(413);
        expect(res.body).toHaveProperty('message');
    });

    it('/MCP is classified like /mcp: anonymous oversized body is refused before parsing', async () => {
        const res = await request(app).post('/MCP').set(MCP_HEADERS).send({ pad: 'A'.repeat(300_000) });
        expect([401, 403]).toContain(res.status);
    });

    it('other JSON routes keep the small limit', async () => {
        const res = await request(app)
            .post('/api/login')
            .set('Content-Type', 'application/json')
            .send({ username: 'a', password: 'A'.repeat(300_000) });
        expect(res.status).toBe(413);
    });
});
