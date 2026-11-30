# OpenCC data

`TSCharacters.txt` is the Traditional to Simplified character table of [OpenCC](https://github.com/BYVoid/OpenCC) (Open Chinese Convert), copied without changes from `data/dictionary/TSCharacters.txt` at commit [`1a06fa4`](https://github.com/BYVoid/OpenCC/blob/1a06fa49541db0e24bebd6a314e4500957b28ad2/data/dictionary/TSCharacters.txt).

OpenCC is licensed under the Apache License 2.0. `LICENSE` in this folder is the license text from the same commit.

`searchKey` in `packages/worker/src/search/key.ts` reads the table and maps each character to its first Simplified form. Kioku uses the character table only, not the OpenCC phrase tables.

To update the table, copy both files from a newer OpenCC commit, change the commit in this file, and run `pnpm test`.
