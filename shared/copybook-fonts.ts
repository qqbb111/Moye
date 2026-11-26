import { COPYBOOK_FONT } from './print';

export const COPYBOOK_PRINT_FONT = 'Moye Handwriting';
export const COPYBOOK_SCRIPT_FONT = 'Moye Letter Script';
export const BUNDLED_COPYBOOK_FONTS: Record<string, string> = {
  [COPYBOOK_FONT]: 'LXGWWenKai-Regular',
  [COPYBOOK_PRINT_FONT]: 'EduNSWACTFoundation',
  [COPYBOOK_SCRIPT_FONT]: 'GreatVibes-Regular',
};

export type CopybookLanguage = 'chinese' | 'latin';
const families: Record<CopybookLanguage, string[][]> = {
  chinese: [['华文行楷', 'STXingkai'], ['楷体', 'KaiTi'], ['华文楷体', 'STKaiti'], ['方正舒体', 'FZShuTi']],
  latin: [],
};

export function copybookFontChoices(language: CopybookLanguage, installed: string[]) {
  const choices = [{ value: COPYBOOK_FONT, label: '霞鹜文楷（内置）' }];
  if (language === 'latin') return [
    { value: COPYBOOK_PRINT_FONT, label: '工整手写' },
    { value: COPYBOOK_SCRIPT_FONT, label: '花体书信' },
    { value: '', label: '跟随中文' },
  ];
  for (const aliases of families[language]) {
    const value = aliases.find(alias => installed.includes(alias));
    if (value) choices.push({ value, label: aliases[0] });
  }
  return choices;
}

// 旧版允许选择系统文楷；合并到同一离线选项，避免重复列出。
export function normalizeCopybookFont(font: string, language?: CopybookLanguage) {
  if (language === 'latin' && font && ![COPYBOOK_PRINT_FONT, COPYBOOK_SCRIPT_FONT].includes(font)) return COPYBOOK_PRINT_FONT;
  return ['霞鹜文楷', 'LXGW WenKai'].includes(font) ? COPYBOOK_FONT : font;
}
