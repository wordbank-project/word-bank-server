# Word lists

The words the app suggests while someone types, served by `GET /v1/words/suggest`. One file per
language, one word per line, most common first.

## Where they come from

- **Which words are common:** [FrequencyWords](https://github.com/hermitdave/FrequencyWords) by
  Hermit Dave, made from the [OpenSubtitles 2018](https://opus.nlpl.eu/OpenSubtitles2018.php) film
  subtitles. Its word lists are licensed under CC BY-SA 4.0.
- **Which words are real:** [Wiktionary](https://www.wiktionary.org/), through
  [kaikki.org](https://kaikki.org/). Licensed under CC BY-SA 4.0.

Changes: only words that are in Wiktionary are kept. Names, misspellings, the word counts, and some
swear words and slurs are left out.

## License

The `.txt` files in this folder are licensed under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), not under the MIT license of the
rest of this repository.

## Rebuilding them

Only needed for a new language or after a new dictionary import. It reads the dictionary database
and a clone of FrequencyWords, both next to this repository.

```bash
npm run build-word-lists                     # every language
npm run build-word-lists -- nl fr            # only these
npm run build-word-lists -- --show-hidden    # also print the words that were hidden
```

Hidden words are in [`scripts/hidden-words.ts`](../scripts/hidden-words.ts). After changing them, read
the `--show-hidden` output: short entries easily hide ordinary words too.
