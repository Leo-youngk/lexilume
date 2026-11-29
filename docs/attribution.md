# Attribution & Content Licensing

## Application Code
- LexiLume application source code and UI design: **MIT License**.
- Portions of data loading and scheduling patterns derive from [Word Atlas (词光)](https://github.com/designfuchen/word-atlas/tree/0f1bae41fe5428f0f44781e60282525407b5ae46) (`0f1bae41fe5428f0f44781e60282525407b5ae46`), licensed under **MIT License**.
- Spaced repetition scheduler powered by [`ts-fsrs`](https://github.com/open-spaced-repetition/ts-fsrs) (`v5.4.2`).

## Vocabulary Dataset, Illustrations & Recordings
- Base 7,298-word dataset, definitions, original examples, illustrations, and recordings are derived from **Word Atlas contributors — CC BY 4.0** ([Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/)).
- Pinned upstream commit: `0f1bae41fe5428f0f44781e60282525407b5ae46`.
- **Modifications made by LexiLume**:
  - Assigned persistent sense-level identifiers (`wa:<entryId>:s<k>`) via `data/sense-registry.json`.
  - Precomputed offline cloze spans and duplicate-occurrence leak flags (`clozeSpans`, `clozeSafe`, `leakReason`) for all 14,596 upstream examples.
  - Added an independent Layer 1 curated seed pack (`curated:*`) for common phrasal verbs and interactive templates (`transfer`, `direction`, `state`, `dialogue`).
- Recording provenance note (per upstream `CONTENT_LICENSE.md`): UK voice generated with ElevenLabs "Alice" and US voice with "Sarah". The CC BY 4.0 license covers the finished audio files only and does not imply endorsement.

## Ordering & External Frequency Lists
- Optional frequency/phrasal references (NGSL / PHaVE) are kept strictly separated from the CC BY 4.0 lexical content fields so that CC BY-SA 4.0 ShareAlike terms do not commingle with the dataset or personal cards.
