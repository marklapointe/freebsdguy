/**
 * Mark (2026-11-30): "Search on mdweb doesn't work". Cause: GET /api/posts read
 * `q` only to refuse it when search is off and never filtered, while the home
 * page filtered just the page it had already loaded. Any post past the first
 * page could not be found. The server now filters, then pages.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app } from '../server/index';
import { loadConfig, configPath } from '../server/lib/config';
import { filterPosts } from '../server/lib/post-search';

const cfg = loadConfig();
const dir = path.isAbsolute(cfg.postsDir) ? cfg.postsDir : path.resolve(path.dirname(configPath()), cfg.postsDir);
const RUN = `${process.pid}${Date.now().toString(36)}`;
const NEEDLE = `needle${RUN}`;
const created: string[] = [];

function write(slug: string, front: string) {
    const file = path.join(dir, `${slug}.md`);
    fs.writeFileSync(file, `---\n${front}\n---\nbody\n`, { flag: 'wx' });
    created.push(file);
}

describe('GET /api/posts?q= searches every post, not one page', () => {
    beforeAll(() => {
        fs.mkdirSync(dir, { recursive: true });
        // Newer fillers push the needle off the first page of the default date-descending list.
        for (let i = 0; i < 12; i++) write(`s-fill-${RUN}-${i}`, `title: Filler ${i} ${RUN}\nsummary: nothing\ndate: 2099-01-${String(10 + i)}\nauthor: bot`);
        write(`s-title-${RUN}`, `title: Old ${NEEDLE} title\nsummary: plain\ndate: 2000-01-01\nauthor: bot`);
        write(`s-summary-${RUN}`, `title: Plain A ${RUN}\nsummary: has the ${NEEDLE.toUpperCase()} inside\ndate: 2000-01-02\nauthor: bot`);
        write(`s-author-${RUN}`, `title: Plain B ${RUN}\nsummary: plain\ndate: 2000-01-03\nauthor: ${NEEDLE}`);
    });
    afterAll(() => {
        for (const file of created) fs.rmSync(file, { force: true });
    });

    it('finds a post that is far past the first page, by title, summary (any case) and author', async () => {
        const res = await request(app).get('/api/posts').query({ q: NEEDLE, limit: 10 });
        expect(res.status).toBe(200);
        expect(res.body.total).toBe(3);
        expect(res.body.posts.map((p: { slug: string }) => p.slug).sort()).toEqual(
            [`s-author-${RUN}`, `s-summary-${RUN}`, `s-title-${RUN}`].sort()
        );
    });

    it('pages the matches and reports the match count as the total', async () => {
        const first = await request(app).get('/api/posts').query({ q: NEEDLE, limit: 2, offset: 0 });
        const second = await request(app).get('/api/posts').query({ q: NEEDLE, limit: 2, offset: 2 });
        expect(first.body.total).toBe(3);
        expect(first.body.posts).toHaveLength(2);
        expect(second.body.posts).toHaveLength(1);
    });

    it('answers an empty list for a term nothing matches, and ignores a blank q', async () => {
        const none = await request(app).get('/api/posts').query({ q: `nomatch${RUN}` });
        expect(none.status).toBe(200);
        expect(none.body).toMatchObject({ posts: [], total: 0 });
        const blank = await request(app).get('/api/posts').query({ q: '   ', limit: 1 });
        expect(blank.body.total).toBeGreaterThan(3);
    });

    it('filterPosts matches the slug too and treats regex characters as plain text', () => {
        const posts = [
            { slug: 'a-b', title: 'T', summary: '', date: '', author: '' },
            { slug: 'c', title: 'C++ (notes)', summary: '', date: '', author: '' }
        ];
        expect(filterPosts(posts, 'A-B')).toHaveLength(1);
        expect(filterPosts(posts, 'c++ (')).toHaveLength(1);
        expect(filterPosts(posts, '.*')).toHaveLength(0);
        expect(filterPosts(posts, '')).toHaveLength(2);
    });
});
