export type PrintLayout = 'portrait' | 'landscape-two-column';
export interface CopybookOptions { font: string; latinFont?: string; fontPt: number; ink: 'light' | 'medium' | 'dark' }
export const COPYBOOK_FONT = 'Moye WenKai';
export const COPYBOOK_INKS = { light: '#c4c4c4', medium: '#aaaaaa', dark: '#888888' } as const;
export interface PrintOptions { layout: PrintLayout; color: 'mono' | 'light'; codeFontPt: number; lineNumbers: boolean; copybook?: CopybookOptions }
export interface PrintPreferences { layout: PrintLayout; color: PrintOptions['color']; lineNumbers: boolean; fonts: Record<PrintLayout, number>; copybook?: CopybookOptions }
export interface PrintSelection { from: number; to: number }
export interface SystemFontsResult { fonts: string[]; message?: string }
const validFont = (font: unknown): font is string => typeof font === 'string' && !!font.trim() && font.length <= 200 && !/[\u0000-\u001f\u007f]/.test(font);
export function copybookPreferences(value?: Partial<CopybookOptions>): CopybookOptions {
  return { font: validFont(value?.font) ? value.font : COPYBOOK_FONT,
    ...(validFont(value?.latinFont) ? { latinFont: value.latinFont } : {}),
    fontPt: typeof value?.fontPt === 'number' && Number.isFinite(value.fontPt) ? Math.round(Math.max(14, Math.min(28, value.fontPt))) : 18,
    ink: value?.ink === 'light' || value?.ink === 'dark' ? value.ink : 'medium' };
}
export type PdfPreviewResult = { ok: true; previewId: string; bytes: Uint8Array; missingImages: number } | { ok: false; canceled?: boolean; message?: string };
export interface PdfFirstPage { requestId: string; documentId: string; bytes: Uint8Array }

export function printPrefix(source: string): string | undefined {
  const characterLimit = 24_000;
  const window = source.slice(0, characterLimit);
  let lineStart = 0;
  for (let line = 0; line < 140; line++) {
    const next = window.indexOf('\n', lineStart);
    if (next === -1) {
      if (source.length <= characterLimit) return undefined;
      // Include enough of a long line to fill the page without splitting a
      // Unicode surrogate pair at the cut.
      const last = window.charCodeAt(characterLimit - 1);
      return last >= 0xd800 && last <= 0xdbff ? window.slice(0, -1) : window;
    }
    lineStart = next + 1;
  }
  return lineStart < source.length ? window.slice(0, lineStart) : undefined;
}
export function validatePrintOptions(value: unknown): PrintOptions {
  const v = value as PrintOptions;
  if (!v || !['portrait', 'landscape-two-column'].includes(v.layout) || !['mono', 'light'].includes(v.color) || typeof v.lineNumbers !== 'boolean' || !Number.isFinite(v.codeFontPt) || v.codeFontPt < 8 || v.codeFontPt > 12 || v.codeFontPt * 2 !== Math.round(v.codeFontPt * 2)) throw new Error('打印设置不正确');
  if (v.copybook !== undefined) {
    const c = v.copybook;
    if (!c || v.layout !== 'portrait' || v.color !== 'mono' || v.lineNumbers !== false || !validFont(c.font) || (c.latinFont !== undefined && !validFont(c.latinFont)) || !Number.isInteger(c.fontPt) || c.fontPt < 14 || c.fontPt > 28 || !['light', 'medium', 'dark'].includes(c.ink)) throw new Error('字帖设置不正确');
  }
  return { layout: v.layout, color: v.color, lineNumbers: v.lineNumbers, codeFontPt: v.codeFontPt, ...(v.copybook ? { copybook: copybookPreferences(v.copybook) } : {}) };
}
export function printPreferences(value?: Partial<PrintPreferences>): PrintPreferences {
  const font = (n: unknown, fallback: number) => typeof n === 'number' && Number.isFinite(n) ? Math.round(Math.max(8, Math.min(12, n)) * 2) / 2 : fallback;
  return { layout: value?.layout === 'landscape-two-column' ? value.layout : 'portrait', color: value?.color === 'light' ? 'light' : 'mono', lineNumbers: value?.lineNumbers !== false, fonts: { portrait: font(value?.fonts?.portrait, 10), 'landscape-two-column': font(value?.fonts?.['landscape-two-column'], 9) }, ...(value?.copybook ? { copybook: copybookPreferences(value.copybook) } : {}) };
}
export function optionsFromPreferences(value?: PrintPreferences): PrintOptions { const p = printPreferences(value); return { layout: p.layout, color: p.color, lineNumbers: p.lineNumbers, codeFontPt: p.fonts[p.layout] }; }
export const printGeometry = (layout: PrintLayout) => ({ widthMm: layout === 'portrait' ? 210 : 297, heightMm: layout === 'portrait' ? 297 : 210, topMm: 12, bottomMm: 14, sideMm: 12, columnGapMm: 8 });
