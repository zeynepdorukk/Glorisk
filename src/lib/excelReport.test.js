import { describe, expect, it } from 'vitest';

import { buildWorkbook, crc32, escapeXml, zipStore } from './excelReport.js';

describe('crc32', () => {
  it('matches the standard check value for "123456789"', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
});

describe('zipStore', () => {
  it('writes a stored ZIP archive with a local header signature', () => {
    const bytes = zipStore([{ name: 'a.txt', content: 'hello' }], new Date(2026, 0, 1));
    expect(bytes[0]).toBe(0x50); // P
    expect(bytes[1]).toBe(0x4b); // K
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('a.txt');
    expect(text).toContain('hello');
  });
});

describe('buildWorkbook', () => {
  it('produces a workbook whose sheets carry the row values', () => {
    const bytes = buildWorkbook(
      [
        {
          name: 'Market & Income',
          rows: [
            ['Indicator', 'Value'],
            ['GDP per capita (PPP)', 12345],
            ['Note <draft> & "quoted"', 'a & b'],
          ],
        },
        { name: 'Pricing', rows: [['Scenario', 'Price'], ['Value', 29.5]] },
      ],
      new Date(2026, 0, 1),
    );
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('sheet1.xml');
    expect(text).toContain('Market &amp; Income');
    expect(text).toContain('GDP per capita (PPP)');
    expect(text).toContain('<v>12345</v>');
    expect(text).toContain('Note &lt;draft&gt; &amp; &quot;quoted&quot;');
    expect(text).toContain('a &amp; b');
  });

  it('escapes XML special characters', () => {
    expect(escapeXml('<a & b>')).toBe('&lt;a &amp; b&gt;');
  });
});
