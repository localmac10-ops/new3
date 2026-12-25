import { describe, expect, it } from 'vitest';
import { fontStyleOf } from '../core/textLines';

describe('font style of a line in the file', () => {
  it('reads bold and italic from the name of a standard font', () => {
    expect(fontStyleOf({ name: 'Helvetica' })).toEqual({ fontFamily: 'Helvetica', bold: false, italic: false });
    expect(fontStyleOf({ name: 'Helvetica-Bold' })).toEqual({ fontFamily: 'Helvetica', bold: true, italic: false });
    expect(fontStyleOf({ name: 'Helvetica-BoldOblique' })).toEqual({ fontFamily: 'Helvetica', bold: true, italic: true });
    expect(fontStyleOf({ name: 'Times-Italic' })).toEqual({ fontFamily: 'TimesRoman', bold: false, italic: true });
    expect(fontStyleOf({ name: 'Courier-Bold' })).toEqual({ fontFamily: 'Courier', bold: true, italic: false });
  });

  it('skips the subset tag and reads embedded font names', () => {
    expect(fontStyleOf({ name: 'ABCDEF+Arial-BoldMT' })).toMatchObject({ fontFamily: 'Helvetica', bold: true, italic: false });
    expect(fontStyleOf({ name: 'QWERTY+TimesNewRomanPS-BoldItalicMT' })).toMatchObject({ fontFamily: 'TimesRoman', bold: true, italic: true });
    expect(fontStyleOf({ name: 'Georgia,Bold' })).toMatchObject({ fontFamily: 'TimesRoman', bold: true });
    expect(fontStyleOf({ name: 'SourceSans3-Semibold' })).toMatchObject({ bold: true });
    expect(fontStyleOf({ name: 'MinionPro-It' })).toMatchObject({ fontFamily: 'TimesRoman', italic: true });
    expect(fontStyleOf({ name: 'Consolas' })).toMatchObject({ fontFamily: 'Courier', bold: false, italic: false });
  });

  it('does not take a family name for a style', () => {
    // "Bold" or "Black" in front of the hyphen names the family, not the weight.
    expect(fontStyleOf({ name: 'Boldini-Regular' })).toMatchObject({ bold: false });
    expect(fontStyleOf({ name: 'Blackadder-Regular' })).toMatchObject({ bold: false });
    expect(fontStyleOf({ name: 'Italiana-Regular' })).toMatchObject({ italic: false });
  });

  it('trusts what the viewer found out, and falls back to its generic family', () => {
    expect(fontStyleOf({ bold: true })).toMatchObject({ bold: true, italic: false });
    expect(fontStyleOf({ black: true, italic: true })).toMatchObject({ bold: true, italic: true });
    expect(fontStyleOf({ generic: 'serif' })).toMatchObject({ fontFamily: 'TimesRoman' });
    expect(fontStyleOf({ mono: true })).toMatchObject({ fontFamily: 'Courier' });
    expect(fontStyleOf({})).toEqual({ fontFamily: 'Helvetica', bold: false, italic: false });
  });

  it('knows the Computer Modern names of TeX', () => {
    expect(fontStyleOf({ name: 'CMBX12' })).toMatchObject({ bold: true, italic: false });
    expect(fontStyleOf({ name: 'CMTI10' })).toMatchObject({ bold: false, italic: true });
    expect(fontStyleOf({ name: 'CMR10' })).toMatchObject({ bold: false, italic: false });
  });
});
