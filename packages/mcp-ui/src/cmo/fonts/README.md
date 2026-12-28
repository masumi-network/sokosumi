# Dela Gothic One subset

`dela-gothic-one.woff2` is Dela Gothic One 1.005 (SIL Open Font License 1.1, see `OFL.txt`), CMO.xyz's display face, as `apps/cmo` serves it through `next/font/google` (`Dela_Gothic_One` in `apps/cmo/src/app/layout.tsx`). It holds the same characters as the Inter subset (`../../shell/fonts/README.md`), about 10 KB. CMO views take Inter from `../../shell/fonts/inter.woff2`; `../font.ts` loads both.

Made with fontTools (`pip install fonttools brotli`) from the Latin file `next/font` writes for `apps/cmo` (`.next/dev/static/media/*-s.p.*.woff2` whose name table says Dela Gothic One):

```bash
pyftsubset dela-latin.woff2 \
  --unicodes="U+0020-007E,U+00A0-00FF,U+0131,U+0152-0153,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2032-2033,U+20AC,U+2122,U+2190-2193,U+2212" \
  --layout-features="kern,liga,calt,tnum,case" --flavor=woff2 --output-file=dela-gothic-one.woff2
```
