import { COPYBOOK_FONT } from '../shared/print';

export class FontPicker {
  private fonts: string[] = [];
  private selected = COPYBOOK_FONT;
  private active = 0;
  private choices: string[] = [];
  private epoch = 0;
  private composing = false;
  private input: HTMLInputElement;
  private list: HTMLElement;
  private notice: HTMLElement;
  private retry: HTMLButtonElement;
  constructor(private root: HTMLElement, private changed: () => void) {
    root.innerHTML = `<label for="copybook-family">字体</label><div class="copybook-font-combo"><input id="copybook-family" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="copybook-font-list" autocomplete="off"><div id="copybook-font-list" role="listbox" aria-label="字体" hidden></div></div><div class="copybook-font-notice" hidden><span role="status"></span><button type="button">重试</button></div>`;
    this.input = root.querySelector('input')!; this.list = root.querySelector('[role=listbox]')!;
    this.notice = root.querySelector('.copybook-font-notice')!; this.retry = this.notice.querySelector('button')!;
    this.input.onfocus = () => { this.input.select(); this.show(''); };
    this.input.onclick = () => { if (this.list.hidden) { this.input.select(); this.show(''); } };
    this.input.oninput = () => { if (!this.composing) this.show(this.input.value); };
    this.input.addEventListener('compositionstart', () => { this.composing = true; });
    this.input.addEventListener('compositionend', () => { this.composing = false; this.show(this.input.value); });
    this.input.onkeydown = event => {
      if (event.isComposing || this.composing) return;
      if (event.key === 'Escape' && !this.list.hidden) { event.preventDefault(); event.stopPropagation(); this.hide(); }
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault(); if (this.list.hidden) this.show('');
        else { this.active = Math.max(0, Math.min(this.choices.length - 1, this.active + (event.key === 'ArrowDown' ? 1 : -1))); this.highlight(); }
      } else if (event.key === 'Enter' && !this.list.hidden) { event.preventDefault(); this.choose(this.choices[this.active]); }
      else if (event.key === 'Tab') this.hide();
    };
    this.input.onblur = () => this.hide(); this.retry.onclick = () => void this.load();
  }
  private label(font: string) { return font === COPYBOOK_FONT ? '霞鹜文楷（内置）' : font; }
  value() { return this.selected; }
  valid() { return this.selected === COPYBOOK_FONT || this.fonts.includes(this.selected); }
  set(font: string) { this.selected = font; this.fonts = []; this.hide(); this.notice.hidden = true; }
  dispose() { this.epoch++; this.hide(); }
  async load() {
    const epoch = ++this.epoch; this.retry.disabled = true;
    try {
      const result = await window.moye.listSystemFonts();
      if (epoch !== this.epoch) return;
      this.fonts = result.fonts.filter(font => font !== COPYBOOK_FONT);
      this.notice.hidden = !result.message && this.valid();
      this.notice.querySelector('span')!.textContent = result.message ?? (this.valid() ? '' : '所选字体不可用，请重新选择。');
      if (!this.list.hidden) this.show(this.input.value === this.label(this.selected) ? '' : this.input.value);
      if (this.selected !== COPYBOOK_FONT) this.changed();
    } catch {
      if (epoch !== this.epoch) return;
      this.notice.hidden = false; this.notice.querySelector('span')!.textContent = '无法读取系统字体，可使用内置霞鹜文楷。';
    } finally { if (epoch === this.epoch) this.retry.disabled = false; }
  }
  private show(query: string) {
    this.choices = [COPYBOOK_FONT, ...this.fonts].filter(font => this.label(font).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
    this.active = Math.max(0, this.choices.indexOf(this.selected)); this.list.replaceChildren();
    for (const [index, font] of this.choices.entries()) {
      const option = document.createElement('div'); option.id = `copybook-font-${index}`; option.role = 'option'; option.textContent = this.label(font); option.title = option.textContent;
      option.onmousedown = event => event.preventDefault(); option.onclick = () => this.choose(font);
      this.list.append(option);
    }
    if (!this.choices.length) { const empty = document.createElement('div'); empty.className = 'copybook-font-empty'; empty.textContent = '没有匹配的字体'; this.list.append(empty); }
    this.list.hidden = false; this.input.setAttribute('aria-expanded', 'true'); this.highlight();
  }
  private highlight() {
    for (const [index, option] of [...this.list.querySelectorAll('[role=option]')].entries()) option.setAttribute('aria-selected', String(index === this.active));
    const option = this.list.children[this.active];
    if (this.choices.length && option) { this.input.setAttribute('aria-activedescendant', option.id); option.scrollIntoView({ block: 'nearest' }); }
    else this.input.removeAttribute('aria-activedescendant');
  }
  private choose(font?: string) { if (!font) return; this.selected = font; this.hide(); this.notice.hidden = true; this.changed(); }
  private hide() { this.list.hidden = true; this.input.value = this.label(this.selected); this.input.setAttribute('aria-expanded', 'false'); this.input.removeAttribute('aria-activedescendant'); }
}
