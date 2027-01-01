/// <reference types="node" />

// Builds word-lists/<language>.txt, the words the app suggests while someone types. Each
// list has the words that are in our dictionary, most common first, one per line.
//
// Only needed to add a language or after a new dictionary import; the lists are committed.
// Needs the dictionary database and a clone of https://github.com/hermitdave/FrequencyWords,
// both next to this repo by default.
//
// Usage:
//   npm run build-word-lists                # every language
//   npm run build-word-lists -- nl fr       # only these
//   npm run build-word-lists -- --show-hidden   # also print the words that were hidden

import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { WORD_LIST_LANGUAGES } from "../src/word/word-list.js";
import { isHiddenWord } from "./hidden-words.js";

const ECOSYSTEM_DIR = fileURLToPath(new URL("../../", import.meta.url));
const DICTIONARY_DB = process.env.DICTIONARY_DB ?? `${ECOSYSTEM_DIR}wiktapi.dev/packages/api/data/wiktionary.db`;
const FREQUENCY_DIR = process.env.FREQUENCY_DIR ?? `${ECOSYSTEM_DIR}FrequencyWords/content/2018`;
const OUTPUT_DIR = fileURLToPath(new URL("../word-lists/", import.meta.url));

// Entries that aren't ordinary words.
const SKIPPED_PARTS_OF_SPEECH = new Set(["name", "character", "symbol", "abbrev", "prefix", "suffix"]);

type Sense = { glosses?: string[]; tags?: string[] };

/**
 * Checks whether a dictionary entry only exists to point out a misspelling, like "recieve".
 *
 * @param senses - The entry's meanings.
 * @returns `true` if none of them is a real meaning.
 */
function isMisspelling(senses: Sense[]): boolean {
    return senses.every((sense) => sense.tags?.includes("misspelling"));
}

/**
 * Reads the words we can suggest for a language from the dictionary.
 *
 * @param db - The dictionary database.
 * @param language - The language to read.
 * @returns Every lowercase, single word that isn't a name, symbol or misspelling.
 */
function readDictionaryWords(db: DatabaseSync, language: string): Set<string> {
    const words = new Set<string>();
    const rows = db
        .prepare("SELECT word, pos, senses FROM entries WHERE edition = ? AND lang_code = ?")
        .iterate(language, language);
    for (const row of rows) {
        const word = String(row.word);
        // Two letters or more, and nothing but letters, apostrophes and hyphens.
        if (words.has(word) || word !== word.toLowerCase() || !/^\p{L}[\p{L}\p{M}'-]+$/u.test(word)) {
            continue;
        }
        if (SKIPPED_PARTS_OF_SPEECH.has(String(row.pos)) || isMisspelling(JSON.parse(String(row.senses)))) {
            continue;
        }
        words.add(word);
    }
    return words;
}

/**
 * Builds and saves the list for one language.
 *
 * @param db - The dictionary database.
 * @param language - The language to build.
 * @param showHidden - Whether to print the words that were hidden.
 */
function buildWordList(db: DatabaseSync, language: string, showHidden: boolean): void {
    const dictionaryWords = readDictionaryWords(db, language);
    // "<word> <count>" per line, already sorted by count.
    const lines = readFileSync(`${FREQUENCY_DIR}/${language}/${language}_full.txt`, "utf8").split("\n");
    const known = lines.map((line) => line.split(" ")[0]).filter((word) => dictionaryWords.has(word));

    const words = known.filter((word) => !isHiddenWord(word, language));
    writeFileSync(`${OUTPUT_DIR}${language}.txt`, `${words.join("\n")}\n`);

    console.log(`${language}: ${words.length} words, ${known.length - words.length} hidden`);
    if (showHidden) {
        console.log(known.filter((word) => isHiddenWord(word, language)).join(" "));
    }
}

/** Builds the lists for the languages on the command line, or for all of them. */
function main(): void {
    const args = process.argv.slice(2);
    const languages = args.filter((arg) => !arg.startsWith("--"));
    const db = new DatabaseSync(DICTIONARY_DB, { readOnly: true });
    for (const language of languages.length > 0 ? languages : WORD_LIST_LANGUAGES) {
        buildWordList(db, language, args.includes("--show-hidden"));
    }
    db.close();
}

main();
