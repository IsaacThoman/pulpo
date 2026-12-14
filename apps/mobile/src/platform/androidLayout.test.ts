import { describe, expect, it } from 'vitest';
import { androidDialogBodyHeight, clampMenuAnchor } from './androidLayout';

describe('Android compact layouts', () => {
  it('leaves room for dialog controls above a keyboard and in landscape', () => {
    expect(androidDialogBodyHeight(340, 600, 1)).toBe(164);
    expect(androidDialogBodyHeight(340, 600, 2)).toBe(116);
    expect(androidDialogBodyHeight(900, 200, 1)).toBe(200);
    expect(androidDialogBodyHeight(1400, 900, 1)).toBe(440);
  });
  it('keeps a menu anchor at least 8dp inside the window', () => {
    const window = { width: 412, height: 915 };
    expect(clampMenuAnchor({ x: 200, y: 400 }, window)).toEqual({ x: 200, y: 400 });
    expect(clampMenuAnchor({ x: 0, y: -40 }, window)).toEqual({ x: 8, y: 8 });
    expect(clampMenuAnchor({ x: 411, y: 2000 }, window)).toEqual({ x: 404, y: 907 });
    expect(clampMenuAnchor({ x: 5, y: 5 }, { width: 10, height: 10 })).toEqual({ x: 8, y: 8 });
  });
});
