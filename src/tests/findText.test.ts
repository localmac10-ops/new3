import { describe, expect, it } from 'vitest';
import { findInText, makeFinder } from '../core/findText';

/** The stretches of `text` that were found, as the reader would see them marked. */
const found = (text: string, query: string) => findInText(text, query).map((r) => text.slice(r.start, r.end));

describe('finding text in a line', () => {
  it('does not care about capitals', () => {
    expect(found('Between Asha Verma and ASHA, asha.verma@example.in', 'aSHa')).toEqual(['Asha', 'ASHA', 'asha']);
  });

  it('gives places in the text as it was written', () => {
    expect(findInText('Rent is due. Rent is late.', 'rent')).toEqual([{ start: 0, end: 4 }, { start: 13, end: 17 }]);
  });

  it('finds nothing for an empty query or one of spaces only', () => {
    expect(makeFinder('')).toBeNull();
    expect(makeFinder('  \t ')).toBeNull();
    expect(findInText('some text', '   ')).toEqual([]);
  });

  it('does not report overlapping places', () => {
    expect(found('aaaa', 'aa')).toEqual(['aa', 'aa']);
    expect(found('banana', 'ana')).toEqual(['ana']);
  });

  it('treats any run of spaces as one space, in the text and in the query', () => {
    expect(found('Notice   period\u00A0is  two months', 'notice period is')).toEqual(['Notice   period\u00A0is']);
    expect(found('Asha Verma', '  asha    verma ')).toEqual(['Asha Verma']);
  });

  it('finds a phrase across the pieces a line was joined from', () => {
    // pdf.js hands a line over in fragments; the app joins them into one text with the gaps as spaces.
    const line = ['Tenant PAN', 'ABCDE1234F,', 'phone 98765 43210.'].join(' ');
    expect(found(line, 'pan abcde1234f, phone')).toEqual(['PAN ABCDE1234F, phone']);
  });

  it('finds Hindi, whichever way a letter with its marks was stored', () => {
    // "क़" as one character, and as "क" with a nukta. Both ways for the text and for the query.
    const single = 'यह \u0958\u093Fला पुराना है';
    const split = 'यह क\u093C\u093Fला पुराना है';
    expect(single).not.toBe(split);
    for (const text of [single, split]) {
      expect(found(text, '\u0958\u093Fला')).toEqual([text.slice(3, text.indexOf(' पुराना'))]);
      expect(found(text, 'क\u093C\u093Fला')).toEqual([text.slice(3, text.indexOf(' पुराना'))]);
    }
    expect(found('किराया अठारह हज़ार रुपये है और किराया हर महीने देना है', 'किराया')).toEqual(['किराया', 'किराया']);
  });

  it('finds a Hindi word inside a longer one and marks whole letters', () => {
    // "राम" ends inside the syllable "मा" of "रामायण". The mark goes around the full syllable, never around half a letter.
    expect(found('रामायण', 'राम')).toEqual(['रामा']);
  });

  it('ignores joiners and soft hyphens that do not show', () => {
    expect(found('क्\u200Dष and co\u00ADoperate', 'क्ष')).toEqual(['क्\u200Dष']);
    expect(found('co\u00ADoperate', 'cooperate')).toEqual(['co\u00ADoperate']);
  });

  it('matches accented letters typed as one character or as two', () => {
    expect(found('Cafe\u0301 and caf\u00E9', 'caf\u00E9')).toEqual(['Cafe\u0301', 'caf\u00E9']);
    expect(found('Cafe\u0301 and caf\u00E9', 'cafe\u0301')).toEqual(['Cafe\u0301', 'caf\u00E9']);
  });

  it('matches full-width and ligature forms of the same letters', () => {
    expect(found('The ﬁnal oﬃce, ＡＢＣ 123', 'final office, abc')).toEqual(['ﬁnal oﬃce, ＡＢＣ']);
  });

  it('keeps the place right when lower case changes the length of a letter', () => {
    const text = 'İstanbul and Pune';
    expect(found(text, 'pune')).toEqual(['Pune']);
  });

  it('prepares a query once for many lines', () => {
    const find = makeFinder('Key');
    expect(find?.('one spare key')).toEqual([{ start: 10, end: 13 }]);
    expect(find?.('no match here')).toEqual([]);
  });
});
