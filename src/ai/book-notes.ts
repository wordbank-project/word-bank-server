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
  const byAuthorName: string = book.author ? ` by ${book.author}` : "";
  const lines: string[] = book.title
    ? [
      `I am reading the book "${book.title}"${byAuthorName}. These are my own notes on what I have read so far:`,
      `"""${notes}"""`,
      "Explain the meaning behind my notes: the themes, the significance, or how the events can be interpreted.",
      // Only correct the reader when the model really knows the book; a confident but wrong
      // "correction" is worse than none.
      "Only if you clearly know this book: point out anything in my notes that gets the story wrong, " +
      "or an important step I skipped between events my notes already mention. If you are not sure you know it, " +
      "do not comment on accuracy at all.",
    ]
    : [
      "These are my own notes on a book I am reading, about what I have read so far:",
      `"""${notes}"""`,
      "Explain the meaning behind my notes: the themes, the significance, or how the events can be interpreted.",
    ];

  return [
    ...lines,
    // The reader may still be mid-book, so nothing past the latest event in the notes.
    "No spoilers: never mention or hint at anything that happens after the latest event in my notes. " +
    "That includes names, identities, or secrets of characters that I would not know yet at that point.",
    `Respond in the language with ISO 639 code "${language}".`,
    // The app keeps this reply's line breaks and renders **bold**/*italic* and "- " bullets
    // (see FormattedText.tsx in word-bank-app), so lists are fine here — unlike the
    // single-paragraph sentence analysis in analyze.ts.
    'Use only plain text with **bold**, *italic*, and "- " bullet lists for formatting. ' +
    "Do not include any preamble, headings, tables, links, code, or horizontal rules.",
  ].join("\n");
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
