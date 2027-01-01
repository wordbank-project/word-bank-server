import express, { type Request, type Response } from "express";
import cors from "cors";

import { upsertWord, getWords, countWords, sanitizeWord, sanitizeText, sanitizeOptionalText } from "./word/words.js";

import { loadWordLists, suggestWords } from "./word/word-list.js";

import { getSuggestionPair, isSuggestionPairCached } from "./suggestion/suggestions.js";

import { analyzeSentence, isAnalysisCached } from "./ai/sentence.js";
import { analyzeBookText, isBookTextCached } from "./ai/book.js";

import { BookTextKind } from "./ai/model/book-text-kind.js";

import { sendErrorResponse } from "./utils/http-error.js";

import { createRequestLogger, logListening } from "./middleware/request-logger.js";
import {
    sentenceRateLimiter,
    wordsRateLimiter,
    suggestRateLimiter,
    bookNotesRateLimiter,
    bookReviewRateLimiter,
} from "./middleware/rate-limit.js";
import { parseAllowedOrigins } from "./middleware/cors.js";

loadWordLists();

const app = express();

// Trust exactly one reverse-proxy hop (Cloudflare Tunnel / Caddy) so req.ip
// reflects the real caller, not 127.0.0.1. Deliberately `1`, not the default `true` —
// trusting an unlimited chain would let a client fake its own IP.
app.set("trust proxy", 1);

// We limit it to 10kb because the POST endpoints are /v1/words, /v1/analyze/sentences,
// /v1/analyze/book-notes and /v1/analyze/book-review, none of which need anywhere near that
// much (book notes and reviews are capped at 2000 chars). This is to prevent large body requests being sent to the server
app.use(express.json({ limit: "10kb" }));
app.use(cors({ origin: parseAllowedOrigins(process.env.ALLOWED_ORIGIN) }));

const requestedPort = Number(process.env.PORT);
const selectedPort = Number.isFinite(requestedPort) && requestedPort > 0 ? requestedPort : 4000;
const apiUrl = process.env.API_URL ?? `http://localhost:${selectedPort}/v1`;

// Bare host+port, deliberately without the `/v1` in `apiUrl` above — morgan's
// `tokens.url()` already returns the full request path (e.g. `/v1/words`), so
// prefixing it with a base that also has `/v1` would double it up in every
// logged line.
const serverOrigin = `http://localhost:${selectedPort}`;

app.use(createRequestLogger(serverOrigin));

/**
 * Health check: confirms the API is running, and links to the words route.
 *
 * @param req - Used to build that link.
 *
 * @example
 * ```
 * GET http://localhost:4000/v1
 * ```
 */
app.get("/v1", (req: Request, res: Response) => {
    const baseUrl = `${req.protocol}://${req.get("host")}/v1`;
    res.status(200).json({ success: true, title: "Word Bank Server REST API", words: `${baseUrl}/words` });
});

/**
 * Saves a word with its optional dictionary values, or raises its count if it was
 * already saved.
 *
 * @remarks
 * Rate limited. Sends `{ success: true }`, or a `400`, `429` or `500`.
 *
 * @param req - The body is `{ word, definition?, partOfSpeech?, phonetic? }`.
 *
 * @example
 * ```
 * POST http://localhost:4000/v1/words
 * ```
 */
app.post("/v1/words", wordsRateLimiter, (req: Request, res: Response) => {
    try {
        const enteredWord = sanitizeWord(req.body?.word);
        if (enteredWord === null) {
            res.status(400).json({ success: false, error: "Invalid word added" });
            return;
        }

        // Optional public dictionary metadata — stored so the marketing site's
        // WordWall glossary can show each saved word with its definition.
        upsertWord(enteredWord, {
            definition: sanitizeText(req.body?.definition, 600),
            partOfSpeech: sanitizeText(req.body?.partOfSpeech, 40),
            phonetic: sanitizeText(req.body?.phonetic, 120),
        });
        res.status(200).json({ success: true });
    } catch (err: unknown) {
        sendErrorResponse(err, res);
    }
});

/**
 * Returns the recent or most-saved words, for the marketing site and the app.
 *
 * @remarks
 * Sends a bare array, or `{ totalCount, words }` with `includeTotal=true`. Keep the bare
 * array as the default: installed app versions check `Array.isArray`.
 *
 * @param req - Query: `limit`, `order` (`top` or `recent`) and `includeTotal`.
 *
 * @example
 * ```
 * GET http://localhost:4000/v1/words?order=top&limit=120&includeTotal=true
 * ```
 */
app.get("/v1/words", (req: Request, res: Response) => {
    let amountOfWords = Number(req.query.limit ?? 100);
    if (!Number.isFinite(amountOfWords)) {
        amountOfWords = 100;
    }

    amountOfWords = Math.max(1, Math.min(500, Math.floor(amountOfWords)));
    const sortOrder = req.query.order === "top" ? "top" : "recent";
    const words = getWords(amountOfWords, sortOrder);
    if (req.query.includeTotal !== "true") {
        res.status(200).json(words);
        return;
    }

    res.status(200).json({ totalCount: countWords(), words });
});

/**
 * Returns the most common dictionary words that start with the typed letters, for the app's
 * suggestions while someone types.
 *
 * @remarks
 * Rate limited. Sends `{ words }`, a `400` for an invalid query, or a `404` for a language
 * without a word list. The request log leaves out the query.
 *
 * @param req - Query: `q`, `lang` (defaults to `en`) and `limit` (1 to 20, defaults to 6).
 *
 * @example
 * ```
 * GET http://localhost:4000/v1/words/suggest?lang=en&q=flo&limit=6
 * ```
 */
app.get("/v1/words/suggest", suggestRateLimiter, (req: Request, res: Response) => {
    const typedLetters = sanitizeWord(req.query.q);
    if (typedLetters === null) {
        res.status(400).json({ success: false, error: "Invalid q parameter given" });
        return;
    }

    const requestedLimit = Number(req.query.limit ?? 6);
    const amountOfWords = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(20, Math.floor(requestedLimit))) : 6;
    const chosenLanguage = typeof req.query.lang === "string" ? req.query.lang.toLowerCase() : "en";
    const words = suggestWords(typedLetters, chosenLanguage, amountOfWords);
    if (words === null) {
        res.status(404).json({ success: false, error: "No word list for this language" });
        return;
    }

    // The lists only change with a deploy, so the browser can keep an answer for a day.
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.status(200).json({ words });
});

/**
 * Returns AI-generated words, books and sentences for the app's placeholders.
 *
 * @remarks
 * Sends empty lists without `GROQ_API_KEY`, or a `400`, `429` or `500` on failure. The
 * `X-Cache` header (`HIT` or `MISS`) tells whether the language was already cached.
 *
 * @param req - Query: `lang`, an ISO 639 code. Defaults to `en`.
 *
 * @example
 * ```
 * GET http://localhost:4000/v1/suggestions?lang=nl
 * ```
 */
app.get("/v1/suggestions", async (req: Request, res: Response) => {
    const chosenLanguage = typeof req.query.lang === "string" ? req.query.lang.toLowerCase() : "en";
    if (!/^[a-z]{2,3}$/.test(chosenLanguage)) {
        res.status(400).json({ success: false, error: "Invalid language" });
        return;
    }

    try {
        res.setHeader("X-Cache", isSuggestionPairCached(chosenLanguage) ? "HIT" : "MISS");
        res.status(200).json(await getSuggestionPair(chosenLanguage));
    } catch (err: unknown) {
        sendErrorResponse(err, res);
    }
});

/**
 * Explains what a sentence means, in plain language.
 *
 * @remarks
 * Rate limited. Sends `{ meaning }`, which is `null` without `GROQ_API_KEY`, or a `400`,
 * `429` or `500`. The `X-Cache` header tells whether the sentence was already cached.
 *
 * @param req - Query: `lang`. The body is `{ text }`.
 *
 * @example
 * ```
 * POST http://localhost:4000/v1/analyze/sentences?lang=nl
 * ```
 */
// "/v1/analyze" is the old name of this route. Keep it: the v1.0.0-beta.1 Android app still
// calls it, and installed apps can't be updated from here.
app.post(["/v1/analyze/sentences", "/v1/analyze"], sentenceRateLimiter, async (req: Request, res: Response) => {
    const chosenLanguage = typeof req.query.lang === "string" ? req.query.lang.toLowerCase() : "en";
    if (!/^[a-z]{2,3}$/.test(chosenLanguage)) {
        res.status(400).json({ success: false, error: "Invalid lang parameter given" });
        return;
    }

    const enteredSentence = sanitizeText(req.body?.text, 300);
    if (enteredSentence === null) {
        res.status(400).json({ success: false, error: "Invalid text entered" });
        return;
    }

    try {
        res.setHeader("X-Cache", isAnalysisCached(enteredSentence, chosenLanguage) ? "HIT" : "MISS");
        res.json({ meaning: await analyzeSentence(enteredSentence, chosenLanguage) });
    } catch (err: unknown) {
        sendErrorResponse(err, res);
    }
});

/**
 * Builds the route handler shared by `/v1/analyze/book-notes` and `/v1/analyze/book-review`.
 *
 * @param kind - What the reader wrote, which is also the body field the text is read from.
 * @returns The Express route handler.
 */
function createBookTextHandler(kind: BookTextKind) {
    return async (req: Request, res: Response): Promise<void> => {
        const chosenLanguage = typeof req.query.lang === "string" ? req.query.lang.toLowerCase() : "en";
        if (!/^[a-z]{2,3}$/.test(chosenLanguage)) {
            res.status(400).json({ success: false, error: "Invalid lang parameter given" });
            return;
        }

        const enteredText = sanitizeText(req.body?.[kind], 2000);
        if (enteredText === null) {
            res.status(400).json({ success: false, error: `Invalid ${kind} entered` });
            return;
        }

        const enteredTitle = sanitizeOptionalText(req.body?.title, 200);
        if (enteredTitle === null) {
            res.status(400).json({ success: false, error: "Invalid title entered" });
            return;
        }

        const enteredAuthor = sanitizeOptionalText(req.body?.author, 200);
        if (enteredAuthor === null) {
            res.status(400).json({ success: false, error: "Invalid author entered" });
            return;
        }

        const book = { title: enteredTitle, author: enteredAuthor };
        try {
            res.setHeader("X-Cache", isBookTextCached(kind, enteredText, chosenLanguage, book) ? "HIT" : "MISS");
            res.json({ meaning: await analyzeBookText(kind, enteredText, chosenLanguage, book) });
        } catch (err: unknown) {
            sendErrorResponse(err, res);
        }
    };
}

/**
 * Explains the meaning behind a reader's notes about a book. With a `title`, it also
 * points out mistakes or skipped events, without spoilers.
 *
 * @remarks
 * Rate limited. Same responses and `X-Cache` header as `/v1/analyze/sentences`.
 *
 * @param req - Query: `lang`. The body is `{ notes, title?, author? }`.
 *
 * @example
 * ```
 * POST http://localhost:4000/v1/analyze/book-notes?lang=nl
 * ```
 */
app.post("/v1/analyze/book-notes", bookNotesRateLimiter, createBookTextHandler("notes"));

/**
 * Compares a reader's review with how others generally received the book, without spoilers.
 * Needs a `title` for that; without one it only explains what the review says.
 *
 * @remarks
 * Rate limited. Same responses and `X-Cache` header as `/v1/analyze/sentences`. The comparison
 * comes from the model's training, not from a live lookup of reviews.
 *
 * @param req - Query: `lang`. The body is `{ review, title?, author? }`.
 *
 * @example
 * ```
 * POST http://localhost:4000/v1/analyze/book-review?lang=nl
 * ```
 */
app.post("/v1/analyze/book-review", bookReviewRateLimiter, createBookTextHandler("review"));

app.listen(selectedPort, () => {
    logListening(apiUrl);
});
