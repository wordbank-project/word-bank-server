import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import type { Request, RequestHandler } from "express";

const WINDOW_MS = 60_000; // 1 minute in milliseconds

/**
 * Reads a limit from an env var, falling back to the default unless it's a finite number
 * above 0.
 *
 * @param rawValue - The raw env var value.
 * @param fallbackLimit - The default limit to use otherwise.
 * @returns The resolved per-minute limit.
 */
function resolveLimit(rawValue: string | undefined, fallbackLimit: number): number {
    const parsedLimit = Number(rawValue);
    return Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : fallbackLimit;
}

/**
 * Identifies the client for rate limiting: by Cloudflare's `Cf-Connecting-Ip` header, or
 * by `req.ip` when there is no Cloudflare in front (e.g. local development).
 *
 * @param req - The incoming request.
 * @returns The key to put this request under.
 */
function getClientIpAddress(req: Request): string {
    const cloudflareConnectingIpHeader = req.headers["cf-connecting-ip"];
    if (typeof cloudflareConnectingIpHeader === "string" && cloudflareConnectingIpHeader) {
        return ipKeyGenerator(cloudflareConnectingIpHeader);
    }
    return ipKeyGenerator(req.ip ?? "unknown");
}

/**
 * Builds a per-IP rate limiter with the given limit,
 * returning it as Express middleware we can use.
 *
 * @param rateLimitAmount - Amount of requests allowed per IP per 60-second window.
 * @returns Express middleware — placed before a route handler.
 */
function createRateLimiter(rateLimitAmount: number): RequestHandler {
    return rateLimit({
        windowMs: WINDOW_MS,
        max: rateLimitAmount,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        message: { success: false, error: "Too many requests from this IP, please try again later" },
        keyGenerator: getClientIpAddress,
        validate: { trustProxy: false },
    });
}

export const sentenceRateLimiter = createRateLimiter(resolveLimit(process.env.SENTENCES_PER_MINUTE, 10));
export const wordsRateLimiter = createRateLimiter(resolveLimit(process.env.WORDS_PER_MINUTE, 30));
// Higher than the rest: the app asks again each time someone pauses while typing.
export const suggestRateLimiter = createRateLimiter(resolveLimit(process.env.SUGGEST_PER_MINUTE, 120));
export const bookNotesRateLimiter = createRateLimiter(resolveLimit(process.env.BOOK_NOTES_PER_MINUTE, 10));
export const bookReviewRateLimiter = createRateLimiter(resolveLimit(process.env.BOOK_REVIEW_PER_MINUTE, 10));
