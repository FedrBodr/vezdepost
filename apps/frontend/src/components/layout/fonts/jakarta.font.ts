import localFont from 'next/font/local';
import './jakarta.fallback.css';

// Plus Jakarta Sans as Google Fonts serves it (v12, OFL-1.1, see OFL.txt): one
// file per subset, kept here so that the build downloads nothing. The font has
// no Russian letters, they are drawn by jakarta.fallback.css.
// next/font reads the options at build time: they have to be written out, and
// one call takes one unicode-range. Latin is the last one, as in the list of
// Google: the last face wins where the ranges overlap.
const cyrillicExt = localFont({
  src: [
    {
      path: './plus-jakarta-sans-cyrillic-ext.woff2',
      weight: '500 600',
      style: 'normal',
    },
    {
      path: './plus-jakarta-sans-cyrillic-ext-italic.woff2',
      weight: '500 600',
      style: 'italic',
    },
  ],
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: 'font-family', value: "'Plus Jakarta Sans'" },
    {
      prop: 'unicode-range',
      value:
        'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F',
    },
  ],
});

const vietnamese = localFont({
  src: [
    {
      path: './plus-jakarta-sans-vietnamese.woff2',
      weight: '500 600',
      style: 'normal',
    },
    {
      path: './plus-jakarta-sans-vietnamese-italic.woff2',
      weight: '500 600',
      style: 'italic',
    },
  ],
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: 'font-family', value: "'Plus Jakarta Sans'" },
    {
      prop: 'unicode-range',
      value:
        'U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB',
    },
  ],
});

const latinExt = localFont({
  src: [
    {
      path: './plus-jakarta-sans-latin-ext.woff2',
      weight: '500 600',
      style: 'normal',
    },
    {
      path: './plus-jakarta-sans-latin-ext-italic.woff2',
      weight: '500 600',
      style: 'italic',
    },
  ],
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: 'font-family', value: "'Plus Jakarta Sans'" },
    {
      prop: 'unicode-range',
      value:
        'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF',
    },
  ],
});

export const jakartaSans = localFont({
  src: [
    {
      path: './plus-jakarta-sans-latin.woff2',
      weight: '500 600',
      style: 'normal',
    },
    {
      path: './plus-jakarta-sans-latin-italic.woff2',
      weight: '500 600',
      style: 'italic',
    },
  ],
  adjustFontFallback: false,
  // Turbopack puts the name of the variable into the class, not the declared family
  fallback: ['Plus Jakarta Sans', 'Plus Jakarta Sans Fallback'],
  declarations: [
    { prop: 'font-family', value: "'Plus Jakarta Sans'" },
    {
      prop: 'unicode-range',
      value:
        'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD',
    },
  ],
});
