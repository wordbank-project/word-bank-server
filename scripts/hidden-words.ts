// Swear words and slurs that the app must not suggest. People can still type, look up and
// save them. Short on purpose: Wiktionary's own "vulgar" and "offensive" tags also cover
// words like "mother" and "good", so those can't be used for this.

type HiddenWords = {
    /** Hides every word that starts with one of these. */
    startsWith: string[];
    /** Hides only these words. For ones that are also the start of ordinary words. */
    exact: string[];
    /** Ordinary words that `startsWith` would hide by mistake, as the start of a word. */
    keep: string[];
};

// Hidden in every language, anywhere in a word.
const HIDDEN_ANYWHERE: string[] = ["fuck", "motherf"];

const HIDDEN_WORDS: Record<string, HiddenWords> = {
    en: {
        startsWith: [
            "arsehole",
            "asshole",
            "bitch",
            "blowjob",
            "bullshit",
            "cocksuck",
            "cumshot",
            "cunt",
            "dickhead",
            "faggot",
            "gangbang",
            "handjob",
            "horseshit",
            "jizz",
            "nigga",
            "nigger",
            "sand-nigger",
            "raghead",
            "shit",
            "slut",
            "towelhead",
            "twat",
            "wank",
            "wetback",
            "whore",
        ],
        exact: [
            "chink",
            "chinks",
            "coon",
            "coons",
            "dyke",
            "dykes",
            "fag",
            "fags",
            "gook",
            "gooks",
            "kike",
            "kikes",
            "paki",
            "pakis",
            "pussies",
            "pussy",
            "retard",
            "retarded",
            "retards",
            "spic",
            "spics",
            "tits",
            "titties",
            "trannies",
            "tranny",
        ],
        keep: ["niggard", "shitake", "shitta", "shitti", "wankel"],
    },
    nl: {
        startsWith: [
            "bitch",
            "gekut",
            "geneukt",
            "godverd",
            "hoer",
            "kankerh",
            "kankerl",
            "kankerw",
            "klootza",
            "kut",
            "mongool",
            "neuk",
            "nigga",
            "nigger",
            "nikker",
            "shit",
            "spleeto",
            "teringl",
            "teringw",
            "tyfush",
            "tyfusl",
            "zandneger",
        ],
        exact: ["flikker", "flikkers", "lul", "lullen", "neger", "negerin", "negers", "slet", "sletten"],
        keep: ["hoera"],
    },
    fr: {
        startsWith: [
            "bitch",
            "bougnoul",
            "branlett",
            "branleu",
            "connard",
            "connass",
            "couille",
            "emmerd",
            "encul",
            "enfoir",
            "gouine",
            "merd",
            "nigga",
            "nigger",
            "niqu",
            "putain",
            "salope",
            "salopard",
            "shit",
            "youpin",
        ],
        exact: ["bite", "bites", "négresse", "négresses", "négro", "négros", "pute", "putes", "pédé", "pédés"],
        keep: ["salopette"],
    },
    el: {
        startsWith: [
            "αρχιδ",
            "αρχίδ",
            "γαμη",
            "γαμή",
            "γαμιέ",
            "γαμιό",
            "γαμώ",
            "καριόλ",
            "μαλακισ",
            "μαλάκ",
            "μουνά",
            "μουνί",
            "μουνό",
            "πουτάν",
            "πουταν",
            "πούστ",
            "πουστ",
            "σκατ",
            "σκατά",
            "ψωλ",
        ],
        exact: ["αράπη", "αράπηδες", "αράπης"],
        keep: [
            "αρχιδιάκ",
            "αρχιδιακ",
            "αρχιδικαστ",
            "αρχιδούκ",
            "γαμήλι",
            "μαλάκι",
            "μαλάκυν",
            "μαλάκωμ",
            "μαλάκων",
            "μαλάκωσ",
            "σκατολογ",
        ],
    },
};

/**
 * Checks whether a word is left out of the suggestions.
 *
 * @param word - A lowercase word.
 * @param language - The language of the word list.
 * @returns `true` if the word must not be suggested.
 */
export function isHiddenWord(word: string, language: string): boolean {
    if (HIDDEN_ANYWHERE.some((part) => word.includes(part))) {
        return true;
    }
    const hidden = HIDDEN_WORDS[language];
    if (!hidden || hidden.keep.some((start) => word.startsWith(start))) {
        return false;
    }
    return hidden.exact.includes(word) || hidden.startsWith.some((start) => word.startsWith(start));
}
