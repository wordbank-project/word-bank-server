import { LRUCache } from "lru-cache";

import { completeChat, hasLlmKeyConfigured } from "./llm.js";

import { BookInfo } from "./model/book-info.js";
import { BookTextKind } from "./model/book-text-kind.js";

// Responds to what a reader wrote about a book, never giving away anything past the latest
// event in the text (no spoilers):
// - notes: explains the meaning behind them. With a title, it also points out mistakes and
//   skipped events, but only for books the model clearly knows.
// - review: with a title, compares the reader's opinion with how other readers and critics
//   generally received the book. This comes from the model's training, not from a live lookup
//   on Goodreads or similar, so it's a general impression without quotes or numbers.
// Without GROQ_API_KEY the feature is off and callers get null.

// Cached in memory per (language, title, author, text), without a TTL, as in sentence.ts.
// One cache per kind, since the same text gets a different prompt as notes than as a review.
const caches: Record<BookTextKind, LRUCache<string, string>> = {
    notes: new LRUCache({ max: Number(process.env.BOOK_NOTES_CACHE_MAX_ENTRIES) || 500 }),
    review: new LRUCache({ max: Number(process.env.BOOK_REVIEW_CACHE_MAX_ENTRIES) || 500 }),
};

/**
 * Builds the cache key for a (language, book, text) combination.
 *
 * @param language - The ISO 639 language code the explanation is in.
 * @param text - The reader's notes or review.
 * @param book - The book the text is about.
 * @returns The cache key. JSON-encoded rather than colon-joined, since the title,
 * author and text are free text and could contain colons themselves.
 */
function createCacheKey(language: string, text: string, book: BookInfo): string {
    return JSON.stringify([language, book.title ?? "", book.author ?? "", text]);
}

/**
 * Checks whether an explanation of these notes or this review is already cached, without
 * triggering a live call if it isn't. Used by index.ts to set the `X-Cache` response header.
 *
 * @param kind - Whether the text is notes or a review.
 * @param text - The reader's notes or review.
 * @param language - The ISO 639 language code the explanation is in.
 * @param book - The book the text is about, if known.
 * @returns `true` if a cached explanation exists for this exact combination.
 */
export function isBookTextCached(kind: BookTextKind, text: string, language: string, book: BookInfo = {}): boolean {
    return caches[kind].has(createCacheKey(language, text, book));
}

/**
 * Builds the part of the prompt that is specific to notes: explain their meaning and, when
 * the title is known, check them for accuracy.
 *
 * @param notes - The reader's notes.
 * @param book - The book the notes are about.
 * @returns The prompt lines.
 */
function notesPromptLines(notes: string, book: BookInfo): string[] {
    const explainMeaning =
        "Explain the meaning behind my notes: the themes, the significance, or how the events can be interpreted.";

    if (!book.title) {
        return [
            "These are my own notes on a book I am reading, about what I have read so far:",
            `"""${notes}"""`,
            explainMeaning,
        ];
    }

    return [
        `I am reading the book ${describeBook(book.title, book.author)}. These are my own notes on what I have read so far:`,
        `"""${notes}"""`,
        explainMeaning,
        // Only correct the reader when the model really knows the book; a confident but wrong
        // "correction" is worse than none.
        "Only if you clearly know this book: point out anything in my notes that gets the story wrong, " +
            "or an important step I skipped between events my notes already mention. If you are not sure you know it, " +
            "do not comment on accuracy at all.",
    ];
}

/**
 * Builds the part of the prompt that is specific to a review: compare the reader's opinion
 * with the book's general reception. Without a title there is nothing to compare with, so it
 * only asks what the opinion says.
 *
 * @param review - The reader's review.
 * @param book - The book the review is about.
 * @returns The prompt lines.
 */
function reviewPromptLines(review: string, book: BookInfo): string[] {
    if (!book.title) {
        return [
            "This is my own review of a book:",
            `"""${review}"""`,
            "Explain what my review says about how I experienced the book: what I valued, what bothered me, and why that may be.",
        ];
    }

    return [
        `This is my own review of the book ${describeBook(book.title, book.author)}:`,
        `"""${review}"""`,
        // Comes first and asks for facts from outside the review: otherwise the model invents a
        // reception for books it has never heard of, by echoing the review back.
        "First check silently whether you really know this book: can you recall its plot, characters, and reputation from " +
            "your own knowledge, without using the title or my review as a hint? The book may be obscure, new, or not exist at all.",
        "If you cannot, or if you doubt it: begin by saying that you do not know how others received this book. Then only explain " +
            "in two or three sentences what my review says about how I experienced it, and never mention what other readers or critics think.",
        "If you do know it: do not mention that you know it, but start directly with the comparison. Compare my opinion with how other readers and critics generally received this book, based on what you know " +
            "of its reviews on sites like Goodreads and in the press. Go through the main points I make: say which ones many " +
            "others share, which ones are less common or go against the general opinion, and why others may see it differently. " +
            "Only discuss points I actually make, and treat my opinion as valid even when few people share it.",
        // The model has no access to real reviews, so anything this precise would be made up.
        "Describe the general impression only: never quote or name a reviewer, and never give ratings, percentages, or numbers of reviews.",
        "Keep it under 200 words.",
    ];
}

/**
 * Names a book the way the prompts refer to it.
 *
 * @param title - The book's title.
 * @param author - The book's author, when known.
 * @returns The quoted title, followed by the author if there is one.
 */
function describeBook(title: string, author: string | undefined): string {
    return author ? `"${title}" by ${author}` : `"${title}"`;
}

/**
 * Builds the full prompt for a reader's notes or review: the lines specific to that kind,
 * followed by the rules both share (no spoilers, language and formatting).
 *
 * @param kind - Whether the text is notes or a review.
 * @param text - The reader's notes or review.
 * @param language - The ISO 639 language code to respond in.
 * @param book - The book the text is about.
 * @returns The full prompt text.
 */
function bookTextPrompt(kind: BookTextKind, text: string, language: string, book: BookInfo): string {
    return [
        ...(kind === "notes" ? notesPromptLines(text, book) : reviewPromptLines(text, book)),
        // The reader may still be mid-book, so nothing past the latest event in the text.
        `No spoilers: never mention or hint at anything that happens after the latest event in my ${kind}. ` +
            "That includes names, identities, or secrets of characters that I would not know yet at that point.",
        `Respond in the language with ISO 639 code "${language}".`,
        // The app keeps this reply's line breaks and renders **bold**/*italic* and "- " bullets
        // (see FormattedText.tsx in word-bank-app), so lists are fine here — unlike the
        // single-paragraph sentence analysis in sentence.ts.
        'Use only plain text with **bold**, *italic*, and "- " bullet lists for formatting. ' +
            "Do not include any preamble, headings, tables, links, code, or horizontal rules.",
    ].join("\n");
}

/**
 * Asks the model to explain a reader's notes, or to compare their review with the book's
 * general reception, serving a cached reply for the same (language, book, text) combination
 * when one exists, otherwise calling the model normally.
 *
 * @param kind - Whether the text is notes or a review.
 * @param text - The reader's notes or review.
 * @param language - The ISO 639 language code to respond in.
 * @param book - The book the text is about, if known.
 * @returns The explanation, or `null` if the LLM is disabled or the reply was empty.
 */
export async function analyzeBookText(
    kind: BookTextKind,
    text: string,
    language: string,
    book: BookInfo = {},
): Promise<string | null> {
    const cache: LRUCache<string, string> = caches[kind];
    const key: string = createCacheKey(language, text, book);

    const cachedData: string | undefined = cache.get(key);
    if (cachedData !== undefined) {
        return cachedData;
    }

    if (!hasLlmKeyConfigured()) {
        return null;
    }

    const reply: string = await completeChat(bookTextPrompt(kind, text, language, book));
    const meaning: string = reply.trim();

    // Never cache a failed/empty generation.
    if (meaning.length === 0) {
        return null;
    }

    cache.set(key, meaning);

    return meaning;
}
