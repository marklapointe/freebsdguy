/**
 * JSON body limits. Most routes keep Express's small default; /mcp carries
 * base64 images (upload_image), so it gets a larger, configurable cap sized
 * from the image cap the engine already enforces (8 MiB) plus ~40% for base64.
 */
import express, { type RequestHandler } from 'express';
import type { SecurityConfig } from './config.ts';
import { DEFAULT_MAX_BYTES } from './upload-options.ts';

export const DEFAULT_JSON_LIMIT_BYTES = 100 * 1024;
/** 8 MiB image cap, base64 expands by 4/3, plus headroom for the JSON envelope (~40%). */
export const DEFAULT_MCP_BODY_LIMIT_BYTES = Math.ceil(DEFAULT_MAX_BYTES * 1.4);

function positiveInt(v: unknown): number | undefined {
    const n = typeof v === 'string' ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isFinite(n)) return undefined;
    const whole = Math.floor(n);
    return whole >= 1 ? whole : undefined;
}

export function resolveMcpBodyLimit(
    security: SecurityConfig | undefined | null,
    env: NodeJS.ProcessEnv = process.env
): number {
    const limit =
        positiveInt(env.MDWEB_MCP_BODY_LIMIT_BYTES) ??
        positiveInt(security?.mcpBodyLimitBytes) ??
        DEFAULT_MCP_BODY_LIMIT_BYTES;
    return Math.min(limit, MAX_MCP_BODY_LIMIT_BYTES);
}

export function isMcpPath(rawPath: string): boolean {
    // Express routes are case-insensitive by default, so classify the same way.
    const p = (rawPath || '').split('?')[0].toLowerCase();
    return p === '/mcp' || p.startsWith('/mcp/');
}

/** Upper bound for the configurable limit: a larger value would remove the cap. */
export const MAX_MCP_BODY_LIMIT_BYTES = 64 * 1024 * 1024;

/** Global JSON parser: the small limit everywhere, and no parsing at all on /mcp. */
export function createJsonBodyParser(): RequestHandler {
    const small = express.json({ limit: DEFAULT_JSON_LIMIT_BYTES });
    return (req, res, next) => (isMcpPath(req.originalUrl || req.url) ? next() : small(req, res, next));
}

/**
 * The /mcp parser. Mounted on the route AFTER authenticate, so an anonymous client never makes the
 * server buffer a large body. The limit is read per request.
 */
export function createMcpBodyParser(getSecurity: () => SecurityConfig | undefined | null): RequestHandler {
    const cache = new Map<number, RequestHandler>();
    return (req, res, next) => {
        const limit = resolveMcpBodyLimit(getSecurity());
        let parser = cache.get(limit);
        if (!parser) {
            parser = express.json({ limit });
            cache.set(limit, parser);
        }
        return parser(req, res, next);
    };
}
