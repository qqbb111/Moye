import { COPYBOOK_FONT } from './print';

export type CopybookLanguage = 'chinese' | 'latin';
const families: Record<CopybookLanguage, string[][]> = {
  chinese: [['华文行楷', 'STXingkai'], ['楷体', 'KaiTi'], ['华文楷体', 'STKaiti'], ['方正舒体', 'FZShuTi']],
  latin: [['Segoe Print'], ['Ink Free'], ['Segoe Script'], ['Comic Sans MS']],
};

export function copybookFontChoices(language: CopybookLanguage, installed: string[]) {
  const choices = [{ value: COPYBOOK_FONT, label: '霞鹜文楷（内置）' }];
  if (language === 'latin') choices.unshift({ value: '', label: '跟随中文' });
  for (const aliases of families[language]) {
    const value = aliases.find(alias => installed.includes(alias));
    if (value) choices.push({ value, label: aliases[0] });
  }
  return choices;
}

// 旧版允许选择系统文楷；合并到同一离线选项，避免重复列出。
export function normalizeCopybookFont(font: string) {
  return ['霞鹜文楷', 'LXGW WenKai'].includes(font) ? COPYBOOK_FONT : font;
}
