import type { Formatted, FormattedSection, VerticalAlign } from '@maplibre/maplibre-gl-style-spec';

import type { ImagePosition } from '../assets/image-atlas';
import type { StyleGlyph } from '../style/style-glyph';
import { warnOnce } from '../util/errors';
import { codePointAllowsIdeographicBreaking } from '../util/unicode-properties.g';
import { segmentGraphemes } from './bidi';
import ONE_EM from './one-em';
import { charIsWhitespace } from './script-detection';
import { verticalizePunctuation } from './verticalize-punctuation';

export interface TextSectionOptions {
  scale: number;
  verticalAlign: VerticalAlign;
  fontStack: string;
}

export interface ImageSectionOptions {
  scale: number;
  verticalAlign: VerticalAlign;
  imageName: string;
}

export type SectionOptions = TextSectionOptions | ImageSectionOptions;

// Max number of images in label is 6401 U+E000–U+F8FF that covers
// Basic Multilingual Plane Unicode Private Use Area (PUA).
const PUAbegin = 0xE000;
const PUAend = 0xF8FF;

interface Break {
  index: number;
  x: number;
  priorBreak: Break | null;
  badness: number;
}

// using computed properties due to https://github.com/facebook/flow/issues/380
/* eslint no-useless-computed-key: 0 */

const breakable: {
  [_: number]: boolean;
} = {
  [0x0A]: true, // newline
  [0x0D]: true, // carriage return; a CRLF remains one grapheme
  [0x20]: true, // space
  [0x26]: true, // ampersand
  [0x29]: true, // right parenthesis
  [0x2B]: true, // plus sign
  [0x2D]: true, // hyphen-minus
  [0x2F]: true, // solidus
  [0xAD]: true, // soft hyphen
  [0xB7]: true, // middle dot
  [0x200B]: true, // zero-width space
  [0x2010]: true, // hyphen
  [0x2013]: true, // en dash
  [0x2027]: true, // interpunct
  // Many other characters may be reasonable breakpoints
  // Consider "neutral orientation" characters in codePointHasNeutralVerticalOrientation in unicode_properties
};

// Allow breaks depending on the following character
const breakableBefore: {
  [_: number]: boolean;
} = {
  [0x28]: true, // left parenthesis
};

function getGlyphAdvance(
  glyph: string,
  section: SectionOptions,
  glyphMap: {
    [_: string]: {
      [_: string]: StyleGlyph;
    };
  },
  imagePositions: { [_: string]: ImagePosition },
  spacing: number,
  layoutTextSize: number,
): number {
  if ('fontStack' in section) {
    const positions = glyphMap[section.fontStack];
    const styleGlyph = positions?.[glyph];
    if (!styleGlyph)
      return 0;
    return styleGlyph.metrics.advance * section.scale + spacing;
  }
  else {
    const imagePosition = imagePositions[section.imageName];
    if (!imagePosition)
      return 0;
    return imagePosition.displaySize[0] * section.scale * ONE_EM / layoutTextSize + spacing;
  }
}

function calculateBadness(lineWidth: number, targetWidth: number, penalty: number, isLastBreak: boolean) {
  const raggedness = (lineWidth - targetWidth) ** 2;
  if (isLastBreak) {
    // Favor finals lines shorter than average over longer than average
    if (lineWidth < targetWidth) {
      return raggedness / 2;
    }
    else {
      return raggedness * 2;
    }
  }

  return raggedness + Math.abs(penalty) * penalty;
}

function calculatePenalty(codePoint: number, nextCodePoint: number, penalizableIdeographicBreak: boolean) {
  let penalty = 0;
  // Force break on newline
  if (codePoint === 0x0A || codePoint === 0x0D) {
    penalty -= 10000;
  }
  // Penalize breaks between characters that allow ideographic breaking because
  // they are less preferable than breaks at spaces (or zero width spaces).
  if (penalizableIdeographicBreak) {
    penalty += 150;
  }

  // Penalize open parenthesis at end of line
  if (codePoint === 0x28 || codePoint === 0xFF08) {
    penalty += 50;
  }

  // Penalize close parenthesis at beginning of line
  if (nextCodePoint === 0x29 || nextCodePoint === 0xFF09) {
    penalty += 50;
  }
  return penalty;
}

function evaluateBreak(
  breakIndex: number,
  breakX: number,
  targetWidth: number,
  potentialBreaks: Break[],
  penalty: number,
  isLastBreak: boolean,
): Break {
  // We could skip evaluating breaks where the line length (breakX - priorBreak.x) > maxWidth
  //  ...but in fact we allow lines longer than maxWidth (if there's no break points)
  //  ...and when targetWidth and maxWidth are close, strictly enforcing maxWidth can give
  //     more lopsided results.

  let bestPriorBreak: Break | null = null;
  let bestBreakBadness = calculateBadness(breakX, targetWidth, penalty, isLastBreak);

  for (const potentialBreak of potentialBreaks) {
    const lineWidth = breakX - potentialBreak.x;
    const breakBadness
      = calculateBadness(lineWidth, targetWidth, penalty, isLastBreak) + potentialBreak.badness;
    if (breakBadness <= bestBreakBadness) {
      bestPriorBreak = potentialBreak;
      bestBreakBadness = breakBadness;
    }
  }

  return {
    index: breakIndex,
    x: breakX,
    priorBreak: bestPriorBreak,
    badness: bestBreakBadness,
  };
}

function leastBadBreaks(lastLineBreak?: Break | null): number[] {
  if (!lastLineBreak) {
    return [];
  }
  return leastBadBreaks(lastLineBreak.priorBreak).concat(lastLineBreak.index);
}

export class TaggedString {
  text: string;
  sections: SectionOptions[];
  /** Maps each character in `text` to its corresponding entry in `sections`. */
  sectionIndex: number[];
  imageSectionID: number | null;

  constructor(text: string = '', sections: SectionOptions[] = [], sectionIndex: number[] = []) {
    this.text = text;
    this.sections = sections;
    this.sectionIndex = sectionIndex;
    this.imageSectionID = null;
  }

  static fromFeature(text: Formatted, defaultFontStack: string): TaggedString {
    const result = new TaggedString();
    for (const section of text.sections) {
      if (!section.image) {
        result.addTextSection(section, defaultFontStack);
      }
      else {
        result.addImageSection(section);
      }
    }
    return result;
  }

  length(): number {
    return [...this.text].length;
  }

  getSection(index: number): SectionOptions {
    return this.sections[this.sectionIndex[index]];
  }

  getSectionIndex(index: number): number {
    return this.sectionIndex[index];
  }

  /** A font draws a whole grapheme, while formatted sections retain independent styles. */
  * getGlyphs(): Generator<{ text: string; index: number }> {
    let index = 0;
    for (const { segment } of segmentGraphemes(this.text)) {
      let text = '';
      let start = index;
      let sectionIndex = this.getSectionIndex(index);
      for (const character of segment) {
        const nextSectionIndex = this.getSectionIndex(index);
        if (nextSectionIndex !== sectionIndex) {
          yield { text, index: start };
          text = '';
          start = index;
          sectionIndex = nextSectionIndex;
        }
        text += character;
        index++;
      }
      yield { text, index: start };
    }
  }

  verticalizePunctuation(): void {
    this.text = verticalizePunctuation(this.text);
  }

  /**
   * Returns whether the text contains zero-width spaces.
   *
   * Some tilesets such as Streets insert ZWSPs as hints for line
   * breaking in CJK text.
   */
  hasZeroWidthSpaces(): boolean {
    return this.text.includes('\u200B');
  }

  trim(): void {
    const leadingWhitespace = this.text.match(/^\s*/);
    const leadingLength = leadingWhitespace ? leadingWhitespace[0].length : 0;
    // Require a preceding non-space character to avoid overlapping leading and trailing matches.
    const trailingWhitespace = this.text.match(/\S\s*$/);
    const trailingLength = trailingWhitespace
      ? trailingWhitespace[0].length - 1
      : 0;
    this.text = this.text.substring(leadingLength, this.text.length - trailingLength);
    this.sectionIndex = this.sectionIndex.slice(leadingLength, this.sectionIndex.length - trailingLength);
  }

  substring(start: number, end: number): TaggedString {
    const text = [...this.text].slice(start, end).join('');
    const sectionIndex = this.sectionIndex.slice(start, end);
    return new TaggedString(text, this.sections, sectionIndex);
  }

  /**
   * Converts a Unicode code point index to a UTF-16 code unit index.
   */
  toCodeUnitIndex(unicodeIndex: number): number {
    return [...this.text].slice(0, unicodeIndex).join('').length;
  }

  toString(): string {
    return this.text;
  }

  getMaxScale(): number {
    return this.sectionIndex.reduce((max, index) => Math.max(max, this.sections[index].scale), 0);
  }

  getMaxImageSize(imagePositions: { [_: string]: ImagePosition }): {
    maxImageWidth: number;
    maxImageHeight: number;
  } {
    let maxImageWidth = 0;
    let maxImageHeight = 0;
    for (let i = 0; i < this.length(); i++) {
      const section = this.getSection(i);
      if ('imageName' in section) {
        const imagePosition = imagePositions[section.imageName];
        if (!imagePosition)
          continue;
        const size = imagePosition.displaySize;
        maxImageWidth = Math.max(maxImageWidth, size[0]);
        maxImageHeight = Math.max(maxImageHeight, size[1]);
      }
    }
    return { maxImageWidth, maxImageHeight };
  }

  addTextSection(section: FormattedSection, defaultFontStack: string): void {
    this.text += section.text;
    this.sections.push({
      scale: section.scale || 1,
      verticalAlign: section.verticalAlign || 'bottom',
      fontStack: section.fontStack || defaultFontStack,
    });
    const index = this.sections.length - 1;
    this.sectionIndex.push(...[...section.text].map(() => index));
  }

  addImageSection(section: FormattedSection): void {
    const imageName = section.image ? section.image.name : '';
    if (imageName.length === 0) {
      warnOnce('Can\'t add FormattedSection with an empty image.');
      return;
    }

    const nextImageSectionCharCode = this.getNextImageSectionCharCode();
    if (!nextImageSectionCharCode) {
      warnOnce(`Reached maximum number of images ${PUAend - PUAbegin + 2}`);
      return;
    }

    this.text += String.fromCharCode(nextImageSectionCharCode);
    this.sections.push({
      scale: 1,
      verticalAlign: section.verticalAlign || 'bottom',
      imageName,
    });
    this.sectionIndex.push(this.sections.length - 1);
  }

  getNextImageSectionCharCode(): number | null {
    if (!this.imageSectionID) {
      this.imageSectionID = PUAbegin;
      return this.imageSectionID;
    }

    if (this.imageSectionID >= PUAend)
      return null;
    return ++this.imageSectionID;
  }

  determineLineBreaks(
    spacing: number,
    maxWidth: number,
    glyphMap: {
      [_: string]: {
        [_: string]: StyleGlyph;
      };
    },
    imagePositions: { [_: string]: ImagePosition },
    layoutTextSize: number,
  ): number[] {
    const potentialLineBreaks: Break[] = [];
    const targetWidth = this.determineAverageLineWidth(spacing, maxWidth, glyphMap, imagePositions, layoutTextSize);

    const hasZeroWidthSpaces = this.hasZeroWidthSpaces();
    const graphemes = Array.from(segmentGraphemes(this.text), value => value.segment);
    const glyphs = Array.from(this.getGlyphs());
    let glyphIndex = 0;

    let currentX = 0;

    let codePointIndex = 0;
    for (const [index, grapheme] of graphemes.entries()) {
      const section = this.getSection(codePointIndex);
      const codePoint = grapheme.codePointAt(0)!;
      const end = codePointIndex + [...grapheme].length;
      while (glyphIndex < glyphs.length && glyphs[glyphIndex].index < end) {
        const glyph = glyphs[glyphIndex++];
        if (!charIsWhitespace(glyph.text.codePointAt(0)!))
          currentX += getGlyphAdvance(glyph.text, this.getSection(glyph.index), glyphMap, imagePositions, spacing, layoutTextSize);
      }
      codePointIndex = end;

      // Ideographic characters, spaces, and word-breaking punctuation that often appear without
      // surrounding spaces.
      const next = graphemes[index + 1];
      if (next !== undefined) {
        const ideographicBreak = codePointAllowsIdeographicBreaking(codePoint);
        const nextCodePoint = next.codePointAt(0)!;
        if (breakable[codePoint] || ideographicBreak || 'imageName' in section || (graphemes[index + 2] !== undefined && breakableBefore[nextCodePoint])) {
          potentialLineBreaks.push(
            evaluateBreak(
              codePointIndex,
              currentX,
              targetWidth,
              potentialLineBreaks,
              calculatePenalty(codePoint, nextCodePoint, ideographicBreak && hasZeroWidthSpaces),
              false,
            ),
          );
        }
      }
    }

    return leastBadBreaks(
      evaluateBreak(
        codePointIndex,
        currentX,
        targetWidth,
        potentialLineBreaks,
        0,
        true,
      ),
    );
  }

  determineAverageLineWidth(
    spacing: number,
    maxWidth: number,
    glyphMap: {
      [_: string]: {
        [_: string]: StyleGlyph;
      };
    },
    imagePositions: { [_: string]: ImagePosition },
    layoutTextSize: number,
  ): number {
    let totalWidth = 0;

    for (const glyph of this.getGlyphs()) {
      const section = this.getSection(glyph.index);
      totalWidth += getGlyphAdvance(glyph.text, section, glyphMap, imagePositions, spacing, layoutTextSize);
    }

    const lineCount = Math.max(1, Math.ceil(totalWidth / maxWidth));
    return totalWidth / lineCount;
  }
}
