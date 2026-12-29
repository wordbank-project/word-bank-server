import { LRUCache } from "lru-cache";

import { completeChat, hasLlmKeyConfigured } from "./llm.js";

// Plain-language sentence explanations for the app's "Analyze a sentence".
// Without GROQ_API_KEY the feature is off and callers get null.
//
// Cached in memory per (language, sentence). Repeats are common, since the app suggests
// the same example sentences to everyone. No TTL: an explanation never goes stale.
const MAX_CACHE_ENTRIES = Number(process.env.ANALYZE_CACHE_MAX_ENTRIES) || 500;

const cache = new LRUCache<string, string>({ max: MAX_CACHE_ENTRIES });

/**
 * Builds the cache key for a (language, sentence) pair.
 *
 * @param language - The ISO 639 language code the explanation is in.
 * @param sentence - The sentence being explained.
 * @returns The cache key. Safe to join with a colon — language
 * is already regex-validated to `^[a-z]{2,3}$` before reaching this function, so it can never contain one.
 */
function createLanguageSentenceCacheKey(language: string, sentence: string): string {
    return `${language}:${sentence}`;
}

/**
 * Checks whether an explanation for this (language, sentence) pair is already cached,
 * without triggering a live call if it isn't. Used by index.ts to set the `X-Cache`
 * response header.
 *
 * @param sentence - The sentence being explained.
 * @param language - The ISO 639 language code the explanation is in.
 * @returns `true` if a cached explanation exists for this exact pair.
 */
export function isAnalysisCached(sentence: string, language: string): boolean {
    return cache.has(createLanguageSentenceCacheKey(language, sentence));
}

/**
 * Builds the prompt asking the model to explain a sentence in plain language.
 *
 * @param sentence - The sentence to explain.
 * @param language - The ISO 639 language code to respond in.
 * @returns The full prompt text.
 */
function analysisPrompt(sentence: string, language: string): string {
    return [
        "Explain, in plain language, what the following sentence means.",
        `Respond in the language with ISO 639 code "${language}".`,
        "Respond with ONLY the explanation — no preamble, no quotes.",
        // The app shows this as one paragraph and renders only **bold**/*italic* (see
        // FormattedText.tsx in word-bank-app), so no line-based formatting.
        "Use plain text in a single paragraph; *italic* or **bold** is fine, but no lists,",
        "headings, tables, links, or code.",
        `Sentence: "${sentence}"`,
    ].join(" ");
}

/**
 * Asks the model to explain a sentence in plain language, serving a cached explanation for
 * the same (language, sentence) pair when one exists, otherwise calling the model normally.
 *
 * @param sentence - The sentence to explain.
 * @param language - The ISO 639 language code to respond in.
 * @returns The explanation, or `null` if the LLM is disabled or the reply was empty.
 */
export async function analyzeSentence(sentence: string, language: string): Promise<string | null> {
    const key: string = createLanguageSentenceCacheKey(language, sentence);

    // Check if there is a saved sentence already with the language key.
    // If we there is, return it.
    const cachedSentenceWithLanguage: string | undefined = cache.get(key);
    if (cachedSentenceWithLanguage !== undefined) {
        return cachedSentenceWithLanguage;
    }

    if (!hasLlmKeyConfigured()) {
        return null;
    }

    const reply: string = await completeChat(analysisPrompt(sentence, language));
    const sentenceMeaning: string = reply.trim();

    // Never cache a failed/empty generation.
    if (sentenceMeaning.length === 0) {
        return null;
    }

    cache.set(key, sentenceMeaning);

    return sentenceMeaning;
}
