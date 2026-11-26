import { COPYBOOK_FONT } from '../shared/print';
import { copybookFontChoices, normalizeCopybookFont, type CopybookLanguage } from '../shared/copybook-fonts';

export class FontPicker {
  private fonts: string[] = [];
  private selected = COPYBOOK_FONT;
  private epoch = 0;
  private select: HTMLSelectElement;
  private notice: HTMLElement;
  private retry: HTMLButtonElement;
  constructor(root: HTMLElement, id: string, label: string, private language: CopybookLanguage, private changed: () => void) {
    root.innerHTML = `<label for="${id}"><span id="${id}-label">${label}</span><select id="${id}" aria-labelledby="${id}-label"></select></label><div class="copybook-font-notice" hidden><span role="status"></span><button type="button">重试</button></div>`;
    this.select = root.querySelector('select')!;
    this.notice = root.querySelector('.copybook-font-notice')!; this.retry = this.notice.querySelector('button')!;
    this.select.oninput = () => { this.selected = this.select.value; this.notice.hidden = true; this.changed(); };
    this.retry.onclick = () => void this.load();
  }
  value() { return this.selected; }
  valid() { return copybookFontChoices(this.language, this.fonts).some(font => font.value === this.selected); }
  set(font: string) { this.selected = normalizeCopybookFont(font, this.language); this.fonts = []; this.render(); this.notice.hidden = true; }
  dispose() { this.epoch++; }
  private render() {
    const choices = copybookFontChoices(this.language, this.fonts);
    this.select.replaceChildren(...choices.map(font => new Option(font.label, font.value)));
    if (!this.valid()) { const missing = new Option(`${this.selected}（不可用）`, this.selected); missing.disabled = true; this.select.append(missing); }
    this.select.value = this.selected;
  }
  async load() {
    if (this.language === 'latin') return;
    const epoch = ++this.epoch; this.retry.disabled = true;
    try {
      const result = await window.moye.listSystemFonts();
      if (epoch !== this.epoch) return;
      this.fonts = result.fonts; this.render();
      this.notice.hidden = !result.message && this.valid();
      this.notice.querySelector('span')!.textContent = result.message ?? (this.valid() ? '' : '所选字体不在可用练字字体中，请重新选择。');
      if (this.selected && this.selected !== COPYBOOK_FONT) this.changed();
    } catch {
      if (epoch !== this.epoch) return;
      this.notice.hidden = false; this.notice.querySelector('span')!.textContent = '无法读取系统字体，可使用内置霞鹜文楷。';
    } finally { if (epoch === this.epoch) this.retry.disabled = false; }
  }
}
