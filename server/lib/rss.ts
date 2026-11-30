/**
 * server/lib/rss.ts
 *
 * Pure RSS 2.0 feed builder. Side-effect free so it can be unit-tested
 * without Express or the filesystem.
 */

import type { PostMetadata } from './posts.ts';
import { configuredOrigin, htmlEscape, publicOrigin, resolveShareUrl, stripMarkdownish } from './og-meta.ts';

export const RSS_ITEM_LIMIT = 20;

/** The slugs the /post/:slug page route serves; the feed links only to these. */
export const POST_SLUG_RE = /^[A-Za-z0-9_-]{1,120}$/;

/** The slug of a /post/<slug> request path the site serves, else null. */
export function postSlugOfPath(path: string): string | null {
    const m = /^\/post\/([^/]+)$/.exec(path);
    return m && POST_SLUG_RE.test(m[1]) ? m[1] : null;
}

export interface RssConfig {
    siteName: string;
    siteTagline?: string;
}

export interface RssArgs {
    config: RssConfig;
    /** Public origin already resolved (http(s)://host[:port], no trailing slash preferred). */
    origin: string;
    posts: PostMetadata[];
}

/** True for a code point XML 1.0 allows in a document. */
function xmlLegal(cp: number): boolean {
    return (
        cp === 0x9 ||
        cp === 0xa ||
        cp === 0xd ||
        (cp >= 0x20 && cp <= 0xd7ff) ||
        (cp >= 0xe000 && cp <= 0xfffd) ||
        (cp >= 0x10000 && cp <= 0x10ffff)
    );
}

/**
 * XML-escape text content / attribute values (same rules as HTML attribute
 * escape) after dropping characters XML 1.0 forbids, so one stray control
 * character in a title cannot make the whole feed unparseable.
 */
export function xmlEscape(value: unknown): string {
    let text = '';
    if (typeof value === 'string') text = value;
    else if (typeof value === 'number' || typeof value === 'boolean') text = String(value);
    let clean = '';
    for (const ch of text) {
        if (xmlLegal(ch.codePointAt(0) as number)) clean += ch;
    }
    return htmlEscape(clean);
}

type Flag = 'unset' | 'true' | 'false' | 'unknown';

const TRUE_WORDS = new Set(['true', '1', 'yes', 'y', 'on']);
const FALSE_WORDS = new Set(['false', '0', 'no', 'n', 'off']);

/** Read a frontmatter flag: absent/empty, a known true or false spelling, or something unrecognized. */
function flagOf(v: unknown): Flag {
    if (v === undefined || v === null) return 'unset';
    if (v === true || v === 1) return 'true';
    if (v === false || v === 0) return 'false';
    if (typeof v !== 'string') return 'unknown';
    const w = v.trim().toLowerCase();
    if (!w) return 'unset';
    if (TRUE_WORDS.has(w)) return 'true';
    if (FALSE_WORDS.has(w)) return 'false';
    return 'unknown';
}

/**
 * A post that is a draft, hidden or unpublished never appears in the feed. The
 * feed fails closed: a draft/hide/published value it does not recognize hides
 * the post rather than publishing it.
 */
export function isFeedPost(post: PostMetadata): boolean {
    const draft = flagOf(post.draft);
    const hide = flagOf(post.hide);
    const published = flagOf(post.published);
    if (draft === 'true' || draft === 'unknown') return false;
    if (hide === 'true' || hide === 'unknown') return false;
    return published === 'unset' || published === 'true';
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](.+))?$/;
const ISO_TIME = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/;
const ISO_ZONE_END = /(Z|[+-]\d{2}(?::?\d{2})?)$/;

/** Offset of an ISO zone suffix in minutes ("Z" or none is 0); null when the offset is not real (up to +/-23:59). */
function zoneMinutes(zone: string | undefined): number | null {
    if (!zone || zone === 'Z') return 0;
    const digits = zone.slice(1).replace(':', '');
    const [hours, mins] = [Number(digits.slice(0, 2)), Number(digits.slice(2) || 0)];
    if (hours > 23 || mins > 59) return null;
    return (zone.startsWith('-') ? -1 : 1) * (hours * 60 + mins);
}

/**
 * One reading of a post date for both ordering and formatting: milliseconds since
 * the epoch, or null when the value is missing or is not a real date.
 *
 * Strict on purpose: a Date object, or text in ISO form (YYYY-MM-DD, optionally
 * followed by a time and a zone Z, +HH, +HHMM or +HH:MM; no zone means UTC). Every field is checked, so
 * 2026-02-30 is not rolled into March. Free-form spellings ("Feb 30, 2026",
 * "02/30/2026", "0") that Date.parse would guess at, or roll over, are refused:
 * such a post still appears in the feed, last and without a pubDate.
 */
export function postDateMs(d: unknown): number | null {
    if (d instanceof Date) return inRfcYears(d.getTime());
    const dm = typeof d === 'string' ? ISO_DATE.exec(d.trim()) : null;
    if (!dm) return null;
    const [y, mo, day] = [Number(dm[1]), Number(dm[2]), Number(dm[3])];
    // setUTCFullYear, not Date.UTC: Date.UTC maps years 0-99 to 1900-1999.
    const midnight = new Date(0);
    midnight.setUTCFullYear(y, mo - 1, day);
    if (midnight.getUTCFullYear() !== y || midnight.getUTCMonth() !== mo - 1 || midnight.getUTCDate() !== day) return null;
    const time = dm[4] === undefined ? { ms: 0 } : clockMs(dm[4]);
    if (time === null) return null;
    return inRfcYears(midnight.getTime() + time.ms);
}

/** The timestamp, or null when it is not a real date or its year is not four digits (RFC 822). */
function inRfcYears(t: number): number | null {
    if (Number.isNaN(t)) return null;
    const year = new Date(t).getUTCFullYear();
    return year >= 0 && year <= 9999 ? t : null;
}

/**
 * Milliseconds past midnight UTC for "hh:mm[:ss[.fff]]" with an optional zone
 * suffix (the zone shifts the result), or null when it is not a real time.
 */
function clockMs(text: string): { ms: number } | null {
    // Split a trailing zone off first, then read the clock from what is left.
    const zone = ISO_ZONE_END.exec(text)?.[1];
    const tm = ISO_TIME.exec(text.slice(0, text.length - (zone?.length ?? 0)).trimEnd());
    if (!tm) return null;
    const [h, mi, sec] = [Number(tm[1]), Number(tm[2]), Number(tm[3] ?? 0)];
    if (h > 23 || mi > 59 || sec > 59) return null;
    const frac = Number((tm[4] ?? '0').slice(0, 3).padEnd(3, '0'));
    const offset = zoneMinutes(zone);
    return offset === null ? null : { ms: ((h * 60 + mi) * 60 + sec) * 1000 + frac - offset * 60_000 };
}

/**
 * RFC 822 / RFC 1123 date for RSS &lt;pubDate&gt; / &lt;lastBuildDate&gt;.
 * Returns '' when the input does not parse to a real date.
 */
export function rfc822Date(d: unknown): string {
    const t = postDateMs(d);
    return t === null ? '' : new Date(t).toUTCString();
}

/** Tags that end a line or a block: they become a space so the words around them stay apart. */
const BREAK_TAGS = new Set([
    'br', 'hr', 'p', 'div', 'li', 'ul', 'ol', 'dl', 'dt', 'dd', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hgroup',
    'tr', 'td', 'th', 'table', 'thead', 'tbody', 'tfoot', 'blockquote', 'pre', 'address', 'section',
    'article', 'aside', 'nav', 'main', 'header', 'footer', 'figure', 'figcaption'
]);

/** True for the inside of a line or block tag: "br", "/p", "br/", "div class=x". */
function isBreakTag(inner: string): boolean {
    const name = /^\/?([A-Za-z][A-Za-z0-9]*)/.exec(inner);
    return name !== null && BREAK_TAGS.has(name[1].toLowerCase());
}

/** A Markdown email autolink <user@example.com>: one "@", a dotted domain, no spaces or brackets. */
function isEmailAutolink(inner: string): boolean {
    const at = inner.indexOf('@');
    if (at < 1 || at !== inner.lastIndexOf('@') || /[\s<>]/.test(inner)) return false;
    const domain = inner.slice(at + 1);
    return domain.includes('.') && !domain.startsWith('.') && !domain.endsWith('.');
}

/** What replaces the markup between "<" and ">": an autolink (web or email) keeps its address, a break becomes a space. */
function tagText(inner: string): string {
    if (/^https?:\/\/\S+$/i.test(inner) || isEmailAutolink(inner)) return inner;
    return isBreakTag(inner) ? ' ' : '';
}

/**
 * Drop HTML tags (a "<" followed by a letter, "/", "!" or "?", up to the next
 * ">"): feed descriptions are plain text. A Markdown autolink <https://x> keeps
 * its address, and a line or block tag (<br>, <p>, ...) becomes a space. Any
 * other "<" or ">" is ordinary text ("1 < 2", "a > b") and stays; xmlEscape
 * encodes it afterwards.
 */
function dropTags(s: string): string {
    const tagStart = /<[A-Za-z/!?]/g;
    let out = '';
    let i = 0;
    for (;;) {
        tagStart.lastIndex = i;
        const found = tagStart.exec(s);
        if (!found) return out + s.slice(i);
        const close = s.indexOf('>', found.index + 1);
        out += s.slice(i, found.index);
        // An unterminated tag: keep the text, lose the bracket.
        if (close === -1) return out + s.slice(found.index + 1);
        out += tagText(s.slice(found.index + 1, close));
        i = close + 1;
    }
}

function feedText(raw: unknown): string {
    return xmlEscape(dropTags(stripMarkdownish(raw)).replace(/\s+/g, ' ').trim());
}

function channelDescription(config: RssConfig): string {
    return feedText(config.siteTagline || config.siteName || '');
}

function itemDescription(summary: unknown): string {
    return feedText(summary);
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const ATOM_CHARS = `${LETTERS}0123456789!#$%&'*+/=?^_\`{|}~-`;
const LABEL_CHARS = `${LETTERS}0123456789-`;

/** Dot-separated, non-empty parts made only of `chars` (no leading, trailing or doubled dot). */
function dottedParts(text: string, chars: string, edge: (part: string) => boolean): boolean {
    return text.split('.').every((part) => part.length > 0 && [...part].every((ch) => chars.includes(ch)) && edge(part));
}

/** user@host.tld: a dot-atom local part, then a dotted host whose last label is two or more letters. */
function isPlainEmail(addr: string): boolean {
    const at = addr.indexOf('@');
    if (at < 1 || at !== addr.lastIndexOf('@')) return false;
    const host = addr.slice(at + 1);
    const tld = host.slice(host.lastIndexOf('.') + 1);
    if (!host.includes('.') || tld.length < 2 || ![...tld].every((ch) => LETTERS.includes(ch))) return false;
    const label = (part: string) => !part.startsWith('-') && !part.endsWith('-');
    return dottedParts(addr.slice(0, at), ATOM_CHARS, () => true) && dottedParts(host, LABEL_CHARS, label);
}

/**
 * RSS 2.0 <author> is an RFC 822 email, optionally followed by one "(name)".
 * The whole value must fit; a display name alone, or anything trailing the
 * closing parenthesis, is omitted: we do not invent an address.
 */
function itemAuthor(author: unknown): string {
    if (typeof author !== 'string') return '';
    const s = author.trim();
    const m = /^(\S+)(?: \(([^()]+)\))?$/.exec(s);
    if (!m || !isPlainEmail(m[1])) return '';
    return `\n      <author>${xmlEscape(s)}</author>`;
}

/** A feed item must link to a page the server actually serves. */
function hasPostPage(post: PostMetadata): boolean {
    return POST_SLUG_RE.test(String(post.slug || ''));
}

/**
 * Sort by date descending only (ignore pin). Invalid/missing dates sort last.
 */
export function sortPostsForFeed(posts: PostMetadata[]): PostMetadata[] {
    const stamped = posts.map((post) => ({ post, t: postDateMs(post.date) }));
    stamped.sort((a, b) => {
        if (a.t !== null && b.t !== null) return b.t - a.t;
        if (a.t !== null) return -1;
        if (b.t !== null) return 1;
        return 0;
    });
    return stamped.map((x) => x.post);
}

/**
 * Shared caches may keep the feed only when its absolute URLs come from the
 * configured siteUrl, and then only with revalidation (no-cache, plus the ETag
 * Express adds): a post that becomes a draft or hidden must leave the feed at the
 * next request, not after a freshness window. With a Host-derived origin a cache
 * that ignores Vary could serve one host's URLs to another, so nothing is kept.
 */
export function feedCacheControl(siteUrl?: string): string {
    return configuredOrigin(siteUrl) ? 'public, no-cache' : 'private, no-store';
}

export interface FeedRequest {
    config: RssConfig & { siteUrl?: string };
    posts: PostMetadata[];
    protocol?: string;
    forwardedProto?: string;
    host?: string;
}

/** Body and Cache-Control for GET /rss.xml; the route only sets headers and sends. */
export function feedResponse(req: FeedRequest): { body: string; cacheControl: string } {
    const origin = publicOrigin({
        siteUrl: req.config.siteUrl,
        protocol: req.protocol,
        forwardedProto: req.forwardedProto,
        host: req.host
    });
    return {
        body: buildRssXml({ config: req.config, origin, posts: req.posts }),
        cacheControl: feedCacheControl(req.config.siteUrl)
    };
}

/**
 * Build a complete RSS 2.0 document (UTF-8 XML declaration included).
 */
export function buildRssXml(args: RssArgs): string {
    const origin = (args.origin || '').replace(/\/$/, '');
    const siteName = xmlEscape(args.config.siteName || 'MDWeb');
    const home = xmlEscape(resolveShareUrl('/', origin) || `${origin}/`);
    const selfHref = xmlEscape(resolveShareUrl('/rss.xml', origin) || `${origin}/rss.xml`);
    const description = channelDescription(args.config);
    const feedPosts = sortPostsForFeed(args.posts).filter(isFeedPost).filter(hasPostPage);
    // No lastBuildDate: it is optional, and the feed has no trustworthy edit time (a post's
    // date is when it was published, not when its summary last changed). Readers use the
    // items' pubDate and guid.

    const items = feedPosts
        .slice(0, RSS_ITEM_LIMIT)
        .map(post => {
            const slug = String(post.slug);
            const linkPath = `/post/${slug}`;
            const link = xmlEscape(resolveShareUrl(linkPath, origin));
            const title = xmlEscape(post.title || slug || 'Untitled');
            const desc = itemDescription(post.summary);
            const pub = rfc822Date(post.date);
            const author = itemAuthor(post.author);
            const pubDate = pub ? `\n      <pubDate>${xmlEscape(pub)}</pubDate>` : '';
            return `    <item>
      <title>${title}</title>
      <link>${link}</link>
      <guid isPermaLink="true">${link}</guid>
      <description>${desc}</description>${pubDate}${author}
    </item>`;
        })
        .join('\n');

    return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${siteName}</title>
    <link>${home}</link>
    <description>${description}</description>
    <generator>MDWeb</generator>
    <atom:link href="${selfHref}" rel="self" type="application/rss+xml"/>
${items ? items + '\n' : ''}  </channel>
</rss>
`;
}
