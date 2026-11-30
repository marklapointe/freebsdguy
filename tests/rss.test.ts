/**
 * RSS 2.0 feed — pure builder units + route smoke on the shared Express app.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { JSDOM } from 'jsdom';
import { loadConfig, configPath } from '../server/lib/config';
import {
    buildRssXml,
    rfc822Date,
    sortPostsForFeed,
    xmlEscape,
    isFeedPost,
    POST_SLUG_RE,
    postSlugOfPath,
    postDateMs,
    feedCacheControl,
    feedResponse,
    RSS_ITEM_LIMIT
} from '../server/lib/rss';
import type { PostMetadata } from '../server/lib/posts';
import { configuredOrigin, publicOrigin } from '../server/lib/og-meta';
import { app } from '../server/index';

const post = (over: Partial<PostMetadata> & { slug: string }): PostMetadata => ({
    title: over.title || over.slug,
    summary: over.summary || '',
    date: over.date || '',
    author: over.author || '',
    ...over
});

describe('rss: xmlEscape / rfc822Date', () => {
    it('escapes XML-special characters', () => {
        expect(xmlEscape('a&b<c>d"e\'f')).toBe('a&amp;b&lt;c&gt;d&quot;e&#39;f');
    });

    it('formats valid dates as RFC 822 UTC', () => {
        expect(rfc822Date('2026-10-01')).toMatch(/01 Oct 2026/);
        expect(rfc822Date('')).toBe('');
        expect(rfc822Date('not-a-date')).toBe('');
        expect(rfc822Date('2026-02-30')).toBe('');
    });
});

describe('rss: sortPostsForFeed', () => {
    it('sorts by date descending and ignores pin', () => {
        const sorted = sortPostsForFeed([
            post({ slug: 'old', date: '2024-01-01', pinned: true }),
            post({ slug: 'new', date: '2026-06-01' }),
            post({ slug: 'mid', date: '2025-03-01' })
        ]);
        expect(sorted.map(p => p.slug)).toEqual(['new', 'mid', 'old']);
    });
});

describe('rss: buildRssXml', () => {
    it('builds an empty channel with self link and site metadata', () => {
        const xml = buildRssXml({
            config: { siteName: 'The FreeBSD Guy', siteTagline: 'A personal blog' },
            origin: 'https://example.com',
            posts: []
        });
        expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
        expect(xml).toContain('<rss version="2.0"');
        expect(xml).toContain('<title>The FreeBSD Guy</title>');
        expect(xml).toContain('<link>https://example.com/</link>');
        expect(xml).toContain('<description>A personal blog</description>');
        expect(xml).toContain('<generator>MDWeb</generator>');
        expect(xml).toContain(
            '<atom:link href="https://example.com/rss.xml" rel="self" type="application/rss+xml"/>'
        );
        expect(xml).not.toContain('<item>');
    });

    it('emits items with absolute links, escaped text, and authors', () => {
        const xml = buildRssXml({
            config: { siteName: 'Site' },
            origin: 'https://blog.test',
            posts: [
                post({
                    slug: 'hello',
                    title: 'Hello & <World>',
                    summary: 'A **great** post & more',
                    date: '2026-10-01',
                    author: 'Mark'
                })
            ]
        });
        expect(xml).toContain('<title>Hello &amp; &lt;World&gt;</title>');
        expect(xml).toContain('<link>https://blog.test/post/hello</link>');
        expect(xml).toContain('<guid isPermaLink="true">https://blog.test/post/hello</guid>');
        expect(xml).toContain('<description>A great post &amp; more</description>');
        // RSS 2.0 <author> is an email; a display name is omitted.
        expect(xml).not.toContain('<author>Mark</author>');
        expect(xml).not.toContain('<author>');
        expect(xml).toMatch(/<pubDate>.*01 Oct 2026.*<\/pubDate>/);
    });

    it('emits <author> only when the value is an email address', () => {
        const withEmail = buildRssXml({
            config: { siteName: 'Site' },
            origin: 'https://blog.test',
            posts: [post({ slug: 'a', date: '2026-10-01', author: 'mark@cloudbsd.org (Mark)' })]
        });
        expect(withEmail).toContain('<author>mark@cloudbsd.org (Mark)</author>');
        const bad = buildRssXml({
            config: { siteName: 'Site' },
            origin: 'https://blog.test',
            posts: [post({ slug: 'a', date: '2026-10-01', author: 'not-an-email' })]
        });
        expect(bad).not.toContain('<author>');
    });

    it('accepts a bare email and rejects malformed addresses', () => {
        const xmlFor = (author: string) =>
            buildRssXml({
                config: { siteName: 'Site' },
                origin: 'https://blog.test',
                posts: [post({ slug: 'a', date: '2026-10-01', author })]
            });
        expect(xmlFor('mark@cloudbsd.org')).toContain('<author>mark@cloudbsd.org</author>');
        expect(xmlFor('a.b+c@mail.example.com (A B)')).toContain('<author>');
        for (const bad of [
            'mark@cloudbsd',
            'mark@@cloudbsd.org',
            '@cloudbsd.org',
            'mark@cloudbsd.o',
            'mark@cloudbsd.org (Mark',
            'mark@cloudbsd.org ()',
            'mark@cloud bsd.org',
            'Mark <mark@cloudbsd.org>'
        ]) {
            expect(xmlFor(bad), bad).not.toContain('<author>');
        }
    });

    it(`limits the feed to ${RSS_ITEM_LIMIT} items`, () => {
        const posts = Array.from({ length: RSS_ITEM_LIMIT + 5 }, (_, i) =>
            post({
                slug: `p${i}`,
                date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
                title: `Post ${i}`
            })
        );
        const xml = buildRssXml({
            config: { siteName: 'S' },
            origin: 'http://localhost',
            posts
        });
        expect(xml.match(/<item>/g)).toHaveLength(RSS_ITEM_LIMIT);
    });
});

describe('rss: GET /rss.xml', () => {
    it('returns application/rss+xml with a channel', async () => {
        const res = await request(app).get('/rss.xml');
        expect(res.status).toBe(200);
        expect(String(res.headers['content-type'] || '')).toMatch(/application\/rss\+xml/);
        expect(res.text).toContain('<?xml version="1.0" encoding="UTF-8"?>');
        expect(res.text).toContain('<rss version="2.0"');
        expect(res.text).toContain('<channel>');
        expect(res.text).toContain('<generator>MDWeb</generator>');
        expect(res.text).toContain('rel="self" type="application/rss+xml"');
        // The header comes from the config the route reads, whatever it is on this machine.
        expect(String(res.headers['cache-control'])).toBe(feedCacheControl(loadConfig().siteUrl));
    });

    describe('with posts on disk', () => {
        const cfg = loadConfig();
        const dir = path.isAbsolute(cfg.postsDir) ? cfg.postsDir : path.resolve(path.dirname(configPath()), cfg.postsDir);
        const RUN = `${process.pid}-${Date.now().toString(36)}`;
        const names = { pub: `rss-pub-${RUN}`, draft: `rss-draft-${RUN}`, hide: `rss-hide-${RUN}`, off: `rss-off-${RUN}` };
        const body = (extra: string) => `---\ntitle: T ${RUN}\nsummary: S\ndate: 2099-01-01\n${extra}---\nbody\n`;

        // Only files this run created are ever removed.
        const created: string[] = [];
        const write = (name: string, extra: string) => {
            const file = path.join(dir, `${name}.md`);
            fs.writeFileSync(file, body(extra), { flag: 'wx' });
            created.push(file);
        };

        beforeAll(() => {
            fs.mkdirSync(dir, { recursive: true });
            write(names.pub, '');
            write(names.draft, 'draft: true\n');
            write(names.hide, 'hide: true\n');
            write(names.off, 'published: false\n');
        });
        afterAll(() => {
            for (const file of created) fs.rmSync(file, { force: true });
        });

        it('lists the public post and none of the draft, hidden or unpublished ones', async () => {
            const res = await request(app).get('/rss.xml');
            expect(res.status).toBe(200);
            expect(res.text).toContain(`/post/${names.pub}</link>`);
            for (const hidden of [names.draft, names.hide, names.off]) expect(res.text).not.toContain(hidden);
        });
    });
});

describe('rss: origin and caching rules', () => {
    const cfg = { siteName: 'S', siteUrl: '' as string | undefined };
    const feed = (over: Record<string, unknown>) => feedResponse({ config: cfg, posts: [], ...over });

    it('uses the Host header and is not shared-cacheable when no siteUrl is set', () => {
        const r = feed({ host: 'attacker.example' });
        expect(r.body).toContain('href="http://attacker.example/rss.xml"');
        expect(r.cacheControl).toBe('private, no-store');
    });

    it('keeps the configured origin whatever Host or forwarded scheme arrives, and may be cached', () => {
        const r = feedResponse({
            config: { siteName: 'S', siteUrl: 'https://blog.test' },
            posts: [],
            host: 'attacker.example',
            forwardedProto: 'http'
        });
        expect(r.body).toContain('href="https://blog.test/rss.xml"');
        expect(r.body).not.toContain('attacker.example');
        expect(r.cacheControl).toBe('public, no-cache');
    });

    it('treats a malformed siteUrl as not configured: Host-derived and private', () => {
        for (const bad of ['example.com', '/rss', 'ftp://x.test', 'https://u:p@x.test', 'https://x.test/path', 'https://x.test?q=1', 'javascript:alert(1)']) {
            expect(configuredOrigin(bad), bad).toBeNull();
            const r = feedResponse({ config: { siteName: 'S', siteUrl: bad }, posts: [], host: 'h.test' });
            expect(r.body, bad).toContain('href="http://h.test/rss.xml"');
            expect(r.cacheControl, bad).toBe('private, no-store');
        }
        expect(configuredOrigin('https://blog.test')).toBe('https://blog.test');
        expect(configuredOrigin('http://localhost:3000')).toBe('http://localhost:3000');
    });

    it('upgrades to https from the first entry of X-Forwarded-Proto, never downgrades', () => {
        expect(publicOrigin({ protocol: 'http', forwardedProto: 'https, http', host: 'a.test' })).toBe('https://a.test');
        expect(publicOrigin({ protocol: 'http', forwardedProto: 'http, https', host: 'a.test' })).toBe('http://a.test');
        expect(publicOrigin({ protocol: 'https', forwardedProto: 'http', host: 'a.test' })).toBe('https://a.test');
        for (const bad of ['ex"><b>.test', 'example.test:abc', 'example.test:99999', 'example.test:0', '-a.test', 'a..test', '.test', 'user@evil.test', 'a b.test', '', '999.999.999.999', 'example.123', '[:::]', '[ab]']) {
            expect(publicOrigin({ protocol: 'http', host: bad }), bad).toBe('http://localhost');
        }
        expect(publicOrigin({ protocol: 'https', host: 'blog.example.com.' })).toBe('https://blog.example.com.');
        expect(publicOrigin({ protocol: 'http', host: 'mdweb_blog:8080' })).toBe('http://mdweb_blog:8080');
        expect(publicOrigin({ protocol: 'http', host: 'blog.example.test:8080' })).toBe('http://blog.example.test:8080');
        expect(publicOrigin({ protocol: 'http', host: '[::1]:3000' })).toBe('http://[::1]:3000');
        expect(publicOrigin({ protocol: 'https', host: '203.0.113.7' })).toBe('https://203.0.113.7');
        expect(publicOrigin({})).toBe('http://localhost');
    });

    it('lets shared caches keep the feed only when the origin is configured', () => {
        expect(feedCacheControl('https://blog.test')).toBe('public, no-cache');
        expect(feedCacheControl('')).toBe('private, no-store');
        expect(feedCacheControl()).toBe('private, no-store');
    });
});

describe('rss: which posts appear', () => {
    it.each([
        [{ draft: true }, false],
        [{ draft: 'true' }, false],
        [{ hide: true }, false],
        [{ published: false }, false],
        [{ published: 'false' }, false],
        [{ published: 0 }, false],
        [{ published: true }, true],
        [{ draft: false }, true],
        [{ draft: 'yes' }, false],
        [{ draft: 'TRUE' }, false],
        [{ draft: ' On ' }, false],
        [{ hide: 'y' }, false],
        [{ draft: 'maybe' }, false],
        [{ published: 'no' }, false],
        [{ published: 'false ' }, false],
        [{ published: 'sometimes' }, false],
        [{ published: 'yes' }, true],
        [{ draft: 'no' }, true],
        [{ draft: '' }, true],
        [{}, true]
    ])('isFeedPost(%j) is %s', (extra, want) => {
        expect(isFeedPost(post({ slug: 'a', ...extra }))).toBe(want);
    });

    it('leaves hidden posts out of the document', () => {
        const xml = buildRssXml({
            config: { siteName: 'Site' },
            origin: 'https://blog.test',
            posts: [
                post({ slug: 'shown', date: '2026-10-01' }),
                post({ slug: 'secret', date: '2026-10-02', published: 'false' })
            ]
        });
        expect(xml).toContain('/post/shown');
        expect(xml).not.toContain('/post/secret');
    });
});

describe('rss: XML well-formedness', () => {
    it('drops characters XML 1.0 forbids', () => {
        expect(xmlEscape('a\u0000b\u0008c\u001fd\ufffee')).toBe('abcde');
        expect(xmlEscape({ a: 1 })).toBe('');
        expect(xmlEscape(null)).toBe('');
        expect(xmlEscape(42)).toBe('42');
        expect(xmlEscape('tab\there\nok')).toBe('tab\there\nok');
        const xml = buildRssXml({
            config: { siteName: 'Site\u0001' },
            origin: 'https://blog.test',
            posts: [post({ slug: 'a', title: 'T\u0000itle', date: '2026-10-01' })]
        });
        expect(xml).not.toContain('\u0000');
        expect(xml).not.toContain('\u0001');
        expect(xml).toContain('Title');
    });

    it('parses as XML with the expected channel and item nodes, for hostile text too', () => {
        const xml = buildRssXml({
            config: { siteName: 'S & <T>', siteTagline: '"quoted" <b>x</b>' },
            origin: 'https://blog.test',
            posts: [
                post({ slug: 'a', title: '<script>&amp;', date: '2026-10-01', summary: ']]> <![CDATA[ x', author: 'mark@cloudbsd.org (M)' }),
                post({ slug: 'b', title: 'B', date: '2026-09-01' })
            ]
        });
        const doc = new JSDOM(xml, { contentType: 'text/xml' }).window.document;
        expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
        expect(doc.documentElement.nodeName).toBe('rss');
        const channel = doc.getElementsByTagName('channel');
        expect(channel).toHaveLength(1);
        const items = doc.getElementsByTagName('item');
        expect(items).toHaveLength(2);
        expect(items[0].getElementsByTagName('title')[0].textContent).toBe('<script>&amp;');
        expect(items[0].getElementsByTagName('link')[0].textContent).toBe('https://blog.test/post/a');
    });

    it('twenty pathological summaries are processed in bounded time', () => {
        const posts = Array.from({ length: 20 }, (_, i) =>
            post({ slug: `p${i}`, date: `2026-01-${String(i + 1).padStart(2, '0')}`, summary: '[a]('.repeat(5000) })
        );
        const t0 = Date.now();
        buildRssXml({ config: { siteName: 'S' }, origin: 'https://blog.test', posts });
        expect(Date.now() - t0).toBeLessThan(5000);
    });
});

describe('rss: one reading of a date', () => {
    it('postDateMs refuses impossible calendar dates in every written form', () => {
        for (const bad of ['2026-02-30', '2026-02-30 12:00', '2026-02-30T12:00:00Z', '2026-2-30', '2025-02-29']) {
            expect(postDateMs(bad), bad).toBeNull();
            expect(rfc822Date(bad), bad).toBe('');
        }
        expect(postDateMs('2024-02-29')).not.toBeNull();
        expect(postDateMs(new Date('x'))).toBeNull();
        expect(postDateMs(undefined)).toBeNull();
    });

    it('an impossible date sorts last and cannot displace a real post', () => {
        const sorted = sortPostsForFeed([
            post({ slug: 'rolled', date: '2026-02-30' }),
            post({ slug: 'real', date: '2026-01-01' })
        ]);
        expect(sorted.map((p) => p.slug)).toEqual(['real', 'rolled']);
    });

    it('emits no lastBuildDate (no trustworthy edit time) and the same feed every time', () => {
        const args = {
            config: { siteName: 'S' },
            origin: 'https://blog.test',
            posts: [post({ slug: 'a', date: '2026-10-01' }), post({ slug: 'b', date: '2026-09-01' })]
        };
        const first = buildRssXml(args);
        expect(first).not.toContain('lastBuildDate');
        expect(buildRssXml(args)).toBe(first);
    });

    it('refuses free-form spellings that Date.parse would guess at or roll over', () => {
        for (const bad of ['02/30/2026', '0', 'February 30, 2026', 'Feb 30 2026', 'Oct 1, 2026', '2026-10-01 25:00', '2026-10-01T10:61', '2026-2-3', '2026-1-1', '2026-10-01T00:00:00+24:00', '2026-10-01T00:00:00+00:60', '2026-10-01T12:00:00+02:99', '2026-10-01T00:00+99:99']) {
            expect(postDateMs(bad), bad).toBeNull();
        }
    });

    it('reads ISO dates, times and zones', () => {
        expect(postDateMs('2026-10-01')).toBe(Date.UTC(2026, 9, 1));
        expect(postDateMs('2026-10-01T12:30:15Z')).toBe(Date.UTC(2026, 9, 1, 12, 30, 15));
        expect(postDateMs('2026-10-01 12:30')).toBe(Date.UTC(2026, 9, 1, 12, 30));
        expect(postDateMs('2026-10-01T12:00:00+02:00')).toBe(Date.UTC(2026, 9, 1, 10, 0, 0));
        expect(postDateMs('2026-10-01T12:00:00.250-0500')).toBe(Date.UTC(2026, 9, 1, 17, 0, 0, 250));
        expect(postDateMs('2026-10-01T12:00:00+02')).toBe(Date.UTC(2026, 9, 1, 10, 0, 0));
        expect(postDateMs('2026-10-01T00:00:00+23:59')).not.toBeNull();
        expect(postDateMs(new Date('2026-10-01T00:00:00Z'))).toBe(Date.UTC(2026, 9, 1));
    });

    it('refuses a date whose year would not have four digits after the zone shift', () => {
        expect(postDateMs('9999-12-31T23:30:00-01:00')).toBeNull();
        expect(postDateMs('0000-01-01T00:30:00+01:00')).toBeNull();
        expect(postDateMs(new Date(8.64e15))).toBeNull();
        expect(rfc822Date('9999-12-31T23:30:00-01:00')).toBe('');
        expect(postDateMs('9999-12-31T23:30:00Z')).not.toBeNull();
    });

    it('reads years below 100 and checks their leap days', () => {
        const at = (y: number, m: number, d: number) => {
            const t = new Date(0);
            t.setUTCFullYear(y, m, d);
            return t.getTime();
        };
        expect(postDateMs('0099-01-01')).toBe(at(99, 0, 1));
        expect(postDateMs('0096-02-29')).toBe(at(96, 1, 29));
        expect(postDateMs('0097-02-29')).toBeNull();
    });

    it('a post with an unreadable date stays in the feed, last, without a pubDate', () => {
        const xml = buildRssXml({
            config: { siteName: 'S' },
            origin: 'https://blog.test',
            posts: [post({ slug: 'odd', date: 'Feb 30 2026' }), post({ slug: 'real', date: '2026-01-01' })]
        });
        expect(xml.indexOf('/post/real')).toBeLessThan(xml.indexOf('/post/odd'));
        expect(xml.match(/<pubDate>/g)).toHaveLength(1);
    });
});

describe('rss: item links and authors', () => {
    const one = (p: Partial<PostMetadata> & { slug: string }) =>
        buildRssXml({ config: { siteName: 'S' }, origin: 'https://blog.test', posts: [post({ date: '2026-10-01', ...p })] });

    it('lists only posts the site serves at /post/<slug>', () => {
        const long = 'a'.repeat(121);
        const xml = buildRssXml({
            config: { siteName: 'S' },
            origin: 'https://blog.test',
            posts: ['ok_post-1', 'cats & dogs #1', 'with space', long, 'a/b', '', 'a'.repeat(120)].map((slug, i) =>
                post({ slug, date: `2026-10-${String(i + 1).padStart(2, '0')}` })
            )
        });
        const paths = [...xml.matchAll(/<link>https:\/\/blog\.test\/post\/([^<]*)<\/link>/g)].map((m) => m[1]);
        expect(paths.sort()).toEqual(['a'.repeat(120), 'ok_post-1']);
        for (const p of paths) expect(POST_SLUG_RE.test(p)).toBe(true);
    });

    it('the page route and the feed share one slug rule', () => {
        expect(postSlugOfPath('/post/ok_post-1')).toBe('ok_post-1');
        for (const bad of ['/post/a b', '/post/a%20b', '/post/' + 'a'.repeat(121), '/post/a/b', '/post/', '/other/x', '/post/a.b']) {
            expect(postSlugOfPath(bad), bad).toBeNull();
        }
    });

    it('drops unservable posts before the item limit, so they never use up a slot', () => {
        const posts = [post({ slug: 'bad slug', date: '2026-12-31' })];
        for (let i = 1; i <= RSS_ITEM_LIMIT; i++) posts.push(post({ slug: `p${i}`, date: `2026-01-${String(i).padStart(2, '0')}` }));
        const xml = buildRssXml({ config: { siteName: 'S' }, origin: 'https://blog.test', posts });
        expect(xml.match(/<item>/g)).toHaveLength(RSS_ITEM_LIMIT);
        expect(xml).not.toContain('bad');
    });

    it('accepts an email, with or without one "(name)", and nothing trailing', () => {
        expect(one({ slug: 'a', author: 'mark@cloudbsd.org' })).toContain('<author>mark@cloudbsd.org</author>');
        expect(one({ slug: 'a', author: 'first.last+tag@mail.example.co.uk' })).toContain('<author>first.last+tag@mail.example.co.uk</author>');
        expect(one({ slug: 'a', author: 'mark@cloudbsd.org (Mark L)' })).toContain('<author>mark@cloudbsd.org (Mark L)</author>');
        for (const bad of ['mark@cloudbsd.org (Mark) trailing)', 'mark@cloudbsd.org (a) (b)', 'mark@cloudbsd.org ()', 'mark@cloudbsd.org x', '(Mark)', 'a..b@example.com', '.a@example.com', 'a.@example.com', 'a@-x.example.com', 'a@x..com', 'a@x.c']) {
            expect(one({ slug: 'a', author: bad }), bad).not.toContain('<author>');
        }
    });
});

describe('rss: descriptions are plain text', () => {
    it('removes HTML tags from a summary and from the tagline', () => {
        const xml = buildRssXml({
            config: { siteName: 'S', siteTagline: 'Tag <script>alert(1)</script>line' },
            origin: 'https://blog.test',
            posts: [post({ slug: 'a', date: '2026-10-01', summary: '<img src=x onerror="alert(1)">Hello <b>there</b> <i' })]
        });
        const decoded = xml.replace(/&lt;/g, '<').replace(/&gt;/g, '>');
        expect(decoded).not.toMatch(/<(img|script|b|i)[\s>]/i);
        expect(decoded).not.toContain('onerror');
        expect(xml).toContain('Hello there');
        expect(xml).toContain('Tag alert(1)line');
    });

    it('turns break tags into spaces and keeps Markdown autolinks', () => {
        const xml = buildRssXml({
            config: { siteName: 'S' },
            origin: 'https://blog.test',
            posts: [
                post({ slug: 'a', date: '2026-10-01', summary: 'First line<br>Second line<p>Third</p>' }),
                post({ slug: 'b', date: '2026-09-01', summary: 'See <https://example.com/x> now' }),
                post({ slug: 'c', date: '2026-08-01', summary: 'Contact <support@example.com> now' }),
                post({ slug: 'd', date: '2026-07-01', summary: 'First part<hr>Second part<section>Third</section>' })
            ]
        });
        expect(xml).toContain('<description>First line Second line Third</description>');
        expect(xml).toContain('<description>See https://example.com/x now</description>');
        expect(xml).toContain('<description>Contact support@example.com now</description>');
        expect(xml).toContain('<description>First part Second part Third</description>');
    });

    it('keeps angle brackets that are ordinary text, escaped', () => {
        const xml = buildRssXml({
            config: { siteName: 'S', siteTagline: '1 > 0' },
            origin: 'https://blog.test',
            posts: [
                post({ slug: 'a', date: '2026-10-01', summary: 'Memory usage < 512 MB > threshold' }),
                post({ slug: 'b', date: '2026-09-01', summary: 'x < y > z and <b>bold</b>' })
            ]
        });
        expect(xml).toContain('<description>1 &gt; 0</description>');
        expect(xml).toContain('Memory usage &lt; 512 MB &gt; threshold');
        expect(xml).toContain('x &lt; y &gt; z and bold');
    });
});
