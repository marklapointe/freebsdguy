/**
 * server/lib/og-meta.ts
 *
 * Server-side Open Graph / Twitter card rendering for the SPA catch-all.
 *
 * The SPA is a single-page React app, so social networks and link previews
 * (Discord, Slack, Twitter, …) only see index.html. This module turns that
 * static shell into a per-request prerender: it resolves the post for a
 * /post/:slug path (or falls back to website metadata for the home route),
 * builds a flat list of <meta>/<link> tags, escapes everything, and injects
 * them into the HTML shell.
 *
 * Everything here is intentionally side-effect free and pure so it can be
 * unit tested without a request / file system.
 */

import type { Post } from './posts.ts';

export interface MetaConfig {
    siteName: string;
    /** Optional secondary tagline shown as the website description. */
    siteTagline?: string;
    /** Default share image used for the home page and as a post fallback. */
    shareImage?: string;
}

export interface MetaArgs {
    config: MetaConfig;
    /** Origin of the request, already resolved (http(s)://host[:port]). */
    origin: string;
    /** Request path, e.g. '/' or '/post/hello-world'. */
    path: string;
    /** Post being viewed, or null for the home page. */
    post: Post | null;
    /** True when the request path resolves to a post. */
    isPost: boolean;
}

/** Ordered list of HTML meta/link tag strings. */
export interface MetaTags {
    title: string;
    meta: string[];
    /** Optional CSS custom properties merged into #mdweb-critical (FOUC). */
    criticalVars?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Escaping / sanitising helpers
// ---------------------------------------------------------------------------

/**
 * HTML-escape a string so it is safe inside a `content="…"` or attribute
 * value. Ampersand is escaped FIRST to avoid double-escaping the output of
 * the later substitutions.
 */
export function htmlEscape(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Images ![alt](url) and links [text](url) -> keep the visible text only.
 * Plain scanning, not a regular expression: the pattern backtracks badly on
 * long runs of unmatched brackets.
 */
function stripMarkdownLinks(s: string): string {
    const nextOpen = indexFinder(s, '[');
    const nextClose = indexFinder(s, ']');
    const parenEnd = matchParens(s);
    let out = '';
    let i = 0;
    for (;;) {
        const open = nextOpen(i);
        if (open === -1) break;
        const close = nextClose(open + 1);
        // No ']' left, so no link can follow.
        if (close === -1) break;
        const endParen = s[close + 1] === '(' ? parenEnd[close + 1] : -1;
        if (endParen === -1) {
            // Not a link: keep everything up to and including this bracket.
            out += s.slice(i, open + 1);
            i = open + 1;
            continue;
        }
        const start = open > i && s[open - 1] === '!' ? open - 1 : open;
        out += s.slice(i, start) + s.slice(open + 1, close);
        i = endParen + 1;
    }
    return out + s.slice(i);
}

/**
 * For every "(" the index of the ")" that closes it, or -1, in one pass over the
 * text (escape-aware: a backslash protects the next character). Looking up a
 * link destination is then constant time, so the scan stays linear.
 */
function matchParens(s: string): Int32Array {
    const end = new Int32Array(s.length).fill(-1);
    const open: number[] = [];
    for (let j = 0; j < s.length; j++) {
        const ch = s[j];
        if (ch === '\\') j++;
        else if (ch === '(') open.push(j);
        else if (ch === ')' && open.length) end[open.pop() as number] = j;
    }
    return end;
}

/**
 * Finder for the next `ch` at or after a position. Callers only ask for
 * positions that never go backwards, so each result is remembered while it is
 * still ahead and a miss is final: the whole scan stays linear.
 */
function indexFinder(s: string, ch: string): (from: number) => number {
    let at = -2;
    let asked = 0;
    return (from) => {
        // Going backwards invalidates what was remembered.
        if (from < asked) at = -2;
        asked = from;
        if (at === -1) return -1;
        if (at < from) at = s.indexOf(ch, from);
        return at;
    };
}

const MAX_NESTING = 3;
const MAX_LIST_ITEMS = 50;
const MAX_META_TEXT = 20_000;
/** Larger integers are not rendered: turning one into a string costs more than the text budget. */
const BIGINT_LIMIT = BigInt(10) ** BigInt(MAX_META_TEXT / 2);

/** Characters of text still allowed; shared by one scalarText walk. */
interface TextBudget {
    left: number;
}

/** Text of a string, number, boolean or valid date, cut to the budget; null for anything else. */
function leafText(v: unknown, budget: TextBudget): string | null {
    let text: string | null = null;
    if (typeof v === 'string') text = v;
    else if (typeof v === 'number' || typeof v === 'boolean') text = String(v);
    else if (typeof v === 'bigint') text = v > -BIGINT_LIMIT && v < BIGINT_LIMIT ? String(v) : '';
    else if (v instanceof Date) text = Number.isNaN(v.getTime()) ? '' : v.toISOString();
    if (text === null) return null;
    const cut = text.slice(0, Math.max(0, budget.left));
    budget.left -= cut.length;
    return cut;
}

/**
 * Text of a scalar, a date, or a short list of those. Plain objects are empty,
 * never "[object Object]". Nesting, list length and the total characters read
 * are all bounded, so a cyclic, wide or huge value cannot run away: the walk
 * stops as soon as the budget is spent, before anything large is built.
 */
function walkText(v: unknown, budget: TextBudget, depth: number): string {
    const leaf = leafText(v, budget);
    if (leaf !== null) return leaf;
    if (!Array.isArray(v) || depth >= MAX_NESTING) return '';
    const parts: string[] = [];
    for (const item of v.slice(0, MAX_LIST_ITEMS)) {
        if (budget.left <= 0) break;
        parts.push(walkText(item, budget, depth + 1));
        budget.left -= 1; // the joining comma
    }
    return parts.join(',');
}

function scalarText(v: unknown): string {
    return walkText(v, { left: MAX_META_TEXT }, 0);
}

/**
 * Strip Markdown-ish markup (bold/italic/code fences, link and image
 * syntax) and collapse whitespace (including newlines) into single spaces.
 * Angle brackets and quotes are preserved: callers HTML-escape afterwards.
 */
export function stripMarkdownish(text: unknown): string {
    let s = stripMarkdownLinks(scalarText(text));
    // Emphasis / code fences.
    s = s.replace(/(\*\*|__|\*|_|`)/g, '');
    // Collapse runs of whitespace (including \n) into a single space.
    s = s.replace(/\s+/g, ' ');
    return s.trim();
}

/** Trim to `max` characters, adding no ellipsis (callers build descriptions). */
export function truncate(text: unknown, max: number): string {
    const s = String(text ?? '');
    const cps = [...s]; // code points: never split an emoji or surrogate pair
    return cps.length > max ? cps.slice(0, max).join('') : s;
}

/**
 * The configured public origin, or null when siteUrl is missing or is not a bare
 * http(s) origin (no credentials, path, query or fragment). The config loader
 * checks this on save; checking again here covers a hand-edited file.
 */
export function configuredOrigin(siteUrl: unknown): string | null {
    if (typeof siteUrl !== 'string' || !siteUrl) return null;
    let u: URL;
    try {
        u = new URL(siteUrl);
    } catch {
        return null;
    }
    const bare = u.pathname === '/' && !u.search && !u.hash && !u.username && !u.password;
    return (u.protocol === 'https:' || u.protocol === 'http:') && bare && u.host ? u.origin : null;
}

const HOST_PORT_RE = /^([^:[\]]+|\[[0-9A-Fa-f:.]{2,45}\])(?::(\d{1,5}))?$/;
const HOST_LABEL_RE = /^\w(?:[\w-]{0,61}\w)?$/;

/** A Host header worth publishing: a DNS name or IPv4 address, or a bracketed IPv6 address, with an optional port 1-65535. */
function isPublishableHost(host: string): boolean {
    const m = HOST_PORT_RE.exec(host);
    if (!m || host.length > 260) return false;
    if (m[2] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > 65535)) return false;
    const shaped = m[1].startsWith('[') || m[1].replace(/\.$/, '').split('.').every((label) => HOST_LABEL_RE.test(label));
    // The URL parser has the last word: 999.999.999.999, example.123 and [ab] look fine but are not hosts.
    return shaped && URL.canParse(`http://${host}`);
}

/**
 * The origin that published absolute URLs (og:url, canonical, the feed) point at.
 * The configured siteUrl wins. Otherwise: the request's scheme plus the Host
 * header nginx set for the matched vhost when it is a well-formed host (else
 * localhost, never a half-valid URL). Never
 * X-Forwarded-Host (link poisoning). X-Forwarded-Proto may only upgrade the
 * scheme to https, reading the first entry of a proxy chain ("https, http"),
 * because the jail's nginx reaches node on the jail IP, where trust proxy
 * 'loopback' never matches.
 */
export function publicOrigin(args: { siteUrl?: string; protocol?: string; forwardedProto?: string; host?: string }): string {
    const configured = configuredOrigin(args.siteUrl);
    if (configured) return configured;
    const forwarded = String(args.forwardedProto || '').split(',')[0].trim().toLowerCase();
    const scheme = args.protocol === 'https' || forwarded === 'https' ? 'https' : 'http';
    const host = args.host && isPublishableHost(args.host) ? args.host : 'localhost';
    return `${scheme}://${host}`;
}

/**
 * Turn a possibly-relative URL into an absolute one for the given origin.
 * Absolute URLs (http(s)://, //host, data:) are returned untouched.
 */
export function resolveShareUrl(url: string, origin: string): string {
    if (!url) return url;
    // Absolute / protocol-relative / data: — already safe to ship verbatim.
    if (/^(https?:)?\/\//i.test(url) || /^data:/i.test(url)) return url;

    if (!origin) {
        return url.startsWith('/') ? url : `/${url}`;
    }
    const base = origin.endsWith('/') ? origin.slice(0, -1) : origin;
    return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
}

// ---------------------------------------------------------------------------
// Meta tag builder
// ---------------------------------------------------------------------------

const TWITTER_CARD = 'summary_large_image';

/**
 * gray-matter turns unquoted YAML dates into Date objects. Returns '' for invalid
 * or impossible dates; a valid YYYY-MM-DD is kept as written; anything else is
 * normalized to UTC ISO 8601 (toISOString).
 */
function isoDate(d: unknown): string {
    if (d instanceof Date) return isNaN(d.getTime()) ? '' : d.toISOString();
    const str = String(d ?? '').trim();
    const t = new Date(str);
    if (!str || isNaN(t.getTime())) return '';
    // JS rolls impossible days over (2026-02-30 -> Mar 2): reject when the calendar part does not round-trip.
    const ymd = /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(str);
    if (ymd) {
        const day = new Date(`${ymd[1]}T00:00:00Z`);
        if (isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== ymd[1]) return '';
        if (str === ymd[1]) return str;
    }
    return t.toISOString();
}

function descriptionContent(post: Post | null, isPost: boolean, config: MetaConfig): string {
    const source = (isPost && post && post.summary) || config.siteTagline || config.siteName || '';
    return htmlEscape(truncate(stripMarkdownish(source), 200));
}

function imageContent(args: MetaArgs): string {
    const isPost = args.isPost && !!args.post;
    const rawImage = isPost
        ? (args.post!.image as string | undefined) || args.config.shareImage
        : args.config.shareImage;
    // Post front matter is author-controlled: only http(s) absolute or site-relative paths.
    const safe = (u: unknown): string =>
        typeof u === 'string' && (/^https?:\/\/[^/]/i.test(u) || (/^\/(?!\/)/.test(u)) || /^[A-Za-z0-9._-][^:]*$/.test(u)) ? u : '';
    const chosen = safe(rawImage) || safe(args.config.shareImage);
    return chosen ? htmlEscape(resolveShareUrl(chosen, args.origin)) : '';
}

/**
 * Build the per-request meta tag set. Returns the display title plus a flat
 * array of HTML `<meta>`/`<link>` strings (already escaped).
 */
export function buildMetaTags(args: MetaArgs): MetaTags {
    const { config } = args;
    const isPost = args.isPost && !!args.post;
    const post = args.post;

    const ogUrl = resolveShareUrl(args.path || '/', args.origin);
    const contentImage = imageContent(args);

    // A page must always have a title to display in previews.
    const title = isPost ? (post?.title || ogUrl) : config.siteName || ogUrl;

    const tags: string[] = [];
    tags.push(`<meta property="og:site_name" content="${htmlEscape(config.siteName || '')}">`);
    tags.push(`<meta property="og:url" content="${htmlEscape(ogUrl)}">`);

    if (isPost) {
        const postTitle = htmlEscape(post!.title || '');
        tags.push('<meta property="og:type" content="article">');
        tags.push(`<meta property="og:title" content="${postTitle}">`);
        tags.push(`<meta property="og:description" content="${descriptionContent(post, true, config)}">`);
        const published = isoDate(post?.date);
        if (published) {
            tags.push(`<meta property="article:published_time" content="${htmlEscape(published)}">`);
        }
        if (contentImage) {
            tags.push(`<meta property="og:image" content="${contentImage}">`);
            tags.push(`<meta name="twitter:image" content="${contentImage}">`);
        }
    } else {
        tags.push('<meta property="og:type" content="website">');
        tags.push(`<meta property="og:title" content="${htmlEscape(title)}">`);
        tags.push(`<meta property="og:description" content="${descriptionContent(post, false, config)}">`);
        if (contentImage) {
            tags.push(`<meta property="og:image" content="${contentImage}">`);
            tags.push(`<meta name="twitter:image" content="${contentImage}">`);
        }
    }

    // No image: a large-image card would render empty, so fall back to "summary".
    tags.push(`<meta name="twitter:card" content="${contentImage ? TWITTER_CARD : 'summary'}">`);
    tags.push(`<meta name="twitter:title" content="${htmlEscape(isPost ? post!.title || '' : title)}">`);
    tags.push(`<meta name="twitter:description" content="${descriptionContent(post, isPost, config)}">`);
    tags.push(`<meta name="description" content="${descriptionContent(post, isPost, config)}">`);
    tags.push(`<link rel="canonical" href="${htmlEscape(ogUrl)}">`);
    const feedHref = htmlEscape(resolveShareUrl('/rss.xml', args.origin));
    const feedTitle = htmlEscape((config.siteName || 'MDWeb') + ' RSS feed');
    tags.push(`<link rel="alternate" type="application/rss+xml" title="${feedTitle}" href="${feedHref}">`);

    return { title: htmlEscape(title), meta: tags };
}

// ---------------------------------------------------------------------------
// Injection into the SPA shell
// ---------------------------------------------------------------------------

/**
 * Inject a meta tag set into an HTML shell: replace the <title>, append the
 * meta/link tags inside <head>, and — if the document has no <head> at all —
 * synthesise one. The title (and everything already in `meta`) is assumed to
 * be HTML-escaped, so we only need to swap the text content of <title>.
 */
export function injectMeta(html: string, tags: MetaTags): string {
    const { title, meta, criticalVars } = tags;
    const body = typeof html === 'string' ? html : '';
    const metaHtml = meta.join('\n');

    // 1) Replace the <title>…</title> text.
    let out = body.replace(
        /<title[^>]*>[\s\S]*?<\/title>/i,
        () => `<title>${title}</title>`
    );

    // 2) Make sure there is a <title> element (defensive: some shells omit it).
    if (!/<title[^>]*>[\s\S]*<\/title>/i.test(out)) {
        out = out.replace(/<(?:head|body|html[^>]*)>/i, (m) => `${m}\n<title>${title}</title>`);
    }

    // 3) Insert meta tags into <head>.
    if (/<head[\s>]/i.test(out)) {
        out = out.replace(/<\/head>/i, () => `${metaHtml}\n</head>`);
    } else {
        // No <head>: synthesise one right before <body> (or the document top).
        out = out.replace(
            /<body([\s>])/i,
            (_m, c) => `<head>\n${metaHtml}\n</head>\n<body${c}`
        );
        if (!/<body[\s>]/i.test(out)) {
            out = `<head>\n${metaHtml}\n</head>\n${out}`;
        }
    }

    // 4) FOUC: merge pack-critical CSS vars into #mdweb-critical when provided.
    if (criticalVars && Object.keys(criticalVars).length) {
        const decls = Object.entries(criticalVars)
            .filter(([k, v]) =>
                /^--[a-z0-9-]+$/i.test(k)
                && typeof v === 'string'
                && /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v))
            .map(([k, v]) => `${k}:${v}`)
            .join(';');
        if (decls) {
            const block = `html{${decls}}`;
            if (/id=["']mdweb-critical["'][^>]*>[\s\S]*?<\/style>/i.test(out)) {
                out = out.replace(
                    /(id=["']mdweb-critical["'][^>]*>)([\s\S]*?)(<\/style>)/i,
                    (_m, open, body, close) => `${open}${body}${block}${close}`
                );
            } else if (/<head[\s>]/i.test(out)) {
                out = out.replace(/<head([\s>])/i, (_m, c) => `<head${c}\n<style id="mdweb-critical">${block}</style>`);
            }
        }
    }

    return out;
}