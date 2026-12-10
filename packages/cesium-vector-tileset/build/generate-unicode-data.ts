import * as fs from 'node:fs';
import process from 'node:process';
import * as regenerate from 'regenerate';

/**
 * The heuristics in the functions below are based on this version of the
 * Unicode Standard. This constant should match the `@unicode/unicode-*` package
 * in package.json.
 *
 * When upgrading to a new version of the standard, consider any new scripts,
 * blocks, and characters that may require different script detection.
 */
const unicodeVersion = '17.0.0';

async function createSet(blocks: string[], scripts: string[]): Promise<regenerate.regenerate> {
  const set = regenerate.default();

  // @unicode/unicode-* v2 ships ESM only (`code-points.mjs`); v1 used
  // `code-points.js`. Import the ESM file so the generator keeps working
  // against the installed major.
  for (const block of blocks) {
    const slug = block.replace(/[- ]/g, '_');
    set.add((await import(`@unicode/unicode-${unicodeVersion}/Block/${slug}/code-points.mjs`)).default);
  }

  for (const script of scripts) {
    const slug = script.replace(/[- ]/g, '_');
    set.add((await import(`@unicode/unicode-${unicodeVersion}/Script/${slug}/code-points.mjs`)).default);
  }

  return set;
}

async function usesLocalIdeographFontFamily(): Promise<string> {
  // Local rendering is preferred for Unicode code blocks that represent
  // writing systems for which TinySDF produces optimal results and greatly
  // reduces bandwidth consumption. In general, TinySDF is best for any
  // writing system typically set in a monospaced font. With more than 99,000
  // codepoints accessed essentially at random, Hanzi/Kanji/Hanja (from the
  // CJK Unified Ideographs blocks) is the canonical example of wasteful
  // bandwidth consumption when rendered remotely. For visual consistency
  // within CJKV text, even relatively small CJKV and other siniform code
  // blocks prefer local rendering.
  const set = await createSet([
    'CJK Compatibility Forms',
    'CJK Compatibility',
    'CJK Radicals Supplement',
    'CJK Strokes',
    'CJK Unified Ideographs',
    'Enclosed CJK Letters And Months',
    'Enclosed Ideographic Supplement',
    'Halfwidth And Fullwidth Forms',
    'Hangul Syllables',
    'Hiragana',
    'Ideographic Symbols And Punctuation',
    'Kana Extended-A',
    'Kana Extended-B',
    'Kana Supplement',
    'Kangxi Radicals',
    'Katakana', // includes "ー"
    'Katakana Phonetic Extensions',
    // memo: these symbols are not all. others could be added if needed.
    'CJK Symbols And Punctuation', // 、。〃〄々〆〇〈〉《》「...
    'Halfwidth And Fullwidth Forms',
    'Small Kana Extension',
    'Vertical Forms',
  ], [
    'Bopomofo',
    'Han',
    'Hangul',
    'Hiragana',
    'Katakana',
    'Khitan Small Script',
    'Nushu',
    'Tangut',
    'Yi',
  ]);

  set.add((await import(`@unicode/unicode-${unicodeVersion}/Binary_Property/Ideographic/code-points.mjs`)).default);

  return set.toString();
}

async function allowsIdeographicBreaking(): Promise<string> {
  // Unicode only considers CJKV to be ideographic, but some other scripts mix
  // with CJKV so can also have ideographic line breaking.
  const set = await createSet([
    'CJK Compatibility Forms',
    'CJK Compatibility',
    'CJK Radicals Supplement',
    'CJK Strokes',
    'CJK Symbols And Punctuation',
    'Enclosed CJK Letters And Months',
    'Enclosed Ideographic Supplement',
    'Halfwidth And Fullwidth Forms',
    'Ideographic Description Characters',
    'Ideographic Symbols And Punctuation',
    'Kana Extended-A',
    'Kana Extended-B',
    'Kana Supplement',
    'Kangxi Radicals',
    'Katakana Phonetic Extensions',
    'Small Kana Extension',
    'Vertical Forms',
  ], [
    'Bopomofo',
    'Han',
    'Hiragana',
    'Katakana',
    'Khitan Small Script',
    'Nushu',
    'Tangut',
    'Yi',
  ]);

  return set.toString();
}

// The following logic comes from
// <https://www.unicode.org/Public/17.0.0/ucd/VerticalOrientation.txt>.
// Keep it synchronized with
// <https://www.unicode.org/Public/UCD/latest/ucd/VerticalOrientation.txt>.
// The data file denotes with “U” or “Tu” any codepoint that may be drawn
// upright in vertical text but does not distinguish between upright and
// “neutral” characters.

async function hasUprightVerticalOrientation(): Promise<string> {
  const set = await createSet([
    'Alchemical Symbols',
    'Anatolian Hieroglyphs',
    'Byzantine Musical Symbols',
    'Chess Symbols',
    'CJK Compatibility Forms',
    'CJK Compatibility',
    'CJK Strokes',
    'CJK Symbols And Punctuation',
    'Counting Rod Numerals',
    'Domino Tiles',
    'Emoticons',
    'Enclosed Alphanumeric Supplement',
    'Enclosed CJK Letters And Months',
    'Geometric Shapes Extended',
    'Halfwidth And Fullwidth Forms',
    'Ideographic Description Characters',
    'Kanbun',
    'Katakana',
    'Mahjong Tiles',
    'Mayan Numerals',
    'Meroitic Hieroglyphs',
    'Miscellaneous Symbols And Pictographs',
    'Miscellaneous Symbols Supplement',
    'Musical Symbols',
    'Ornamental Dingbats',
    'Playing Cards',
    'Siddham',
    'Small Form Variants',
    'Small Kana Extension',
    'Soyombo',
    'Supplemental Symbols And Pictographs',
    'Sutton SignWriting',
    'Symbols And Pictographs Extended-A',
    'Tai Xuan Jing Symbols',
    'Transport And Map Symbols',
    'Vertical Forms',
    'Yijing Hexagram Symbols',
    'Zanabazar Square',
    'Znamenny Musical Notation',
  ], [
    'Bopomofo',
    'Canadian Aboriginal',
    'Han',
    'Hangul',
    'Hiragana',
    'Katakana',
    'Khitan Small Script',
    'Nushu',
    'Tangut',
    'Yi',
  ]);

  set.add(0x02EA /* modifier letter yin departing tone mark */);
  set.add(0x02EB /* modifier letter yang departing tone mark */);

  // Exceptions to CJK Compatibility Forms
  set.removeRange(0xFE49 /* dashed overline */, 0xFE4F /* wavy low line */);

  // Exceptions to CJK Symbols and Punctuation
  set.removeRange(0x3008 /* left angle bracket */, 0x3011 /* right black lenticular bracket */);
  set.removeRange(0x3014 /* left tortoise shell bracket */, 0x301F /* low double prime quotation mark */);
  set.remove(0x3030 /* wavy dash */);

  // Exceptions to Katakana
  set.remove(0x30FC /* katakana-hiragana prolonged sound mark */);

  // Exceptions to Halfwidth and Fullwidth Forms
  set.remove(0xFF08 /* fullwidth left parenthesis */);
  set.remove(0xFF09 /* fullwidth right parenthesis */);
  set.remove(0xFF0D /* fullwidth hyphen-minus */);
  set.removeRange(0xFF1A /* fullwidth colon */, 0xFF1E /* fullwidth greater-than sign */);
  set.remove(0xFF3B /* fullwidth left square bracket */);
  set.remove(0xFF3D /* fullwidth right square bracket */);
  set.remove(0xFF3F /* fullwidth low line */);
  set.removeRange(0xFF5B /* fullwidth left curly bracket */, 0xFFDF);
  set.remove(0xFFE3 /* fullwidth macron */);
  set.removeRange(0xFFE8 /* halfwidth forms light vertical */, 0xFFEF);

  // Exceptions to Small Form Variants
  set.removeRange(0xFE58 /* small em dash */, 0xFE5E /* small right tortoise shell bracket */);
  set.removeRange(0xFE63 /* small hyphen-minus */, 0xFE66 /* small equals sign */);

  return set.toString();
}

async function hasNeutralVerticalOrientation(): Promise<string> {
  const set = await createSet([
    'CJK Compatibility Forms',
    'CJK Symbols And Punctuation',
    'Control Pictures',
    'Enclosed Alphanumerics',
    'Geometric Shapes',
    'Halfwidth And Fullwidth Forms',
    'Katakana',
    'Letterlike Symbols',
    'Miscellaneous Symbols',
    'Number Forms',
    'Optical Character Recognition',
    'Private Use Area',
    'Small Form Variants',
    'Supplementary Private Use Area-A',
    'Supplementary Private Use Area-B',
  ], []);

  // Latin-1 Supplement
  set.add(0x00A7 /* section sign */);
  set.add(0x00A9 /* copyright sign */);
  set.add(0x00AE /* registered sign */);
  set.add(0x00B1 /* plus-minus sign */);
  set.add(0x00BC /* vulgar fraction one quarter */);
  set.add(0x00BD /* vulgar fraction one half */);
  set.add(0x00BE /* vulgar fraction three quarters */);
  set.add(0x00D7 /* multiplication sign */);
  set.add(0x00F7 /* division sign */);

  // General Punctuation
  set.add(0x2016 /* double vertical line */);
  set.add(0x2020 /* dagger */);
  set.add(0x2021 /* double dagger */);
  set.add(0x2030 /* per mille sign */);
  set.add(0x2031 /* per ten thousand sign */);
  set.add(0x203B /* reference mark */);
  set.add(0x203C /* double exclamation mark */);
  set.add(0x2042 /* asterism */);
  set.add(0x2047 /* double question mark */);
  set.add(0x2048 /* question exclamation mark */);
  set.add(0x2049 /* exclamation question mark */);
  set.add(0x2051 /* two asterisks aligned vertically */);

  // Miscellaneous Technical
  set.addRange(0x2300 /* diameter sign */, 0x2307 /* wavy line */);
  set.addRange(0x230C /* bottom right crop */, 0x231F /* bottom right corner */);
  set.addRange(0x2324 /* up arrowhead between two horizontal bars */, 0x2328 /* keyboard */);
  set.add(0x232B /* erase to the left */);
  set.addRange(0x237D /* shouldered open box */, 0x239A /* clear screen symbol */);
  set.addRange(0x23BE /* dentistry symbol light vertical and top right */, 0x23CD /* square foot */);
  set.add(0x23CF /* eject symbol */);
  set.addRange(0x23D1 /* metrical breve */, 0x23DB /* fuse */);
  set.addRange(0x23E2 /* white trapezium */, 0x23FF);

  // Exceptions to Control Pictures
  set.remove(0x2423 /* open box */);

  // Exceptions to Miscellaneous Symbols
  set.removeRange(0x261A /* black left pointing index */, 0x261F /* white down pointing index */);

  // Miscellaneous Symbols and Arrows
  set.addRange(0x2B12 /* square with top half black */, 0x2B2F /* white vertical ellipse */);
  set.addRange(0x2B50 /* white medium star */, 0x2B59 /* heavy circled saltire */);
  set.addRange(0x2BB8 /* upwards white arrow from bar with horizontal bar */, 0x2BEB);

  set.add(0x221E /* infinity */);
  set.add(0x2234 /* therefore */);
  set.add(0x2235 /* because */);
  set.addRange(0x2700 /* black safety scissors */, 0x2767 /* rotated floral heart bullet */);
  set.addRange(0x2776 /* dingbat negative circled digit one */, 0x2793 /* dingbat negative circled sans-serif number ten */);
  set.add(0xFFFC /* object replacement character */);
  set.add(0xFFFD /* replacement character */);

  return set.toString();
}

async function requiresComplexTextShaping(): Promise<string> {
  // This is a rough heuristic: whether we "can render" a script
  // actually depends on the properties of the font being used
  // and whether differences from the ideal rendering are considered
  // semantically significant.

  // These blocks cover common scripts that require
  // complex text shaping, based on unicode script metadata:
  // https://www.unicode.org/repos/cldr/trunk/common/properties/scriptMetadata.txt
  // where "Web Rank <= 32" "Shaping Required = YES"
  const set = await createSet([
    'Bengali',
    'Devanagari',
    'Gujarati',
    'Gurmukhi',
    'Kannada',
    'Khmer',
    'Malayalam',
    'Myanmar',
    'Oriya',
    'Tamil',
    'Telugu',
    'Tibetan',
    'Sinhala',
  ], []);

  return set.toString();
}

const downloadedRows = new Map<string, Promise<string[][]>>();
/**
 * The rows of one file of the Unicode Character Database, each split into its fields, with the
 * comments and blank lines dropped. A file is downloaded from unicode.org and parsed once, and kept
 * for the rest of the run.
 */
function unicodeDataRows(file: string): Promise<string[][]> {
  if (!downloadedRows.has(file)) {
    downloadedRows.set(file, (async () => {
      const url = `https://www.unicode.org/Public/${unicodeVersion}/ucd/${file}`;
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to download ${url}: ${response.status} ${response.statusText}`);
      }
      return (await response.text())
        .split('\n')
        .map(line => line.split('#')[0])
        .filter(line => line.trim())
        .map(line => line.split(';').map(field => field.trim()));
    })());
  }
  return downloadedRows.get(file);
}

/**
 * The blocks the Arabic script is written from, plus the two joiners that steer it.
 *
 * Letters outside these blocks have no Arabic presentation forms. Transparent marks and format
 * controls from any block still affect joining between Arabic letters and are tabulated separately.
 */
const arabicBlocks: Array<[number, number]> = [
  [0x0600, 0x06FF],
  [0x0750, 0x077F],
  [0x0870, 0x089F],
  [0x08A0, 0x08FF],
  [0xFB50, 0xFDFF],
  [0xFE70, 0xFEFF],
  [0x200C, 0x200D],
];

function isArabic(codePoint: number): boolean {
  return arabicBlocks.some(([start, end]) => codePoint >= start && codePoint <= end);
}

/**
 * How a character joins to the ones beside it: `R` to the character before it, `L` to the one after
 * it, `D` to both, `C` without being written itself, `T` not at all while letting the two around it
 * join through it, and `U` not at all.
 */
type JoiningType = 'R' | 'L' | 'D' | 'C' | 'U' | 'T';

/**
 * The joining type of every character: which side, if any, it joins the letters beside it on.
 *
 * `DerivedJoiningType.txt` states the property for every code point, the combining marks and format
 * characters that join through included.
 */
async function readJoiningTypes(): Promise<Map<number, JoiningType>> {
  const joiningTypes = new Map<number, JoiningType>();

  for (const [codePoints, type] of await unicodeDataRows('extracted/DerivedJoiningType.txt')) {
    const [first, last] = codePoints.split('..').map(hex => Number.parseInt(hex, 16));
    for (let codePoint = first; codePoint <= (last ?? first); codePoint++) {
      joiningTypes.set(codePoint, type as JoiningType);
    }
  }

  return joiningTypes;
}

/** The four shapes a cursive script writes a letter in. */
interface PresentationForms { isolated: number; final: number; initial: number; medial: number }

/**
 * Tatweel, the stroke a word is stretched along, and the space a mark is shown over on its own.
 *
 * A mark has no shape without a letter under it, so the database gives its presentation forms as
 * decompositions onto one of these: `<medial> 0640 064B` is "fathatan, as written over a letter
 * mid-word", and `<isolated> 0020 064B` is the same mark standing by itself.
 */
const markCarriers = new Set([0x0020, 0x0640]);

/**
 * The Presentation Forms shape of each Arabic letter, and the two shapes of each lam-alef ligature.
 *
 * The shapes come from the compatibility decompositions of the presentation blocks: `<final> 0628`
 * is what says U+FE90 is the final form of beh.
 *
 * Of the two-character decompositions only lam-alef is taken. It is the one ligature Arabic shaping
 * is required to form; the rest of the presentation blocks are typographic ligatures, which a font
 * offers and the text is free to do without.
 */
async function readPresentationForms(): Promise<{
  forms: Map<number, PresentationForms>;
  ligatures: Map<string, { isolated: number; final: number }>;
}> {
  const forms = new Map<number, PresentationForms>();
  const ligatures = new Map<string, { isolated: number; final: number }>();

  for (const row of await unicodeDataRows('UnicodeData.txt')) {
    const codePoint = Number.parseInt(row[0], 16);
    if (codePoint < 0xFB50 || codePoint > 0xFEFF)
      continue;

    const match = /^<(isolated|final|initial|medial)>\s+(\S.*)$/.exec(row[5]);
    if (!match)
      continue;

    const shape = match[1] as keyof PresentationForms;
    const bases = match[2].split(/\s+/).map(base => Number.parseInt(base, 16));
    const carried = bases.length === 2 && markCarriers.has(bases[0]);

    if (bases.length === 1 || carried) {
      const base = carried ? bases[1] : bases[0];
      const existing = forms.get(base) ?? {
        isolated: 0,
        final: 0,
        initial: 0,
        medial: 0,
      };
      existing[shape] = codePoint;
      forms.set(base, existing);
    }
    else if (codePoint >= 0xFEF5 && codePoint <= 0xFEFC) {
      const pair = String.fromCodePoint(...bases);
      const existing = ligatures.get(pair) ?? { isolated: 0, final: 0 };
      existing[shape as 'isolated' | 'final'] = codePoint;
      ligatures.set(pair, existing);
    }
  }

  return { forms, ligatures };
}

/**
 * Packs a sorted list of code points into `start,length` pairs, delta-encoded in base 36.
 *
 * The joining types run in long unbroken stretches, so the ranges take a fraction of the space the
 * code points would.
 */
function encodeCodePointRanges(codePoints: number[]): string {
  const ranges: number[][] = [];
  for (const codePoint of codePoints.sort((a, b) => a - b)) {
    const last = ranges[ranges.length - 1];
    if (last && last[0] + last[1] === codePoint) {
      last[1]++;
    }
    else {
      ranges.push([codePoint, 1]);
    }
  }

  let previousEnd = 0;
  return ranges
    .map(([start, length]) => {
      const encoded = `${(start - previousEnd).toString(36)},${length.toString(36)}`;
      previousEnd = start + length;
      return encoded;
    })
    .join(';');
}

/** The joining types, as one encoded set of ranges per type, ready to print as an object literal. */
async function encodedJoiningTypes(): Promise<string> {
  const byType = new Map<JoiningType, number[]>();
  for (const [codePoint, type] of await readJoiningTypes()) {
    if (type === 'U' || (type !== 'T' && !isArabic(codePoint)))
      continue;
    byType.set(type, (byType.get(type) ?? []).concat(codePoint));
  }

  return [...byType]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, codePoints]) => `    ${type}: '${encodeCodePointRanges(codePoints)}',`)
    .join('\n');
}

/** Each Arabic letter's four presentation forms, ready to print as an object literal. */
async function encodedPresentationForms(): Promise<string> {
  return [
    ...(await readPresentationForms()).forms,
  ]
    .sort(([a], [b]) => a - b)
    .map(([base, { isolated, final, initial, medial }]) =>
      `    ${base}: [${isolated}, ${final}, ${initial}, ${medial}],`)
    .join('\n');
}

/** The lam-alef ligatures, ready to print as an object literal. */
async function encodedLigatures(): Promise<string> {
  return [
    ...(await readPresentationForms()).ligatures,
  ]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([pair, { isolated, final }]) => {
      const escaped = [...pair]
        .map(character => `\\u${character.codePointAt(0).toString(16).padStart(4, '0')}`)
        .join('');
      return `    '${escaped}': [${isolated}, ${final}],`;
    })
    .join('\n');
}

async function main(): Promise<void> {
  const [localIdeographFontFamily, ideographicBreaking, uprightOrientation, neutralOrientation, complexTextShaping, joiningTypes, presentationForms, ligatures] = await Promise.all([
    usesLocalIdeographFontFamily(),
    allowsIdeographicBreaking(),
    hasUprightVerticalOrientation(),
    hasNeutralVerticalOrientation(),
    requiresComplexTextShaping(),
    encodedJoiningTypes(),
    encodedPresentationForms(),
    encodedLigatures(),
  ]);

  fs.writeFileSync(new URL('../src/util/unicode-properties.g.ts', import.meta.url), `// This file is generated. Edit build/generate-unicode-data.ts, then run \`npm run generate-unicode-data\`.

/**
 * Returns whether the fallback fonts specified by the
 * \`localIdeographFontFamily\` map option apply to the given codepoint. 
 */
export function codePointUsesLocalIdeographFontFamily(codePoint: number): boolean {
    // eslint-disable-next-line regexp/no-dupe-characters-character-class -- Unicode ranges overlap by design
    return /${localIdeographFontFamily}/gim.test(String.fromCodePoint(codePoint));
}

/**
 * Returns whether the given codepoint participates in ideographic line
 * breaking.
 */
export function codePointAllowsIdeographicBreaking(codePoint: number): boolean {
    // eslint-disable-next-line regexp/no-dupe-characters-character-class -- Unicode ranges overlap by design
    return /${ideographicBreaking}/gim.test(String.fromCodePoint(codePoint));
}

/**
 * Returns true if the given Unicode codepoint identifies a character with
 * upright orientation.
 *
 * A character has upright orientation if it is drawn upright (unrotated)
 * whether the line is oriented horizontally or vertically, even if both
 * adjacent characters can be rotated. For example, a Chinese character is
 * always drawn upright. An uprightly oriented character causes an adjacent
 * “neutral” character to be drawn upright as well.
 */
export function codePointHasUprightVerticalOrientation(codePoint: number): boolean {
    // eslint-disable-next-line regexp/no-dupe-characters-character-class -- Unicode ranges overlap by design
    return /${uprightOrientation}/gim.test(String.fromCodePoint(codePoint));
}

/**
 * Returns true if the given Unicode codepoint identifies a character with
 * neutral orientation.
 *
 * A character has neutral orientation if it may be drawn rotated or unrotated
 * when the line is oriented vertically, depending on the orientation of the
 * adjacent characters. For example, along a vertically oriented line, the
 * vulgar fraction ½ is drawn upright among Chinese characters but rotated among
 * Latin letters. A neutrally oriented character does not influence whether an
 * adjacent character is drawn upright or rotated.
 */
export function codePointHasNeutralVerticalOrientation(codePoint: number): boolean {
    // eslint-disable-next-line regexp/no-dupe-characters-character-class -- Unicode ranges overlap by design
    return /${neutralOrientation}/gim.test(String.fromCodePoint(codePoint));
}

/**
 * Returns whether the give codepoint is likely to require complex text shaping.
 */
export function codePointRequiresComplexTextShaping(codePoint: number): boolean {
    // eslint-disable-next-line regexp/no-dupe-characters-character-class -- Unicode ranges overlap by design
    return /${complexTextShaping}/gim.test(String.fromCodePoint(codePoint));
}

/** Delta-encoded Arabic joining types from Unicode ${unicodeVersion}. */
export const ENCODED_JOINING_TYPES: Record<string, string> = {
${joiningTypes}
};

/** Arabic glyph forms, indexed as isolated, final, initial, medial. */
export const PRESENTATION_FORMS: Record<number, [number, number, number, number]> = {
${presentationForms}
};

/** Required lam-alef ligatures, indexed as isolated, final. */
export const LIGATURES: Record<string, [number, number]> = {
${ligatures}
};
`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${String(error)}\n`);
  process.exitCode = 1;
});
