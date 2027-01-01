import { readFileSync } from "node:fs";

// The words the app suggests while someone types. The lists are made by
// scripts/build-word-lists.ts and only read here; see word-lists/README.md.

/** The languages that have a word list. The same ones as on our dictionary server. */
export const WORD_LIST_LANGUAGES: string[] = ["en", "nl", "fr", "el"];

// Works from both src/word and dist/word.
const WORD_LISTS_URL = new URL("../../word-lists/", import.meta.url);

type WordList = {
    /** Most common first, so a word's position is its rank. */
    words: string[];
    /** Positions in `words`, in alphabetical order of the word, to search by prefix. */
    alphabetical: Uint32Array;
};

const loadedLists = new Map<string, WordList>();

/**
 * Reads a language's list from disk.
 *
 * @param language - One of `WORD_LIST_LANGUAGES`.
 * @returns The list, ready to search.
 */
function readWordList(language: string): WordList {
    const words = readFileSync(new URL(`${language}.txt`, WORD_LISTS_URL), "utf8")
        .trim()
        .split("\n");
    const alphabetical = Uint32Array.from(words.keys()).sort((a, b) => (words[a] < words[b] ? -1 : 1));
    return { words, alphabetical };
}

/** Loads every list. Called at startup, so a missing list stops a deploy instead of failing later. */
export function loadWordLists(): void {
    for (const language of WORD_LIST_LANGUAGES) {
        loadedLists.set(language, readWordList(language));
    }
}

/**
 * Finds the most common words that start with the given letters.
 *
 * @param prefix - The letters typed so far, in lowercase.
 * @param language - The language to search in.
 * @param limit - The maximum number of words to return.
 * @returns The words, most common first. `null` if the language has no list.
 */
export function suggestWords(prefix: string, language: string, limit: number): string[] | null {
    const list = loadedLists.get(language);
    if (!list) {
        return null;
    }
    const { words, alphabetical } = list;

    // Binary search for the first word that isn't before the prefix.
    let start = 0;
    let end = alphabetical.length;
    while (start < end) {
        const middle = (start + end) >> 1;
        if (words[alphabetical[middle]] < prefix) {
            start = middle + 1;
        } else {
            end = middle;
        }
    }

    // Every word with the prefix comes right after it.
    let stop = start;
    while (stop < alphabetical.length && words[alphabetical[stop]].startsWith(prefix)) {
        stop += 1;
    }

    return Array.from(alphabetical.subarray(start, stop).slice().sort().subarray(0, limit), (rank) => words[rank]);
}
