import 'katex/dist/katex.min.css';
import '@fontsource/open-sans/latin-400.css';
import '@fontsource/open-sans/latin-400-italic.css';
import '@fontsource/open-sans/latin-700.css';
import './styles.css';
import './themes/copilot.css';
import './themes/code.css';
import './themes/controls.css';
import './themes/workbuddy.css';
import './themes/transparent.css';
import './themes/terracotta.css';
import { icon, type IconName } from './icons';
import { APP_NAME, APP_SHORT_NAME, isTheme, isLightTheme, THEMES } from '../shared/branding';
import { draftImageName } from '../shared/media-url';
import { markdownStatistics, toggleMarkup, applyEdits } from '../shared/markdown-tools';
import { CODE_THEME_OPTIONS, followingCodeTheme } from '../shared/code-theme';
import { EditorView } from '@codemirror/view';
import { undo, redo, isolateHistory } from '@codemirror/commands';
import { MarkdownEditor, exportHTML, editorAction } from './editor';
import { arrowExportCSS } from './arrow-export';
import { Settings } from './settings';
import { COMMANDS, commandKeys, shortcutFromEvent } from '../shared/commands';
import { selectLine } from '@codemirror/commands';
import { headings, type MarkdownNode } from './markdown';
import { outlineTree } from './outline';
import type { WorkspaceView, WorkspaceUpdate, WorkspaceDocumentUpdate, DocumentView, ActionResult, FolderEntry, FolderView, DocumentReference, SaveMode } from '../shared/types';

const bridge = window.moye;
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const app = $('#app');
app.innerHTML = `<header class="titlebar"><span class="app-mark" title="${APP_NAME}"><span class="brand-name">${APP_SHORT_NAME}</span></span><nav class="menubar" aria-label="应用操作">${['文件', '编辑', '主题'].map(label => `<button type="button" data-toolbar-menu="${label}" aria-haspopup="menu" aria-expanded="false" aria-controls="menu">${label}</button>`).join('')}<button id="settings-open" data-command="preferences" title="设置" aria-label="设置">${icon('settings-gear')}<span>设置</span></button></nav><div class="window-controls"><button data-control="minimize" aria-label="最小化" title="最小化">${icon('chrome-minimize')}</button><button data-control="maximize" aria-label="最大化" title="最大化">${icon('chrome-maximize')}</button><button data-control="close" aria-label="关闭窗口" title="关闭窗口">${icon('chrome-close')}</button></div></header>
  <div class="workspace"><aside id="sidebar" hidden><div class="sidebar-tabs"><button data-library="outline" class="active">${icon('list-tree')}大纲</button><button data-library="files">${icon('files')}文件</button><button data-library="drafts">${icon('history')}草稿</button></div><label class="sidebar-filter">${icon('search')}<input id="sidebar-filter" type="search" aria-label="筛选侧栏" placeholder="筛选当前列表…" autocomplete="off"></label><div id="sidebar-content"></div><button id="sidebar-open-folder" class="sidebar-bottom" hidden>${icon('folder-opened')}打开文件夹…</button></aside><div id="sidebar-resize" role="separator" aria-label="调整侧栏宽度" aria-orientation="vertical" aria-valuemin="200" aria-valuemax="420" aria-valuenow="256" tabindex="0" hidden></div>
  <main><div id="tabbar" hidden><div id="tabs" role="tablist" aria-label="打开的文档"></div><button id="add-tab" aria-label="新建标签页" title="新建标签页">${icon('add')}</button></div><div id="editor-stage"></div><div id="empty" hidden><button id="new-empty">${icon('new-file')}新建文档</button><button id="open-empty">${icon('folder-opened')}打开文件…</button></div><footer><button id="toggle-sidebar" aria-label="切换侧栏" title="切换侧栏 Ctrl+Shift+L">${icon('layout-sidebar-left')}</button><button id="source-mode" aria-label="源码模式" title="源码模式 Ctrl+/">${icon('code')}</button><span id="save-status" role="status"></span><span class="footer-space"></span><button id="word-count" title="字数统计">0 字</button></footer></main></div>
  <div id="menu" role="menu" aria-label="编辑操作" hidden></div><div id="toast" role="status" hidden></div>
  <dialog id="save-conflict" aria-labelledby="save-conflict-title" aria-describedby="save-conflict-detail"><h2 id="save-conflict-title">磁盘文件已变更</h2><p id="save-conflict-detail">覆盖会替换磁盘上的版本。当前编辑已保留为草稿。</p><div class="dialog-buttons"><button value="cancel" autofocus>取消</button><button value="overwrite-conflict">覆盖磁盘文件</button><button value="save-as">另存为…</button></div></dialog>
  <dialog id="quick-open" aria-label="快速打开" closedby="any"><div class="quick-search">${icon('search')}<input id="quick-input" placeholder="搜索文件名或路径" aria-label="快速打开文件名" role="combobox" aria-controls="quick-results" aria-expanded="true" aria-autocomplete="list" autocomplete="off"></div><div id="quick-results" role="listbox" aria-label="文件搜索结果"></div></dialog>
`;

let workspace: WorkspaceView;
const settings = new Settings({ current: () => workspace, execute, save: value => bridge.updatePreferences(value), focus: () => activeEditor()?.focus() });
const saveConflict = $<HTMLDialogElement>('#save-conflict');
let resolveSaveConflict: ((value: string) => void) | undefined;
function closeSaveConflict(value: string) {
  saveConflict.close();
  const resolve = resolveSaveConflict;
  resolveSaveConflict = undefined;
  resolve?.(value);
}
for (const button of saveConflict.querySelectorAll('button')) button.onclick = () => closeSaveConflict(button.value);
saveConflict.addEventListener('cancel', event => { event.preventDefault(); closeSaveConflict('cancel'); });
let printPreview: import('./print-preview').PrintPreview | undefined;
let library = 'outline'; let folder: FolderView | null = null;
const slots = new Map<string, { element: HTMLElement; editor: MarkdownEditor; applying: boolean }>();
const pendingImages = new Map<string, Promise<boolean>>();
const closingTabs = new Set<string>();
let toastTimer: ReturnType<typeof setTimeout>; let renderPending = false;
let menuOrigin: { element: HTMLElement; selection?: [number, number] } | undefined;
let tabSignature = ''; let draggedTab: string | null = null;
let measuredAppearance = '';
let sidebarSignature = ''; let resizingSidebar = false; let quickSelection = 0;
const expandedFolders = new Set<string>();
const collapsedHeadings = new Map<string, Set<string>>();
const nameOf = (file: string) => file.split(/[\\/]/).filter(Boolean).at(-1) ?? file;
const activeDocument = () => workspace?.documents.find(doc => doc.id === workspace.activeId);
const activeEditor = () => slots.get(workspace?.activeId ?? '')?.editor;
function toast(message: string, duration = 4000) { $('#toast').textContent = message; $('#toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').hidden = true; }, duration); }
async function run(action: () => Promise<ActionResult>) { try { const result = await action(); if (!result.ok && result.message) toast(result.message); } catch (error) { toast((error as Error).message); } }
function scheduleRender() { if (renderPending) return; renderPending = true; requestAnimationFrame(() => { renderPending = false; render(); }); }
function changed(id: string, content: string) {
  const doc = workspace.documents.find(item => item.id === id); const slot = slots.get(id); if (!doc || slot?.applying || doc.content === content) return;
  doc.content = content; doc.revision++; doc.dirty = true; doc.updatedAt = Date.now(); if (!doc.error) doc.status = 'draft';
  bridge.updateDocument(id, content, doc.revision); scheduleRender();
}
function flushAll(keepEditing = false) {
  const focused = document.activeElement as HTMLElement | null;
  // These controls already commit on input. Saving and exporting should not
  // blur them and discard the actual cell/code caret just to flush the model.
  if (!keepEditing || compositionTarget || !focused?.closest('.cm-content,th[contenteditable=true],td[contenteditable=true],.md-math textarea')) focused?.blur();
  for (const [id, slot] of slots) changed(id, slot.editor.content);
}
function media(id: string, url: string) {
  const draft = draftImageName(url);
  if (draft) return `moye-media://draft/${draft}`;
  if (/^(https?:|data:image\/|blob:)/i.test(url)) return url;
  if (/^[a-z]+:/i.test(url) && !/^[a-z]:[\\/]/i.test(url)) return '';
  let decoded = url; try { decoded = decodeURIComponent(url); } catch { /* Literal percent signs in legacy paths stay readable. */ }
  return `moye-media://document/${id}/${encodeURIComponent(decoded.replaceAll('\\', '/'))}`;
}
function link(url: string) {
  if (url.startsWith('#')) { const editor = activeEditor(); if (!editor) return; const heading = currentOutline().find(item => item.slug === decodeURIComponent(url.slice(1))); if (heading) { editor.view.dispatch({ selection: { anchor: heading.offset }, effects: EditorView.scrollIntoView(heading.offset, { y: 'start' }) }); editor.focus(); } return; }
  void run(() => bridge.openExternal(url));
}
function ensureEditor(doc: DocumentView) {
  if (slots.has(doc.id)) return;
  const element = document.createElement('div'); element.className = 'editor-slot'; element.dataset.documentId = doc.id; element.id = `document-panel-${doc.id}`; element.setAttribute('role', 'tabpanel'); element.setAttribute('aria-labelledby', `document-tab-${doc.id}`); element.hidden = doc.id !== workspace.activeId; $('#editor-stage').append(element);
  const editor = new MarkdownEditor(element, doc.content, { id: doc.id, media: url => media(doc.id, url), link, changed: content => changed(doc.id, content), codeWrap: () => !!workspace.preferences.codeWrap, setCodeWrap: value => { void run(() => bridge.updatePreferences({ codeWrap: value })); }, theme: () => workspace.preferences.theme, workbuddy: () => workspace.preferences.theme === 'workbuddy', githubDark: () => workspace.preferences.codeTheme === 'github-dark', highlightWithEquals: () => commandKeys('highlight', workspace.preferences.shortcuts).includes('=') });
  slots.set(doc.id, { element, editor, applying: false });
  element.addEventListener('paste', event => {
    let file = [...(event.clipboardData?.files ?? [])].find(file => file.type.startsWith('image/'));
    if (!file) { const html = event.clipboardData?.getData('text/html') ?? ''; const match = /<img\b[^>]*\bsrc=["'](data:image\/([^;"']+);base64,([A-Za-z0-9+/=]+))["']/i.exec(html); if (match && !html.replace(/<[^>]*>/g, '').trim() && match[3].length < 28 * 1024 * 1024) { const bytes = Uint8Array.from(atob(match[3]), char => char.charCodeAt(0)); file = new File([bytes], `image.${match[2].replace('svg+xml', 'svg')}`, { type: `image/${match[2]}` }); } }
    if (file) { event.preventDefault(); event.stopPropagation(); queueImage(doc.id, file); }
  }, { capture: true });
  element.addEventListener('drop', event => { const file = [...(event.dataTransfer?.files ?? [])].find(file => file.type.startsWith('image/')); if (file) { event.preventDefault(); event.stopPropagation(); queueImage(doc.id, file); } }, { capture: true });
}
// Serialize inserts within a document so a later, smaller paste cannot jump ahead.
function queueImage(id: string, file?: File) {
  if (closingTabs.has(id) && !pendingImages.has(id)) return;
  const previous = pendingImages.get(id);
  const task = (async () => {
    const ok = previous ? await previous : true;
    try {
      if (file && file.size > 20 * 1024 * 1024) throw new Error('图片不能超过 20 MB');
      const data = file ? { bytes: [...new Uint8Array(await file.arrayBuffer())], name: file.name || 'image.png' } : undefined;
      const result = await bridge.insertImage(id, data);
      if (result.message) throw new Error(result.message);
      if (result.url) {
        const editor = slots.get(id)?.editor;
        if (!editor) throw new Error('原标签已关闭，请重新插入图片');
        editor.insertImage(result.url, file?.name);
      }
      return ok;
    } catch (error) {
      toast(`图片插入失败，请重新插入。${(error as Error).message}`);
      return false;
    }
  })();
  pendingImages.set(id, task);
  void task.then(() => { if (pendingImages.get(id) === task) pendingImages.delete(id); });
  return task;
}
async function settleImages(id?: string) {
  let ok = true;
  while (id ? pendingImages.has(id) : pendingImages.size) {
    const tasks = id ? [pendingImages.get(id)!] : [...pendingImages.values()];
    if (!(await Promise.all(tasks)).every(Boolean)) ok = false;
  }
  return ok;
}
async function closeTab(id: string) {
  if (closingTabs.has(id)) return;
  closingTabs.add(id);
  try {
    if (!await settleImages(id) || !workspace.documents.some(doc => doc.id === id)) return;
    flushAll();
    await run(() => bridge.closeDocument(id));
  } finally { closingTabs.delete(id); }
}
function applyState(next: WorkspaceUpdate) {
  const previousId = workspace?.activeId;
  const previousPreferences = workspace?.preferences;
  const cached = new Map([...workspace?.documents ?? [], ...workspace?.drafts ?? []].map(doc => [doc.id, doc]));
  const merge = (incoming: WorkspaceDocumentUpdate): DocumentView => {
    const local = cached.get(incoming.id);
    if (local && local.revision > incoming.revision) return { ...incoming, content: local.content, revision: local.revision, dirty: true, status: incoming.error ? incoming.status : 'draft' };
    const content = incoming.content ?? local?.content;
    if (content === undefined) throw new Error('工作区正文快照尚未同步');
    return { ...incoming, content };
  };
  workspace = { ...next, documents: next.documents.map(merge), drafts: next.drafts.map(merge) };
  settings.syncPreferences(previousPreferences);
  for (const [id, slot] of slots) if (!workspace.documents.some(doc => doc.id === id)) { slot.editor.destroy(); slot.element.remove(); slots.delete(id); }
  const doc = activeDocument(); if (doc) ensureEditor(doc);
  for (const [id, slot] of slots) { slot.element.hidden = id !== workspace.activeId; const current = workspace.documents.find(doc => doc.id === id); if (current && current.content !== slot.editor.content) { slot.applying = true; slot.editor.replace(current.content); slot.applying = false; } }
  render();
  if (previousId !== workspace.activeId && doc) {
    const slot = slots.get(doc.id); if (previousId && slot) reveal(slot.element);
    if (!inlineRename && !document.querySelector('dialog[open]')) slot?.editor.focus();
  }
}
let dragX: number | null = null; let dragFrame = 0;
let floatingTab: { element: HTMLElement; preview: HTMLElement; placeholder: HTMLElement; grabX: number; grabY: number } | null = null;
let releaseTabPointer: (() => void) | null = null;
let cancelTabPointer: (() => void) | null = null;
function floatTab(tab: HTMLElement, x: number, y: number, originX = x, originY = y) {
  const box = tab.getBoundingClientRect();
  const left = tab.offsetLeft, top = tab.offsetTop;
  const placeholder = document.createElement('div'); placeholder.className = 'tab-placeholder'; placeholder.setAttribute('aria-hidden', 'true');
  placeholder.style.width = `${box.width}px`; placeholder.style.height = `${box.height}px`;
  const preview = tab.cloneNode(true) as HTMLElement; preview.className = 'tab-drag-preview'; preview.removeAttribute('role'); preview.removeAttribute('data-id'); preview.removeAttribute('tabindex'); preview.setAttribute('aria-hidden', 'true');
  preview.style.width = `${box.width}px`; preview.style.height = `${box.height}px`;
  floatingTab = { element: tab, preview, placeholder, grabX: originX - box.left, grabY: originY - box.top };
  tab.style.width = `${box.width}px`; tab.style.height = `${box.height}px`; tab.style.left = `${left}px`; tab.style.top = `${top}px`;
  tab.classList.add('dragging'); tab.before(placeholder); document.body.append(preview); document.body.classList.add('tab-dragging');
  positionFloatingTab(x, y);
}
function positionFloatingTab(x: number, y: number) {
  if (!floatingTab) return;
  floatingTab.preview.style.left = `${x - floatingTab.grabX}px`; floatingTab.preview.style.top = `${y - floatingTab.grabY}px`;
}
function clearTabDrop() { for (const tab of document.querySelectorAll('.tab')) tab.classList.remove('drop-before', 'drop-after'); }
function markTabDrop(x: number) {
  const tabs = [...$('#tabs').querySelectorAll<HTMLElement>('.tab')].filter(tab => tab.dataset.id !== draggedTab);
  const before = tabs.find(tab => { const box = tab.getBoundingClientRect(); return x < box.left + box.width / 2; });
  clearTabDrop();
  if (floatingTab) {
    floatingTab.placeholder.classList.remove('outside');
    if (before) before.before(floatingTab.placeholder); else $('#tabs').append(floatingTab.placeholder);
  } else (before ?? tabs.at(-1))?.classList.add(before ? 'drop-before' : 'drop-after');
  return before?.dataset.id ?? null;
}
function scrollTabDrag() {
  if (!draggedTab || dragX === null) { dragFrame = 0; return; }
  const strip = $('#tabs'); const box = strip.getBoundingClientRect(); const previous = strip.scrollLeft;
  if (dragX < box.left + 32) strip.scrollLeft -= 12; else if (dragX > box.right - 32) strip.scrollLeft += 12;
  if (strip.scrollLeft !== previous) markTabDrop(dragX);
  dragFrame = requestAnimationFrame(scrollTabDrag);
}
function endTabDrag() {
  releaseTabPointer?.(); releaseTabPointer = null; cancelTabPointer = null;
  if (floatingTab) {
    floatingTab.placeholder.remove(); floatingTab.preview.remove(); floatingTab.element.classList.remove('dragging');
    for (const property of ['left', 'top', 'width', 'height']) floatingTab.element.style.removeProperty(property);
    floatingTab = null;
  }
  document.body.classList.remove('tab-dragging');
  draggedTab = null; dragX = null; cancelAnimationFrame(dragFrame); dragFrame = 0; clearTabDrop(); $('#tabbar').classList.remove('drag-over');
  for (const tab of document.querySelectorAll('.tab.dragging')) tab.classList.remove('dragging'); renderTabs();
}
function moveTab(moved: string, before: string | null) {
  if (!workspace.documents.some(doc => doc.id === moved)) return;
  const ids = workspace.documents.map(doc => doc.id).filter(id => id !== moved); const index = before ? ids.indexOf(before) : -1;
  ids.splice(index < 0 ? ids.length : index, 0, moved); void run(() => bridge.reorderDocuments(ids));
}
const acceptTabDrag = (event: DragEvent) => {
  if (!draggedTab || !event.dataTransfer) return;
  positionFloatingTab(event.clientX, event.clientY);
  event.preventDefault(); event.dataTransfer.dropEffect = 'move'; dragX = event.clientX; markTabDrop(dragX); $('#tabbar').classList.add('drag-over');
  if (!dragFrame) dragFrame = requestAnimationFrame(scrollTabDrag);
};
$('#tabbar').ondragenter = acceptTabDrag; $('#tabbar').ondragover = acceptTabDrag;
$('#tabbar').ondragleave = event => {
  if ($('#tabbar').contains(event.relatedTarget as Node)) return;
  dragX = null; cancelAnimationFrame(dragFrame); dragFrame = 0; clearTabDrop(); $('#tabbar').classList.remove('drag-over');
  floatingTab?.placeholder.classList.add('outside');
};
$('#tabbar').ondrop = event => {
  if (!draggedTab) return; event.preventDefault(); event.stopPropagation();
  const moved = draggedTab; const before = markTabDrop(event.clientX); const valid = event.dataTransfer?.getData('application/x-moye-tab') === moved;
  endTabDrag(); if (!valid || !workspace.documents.some(doc => doc.id === moved)) return;
  moveTab(moved, before);
};
const tabStrip = $('#tabs');
$('#tabbar').addEventListener('wheel', event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || draggedTab || event.deltaX || !event.deltaY) return;
  if (tabStrip.scrollWidth <= tabStrip.clientWidth) return;
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 32 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? tabStrip.clientWidth : 1;
  if (event.cancelable) event.preventDefault();
  tabStrip.scrollLeft -= event.deltaY * unit;
}, { passive: false });
function renderTabs() {
  if (draggedTab || holdInlineRename(tabStrip)) return;
  const signature = JSON.stringify([workspace.activeId, workspace.documents.map(item => [item.id, item.title, item.path, item.dirty])]);
  if (signature === tabSignature) return; tabSignature = signature;
  const previousActive = tabStrip.querySelector<HTMLElement>('.tab.active')?.dataset.id;
  const scrollLeft = tabStrip.scrollLeft;
  tabStrip.replaceChildren();
  for (const item of workspace.documents) {
    const tab = document.createElement('div'); tab.className = `tab ${item.id === workspace.activeId ? 'active' : ''}`; tab.role = 'tab'; tab.dataset.id = item.id; tab.id = `document-tab-${item.id}`; tab.setAttribute('aria-controls', `document-panel-${item.id}`); tab.setAttribute('aria-label', item.title); tab.setAttribute('aria-selected', String(item.id === workspace.activeId)); tab.tabIndex = item.id === workspace.activeId ? 0 : -1; tab.title = item.path ?? '本地草稿'; tab.draggable = false;
    const label = document.createElement('span'); label.className = 'tab-label'; label.textContent = item.title + (item.dirty && item.path ? ' ●' : ''); const close = document.createElement('button'); close.className = 'tab-close'; close.tabIndex = item.id === workspace.activeId ? 0 : -1; close.innerHTML = icon('close'); close.draggable = false; close.title = `关闭 ${item.title}`; close.setAttribute('aria-label', `关闭 ${item.title}`); close.onclick = event => { event.stopPropagation(); void closeTab(item.id); };
    let skipClick = false;
    tab.innerHTML = icon('markdown').replace('class="moye-icon"', 'class="moye-icon tab-file-icon"'); tab.append(label, close);
    tab.onclick = () => {
      if (skipClick) { skipClick = false; return; }
      if (workspace.activeId === item.id) { activeEditor()?.focus(); return; }
      flushAll(); void run(async () => { const result = await bridge.activateDocument(item.id); activeEditor()?.focus(); return result; });
    };
    tab.ondblclick = event => {
      if (workspace.activeId === item.id && !(event.target as Element).closest('.tab-close')) beginRename(documentTarget(item), tab);
    };
    tab.onkeydown = event => {
      if (event.target !== tab) return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); tab.click(); }
      else if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); const i = workspace.documents.findIndex(doc => doc.id === item.id), n = event.key === 'Home' ? 0 : event.key === 'End' ? workspace.documents.length - 1 : (i + (event.key === 'ArrowRight' ? 1 : -1) + workspace.documents.length) % workspace.documents.length;
        const target = workspace.documents[n].id; flushAll(); void run(async () => { const result = await bridge.activateDocument(target); document.getElementById(`document-tab-${target}`)?.focus({ preventScroll: true }); return result; });
      }
    };
    tab.onpointerdown = event => {
      if (event.button !== 0 || (event.target as HTMLElement).closest('.tab-close')) return;
      skipClick = false;
      const originX = event.clientX, originY = event.clientY; const previousFocus = document.activeElement as HTMLElement | null; let started = false;
      tab.setPointerCapture(event.pointerId);
      const pointerId = event.pointerId;
      releaseTabPointer = () => {
        window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', finish, true); window.removeEventListener('pointercancel', finish, true); tab.onlostpointercapture = null;
        if (tab.hasPointerCapture(pointerId)) tab.releasePointerCapture(pointerId);
      };
      const inside = (event: PointerEvent) => { const box = $('#tabbar').getBoundingClientRect(); return event.clientY >= box.top && event.clientY <= box.bottom && event.clientX >= box.left && event.clientX <= box.right; };
      const move = (event: PointerEvent) => {
        if (event.pointerId !== pointerId) return;
        if (!started && Math.hypot(event.clientX - originX, event.clientY - originY) < 6) return;
        if (!started) { started = true; draggedTab = item.id; floatTab(tab, event.clientX, event.clientY, originX, originY); }
        event.preventDefault();
        positionFloatingTab(event.clientX, event.clientY);
        if (inside(event)) { dragX = event.clientX; markTabDrop(dragX); $('#tabbar').classList.add('drag-over'); if (!dragFrame) dragFrame = requestAnimationFrame(scrollTabDrag); }
        else { dragX = null; clearTabDrop(); $('#tabbar').classList.remove('drag-over'); floatingTab?.placeholder.classList.add('outside'); }
      };
      const finish = (event?: PointerEvent) => {
        if (event && event.pointerId !== pointerId) return;
        if (!started) { releaseTabPointer?.(); releaseTabPointer = null; cancelTabPointer = null; return; }
        const accepted = event?.type === 'pointerup' && inside(event); const before = accepted ? markTabDrop(event.clientX) : null;
        skipClick = true; endTabDrag(); if (accepted) moveTab(item.id, before);
        if (previousFocus?.isConnected && $('#editor-stage').contains(previousFocus)) previousFocus.focus(); else activeEditor()?.focus();
      };
      window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', finish, true); window.addEventListener('pointercancel', finish, true);
      tab.onlostpointercapture = () => finish(); cancelTabPointer = () => finish();
    };
    tab.ondragstart = event => { if (!event.dataTransfer || (event.target as HTMLElement).closest('.tab-close')) { event.preventDefault(); return; } draggedTab = item.id; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-moye-tab', item.id); const box = tab.getBoundingClientRect(); floatTab(tab, event.clientX || box.left + box.width / 2, event.clientY || box.top + box.height / 2); };
    tab.ondragend = endTabDrag;
    tabStrip.append(tab);
  }
  tabStrip.scrollLeft = scrollLeft;
  if (previousActive !== workspace.activeId) {
    const active = tabStrip.querySelector<HTMLElement>('.tab.active');
    if (!active) return;
    const tab = active.getBoundingClientRect();
    const strip = tabStrip.getBoundingClientRect();
    if (tab.left < strip.left) tabStrip.scrollLeft += tab.left - strip.left;
    else if (tab.right > strip.right) tabStrip.scrollLeft += tab.right - strip.right;
  }
}
window.addEventListener('blur', () => cancelTabPointer?.());
window.addEventListener('keydown', event => { if (event.key === 'Escape' && cancelTabPointer) { event.preventDefault(); event.stopImmediatePropagation(); cancelTabPointer(); } }, true);
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const reveals = new WeakMap<HTMLElement, Animation>();
function reveal(element: HTMLElement, distance = 4) {
  reveals.get(element)?.cancel();
  if (reducedMotion()) return;
  const animation = element.animate([{ opacity: .45, transform: `translateY(${distance}px)` }, { opacity: 1, transform: 'translateY(0)' }], { duration: 160, easing: 'cubic-bezier(.2,.8,.2,1)' });
  reveals.set(element, animation);
  animation.onfinish = () => { if (reveals.get(element) === animation) reveals.delete(element); };
}
let sidebarVisible: boolean | undefined;
let sidebarMotion: Animation | undefined;
let mainMotion: Animation | undefined;
function syncSidebar(visible: boolean) {
  if (visible === sidebarVisible) return;
  const sidebar = $('#sidebar'), separator = $('#sidebar-resize'), main = $<HTMLElement>('.workspace > main');
  const initial = sidebarVisible === undefined;
  const oldMainLeft = main.getBoundingClientRect().left;
  const oldSidebarLeft = sidebar.hidden ? -(workspace.preferences.sidebarWidth ?? 256) : sidebar.getBoundingClientRect().left;
  sidebarMotion?.cancel(); mainMotion?.cancel(); sidebarMotion = mainMotion = undefined;
  sidebarVisible = visible; sidebar.inert = !visible;
  $('#toggle-sidebar').setAttribute('aria-expanded', String(visible));
  if (!visible && (sidebar.contains(document.activeElement) || document.activeElement === separator)) activeEditor()?.focus();
  separator.hidden = !visible;
  sidebar.classList.toggle('sidebar-leaving', !visible);
  if (initial || reducedMotion()) { sidebar.hidden = !visible; sidebar.classList.remove('sidebar-moving'); return; }
  sidebar.hidden = false; sidebar.classList.add('sidebar-moving');
  // Change layout once, then animate only compositor transforms. Animating width
  // makes every CodeMirror block remeasure on every frame, especially on first use.
  const mainDelta = oldMainLeft - main.getBoundingClientRect().left;
  const baseLeft = sidebar.offsetLeft, width = sidebar.offsetWidth;
  const options = { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' };
  mainMotion = main.animate([{ transform: `translateX(${mainDelta}px)` }, { transform: 'translateX(0)' }], options);
  const animation = sidebar.animate([{ transform: `translateX(${initial ? -width : oldSidebarLeft - baseLeft}px)` }, { transform: `translateX(${visible ? 0 : -width}px)` }], options);
  sidebarMotion = animation;
  animation.onfinish = () => {
    if (sidebarMotion !== animation) return;
    sidebarMotion = undefined; mainMotion = undefined; sidebar.hidden = !sidebarVisible; sidebar.classList.remove('sidebar-moving');
    for (const slot of slots.values()) slot.editor.view.requestMeasure();
  };
}
let statisticsSource = ''; let statistics = markdownStatistics('');
function currentStatistics() {
  const source = activeDocument()?.content ?? '';
  if (statisticsSource !== source) {
    statisticsSource = source;
    statistics = markdownStatistics(source, activeEditor()?.markdownTree);
  }
  return statistics;
}
let outlineSource: MarkdownNode | string = '';
let outline = headings('');
function currentOutline() {
  const source = activeEditor()?.markdownTree ?? activeDocument()?.content ?? '';
  if (outlineSource !== source) { outlineSource = source; outline = headings(source); }
  return outline;
}
function render() {
  if (!workspace) return; const doc = activeDocument(); const editor = activeEditor(); const preferences = workspace.preferences;
  document.documentElement.dataset.theme = preferences.theme; document.documentElement.style.setProperty('--font-size', `${preferences.fontSize}px`);
  document.documentElement.dataset.codeTheme = preferences.codeTheme ?? 'theme';
  document.documentElement.style.setProperty('--reading-width', `${preferences.readingWidth ?? 900}px`);
  if (!resizingSidebar) document.documentElement.style.setProperty('--sidebar-width', `${preferences.sidebarWidth ?? 256}px`);
  $('#sidebar-resize').hidden = !preferences.sidebar; $('#sidebar-resize').setAttribute('aria-valuenow', String(preferences.sidebarWidth ?? 256));
  for (const slot of slots.values()) { slot.editor.setCodeWrap(!!preferences.codeWrap); slot.editor.setCodeAppearance(preferences.theme === 'workbuddy', preferences.codeTheme === 'github-dark'); }
  const maximize = $('[data-control="maximize"]'); const maximizeIcon = workspace.maximized ? 'chrome-restore' : 'chrome-maximize';
  if (maximize.querySelector('svg')?.dataset.icon !== maximizeIcon) maximize.innerHTML = icon(maximizeIcon);
  maximize.title = workspace.maximized ? '还原' : '最大化'; maximize.setAttribute('aria-label', maximize.title);
  const sidebarIcon = preferences.sidebar ? 'layout-sidebar-left' : 'layout-sidebar-left-off';
  if ($('#toggle-sidebar svg').dataset.icon !== sidebarIcon) $('#toggle-sidebar').innerHTML = icon(sidebarIcon);
  const palette = (workspace.codeTheme ?? followingCodeTheme(isLightTheme(preferences.theme))).palette;
  for (const [key, value] of Object.entries(palette)) document.documentElement.style.setProperty(['background', 'foreground', 'border'].includes(key) ? `--code-${key}` : `--syntax-${key}`, value);
  settings.updateCodeTheme();
  syncSidebar(!!preferences.sidebar); $('#tabbar').hidden = !workspace.documents.length || preferences.tabs === false;
  document.title = doc ? `${doc.dirty && doc.path ? '● ' : ''}${doc.title} — ${APP_NAME}` : APP_NAME;
  printPreview?.observe(workspace.documents.find(document => document.id === printPreview?.documentId()));
  renderTabs();
  $('#empty').hidden = Boolean(doc); $('#editor-stage').hidden = !doc;
  $('#source-mode').classList.toggle('active', !!editor?.source); $('#source-mode').setAttribute('aria-pressed', String(!!editor?.source));
  $('#save-status').textContent = doc?.error ?? (doc ? doc.status === 'saving' ? '保存中…' : doc.draftRevision < doc.revision ? '保存草稿…' : doc.path ? doc.dirty ? '未保存' : '已保存' : doc.content ? '草稿已保存' : '' : ''); $('#save-status').classList.toggle('error', !!doc?.error);
  $('#save-status').dataset.state = doc?.error ? 'error' : doc?.status === 'saving' || (doc && doc.draftRevision < doc.revision) ? 'pending' : doc?.path && !doc.dirty ? 'saved' : 'draft';
  $('#save-status').title = doc?.error ?? (doc?.path ? `${doc.path}${doc.savedAt ? ' · 上次保存：' + new Date(doc.savedAt).toLocaleTimeString() : ''}` : '草稿仅保存在本机，Ctrl+S 可保存为文件');
  const words = currentStatistics().words; $('#word-count').textContent = `${words.toLocaleString()} 字`;
  for (const [selector, id] of [['#settings-open', 'preferences'], ['#source-mode', 'toggle-source'], ['#toggle-sidebar', 'sidebar'], ['#add-tab', 'new'], ['.code-wrap', 'code-wrap']] as const) for (const button of document.querySelectorAll<HTMLElement>(selector)) { const c = COMMANDS.find(c => c.id === id)!; button.title = [c.label, commandKeys(id, preferences.shortcuts).join(' / ')].filter(Boolean).join(' · '); }
  renderSidebar();
  const appearance = JSON.stringify([preferences.theme, preferences.fontSize, preferences.readingWidth, preferences.sidebar, preferences.sidebarWidth, preferences.codeWrap]);
  if (appearance !== measuredAppearance) { measuredAppearance = appearance; for (const slot of slots.values()) slot.editor.view.requestMeasure(); }
}
function row(label: string, action: () => void, title = '', glyph?: IconName) { const element = document.createElement('button'); element.className = 'sidebar-row'; if (glyph) { element.classList.add('has-icon'); element.innerHTML = icon(glyph); const text = document.createElement('span'); text.className = 'row-label'; text.textContent = label; element.append(text); } else element.textContent = label; element.title = title; element.onclick = action; return element; }
type FileTarget = { reference: DocumentReference; title: string; path: string | null };
const documentTarget = ({ id, title, path }: DocumentView): FileTarget => ({ reference: { id }, title, path });
const fileKey = (path: string | null) => path?.replaceAll('\\', '/').toLowerCase();
const fileRows = new WeakMap<HTMLElement, FileTarget>();
let pendingFileRow: HTMLElement | undefined;
let rowOpenTimer: ReturnType<typeof setTimeout> | undefined;
let sidebarSelectionKey = '';
let folderRefreshVersion = 0;
function cancelRowActivation() {
  clearTimeout(rowOpenTimer); rowOpenTimer = undefined;
  pendingFileRow?.classList.remove('pending-activation'); pendingFileRow = undefined;
}
function fileTarget(button: HTMLElement) {
  const target = fileRows.get(button);
  if (!target || 'id' in target.reference) return target;
  const key = fileKey(target.path);
  const document = [...workspace.documents, ...workspace.drafts].find(doc => fileKey(doc.path) === key);
  return document ? documentTarget(document) : target;
}
function paintFileSelection(button: HTMLElement) {
  const document = activeDocument();
  const target = fileRows.get(button);
  const active = !!document && !!target && ('id' in target.reference ? document.id === target.reference.id : fileKey(document.path) === fileKey(target.path));
  button.classList.toggle('selected', active);
  if (active) button.setAttribute('aria-current', 'page');
  else button.removeAttribute('aria-current');
}
function fileRow(target: FileTarget, open: () => void, tooltip: string, glyph: IconName, deferred = false) {
  const button = row(target.title, open, tooltip, glyph);
  button.dataset.fileRow = '';
  fileRows.set(button, target);
  paintFileSelection(button);
  button.onclick = event => {
    cancelRowActivation();
    if (event.detail === 0 || event.detail === 1 && !deferred) open();
    // A restored draft disappears from this list. Keep it available through a
    // double-click while immediately indicating the first click.
    else if (event.detail === 1) {
      pendingFileRow = button; button.classList.add('pending-activation');
      rowOpenTimer = setTimeout(() => { cancelRowActivation(); if (button.isConnected) open(); }, 525);
    }
  };
  button.ondblclick = () => { const current = fileTarget(button); if (current) beginRename(current, button); };
  return button;
}
function updateFolder(next: FolderView, showFiles = true) {
  if (folder?.path !== next.path) expandedFolders.clear();
  folderRefreshVersion++;
  folder = next;
  if (!showFiles) return;
  library = 'files';
  $<HTMLInputElement>('#sidebar-filter').value = '';
  sidebarSignature = '';
  renderSidebar();
  $('#sidebar-content').scrollTop = 0;
}
async function navigateFolder(current: FolderView, child?: string) {
  const origin = document.activeElement;
  try {
    const next = await (child ? bridge.openChildFolder(current.path, child) : bridge.openParentFolder(current.path));
    if (!next || folder?.path !== current.path) return;
    const showFiles = library === 'files';
    const restoreFocus = showFiles && origin && document.activeElement === origin && $('#sidebar-content').contains(origin);
    updateFolder(next, showFiles);
    if (restoreFocus) {
      const entered = child ? undefined : [...document.querySelectorAll<HTMLElement>('.folder-enter')].find(button => button.dataset.folderPath === current.path);
      (entered ?? document.querySelector<HTMLElement>('.folder-parent, #sidebar-content summary, #sidebar-content [data-file-row]') ?? $('#sidebar-open-folder')).focus({ preventScroll: true });
    }
  } catch (error) { toast((error as Error).message); }
}
async function refreshFolder() {
  const current = folder;
  if (!current) return;
  const version = ++folderRefreshVersion;
  try {
    const entries = await bridge.listFolder(current.path);
    if (folder?.path === current.path && version === folderRefreshVersion) { folder = { ...current, entries }; sidebarSignature = ''; renderSidebar(); }
  } catch (error) {
    if (folder?.path === current.path && version === folderRefreshVersion) toast((error as Error).message);
  }
}
function renderSidebar() {
  const container = $('#sidebar-content');
  if (holdInlineRename(container) || $('#sidebar').hidden) return;
  const query = $<HTMLInputElement>('#sidebar-filter').value.trim().toLocaleLowerCase();
  const matches = (text: string) => text.toLocaleLowerCase().includes(query);
  const outline = library === 'outline' ? currentOutline() : [];
  const entries = library === 'outline' ? [workspace.activeId, outline] : library === 'drafts' ? workspace.drafts.map(d => [d.id, d.title, d.path]) : folder ?? workspace.documents.map(d => [d.id, d.title, d.path]);
  const signature = JSON.stringify([library, query, entries]);
  const selected = activeDocument();
  const selectionKey = JSON.stringify([selected?.id, selected?.path]);
  const selectionChanged = selectionKey !== sidebarSelectionKey;
  sidebarSelectionKey = selectionKey;
  if (signature === sidebarSignature) {
    if (library === 'files' && selectionChanged) $('#sidebar-content').querySelectorAll<HTMLElement>('[data-file-row]').forEach(paintFileSelection);
    return;
  }
  sidebarSignature = signature;
  const outlineFocus = library === 'outline' ? (document.activeElement as HTMLElement)?.closest<HTMLElement>('[data-outline-key]')?.dataset.outlineKey : undefined;
  const previousScroll = container.scrollTop;
  const empty = (text: string) => { const hint = document.createElement('p'); hint.className = 'sidebar-empty'; hint.textContent = text; return hint; };
  container.replaceChildren();
  for (const button of document.querySelectorAll<HTMLElement>('[data-library]')) { const active = button.dataset.library === library; button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active)); }
  $('#sidebar-open-folder').hidden = library !== 'files';
  $<HTMLInputElement>('#sidebar-filter').placeholder = library === 'outline' ? '搜索大纲' : library === 'files' ? '搜索文件' : '搜索草稿';
  if (library === 'outline') {
    const doc = activeDocument(); if (!doc) return;
    let collapsed = collapsedHeadings.get(doc.id);
    if (!collapsed) { collapsed = new Set(); collapsedHeadings.set(doc.id, collapsed); }
    const matching = outline.filter(heading => matches(heading.text));
    if (matching.length) {
      const tree = outlineTree(outline, collapsed, heading => {
        const editor = activeEditor(); if (!editor) return;
        editor.view.dispatch({ selection: { anchor: heading.offset }, effects: EditorView.scrollIntoView(heading.offset, { y: 'start' }) }); editor.focus();
      }, !!query, heading => matches(heading.text));
      container.append(tree);
      if (outlineFocus) [...tree.querySelectorAll<HTMLElement>('[data-outline-key]')].find(node => node.dataset.outlineKey === outlineFocus && !node.closest('[hidden]'))?.focus({ preventScroll: true });
      container.scrollTop = previousScroll;
    }
    if (!container.childElementCount) container.append(empty(query ? '没有匹配的标题' : '尚无标题'));
  } else if (library === 'drafts') {
    for (const doc of workspace.drafts.filter(doc => matches(doc.title))) container.append(fileRow(documentTarget(doc), () => void run(() => bridge.restoreDraft(doc.id)), '恢复草稿', 'history', true));
    if (!container.childElementCount) container.append(empty(query ? '没有匹配的草稿' : '暂无草稿'));
  } else {
    if (folder) {
      const current = folder;
      if (current.hasParent) {
        const parent = row('..', () => void navigateFolder(current), '上一级文件夹', 'arrow-left');
        parent.classList.add('folder-parent');
        parent.setAttribute('aria-label', '上一级文件夹');
        container.append(parent);
      }
      const heading = document.createElement('div'); heading.className = 'sidebar-section folder-heading';
      heading.textContent = nameOf(current.path); heading.title = current.path; container.append(heading);
      const entries = query ? current.entries.filter(entry => !entry.directory && matches(entry.name)) : current.entries;
      renderTree(container, entries, 0);
      if (query && !entries.length) container.append(empty('没有匹配的文件'));
    } else {
      for (const doc of workspace.documents.filter(doc => matches(doc.title + ' ' + (doc.path ?? '')))) {
        container.append(fileRow(documentTarget(doc), () => { flushAll(); void run(() => bridge.activateDocument(doc.id)); }, doc.path ?? '本机草稿', 'markdown'));
      }
      if (query && !container.childElementCount) container.append(empty('没有匹配的文件'));
    }
  }
}
function renderTree(container: HTMLElement, entries: FolderEntry[], depth: number) {
  for (const entry of entries) {
    if (!entry.directory) {
      const target = { reference: { path: entry.path }, title: entry.name, path: entry.path };
      const button = fileRow(target, () => { flushAll(); void run(() => bridge.openFolderFile(entry.path)); }, entry.path, /\.txt$/i.test(entry.name) ? 'file' : 'markdown');
      button.style.paddingLeft = `${18 + depth * 14}px`;
      container.append(button);
    }
    else {
      const branch = document.createElement('div'); branch.className = 'folder-branch';
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.innerHTML = icon('chevron-right').replace('class="moye-icon"', 'class="moye-icon tree-chevron"') + icon('folder');
      const label = document.createElement('span'); label.className = 'folder-label'; label.textContent = entry.name;
      summary.append(label); summary.style.paddingLeft = `${18 + depth * 14}px`;
      const children = document.createElement('div'); details.append(summary, children);
      let loading = false;
      details.addEventListener('toggle', () => {
        if (details.open) expandedFolders.add(entry.path); else expandedFolders.delete(entry.path);
        if (!details.open || children.childElementCount || loading) return;
        loading = true;
        void bridge.listFolder(entry.path).then(entries => {
          if (children.isConnected) renderTree(children, entries, depth + 1);
        }).catch(error => toast(error.message)).finally(() => { loading = false; });
      });
      details.open = expandedFolders.has(entry.path);
      const enter = document.createElement('button'); enter.className = 'folder-enter'; enter.type = 'button';
      enter.innerHTML = icon('arrow-right'); enter.dataset.folderPath = entry.path;
      enter.title = `进入 ${entry.name}`; enter.setAttribute('aria-label', enter.title);
      enter.onclick = () => { if (folder) void navigateFolder(folder, entry.path); };
      branch.append(details, enter); container.append(branch);
    }
  }
}
function hideMenu(restoreFocus = false) {
  const origin = menuOrigin;
  menuOrigin = undefined;
  $('#menu').hidden = true;
  toolbarMenu?.setAttribute('aria-expanded', 'false'); toolbarMenu = undefined;
  if (!restoreFocus || !origin?.element.isConnected || document.activeElement === origin.element) return;
  origin.element.focus({ preventScroll: true });
  const text = origin.element.firstChild;
  if (origin.selection && text instanceof Text) {
    const [anchor, head] = origin.selection;
    window.getSelection()?.setBaseAndExtent(text, Math.min(anchor, text.length), text, Math.min(head, text.length));
  }
}
let toolbarMenu: HTMLButtonElement | undefined;
function addMenuItem(label: string, action: () => void, options: { disabled?: boolean; selected?: boolean; shortcut?: string; keepOpen?: boolean; submenu?: string } = {}, group = $('#menu')) {
  const button = document.createElement('button');
  button.type = 'button'; button.role = options.selected === undefined ? 'menuitem' : 'menuitemradio'; button.tabIndex = -1;
  button.textContent = label; button.disabled = !!options.disabled;
  if (options.submenu) { button.dataset.menuSection = options.submenu; button.setAttribute('aria-haspopup', 'menu'); }
  if (options.selected !== undefined) {
    button.setAttribute('aria-checked', String(options.selected));
    if (options.selected) button.insertAdjacentHTML('beforeend', icon('check'));
  }
  if (options.shortcut) { const key = document.createElement('kbd'); key.textContent = options.shortcut; button.append(key); }
  button.onmousedown = event => event.preventDefault();
  button.onclick = () => { if (!options.keepOpen) hideMenu(true); action(); };
  group.append(button);
}
function separateMenu() { const separator = document.createElement('hr'); separator.role = 'separator'; $('#menu').append(separator); }
function placeMenu(x: number, y: number, focus: boolean) {
  const menu = $('#menu');
  menu.hidden = false;
  menu.style.maxHeight = toolbarMenu ? `${Math.max(0, innerHeight - y - 6)}px` : '';
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(6, Math.min(x, innerWidth - width - 6))}px`;
  menu.style.top = `${Math.max(6, Math.min(y, innerHeight - height - 6))}px`;
  if (focus) menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
}
function rememberMenuOrigin(origin: HTMLElement) {
  menuOrigin = { element: origin };
  const cell = origin.closest<HTMLElement>('th,td');
  const selection = window.getSelection();
  if (cell && selection?.anchorNode && selection.focusNode && cell.contains(selection.anchorNode) && cell.contains(selection.focusNode)) {
    const offset = (node: Node, position: number) => {
      const range = document.createRange(); range.selectNodeContents(cell); range.setEnd(node, position); return range.toString().length;
    };
    menuOrigin.selection = [offset(selection.anchorNode, selection.anchorOffset), offset(selection.focusNode, selection.focusOffset)];
  }
}
function openToolbarMenu(trigger: HTMLButtonElement, focus: boolean, section = trigger.dataset.toolbarMenu!) {
  const menu = $('#menu');
  if (toolbarMenu !== trigger) {
    hideMenu(true);
    if (focus) trigger.focus({ preventScroll: true });
    rememberMenuOrigin(document.activeElement as HTMLElement);
    toolbarMenu = trigger;
    trigger.setAttribute('aria-expanded', 'true');
  }
  menu.replaceChildren(); menu.setAttribute('aria-label', section);
  const addCommand = (command: (typeof COMMANDS)[number]) => addMenuItem(command.label, () => void execute(command.id), {
    disabled: !activeDocument() && (command.editor || ['save', 'save-as', 'export-pdf', 'export-copybook', 'export-html', 'detach', 'close-tab', 'organize-images'].includes(command.id)),
    shortcut: commandKeys(command.id, workspace.preferences.shortcuts)[0],
  });
  if (section === '主题') {
    for (const [theme, label] of THEMES) {
      addMenuItem(label, () => void run(() => bridge.updatePreferences({ theme })), { selected: workspace.preferences.theme === theme });
    }
    separateMenu();
    const codeGroup = document.createElement('div');
    codeGroup.role = 'group';
    codeGroup.setAttribute('aria-label', '代码配色');
    const label = document.createElement('div');
    label.className = 'menu-group-title';
    label.setAttribute('aria-hidden', 'true');
    label.textContent = '代码配色';
    codeGroup.append(label);
    menu.append(codeGroup);
    for (const [codeTheme, label] of CODE_THEME_OPTIONS) {
      addMenuItem(label, () => void run(() => bridge.updatePreferences({ codeTheme })), { selected: (workspace.preferences.codeTheme ?? 'theme') === codeTheme }, codeGroup);
    }
  } else {
    if (section !== trigger.dataset.toolbarMenu) {
      addMenuItem('返回编辑', () => openToolbarMenu(trigger, true), { keepOpen: true }); separateMenu();
    }
    if (section === '编辑') {
      for (const category of ['段落', '格式', '视图']) addMenuItem(category + ' ›', () => openToolbarMenu(trigger, true, category), { keepOpen: true, submenu: category });
      separateMenu();
    }
    for (const command of COMMANDS.filter(command => command.category === section && !['auto-save', 'rename'].includes(command.id))) {
      if (command.id === 'export-pdf' || command.id === 'detach') separateMenu();
      addCommand(command);
    }
  }
  const bounds = trigger.getBoundingClientRect();
  placeMenu(bounds.left, bounds.bottom + 6, focus);
}
function openContextMenu(target: Element, x: number, y: number, keyboard = false) {
  const menu = $('#menu');
  hideMenu();
  const focused = document.activeElement as HTMLElement;
  const cell = target.closest<HTMLElement>('th,td');
  if (cell && focused !== cell) cell.focus({ preventScroll: true });
  const origin = document.activeElement as HTMLElement;
  rememberMenuOrigin(origin);
  menu.replaceChildren(); menu.setAttribute('aria-label', '编辑操作');
  const table = target.closest('.md-table');
  if (table) {
    for (const button of table.querySelectorAll<HTMLButtonElement>('.table-toolbar button')) addMenuItem(button.title, () => button.click(), { disabled: button.disabled });
    separateMenu();
  }
  const textField = origin.matches('input,textarea') && !!origin.closest('#editor-stage');
  for (const [label, action] of [['剪切', 'cut'], ['复制', 'copy'], ['粘贴', 'paste'], ['全选', 'select-all']]) {
    addMenuItem(label, () => {
      if (!textField) void execute(action);
      else if (action === 'paste') void run(() => bridge.paste());
      else document.execCommand(action === 'select-all' ? 'selectAll' : action);
    });
  }
  if (!textField) {
    separateMenu();
    for (const [label, action] of [['加粗', 'bold'], ['斜体', 'italic'], ['超链接', 'link']]) addMenuItem(label, () => void execute(action));
  }
  placeMenu(x, y, keyboard);
}
function openFileMenu(element: HTMLElement, x: number, y: number, keyboard: boolean) {
  const target = fileTarget(element);
  if (!target) return;
  cancelRowActivation();
  hideMenu();
  element.focus({ preventScroll: true });
  rememberMenuOrigin(element);
  const menu = $('#menu');
  menu.replaceChildren(); menu.setAttribute('aria-label', '文件操作');
  addMenuItem('重命名', () => beginRename(target, element), { shortcut: commandKeys('rename', workspace.preferences.shortcuts)[0] });
  if (target.path) addMenuItem('在资源管理器中显示', () => void run(() => bridge.revealDocument(target.reference)));
  addMenuItem('另存为…', () => void saveFileTarget(target));
  placeMenu(x, y, keyboard);
}
async function saveFileTarget(target: FileTarget) {
  if ('id' in target.reference && !await settleImages(target.reference.id)) return;
  flushAll();
  if ('id' in target.reference) { await saveDocument(target.reference.id, 'save-as'); return; }
  const file = target.reference.path;
  await run(async () => {
    const result = await bridge.saveFolderFileAs(file);
    if (result.ok) await refreshFolder();
    return result;
  });
}
const fileExtension = /\.(?:md|markdown|mdown|mkd|txt)$/i;
interface InlineRename {
  target: FileTarget;
  origin: HTMLElement;
  control: HTMLElement;
  container: HTMLElement;
  stillVisible(): boolean;
}
let inlineRename: InlineRename | undefined;

function removeInlineRename(session: InlineRename) {
  inlineRename = undefined;
  session.control.replaceWith(session.origin);
}
function holdInlineRename(container: HTMLElement) {
  const session = inlineRename;
  if (session?.container !== container) return false;
  if (session.stillVisible()) return true;
  removeInlineRename(session);
  return false;
}
function focusRenamedRow(container: HTMLElement, matches: (row: HTMLElement) => boolean) {
  const find = () => [...container.querySelectorAll<HTMLElement>('[data-file-row]')].find(matches);
  const row = find();
  if (row) { row.focus(); return; }
  // Expanded branches repopulate asynchronously after a folder refresh.
  const observer = new MutationObserver(() => {
    const row = find();
    if (row) { stop(); row.focus(); }
  });
  const stop = () => { observer.disconnect(); clearTimeout(timeout); document.removeEventListener('focusin', stop); };
  const timeout = setTimeout(() => { stop(); activeEditor()?.focus(); }, 800);
  observer.observe(container, { childList: true, subtree: true });
  document.addEventListener('focusin', stop, { once: true });
}
function endInlineRename(session: InlineRename, focus: boolean, newName?: string) {
  if (inlineRename !== session) return;
  const { target, origin, container } = session;
  const tab = container.id === 'tabs';
  const previous = fileRows.get(origin);
  removeInlineRename(session);
  if (tab) renderTabs();
  else renderSidebar();
  if (!focus) return;
  if (origin.isConnected) { origin.focus({ preventScroll: true }); return; }
  if (tab) {
    const anchor = document.getElementById(origin.id);
    if (anchor) anchor.focus({ preventScroll: true });
    else activeEditor()?.focus();
  } else if (previous && 'id' in previous.reference) {
    const { id } = previous.reference;
    focusRenamedRow(container, row => {
      const reference = fileRows.get(row)?.reference;
      return !!reference && 'id' in reference && reference.id === id;
    });
  } else if (target.path) {
    const previousPath = fileKey(target.path)!;
    const suffix = fileExtension.exec(target.title)?.[0] ?? '';
    const filename = newName && !fileExtension.test(newName) ? newName + suffix : newName ?? target.title;
    const path = previousPath.slice(0, previousPath.lastIndexOf('/') + 1) + filename.toLowerCase();
    focusRenamedRow(container, row => fileKey(fileRows.get(row)?.path ?? null) === path);
  } else activeEditor()?.focus();
}
function beginRename(target: FileTarget, origin: HTMLElement) {
  if (inlineRename || !origin.isConnected || origin.closest('[hidden]') || document.querySelector('dialog[open]')) return;
  cancelRowActivation();
  flushAll();
  const control = document.createElement('div');
  control.className = origin.className + ' inline-rename';
  const tab = origin.classList.contains('tab');
  if (tab) control.style.width = `${origin.getBoundingClientRect().width}px`;
  else control.style.paddingLeft = origin.style.paddingLeft;
  const glyph = origin.querySelector('.moye-icon');
  if (glyph) control.append(glyph.cloneNode(true));
  const input = document.createElement('input');
  input.className = 'inline-rename-input'; input.setAttribute('aria-label', '文件名');
  input.autocomplete = 'off'; input.spellcheck = false; input.maxLength = 255; input.value = target.title;
  control.append(input);
  const activeLibrary = library, folderPath = folder?.path;
  const session: InlineRename = {
    target, origin, control, container: tab ? $('#tabs') : $('#sidebar-content'),
    stillVisible: () => tab ? !$('#tabbar').hidden && workspace.activeId === origin.dataset.id : !$('#sidebar').inert && library === activeLibrary && folder?.path === folderPath,
  };
  inlineRename = session;
  origin.replaceWith(control);
  input.onblur = () => { if (!input.readOnly) endInlineRename(session, false); };
  input.oninput = () => { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); };
  input.onkeydown = async event => {
    if (event.isComposing || event.keyCode === 229 || !['Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    if (input.readOnly) return;
    const name = input.value.trim();
    if (event.key === 'Escape' || name === target.title) { endInlineRename(session, true); return; }
    input.readOnly = true;
    try {
      const result = await bridge.renameDocument(target.reference, name);
      if (!result.ok) throw new Error(result.message ?? '重命名失败');
      await refreshFolder();
      endInlineRename(session, document.activeElement === input, name);
    } catch (error) {
      toast((error as Error).message);
      if (document.activeElement !== input) endInlineRename(session, false);
      else { input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', 'toast'); }
    } finally { input.readOnly = false; }
  };
  input.focus();
  const extension = target.path ? fileExtension.exec(target.title) : null;
  input.setSelectionRange(0, extension?.index ?? target.title.length);
}
async function saveDocument(id: string, mode: SaveMode) {
  const refresh = mode === 'save-as' || !workspace.documents.find(doc => doc.id === id)?.path;
  await run(async () => {
    const result = await bridge.saveDocument(id, mode);
    if (!result.conflict) {
      if (result.ok && refresh) await refreshFolder();
      return result;
    }
    if (saveConflict.open || !workspace.documents.some(doc => doc.id === id)) return { ok: false, canceled: true };
    const closed = new Promise<string>(resolve => { resolveSaveConflict = resolve; });
    const editor = activeEditor(), documentId = workspace.activeId, origin = document.activeElement;
    const restoreFocus = editor?.captureFocus();
    saveConflict.showModal();
    const choice = await closed;
    if (workspace.activeId === documentId && activeEditor() === editor && !document.querySelector('dialog[open]') &&
        (document.activeElement === origin || document.activeElement === document.body || saveConflict.contains(document.activeElement))) restoreFocus?.();
    if (choice === 'save-as' || choice === 'overwrite-conflict') {
      const resolved = await bridge.saveDocument(id, choice);
      if (resolved.ok && choice === 'save-as') await refreshFolder();
      return resolved;
    }
    return { ok: false, canceled: true };
  });
}
function preferences() { settings.open(); }
function quickOpen() { $<HTMLDialogElement>('#quick-open').showModal(); reveal($('#quick-open'), 4); $<HTMLInputElement>('#quick-input').value = ''; renderQuick(); $<HTMLInputElement>('#quick-input').focus(); }
function paintQuickSelection() {
  const results = [...$('#quick-results').querySelectorAll<HTMLButtonElement>('button')];
  for (const [index, button] of results.entries()) { const active = index === quickSelection; button.classList.toggle('selected', active); button.setAttribute('aria-selected', String(active)); }
  const selected = results[quickSelection];
  if (selected) { $('#quick-input').setAttribute('aria-activedescendant', selected.id); selected.scrollIntoView({ block: 'nearest' }); }
  else $('#quick-input').removeAttribute('aria-activedescendant');
}
function renderQuick() {
  const terms = $<HTMLInputElement>('#quick-input').value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const results = $('#quick-results'); results.replaceChildren(); quickSelection = 0; const seen = new Set<string>();
  const add = (title: string, file: string | null, key: string, open: () => Promise<ActionResult>) => {
    if (seen.has(key) || !terms.every(term => (title + ' ' + (file ?? '')).toLocaleLowerCase().includes(term)) || results.childElementCount >= 40) return;
    seen.add(key); const button = document.createElement('button'); button.className = 'quick-result'; button.id = 'quick-result-' + results.childElementCount; button.setAttribute('role', 'option'); button.title = file ?? '本机草稿';
    button.innerHTML = icon('markdown'); const label = document.createElement('span'); label.className = 'quick-result-label'; const name = document.createElement('strong'); name.textContent = title; const detail = document.createElement('small'); detail.textContent = file ? file.replace(/[\\/][^\\/]+$/, '') : '本机草稿'; label.append(name, detail); button.append(label); if (workspace.documents.some(doc => doc.id === workspace.activeId && (file ? doc.path?.toLocaleLowerCase() === file.toLocaleLowerCase() : doc.id === key))) { const current = document.createElement('span'); current.className = 'quick-current'; current.innerHTML = icon('check'); current.setAttribute('aria-label', '当前文档'); button.append(current); }
    button.onclick = () => { $<HTMLDialogElement>('#quick-open').close(); void run(async () => { const result = await open(); activeEditor()?.focus(); return result; }); }; results.append(button);
  };
  const key = (file: string) => file.replaceAll('\\', '/').toLocaleLowerCase();
  for (const doc of workspace.documents) add(doc.title, doc.path, doc.path ? key(doc.path) : doc.id, () => bridge.activateDocument(doc.id));
  for (const file of workspace.recent) add(nameOf(file), file, key(file), () => bridge.openRecent(file));
  for (const file of folder?.entries ?? []) if (!file.directory) add(file.name, file.path, key(file.path), () => bridge.openFolderFile(file.path));
  if (!results.childElementCount) { const hint = document.createElement('p'); hint.className = 'quick-empty'; hint.textContent = terms.length ? '没有匹配的文件' : '暂无文件'; results.append(hint); }
  paintQuickSelection();
}
function formatCell(action: string) {
  const cell = document.activeElement?.closest<HTMLElement>('th[contenteditable=true],td[contenteditable=true]'); if (!cell) return false;
  const formats: Record<string, [string, string]> = { bold: ['**', '**'], italic: ['*', '*'], underline: ['<u>', '</u>'], strike: ['~~', '~~'], 'inline-code': ['`', '`'], highlight: ['==', '=='], link: ['[', '](https://)'] };
  const format = formats[action]; if (!format) return false;
  const selection = window.getSelection(); const range = selection?.rangeCount ? selection.getRangeAt(0) : null; const text = cell.textContent ?? '';
  if (!range || !cell.contains(range.startContainer) || !cell.contains(range.endContainer)) return false;
  const prefix = range.cloneRange(); prefix.selectNodeContents(cell); prefix.setEnd(range.startContainer, range.startOffset); const start = prefix.toString().length; const end = start + range.toString().length;
  const result = toggleMarkup(text, start, end, format[0], format[1]); cell.textContent = applyEdits(text, result.changes); if (!cell.firstChild) cell.append(document.createTextNode(''));
  const next = document.createRange(); next.setStart(cell.firstChild!, result.anchor); next.setEnd(cell.firstChild!, result.head); selection!.removeAllRanges(); selection!.addRange(next); cell.dispatchEvent(new InputEvent('input', { bubbles: true })); return true;
}
async function execute(action: string, value?: string) {
  const target = workspace.activeId;
  if (action === 'close-tab') { if (target) await closeTab(target); return; }
  if (target && ['new', 'open', 'save', 'save-as', 'detach', 'new-window', 'export-html', 'export-pdf', 'export-copybook', 'organize-images'].includes(action)) {
    if (!await settleImages(target) || workspace.activeId !== target) return;
  }
  const doc = activeDocument(); const editor = activeEditor();
  if (['new', 'open', 'save', 'save-as', 'detach', 'new-window', 'export-html', 'export-pdf', 'export-copybook'].includes(action)) flushAll(['save', 'save-as', 'export-html', 'export-pdf', 'export-copybook'].includes(action));
  if (action === 'new') return run(() => bridge.newDocument()); if (action === 'open') return run(() => bridge.openDocuments());
  if (action === 'save' || action === 'save-as') { if (doc) return saveDocument(doc.id, action); return; }
  if (action === 'rename') {
    const file = document.activeElement?.closest<HTMLElement>('[data-file-row]');
    if (file) {
      const target = fileTarget(file);
      if (target) beginRename(target, file);
    } else if (doc) {
      const focusedTab = document.activeElement?.closest<HTMLElement>('.tab');
      if (focusedTab && focusedTab.dataset.id !== doc.id) return;
      const tab = document.getElementById(`document-tab-${doc.id}`);
      const visibleRow = $('#sidebar').inert ? undefined : document.querySelector<HTMLElement>('[data-file-row][aria-current="page"]');
      const anchor = tab && !$('#tabbar').hidden ? tab : visibleRow;
      if (anchor) beginRename(documentTarget(doc), anchor);
    }
    return;
  }
  if (action === 'new-window') return run(() => bridge.newWindow()); if (action === 'detach' && doc) return run(() => bridge.detachDocument(doc.id));
  if (action === 'recent' && value) return run(() => bridge.openRecent(value));
  if (action === 'folder') {
    try {
      const selected = await bridge.openFolder();
      if (selected) { updateFolder(selected); if (!workspace.preferences.sidebar) await run(() => bridge.updatePreferences({ sidebar: true })); }
    } catch (error) { toast((error as Error).message); }
    return;
  }
  if (['outline', 'files', 'drafts'].includes(action)) { library = action; return run(() => bridge.updatePreferences({ sidebar: true })); }
  if (action === 'sidebar') return run(() => bridge.updatePreferences({ sidebar: !workspace.preferences.sidebar }));
  if (action === 'tabs') return run(() => bridge.updatePreferences({ tabs: workspace.preferences.tabs === false }));
  if (action === 'workbuddy') return run(() => bridge.updatePreferences({ theme: 'workbuddy', codeTheme: workspace.preferences.codeTheme === 'theme' ? 'theme' : 'github-dark', readingWidth: 900 }));
  if (isTheme(action)) return run(() => bridge.updatePreferences({ theme: action }));
  if (action === 'code-github') return run(() => bridge.updatePreferences({ codeTheme: 'github-dark' }));
  if (action === 'code-modern' || action === 'code-vscode') return run(() => bridge.updatePreferences({ codeTheme: action === 'code-vscode' ? 'vscode' : 'modern-dark' }));
  if (action === 'code-refresh') { await run(() => bridge.refreshCodeTheme()); if (!document.querySelector('dialog[open]')) toast(workspace.preferences.codeTheme === 'vscode' ? workspace.codeTheme?.message ?? `已读取 VS Code 主题：${workspace.codeTheme?.name}` : '已重新读取 VS Code 主题；选择“代码配色：跟随 VS Code”即可应用'); return; }
  if (action.startsWith('zoom-')) return run(() => bridge.updatePreferences({ fontSize: action === 'zoom-reset' ? 16 : workspace.preferences.fontSize + (action === 'zoom-in' ? 1 : -1) }));
  if (action === 'auto-save') return run(() => bridge.updatePreferences({ autoSave: !workspace.preferences.autoSave }));
  if (action === 'fullscreen') { bridge.fullscreen(); return; } if (action === 'preferences') { preferences(); return; }
  if (action === 'quick-open') { quickOpen(); return; } if (action === 'about' || action === 'shortcuts') { settings.open(action === 'about' ? '关于' : '快捷键'); return; }
  if (action === 'guide') return run(() => bridge.openExternal('https://docs.github.com/zh/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax'));
  if (action === 'toggle-source') { editor?.setSource(!editor.source); render(); return; }
  if (action === 'code-wrap') return run(() => bridge.updatePreferences({ codeWrap: !workspace.preferences.codeWrap }));
  if (action === 'select-line') { const focused = document.activeElement?.closest('.cm-content'); const view = focused ? EditorView.findFromDOM(focused as HTMLElement) : editor?.view; if (view) selectLine(view); return; }
  if (action === 'tidy-chinese') { flushAll(); editor?.action(action); editor?.focus(); return; }
  if (action === 'organize-images' && doc) { flushAll(); return run(() => bridge.organizeImages(doc.id)); }
  if (action === 'next-tab' || action === 'previous-tab') { flushAll(); const index = workspace.documents.findIndex(doc => doc.id === workspace.activeId); const next = workspace.documents[(index + (action === 'next-tab' ? 1 : -1) + workspace.documents.length) % workspace.documents.length]; if (next) return run(() => bridge.activateDocument(next.id)); return; }
  if (action === 'insert-image' && doc && editor) { await queueImage(doc.id); return; }
  if ((action === 'export-pdf' || action === 'export-copybook') && doc) {
    if (!editor) return;
    const documentId = doc.id, origin = document.activeElement;
    let restoreFocus = editor.captureFocus();
    const current = () => workspace.activeId === documentId && activeEditor() === editor;
    if (!printPreview) {
      const { PrintPreview } = await import('./print-preview');
      if (!current() || document.activeElement !== origin || document.querySelector('dialog[open]')) return;
      printPreview = new PrintPreview(id => workspace.documents.find(doc => doc.id === id), media, () => workspace.preferences.theme);
    }
    if (!current() || document.activeElement !== origin || document.querySelector('dialog[open]')) return;
    restoreFocus = editor.captureFocus();
    const selection = action === 'export-copybook' ? editor.capturePrintSelection() : undefined;
    printPreview.open(doc, workspace.preferences.print, () => {
      if (current() && !document.querySelector('dialog[open]')) restoreFocus();
    }, action === 'export-copybook' ? { selection } : undefined); return;
  }
  if (action === 'export-html' && doc) {
    const exportTheme = workspace.preferences.theme, exportCodeTheme = workspace.preferences.codeTheme;
    const exportFontSize = workspace.preferences.fontSize;
    const workbuddy = exportTheme === 'workbuddy', terracotta = exportTheme === 'terracotta';
    const theme = getComputedStyle(document.documentElement);
    const colors = ['bg', 'fg', 'border', 'surface', 'muted', 'ui-accent'].map(token => `--${token}:${theme.getPropertyValue(`--${token}`).trim()}`).join(';');
    const width = workspace.preferences.readingWidth ?? 900;
    const body = await exportHTML(doc.content, { id: doc.id, media: url => media(doc.id, url), link, changed: () => {}, theme: () => exportTheme, workbuddy: () => workbuddy, githubDark: () => exportCodeTheme === 'github-dark' });
    const extraStyle = terracotta ? (await import('./themes/terracotta-document.css?inline')).default : workbuddy ? (await import('./workbuddy-export')).default : '';
    let glyphs: string | undefined;
    if (terracotta) {
      const template = document.createElement('template');
      template.innerHTML = body;
      const labels = [...template.content.querySelectorAll('img')].map(image => image.alt).join('');
      // Include list markers, missing-image labels and CSS-generated numbering.
      const text = (template.content.textContent ?? '') + labels + ' []缺少图片失0123456789.、•◦▪';
      glyphs = [...new Set(text)].join('');
    }
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'"><title>${doc.title.replace(/[<>&"]/g, '')}</title><style>
      :root{${colors};background:var(--bg);color:var(--fg)}
      body{font:16px/1.65 'Segoe UI','霞鹜文楷','LXGW WenKai','Microsoft YaHei UI',sans-serif;margin:0 auto;padding-block:32px 64px}
      h1,h2{border-bottom:1px solid var(--border);padding-bottom:.3em}h1{font-size:2.25em}h2{font-size:1.75em}a{color:var(--ui-accent)}
      pre{padding:16px;background:var(--surface);white-space:pre-wrap;overflow-wrap:anywhere}code{font-family:Consolas,'霞鹜文楷','LXGW WenKai',monospace}
      td,th{border:1px solid var(--border);padding:8px 12px;vertical-align:top}th{background:var(--surface);text-align:start}
      blockquote{border-left:4px solid var(--border);margin-left:0;padding-left:16px;color:var(--muted)}img,svg{max-width:100%;height:auto}.katex-html{display:none}math{font-size:1.1em}p{margin:1em 0}
      ${body.includes('class="md-arrow"') ? arrowExportCSS : ''}
      ${extraStyle}
      body{box-sizing:border-box;width:100%;max-width:${width}px;padding-inline:clamp(16px,5vw,42px);overflow-wrap:anywhere}
      table{width:100%;margin:12px 0;border-collapse:collapse}td,th{overflow-wrap:anywhere}li>input[type=checkbox]{accent-color:var(--ui-accent);margin-inline:0 .45em}
      ${terracotta ? `body.terracotta-document{max-width:min(${width}px,944px);font-size:${exportFontSize}px}` : ''}
    </style></head><body class="${terracotta ? 'terracotta-document' : ''}">${body}</body></html>`;
    return run(() => bridge.exportHtml(doc.id, html, glyphs));
  }
  if (action === 'paste') { if (!document.activeElement?.closest('#editor-stage')) editor?.focus(); return run(() => bridge.paste()); }
  if (['cut', 'copy', 'paste', 'select-all'].includes(action)) {
    const cell = document.activeElement?.closest('th[contenteditable=true],td[contenteditable=true]');
    if (cell) {
      if (action === 'copy' || action === 'cut') { await bridge.clipboard('write', window.getSelection()?.toString() ?? ''); if (action === 'cut') { document.execCommand('delete'); cell.dispatchEvent(new InputEvent('input', { bubbles: true })); } }
      if (action === 'paste') document.execCommand('insertText', false, await bridge.clipboard('read'));
      if (action === 'select-all') { const range = document.createRange(); range.selectNodeContents(cell); const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range); } return;
    }
    const focusedCode = document.activeElement?.closest('.code-content .cm-editor'); const view = focusedCode ? EditorView.findFromDOM(focusedCode as HTMLElement) : editor?.view; if (!view) return;
    const { from, to } = view.state.selection.main;
    if (action === 'copy' || action === 'cut') {
      const state = view.state; let start = from, end = to; let text = state.sliceDoc(from, to);
      if (from === to) {
        const line = state.doc.lineAt(from); text = line.text + '\n'; start = line.from; end = Math.min(state.doc.length, line.to + 1);
        if (end === line.to && start > 0) start--;
      }
      try { await bridge.clipboard('write', text); } catch (error) { toast(`无法写入剪贴板：${(error as Error).message}`); return; }
      if (action === 'cut' && end > start && view.dom.isConnected) {
        if (view.state.doc !== state.doc || !view.state.selection.eq(state.selection)) { toast('内容或光标已变化，本次仅复制，未剪切'); return; }
        view.dispatch({ changes: { from: start, to: end }, selection: { anchor: start }, annotations: isolateHistory.of('full'), userEvent: 'delete.cut', scrollIntoView: true });
      }
    }
    if (action === 'paste') { const insert = await bridge.clipboard('read'); view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length } }); }
    if (action === 'select-all') view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } }); view.focus(); return;
  }
  // A code block owns its own undo history while its editor has focus.
  const focused = document.activeElement?.closest('.code-content .cm-editor');
  if (focused && ['undo', 'redo', 'find', 'replace'].includes(action)) { const nested = EditorView.findFromDOM(focused as HTMLElement); if (nested) editorAction(nested, action); return; }
  if (!formatCell(action)) editor?.action(action);
}

document.addEventListener('mousedown', event => { if (!(event.target as HTMLElement).closest('#menu,[data-toolbar-menu]')) hideMenu(); });
for (const trigger of document.querySelectorAll<HTMLButtonElement>('[data-toolbar-menu]')) {
  trigger.onmousedown = event => event.preventDefault();
  trigger.onclick = event => { if (toolbarMenu === trigger) hideMenu(true); else if (workspace) openToolbarMenu(trigger, event.detail === 0); };
  trigger.onkeydown = event => { if (event.key === 'ArrowDown' && workspace) { event.preventDefault(); openToolbarMenu(trigger, true); } };
}
let compositionTarget: EventTarget | null = null;
document.addEventListener('compositionstart', event => { compositionTarget = event.target; }, true);
document.addEventListener('compositionend', () => { compositionTarget = null; }, true);
document.addEventListener('keydown', event => {
  if (!workspace) return;
  if (document.querySelector('dialog[open]')) return;
  let target = document.activeElement as HTMLElement | null;
  if (target?.matches('.inline-rename-input')) return;
  const menu = $('#menu');
  if (!menu.hidden) {
    if (event.isComposing || compositionTarget || event.keyCode === 229) { hideMenu(true); return; }
    if (event.key === 'Tab') { hideMenu(true); return; }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault(); event.stopImmediatePropagation();
      if (!toolbarMenu) return;
      const section = menu.getAttribute('aria-label');
      const submenu = target?.dataset.menuSection;
      if (event.key === 'ArrowRight' && submenu) { openToolbarMenu(toolbarMenu, true, submenu); return; }
      if (event.key === 'ArrowLeft' && section !== toolbarMenu.dataset.toolbarMenu) {
        openToolbarMenu(toolbarMenu, true);
        menu.querySelector<HTMLElement>(`[data-menu-section="${section}"]`)?.focus();
        return;
      }
      const triggers = [...document.querySelectorAll<HTMLButtonElement>('[data-toolbar-menu]')];
      const next = triggers.indexOf(toolbarMenu) + (event.key === 'ArrowRight' ? 1 : -1);
      openToolbarMenu(triggers[(next + triggers.length) % triggers.length], true);
      return;
    }
    if (['Escape', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' '].includes(event.key)) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.key === 'Escape') { hideMenu(true); return; }
      const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      const index = buttons.indexOf(target as HTMLButtonElement);
      if (event.key === 'Enter' || event.key === ' ') { if (index < 0) buttons[0]?.focus(); else buttons[index]?.click(); return; }
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : event.key === 'ArrowDown' ? index + 1 : index < 0 ? buttons.length - 1 : index - 1;
      buttons[(next + buttons.length) % buttons.length]?.focus();
      return;
    }
    if (!event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.key.length === 1) {
        const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        buttons.find(button => button.firstChild?.textContent?.trim().toLocaleLowerCase().startsWith(event.key.toLocaleLowerCase()))?.focus();
      }
      return;
    }
    hideMenu(true);
    target = document.activeElement as HTMLElement | null;
  }
  const keyboardMenu = event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey;
  const file = target?.closest<HTMLElement>('[data-file-row]');
  if (file && keyboardMenu && !event.isComposing && !compositionTarget) {
    event.preventDefault(); event.stopImmediatePropagation();
    const bounds = file.getBoundingClientRect();
    openFileMenu(file, bounds.left, bounds.bottom, true);
    return;
  }
  if (target?.closest('#editor-stage') && !event.isComposing && !compositionTarget && keyboardMenu) {
    event.preventDefault(); event.stopImmediatePropagation();
    const selected = window.getSelection();
    const bounds = selected?.rangeCount && target.contains(selected.anchorNode) ? selected.getRangeAt(0).getBoundingClientRect() : target.getBoundingClientRect();
    openContextMenu(target, bounds.left, bounds.bottom, true);
    return;
  }
  const focusedView = target?.closest('.cm-content') ? EditorView.findFromDOM(target) : undefined;
  const key = shortcutFromEvent(event); if (!key) return;
  if (compositionTarget || (key !== '=' && (event.isComposing || focusedView?.composing || activeEditor()?.view.composing))) return;
  const inCell = !!target?.closest('th[contenteditable=true],td[contenteditable=true]');
  const inCode = !!target?.closest('.code-content');
  const textField = !!target?.closest('input,textarea');
  const command = COMMANDS.find(c => commandKeys(c.id, workspace.preferences.shortcuts).includes(key));
  if (!command) {
    // Removed or changed editor shortcuts must not fall through to CodeMirror's
    // built-in keymaps. Text fields retain their usual native editing shortcuts.
    if ((!textField || target?.closest('#editor-stage')) && key.includes('+') && COMMANDS.some(c => Object.hasOwn(workspace.preferences.shortcuts ?? {}, c.id) && c.keys.includes(key))) { event.preventDefault(); event.stopImmediatePropagation(); }
    return;
  }
  const nativeSelection = window.getSelection();
  if (command.id === 'copy' && nativeSelection?.anchorNode && !nativeSelection.isCollapsed && !$('#editor-stage').contains(nativeSelection.anchorNode)) return;
  if (command.editor && textField) {
    if (target?.closest('#editor-stage') && ['undo', 'redo', 'cut', 'copy', 'paste', 'select-all'].includes(command.id)) { event.preventDefault(); event.stopImmediatePropagation(); if (command.id === 'paste') void bridge.paste(); else document.execCommand(command.id === 'select-all' ? 'selectAll' : command.id); }
    return;
  }
  if (event.keyCode === 229 && key !== '=') return;
  if (key === '=' && command.id === 'highlight') {
    const handled = inCell ? window.getSelection()?.isCollapsed === false && formatCell('highlight') : !inCode && activeEditor()?.view.hasFocus && activeEditor()?.highlightSelection();
    if (handled) { event.preventDefault(); event.stopImmediatePropagation(); } return;
  }
  if (inCode && (command.category === '段落' || command.category === '格式')) return;
  // Ordinary paste retains image/HTML clipboard formats and the editor's paste
  // handlers. Custom paste bindings invoke the same native paste via IPC.
  if (command.id === 'paste' && key === 'Ctrl+V') return;
  event.preventDefault(); event.stopImmediatePropagation(); void execute(command.id);
}, true);
$('#editor-stage').addEventListener('contextmenu', event => {
  event.preventDefault();
  openContextMenu(event.target as Element, event.clientX, event.clientY);
});
$('#sidebar-content').addEventListener('contextmenu', event => {
  const file = (event.target as Element).closest<HTMLElement>('[data-file-row]');
  if (!file) return;
  event.preventDefault();
  openFileMenu(file, event.clientX, event.clientY, false);
});
for (const button of document.querySelectorAll<HTMLElement>('[data-control]')) button.onclick = () => bridge.windowControl(button.dataset.control as 'minimize' | 'maximize' | 'close');
for (const button of document.querySelectorAll<HTMLElement>('[data-library]')) button.onclick = () => { const next = button.dataset.library!; if (library === next) return; library = next; $<HTMLInputElement>('#sidebar-filter').value = ''; renderSidebar(); reveal($('#sidebar-content'), 3); };
$('#add-tab').onclick = $('#new-empty').onclick = () => void execute('new'); $('#open-empty').onclick = () => void execute('open');
$('#sidebar-open-folder').onclick = () => void execute('folder');
$('#toggle-sidebar').onclick = () => void execute('sidebar'); $('#source-mode').onmousedown = event => event.preventDefault(); $('#source-mode').onclick = () => void execute('toggle-source');
$('#quick-input').oninput = renderQuick; $('#quick-input').onkeydown = event => {
  if (event.isComposing || event.keyCode === 229) return;
  const count = $('#quick-results').querySelectorAll('button').length;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); if (count) { quickSelection = (quickSelection + (event.key === 'ArrowDown' ? 1 : -1) + count) % count; paintQuickSelection(); } }
  else if (event.key === 'Enter') { event.preventDefault(); $('#quick-results').querySelectorAll<HTMLButtonElement>('button')[quickSelection]?.click(); }
};
$('#word-count').onclick = () => { const stats = currentStatistics(); toast(`${stats.words} 字 · ${stats.characters} 个正文字符 · ${stats.lines} 行（不计图片和链接目标地址）`); };
$('#sidebar-filter').oninput = renderSidebar;
$('#sidebar-filter').onkeydown = event => { if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); $<HTMLInputElement>('#sidebar-filter').value = ''; renderSidebar(); activeEditor()?.focus(); } };
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-command]')) { button.onmousedown = event => event.preventDefault(); button.onclick = () => void execute(button.dataset.command!); }
const sidebarResize = $('#sidebar-resize');
sidebarResize.onpointerdown = event => {
  if (event.button !== 0) return; event.preventDefault(); resizingSidebar = true;
  const start = event.clientX; const width = $('#sidebar').getBoundingClientRect().width; sidebarResize.setPointerCapture(event.pointerId); app.classList.add('resizing-sidebar');
  let next = width;
  const move = (event: PointerEvent) => { next = Math.round(Math.max(200, Math.min(420, innerWidth - 360, width + event.clientX - start))); document.documentElement.style.setProperty('--sidebar-width', `${next}px`); sidebarResize.setAttribute('aria-valuenow', String(next)); };
  const finish = () => {
    sidebarResize.onpointermove = null; sidebarResize.onpointerup = null; sidebarResize.onpointercancel = null; sidebarResize.onlostpointercapture = null;
    if (sidebarResize.hasPointerCapture(event.pointerId)) sidebarResize.releasePointerCapture(event.pointerId);
    resizingSidebar = false; app.classList.remove('resizing-sidebar');
    void run(() => bridge.updatePreferences({ sidebarWidth: next }));
  };
  sidebarResize.onpointermove = move; sidebarResize.onpointerup = finish; sidebarResize.onpointercancel = finish; sidebarResize.onlostpointercapture = finish;
};
sidebarResize.onkeydown = event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault();
  const width = workspace.preferences.sidebarWidth ?? 256; const next = event.key === 'Home' ? 200 : event.key === 'End' ? 420 : width + (event.key === 'ArrowRight' ? 10 : -10);
  void run(() => bridge.updatePreferences({ sidebarWidth: next }));
};
sidebarResize.ondblclick = () => void run(() => bridge.updatePreferences({ sidebarWidth: 256 }));
$('#quick-open').addEventListener('close', () => requestAnimationFrame(() => { if (!document.querySelector('dialog[open]')) activeEditor()?.focus(); }));
$('#settings-open').onmousedown = event => event.preventDefault();
$('#settings-open').onclick = event => settings.open('常规', event.detail > 0);
const startupUpdates: WorkspaceUpdate[] = [];
bridge.onState(update => { if (workspace) applyState(update); else startupUpdates.push(update); });
bridge.onCommand(command => void execute(command)); bridge.onMessage(toast);
let closeToken: string | undefined;
let closeFocus: HTMLElement | undefined;
bridge.onPrepareClose(async token => {
  closeToken = token;
  const focused = document.activeElement;
  if (focused instanceof HTMLElement) closeFocus = focused;
  try {
    flushAll();
    for (const element of [...app.children, ...document.querySelectorAll('dialog')]) if (element instanceof HTMLElement && element.id !== 'toast') element.inert = true;
    if (!await settleImages()) throw new Error('图片写入失败');
    flushAll();
    await settings.flush();
    if (closeToken === token) bridge.finishClose(token, true);
  } catch {
    if (closeToken === token) bridge.finishClose(token, false);
  }
});
bridge.onCancelClose(() => {
  if (!closeToken) return;
  closeToken = undefined;
  for (const element of [...app.children, ...document.querySelectorAll('dialog')]) if (element instanceof HTMLElement && element.id !== 'toast') element.inert = false;
  if (closeFocus?.isConnected) closeFocus.focus({ preventScroll: true });
  closeFocus = undefined;
});
void bridge.bootstrap().then(state => {
  applyState(state);
  for (const update of startupUpdates.splice(0)) applyState(update);
  if (state.recoveryNotices?.length) toast(state.recoveryNotices.join(' '), 16000);
}).catch(error => toast(`无法读取工作区：${error.message}`));
// Desktop acceptance tests use the public editor state; this does not expose filesystem access.
(window as any).__editor = { active: activeEditor, execute, content: () => activeEditor()?.content, setContent: (content: string) => activeEditor()?.replace(content) };
