import { LRUCache } from "lru-cache";

import { completeChat, hasLlmKeyConfigured } from "./llm.js";
import { BookInfo } from "./book-info.js";

// AI-generated interpretation of a reader's own notes about a book — not a summary of the
// book itself, but an explanation of the meaning/themes behind what the reader wrote down
// happened, in plain language. Same shape as analyze.ts's sentence explanation, but scoped
// to a longer, free-form block of notes.
//
// When the book's title (and optionally author) is given, the model also points out anything
// in the notes that gets the story wrong, or an important step skipped between events the
// notes already cover — but only if it clearly knows the book, so it never invents
// corrections. Spoiler-free either way: the reader may still be mid-book, so nothing past the
// latest event in the notes is ever mentioned or hinted at.
//
// Cached in memory, keyed by (language, title, author, notes) — a hit needs all of them to
// match exactly, since the same notes about two different books need different answers. No
// TTL, same reasoning as analyze.ts: an interpretation of a fixed block of notes never goes
// stale. Repeats are less likely here than analyze.ts's sentence cache (notes are personal,
// free-form text, not drawn from a shared suggested list), but the cache is cheap and guards
// against a user re-submitting the same notes (e.g. a retried request) for free.
//
// Without GROQ_API_KEY the feature is off and callers get null.
const MAX_CACHE_ENTRIES = Number(process.env.BOOK_NOTES_CACHE_MAX_ENTRIES) || 500;

const cache = new LRUCache<string, string>({ max: MAX_CACHE_ENTRIES });

/**
 * Builds the cache key for a (language, book, notes) combination.
 *
 * @param {string} language The ISO 639 language code the explanation is in.
 * @param {string} notes The reader's notes being interpreted.
 * @param {BookInfo} book The book the notes are about.
 * @returns {string} The cache key. JSON-encoded rather than colon-joined, since the title,
 * author and notes are free text and could contain colons themselves.
 *
 */
function createCacheKey(language: string, notes: string, book: BookInfo): string {
  return JSON.stringify([language, book.title ?? "", book.author ?? "", notes]);
}

/**
 * Checks whether an interpretation for this (language, book, notes) combination is already
 * cached, without triggering a live call if it isn't. Used by index.ts to set the `X-Cache`
 * response header.
 *
 * @param {string} notes The reader's notes being interpreted.
 * @param {string} language The ISO 639 language code the explanation is in.
 * @param {BookInfo} [book] The book the notes are about, if known.
 * @returns {boolean} `true` if a cached interpretation exists for this exact combination.
 *
 */
export function isBookNotesCached(notes: string, language: string, book: BookInfo = {}): boolean {
  return cache.has(createCacheKey(language, notes, book));
}

/**
 * Builds the prompt asking the model to interpret a reader's notes about a book, and — when
 * the title is known — to check them for accuracy, without spoilers.
 *
 * @param {string} notes The reader's own notes about what happens in the book.
 * @param {string} language The ISO 639 language code to respond in.
 * @param {BookInfo} book The book the notes are about.
 * @returns {string} The full prompt text.
 *
 */

function bookNotesPrompt(notes: string, language: string, book: BookInfo): string {
  const byAuthor = book.author ? ` by ${book.author}` : "";

  return [
    `I am currently reading the book "${book.title}${byAuthor}".`,
    `These are my personal notes about the book: ${notes}`,
    // The app keeps this reply's line breaks and renders **bold**/*italic* and "- " bullets
    // (see FormattedText.tsx in word-bank-app), so lists are fine here — unlike the
    // single-paragraph sentence analysis in analyze.ts.
    `Please explain the meaning behind my notes, including the themes, significance, or interpretation of the events described. 
    If you are familiar with the book, please also point out any inaccuracies or important events that may have been skipped in my notes. 
    Please respond in ${language} and use only plain text with **bold**, *italic*, and "- " bullet lists for formatting. 
    Do not include any preamble, quotes, headings, tables, links, code, or horizontal rules.`
  ].join(" ");
}

/**
 * Asks the model to explain the meaning behind a reader's notes about a book (and check them
 * for accuracy when the title is given), serving a cached explanation for the same
 * (language, book, notes) combination when one exists, otherwise calling the model normally.
 *
 * @param {string} notes The reader's own notes about what happens in the book.
 * @param {string} language The ISO 639 language code to respond in.
 * @param {BookInfo} [book] The book the notes are about, if known.
 * @returns {Promise<string | null>} The explanation, or `null` if the LLM is disabled or the reply was empty.
 *
 */
export async function analyzeBookNotes(notes: string, language: string, book: BookInfo = {}): Promise<string | null> {
  const key = createCacheKey(language, notes, book);

  const cached = cache.get(key);
  if (cached !== undefined) {
    return cached;
  }

  if (!hasLlmKeyConfigured()) {
    return null;
  }

  const reply = await completeChat(bookNotesPrompt(notes, language, book));
  const meaning = reply.trim();

  // Never cache a failed/empty generation.
  if (meaning.length === 0) {
    return null;
  }

  cache.set(key, meaning);

  return meaning;
}
