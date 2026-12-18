import { validateShortcuts, restoredShortcuts } from '../shared/commands';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { DocumentView, WorkspaceView, WorkspaceUpdate } from '../shared/types';
import { tidyChineseMarkdown, applyEdits } from '../shared/markdown-tools';
import { printPreferences } from '../shared/print';
import { isCodeThemePreference } from '../shared/code-theme';
import { isTheme, windowOpacity } from '../shared/branding';
import { ImageAttachments } from './images';

interface DocumentRecord extends DocumentView {
  savedContent: string;
  diskHash: string | null;
  eol: '\n' | '\r\n';
  bom: boolean;
}
interface WindowRecord { id: string; documentIds: string[]; activeId: string | null }
interface Snapshot { version: 1; documents: DocumentRecord[]; windows: WindowRecord[]; recent: string[]; preferences: WorkspaceView['preferences'] }
const minReusableText = 256 * 1024;
interface Checkpoint {
  documents: Map<string, DocumentRecord>;
  hash: string;
  stamp: string;
  backupStamp?: string;
  previousChanges?: string;
}
async function fileStamp(file: string) {
  const s = await fs.stat(file, { bigint: true });
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
}
function parseSnapshot(text: string, base?: Snapshot): Snapshot {
  const value = JSON.parse(text) as Snapshot;
  if (value?.version !== 1 || !Array.isArray(value.documents) || !Array.isArray(value.windows)) throw new Error('恢复文件格式不正确');
  const originals = new Map(base?.documents.map(doc => [doc.id, doc]));
  const ids = new Set<string>();
  for (const doc of value.documents) {
    const original = originals.get(doc?.id);
    if (original && doc.content === null) doc.content = original.content;
    if (original && doc.savedContent === null) doc.savedContent = original.savedContent;
    if (!doc || typeof doc.id !== 'string' || ids.has(doc.id) || typeof doc.title !== 'string' || typeof doc.content !== 'string' || typeof doc.savedContent !== 'string' || doc.path !== null && typeof doc.path !== 'string' || !Number.isSafeInteger(doc.revision)) throw new Error('恢复文件中的文档不完整');
    ids.add(doc.id);
  }
  if (value.windows.some(window => !window || typeof window.id !== 'string' || !Array.isArray(window.documentIds) || window.documentIds.some(id => typeof id !== 'string'))) throw new Error('恢复文件中的窗口不完整');
  return value;
}
export class FileConflictError extends Error { constructor(message = '文件已被其他程序修改。当前编辑内容已保留，请选择另存为或确认覆盖。') { super(message); this.name = 'FileConflictError'; } }
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export const pathKey = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
export const documentExtension = /\.(?:md|markdown|mdown|mkd|txt)$/i;
function validDocumentName(input: string) {
  if (typeof input !== 'string') throw new Error('请输入有效的文件名');
  const name = input.trim();
  if (!name || name.length > 255 || /[<>:"/\\|?*\x00-\x1f]/u.test(name) || name.endsWith('.') || /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(name)) throw new Error('请输入有效的文件名');
  return name;
}
async function renameWithoutOverwrite(source: string, target: string) {
  const original = await fs.lstat(source);
  if (!original.isFile()) throw new Error('请选择 Markdown 或文本文件');
  if (pathKey(source) === pathKey(target)) {
    const existing = await fs.lstat(target).catch(error => { if (!missing(error)) throw error; });
    if (existing && (existing.ino !== original.ino || existing.dev !== original.dev)) throw new Error('同名文件已存在');
    await fs.rename(source, target);
    return;
  }
  const reservation = await fs.open(target, 'wx').catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('同名文件已存在');
    throw error;
  });
  const reserved = await reservation.stat().finally(() => reservation.close());
  try {
    await fs.rename(source, target);
  } catch (error) {
    const remaining = await fs.lstat(target).catch(() => null);
    if (remaining?.ino === reserved.ino && remaining.dev === reserved.dev) await fs.unlink(target).catch(() => {});
    throw error;
  }
}
interface DiskVersion { bytes: Buffer; digest: string; identity: string }
async function diskVersion(file: string): Promise<DiskVersion | null> {
  const handle = await fs.open(file, 'r').catch(error => { if (!missing(error)) throw error; return null; });
  if (!handle) return null;
  try {
    const stat = await handle.stat({ bigint: true });
    const bytes = await handle.readFile();
    return { bytes, digest: hash(bytes), identity: `${stat.dev}:${stat.ino}` };
  } finally { await handle.close(); }
}

// A save dialog or an overwrite confirmation applies only to the observed file.
// Hold the original version through attachment work, formatting and temp-file sync.
interface WriteGuard { expected: DiskVersion | null; sameDocument: boolean }
function changedOnDisk(guard: WriteGuard): never {
  if (guard.sameDocument) throw new FileConflictError();
  throw new Error('目标文件在保存期间发生变化，未覆盖。请重新选择保存位置。');
}

export async function atomicWrite(target: string, contents: Buffer | string, guard?: WriteGuard) {
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.moye-${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await fs.open(temporary, 'wx', 0o600);
    await handle.writeFile(contents);
    await handle.sync();
    await handle.close(); handle = undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        if (guard) {
          if (!guard.expected) {
            // On filesystems supporting hard links, create the destination without
            // ever replacing a file concurrently created by another writer.
            try {
              await fs.link(temporary, target);
              await fs.unlink(temporary).catch(() => {});
              break;
            } catch (error) {
              const code = (error as NodeJS.ErrnoException).code;
              if (code === 'EEXIST') changedOnDisk(guard);
              if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EINVAL', 'EXDEV'].includes(code ?? '')) throw error;
            }
          }
          // Check on every attempt, including after a sharing violation.
          const current = await diskVersion(target);
          if (current?.identity !== guard.expected?.identity || current?.digest !== guard.expected?.digest) changedOnDisk(guard);
        }
        await fs.rename(temporary, target); break;
      }
      catch (error) {
        if (process.platform !== 'win32' || attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        await delay(30 * (attempt + 1));
      }
    }
  } catch (error) {
    await handle?.close().catch(() => {});
    await fs.unlink(temporary).catch(() => {});
    throw error;
  }
}
function decode(bytes: Buffer) {
  if (bytes.length > 10 * 1024 * 1024) throw new Error('第一版支持 10 MB 以内的 Markdown 文件。');
  const bom = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]));
  let content;
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(bom ? bytes.subarray(3) : bytes); }
  catch { throw new Error('这个文件不是 UTF-8 编码，请先转换为 UTF-8 后打开。'); }
  return { content: content.replace(/\r\n/g, '\n'), eol: (content.includes('\r\n') ? '\r\n' : '\n') as '\n' | '\r\n', bom };
}

export class DocumentStore {
  readonly documents = new Map<string, DocumentRecord>();
  readonly windows = new Map<string, WindowRecord>();
  readonly images: ImageAttachments;
  recent: string[] = [];
  preferences: WorkspaceView['preferences'] = { autoSave: true, theme: 'light', fontSize: 16, sidebar: false, tabs: true, codeTheme: 'theme', codeWrap: true, readingWidth: 900, sidebarWidth: 256, appearanceRevision: 1 };
  recovered = false;
  readonly recoveryNotices: string[] = [];
  onChanged: (edit?: { windowId: string; documentId: string; revision: number }) => void = () => {};
  onError: (message: string) => void = () => {};
  private persistTimer?: ReturnType<typeof setTimeout>;
  private recoveryDeadline?: number;
  private queuedSnapshot?: Promise<void>;
  private checkpoint?: Checkpoint;
  private autoTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private writes = new Map<string, Promise<unknown>>();
  private backedUp = new WeakMap<DocumentRecord, string>();
  private persistence: Promise<unknown> = Promise.resolve();
  private readonly damagedRecoveryFiles = new Set<string>();
  private counter = 0;
  constructor(readonly directory: string, private delays: { autoSave: number; recovery: number; maxRecovery?: number } = { autoSave: 1200, recovery: 250 }) { this.images = new ImageAttachments(path.join(directory, 'assets'), atomicWrite); }
  get sessionPath() { return path.join(this.directory, 'workspace.json'); }
  private get changesPath() { return path.join(this.directory, 'workspace.changes.json'); }
  private async readChanges(primary: string, base: Snapshot) {
    const digest = hash(Buffer.from(primary));
    for (const file of [this.changesPath, this.changesPath + '.bak']) {
      try {
        const text = await fs.readFile(file, 'utf8');
        if (JSON.parse(text)?.baseHash === digest) return parseSnapshot(text, base);
      } catch (error) { if (!missing(error)) this.damagedRecoveryFiles.add(file); }
    }
    return base;
  }
  async initialize() {
    await fs.mkdir(path.join(this.directory, 'backups'), { recursive: true });
    let snapshot: Snapshot | null = null;
    for (const candidate of [this.sessionPath, `${this.sessionPath}.bak`]) {
      try {
        const text = await fs.readFile(candidate, 'utf8');
        const parsed = parseSnapshot(text);
        snapshot ??= await this.readChanges(text, parsed);
      } catch (error) { if (!missing(error)) this.damagedRecoveryFiles.add(candidate); }
    }
    if (this.damagedRecoveryFiles.size) {
      // The canonical backup remains readable until the new primary is written.
      // Every damaged candidate is retained independently of later rotations.
      let blocked: string | undefined;
      try { await this.preserveDamagedRecoveryFiles(); } catch (error) { blocked = (error as Error).message; }
      const status = snapshot ? '已恢复可读取的草稿。' : '未能读取旧草稿。';
      this.recoveryNotices.push(blocked
        ? `${status}${blocked}`
        : `${status}原恢复文件已保存在恢复目录中，文件名含 .damaged-：${this.directory}`);
    }
    if (!snapshot) return;
    this.recovered = true;
    const restored = { ...snapshot.preferences } as WorkspaceView['preferences'] & { focus?: unknown; typewriter?: unknown };
    delete restored.focus; delete restored.typewriter;
    this.preferences = {
      ...this.preferences, ...restored, shortcuts: restoredShortcuts(restored.shortcuts),
      theme: isTheme(restored.theme) ? restored.theme : this.preferences.theme,
      windowOpacity: windowOpacity(restored.windowOpacity),
      codeTheme: isCodeThemePreference(restored.codeTheme) ? restored.codeTheme : this.preferences.codeTheme,
    };
    const migrateAppearance = (snapshot.preferences?.appearanceRevision ?? 0) < 1;
    if (migrateAppearance) Object.assign(this.preferences, { theme: 'workbuddy', codeTheme: 'theme', codeWrap: true, readingWidth: 900, appearanceRevision: 1 });
    let migratedImages = false;
    this.recent = Array.isArray(snapshot.recent) ? snapshot.recent.filter(x => typeof x === 'string').slice(0, 12) : [];
    for (const item of snapshot.documents) {
      if (item.path === null && item.content === '') continue;
      const document: DocumentRecord = { ...item, dirty: item.content !== item.savedContent || (!item.path && item.content.length > 0), status: item.path && item.content === item.savedContent ? 'saved' : 'draft', error: null, draftRevision: item.revision, draftSavedAt: item.draftSavedAt ?? Date.now() };
      if (document.path) {
        try {
          const bytes = await fs.readFile(document.path);
          const currentHash = hash(bytes);
          if (document.dirty && document.diskHash !== currentHash) { document.status = 'conflict'; document.error = '磁盘内容与恢复的草稿不同，已保留草稿。请另存为或手动保存。'; }
          else if (!document.dirty && document.diskHash !== currentHash) {
            Object.assign(document, decode(bytes), { diskHash: currentHash });
            document.savedContent = document.content; document.revision++; document.savedRevision = document.revision;
          }
        } catch { document.status = 'error'; document.error = '原文件暂时无法读取，已恢复本地内容。可以另存为。'; document.dirty = true; }
      }
      if (!document.path && /data:image\//i.test(document.content)) {
        try { const content = await this.images.materialize(document.content); if (content !== document.content) { document.content = content; document.revision++; document.dirty = true; document.status = 'draft'; migratedImages = true; } }
        catch { if (!this.recoveryNotices.includes('部分草稿图片无法转换为附件，原始数据仍已保留。')) this.recoveryNotices.push('部分草稿图片无法转换为附件，原始数据仍已保留。'); }
      }
      this.documents.set(document.id, document);
      const untitled = !document.path && /^未命名 (\d+)$/.exec(document.title);
      const number = untitled ? Number(untitled[1]) : 0;
      if (Number.isSafeInteger(number)) this.counter = Math.max(this.counter, number);
    }
    const owned = new Set<string>();
    for (const item of snapshot.windows) {
      const ids = item.documentIds.filter(id => this.documents.has(id) && !owned.has(id));
      if (!ids.length) continue;
      ids.forEach(id => owned.add(id));
      this.windows.set(item.id, { id: item.id, documentIds: ids, activeId: ids.includes(item.activeId ?? '') ? item.activeId : ids[0] ?? null });
    }
    if (migratedImages || migrateAppearance) {
      try { await this.persist(); }
      catch { this.recoveryNotices.push('恢复内容已载入，但暂时无法写入。请检查恢复目录权限，或手动将文档另存为。'); }
    }
  }
  newWindow() {
    const window: WindowRecord = { id: randomUUID(), documentIds: [], activeId: null };
    this.windows.set(window.id, window); this.changed(); return window.id;
  }
  newDocument(windowId: string, content = '', title?: string) {
    const window = this.requireWindow(windowId);
    const id = randomUUID();
    const document: DocumentRecord = { id, title: title ?? `未命名 ${++this.counter}`, path: null, content, savedContent: '', revision: 0, savedRevision: -1, dirty: content.length > 0, updatedAt: Date.now(), savedAt: null, draftRevision: -1, draftSavedAt: null, status: 'draft', error: null, diskHash: null, eol: '\n', bom: false };
    this.documents.set(id, document); window.documentIds.push(id); window.activeId = id; this.changed(); return id;
  }
  async openFile(windowId: string, file: string) {
    return this.queueWrite(`path:${pathKey(file)}`, async () => {
      const existing = this.findByPath(file);
      if (existing) { const owner = this.owner(existing.id); if (owner) return { id: existing.id, windowId: owner }; this.restore(windowId, existing.id); return { id: existing.id, windowId }; }
      const bytes = await fs.readFile(file); const decoded = decode(bytes);
      const id = this.newDocument(windowId, decoded.content, path.basename(file));
      const document = this.documents.get(id)!;
      Object.assign(document, decoded, { path: path.resolve(file), savedContent: decoded.content, diskHash: hash(bytes), savedRevision: 0, dirty: false, status: 'saved', savedAt: Date.now() });
      this.touchRecent(file); this.changed(); return { id, windowId };
    });
  }
  findByPath(file: string) { return [...this.documents.values()].find(doc => doc.path && pathKey(doc.path) === pathKey(file)); }
  async refreshFromDisk(id: string) {
    const document = this.documents.get(id); if (!document?.path || document.dirty || document.status === 'saving') return;
    const { path: file, revision } = document; const bytes = await fs.readFile(file);
    const latest = this.documents.get(id);
    if (latest !== document || latest.path !== file || latest.revision !== revision || latest.dirty || latest.status === 'saving' || hash(bytes) === latest.diskHash) return;
    const decoded = decode(bytes); Object.assign(document, decoded, { savedContent: decoded.content, diskHash: hash(bytes), revision: revision + 1, savedRevision: revision + 1, updatedAt: Date.now(), savedAt: Date.now(), status: 'saved', error: null }); this.changed();
  }
  owner(id: string) { return [...this.windows.values()].find(window => window.documentIds.includes(id))?.id; }
  activate(windowId: string, id: string) { this.requireDocument(windowId, id); this.requireWindow(windowId).activeId = id; this.changed(); }
  reorderDocuments(windowId: string, ids: string[]) {
    const window = this.requireWindow(windowId);
    if (!Array.isArray(ids) || ids.length !== window.documentIds.length || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !window.documentIds.includes(id))) throw new Error('标签顺序不正确，请重试');
    if (ids.every((id, index) => window.documentIds[index] === id)) return;
    window.documentIds = [...ids]; this.changed();
  }
  update(windowId: string, id: string, content: string, revision: number, fromRenderer = false) {
    const document = this.requireDocument(windowId, id);
    if (!Number.isSafeInteger(revision) || revision <= document.revision || typeof content !== 'string') return;
    document.content = content; document.revision = revision; document.updatedAt = Date.now();
    document.dirty = document.path ? content !== document.savedContent : content.length > 0;
    if (document.status !== 'conflict' && document.status !== 'error') document.status = document.dirty || !document.path ? 'draft' : 'saved';
    const previous = this.autoTimers.get(id); if (previous) clearTimeout(previous);
    if (this.preferences.autoSave && document.path && document.dirty && !document.error) {
      this.autoTimers.set(id, setTimeout(() => { this.autoTimers.delete(id); void this.save(id).catch(() => {}); }, this.delays.autoSave));
    }
    this.changed(fromRenderer ? { windowId, documentId: id, revision } : undefined);
  }
  private async queueWrite<T>(key: string, operation: () => Promise<T>) {
    const preceding = this.writes.get(key) ?? Promise.resolve();
    const task = preceding.catch(() => {}).then(operation);
    this.writes.set(key, task);
    try { return await task; } finally { if (this.writes.get(key) === task) this.writes.delete(key); }
  }
  async save(id: string, destination?: string, overwrite = false) {
    await this.queueWrite(`document:${id}`, async () => {
      const document = this.documents.get(id); if (!document) throw new Error('文档已关闭');
      const target = destination ? path.resolve(destination) : document.path;
      if (!target) throw new Error('请先选择保存位置');
      await this.queueWrite(`path:${pathKey(target)}`, async () => {
        const duplicate = this.findByPath(target); if (duplicate && duplicate.id !== id) throw new Error('这个文件已在其他标签页打开，请选择不同的保存位置。');
        const original = document.content; const revision = document.revision;
        const samePath = !!document.path && pathKey(document.path) === pathKey(target);
        document.status = 'saving'; this.onChanged();
        try {
          const disk = await diskVersion(target);
          if (samePath && !overwrite && (!disk || disk.digest !== document.diskHash)) throw new FileConflictError();
          if (disk && (overwrite || this.backedUp.get(document) !== pathKey(target))) {
            await this.backupOriginal(target, disk.bytes);
            this.backedUp.set(document, pathKey(target));
          }
          const missingImages = new Set<string>();
          let content = await this.images.materialize(original, target, document.path, missingImages);
          if (this.preferences.formatOnSave) content = applyEdits(content, tidyChineseMarkdown(content));
          const output = Buffer.from((document.bom ? '\uFEFF' : '') + content.replace(/\r\n/g, '\n').replace(/\n/g, document.eol), 'utf8');
          await atomicWrite(target, output, { expected: disk, sameDocument: samePath });
          document.path = target; document.title = path.basename(target); document.diskHash = hash(output);
          if (document.revision === revision && document.content === original && content !== original) { document.content = content; document.revision++; }
          document.savedContent = content; document.savedRevision = document.content === content ? document.revision : revision; document.savedAt = Date.now();
          document.dirty = document.content !== content; document.status = document.dirty ? 'draft' : 'saved'; document.error = null;
          if (document.dirty && this.preferences.autoSave && this.owner(id) && !this.autoTimers.has(id)) this.autoTimers.set(id, setTimeout(() => { this.autoTimers.delete(id); void this.save(id).catch(() => {}); }, this.delays.autoSave));
          this.touchRecent(target); this.changed();
          this.reportMissingImages(missingImages);
        } catch (error) {
          document.status = error instanceof FileConflictError ? 'conflict' : 'error';
          document.error = error instanceof FileConflictError ? error.message : `保存失败：${(error as Error).message}`;
          this.changed(); throw error;
        }
      });
    });
  }
  accessibleDocument(windowId: string, id: string) {
    this.requireWindow(windowId);
    const document = this.documents.get(id), owner = this.owner(id);
    if (!document || (owner !== windowId && (owner || !document.dirty))) throw new Error('找不到当前窗口中的文档或草稿');
    return document;
  }
  async renameDocument(windowId: string, id: string, title: string) {
    const name = validDocumentName(title);
    await this.queueWrite(`document:${id}`, async () => {
      const document = this.accessibleDocument(windowId, id);
      if (document.path) await this.renameFileOnDisk(document.path, name, document);
      else if (document.title !== name) { document.title = name; this.changed(); }
    });
  }
  async renameFolderFile(windowId: string, file: string, title: string) {
    const document = this.findByPath(file);
    if (document) return this.renameDocument(windowId, document.id, title);
    await this.renameFileOnDisk(file, validDocumentName(title));
  }
  private async renameFileOnDisk(file: string, name: string, document?: DocumentRecord) {
    const filename = documentExtension.test(name) ? name : name + path.extname(file);
    const target = path.join(path.dirname(file), validDocumentName(filename));
    if (file === target) return;
    await this.queueWrite(`path:${pathKey(target)}`, async () => {
      const duplicate = this.findByPath(target);
      if (duplicate && duplicate !== document) throw new Error('同名文件已在墨页中打开');
      await renameWithoutOverwrite(file, target);
      if (document) { document.path = target; document.title = filename; }
      this.recent = this.recent.map(item => pathKey(item) === pathKey(file) ? target : item);
      this.changed();
    });
  }
  async saveFolderFileCopy(file: string, destination: string) {
    const target = path.resolve(destination);
    if (pathKey(file) === pathKey(target)) throw new Error('请选择不同的保存位置');
    await this.queueWrite(`path:${pathKey(target)}`, async () => {
      if (this.findByPath(target)) throw new Error('这个文件已在其他标签页打开，请选择不同的保存位置。');
      const expected = await diskVersion(target);
      const { content, eol, bom } = decode(await fs.readFile(file));
      const missingImages = new Set<string>();
      const materialized = await this.images.materialize(content, target, file, missingImages);
      const output = (bom ? '\uFEFF' : '') + materialized.replace(/\n/g, eol);
      await atomicWrite(target, output, { expected, sameDocument: false });
      this.reportMissingImages(missingImages);
      this.touchRecent(target);
      this.changed();
    });
  }
  private reportMissingImages(images: Set<string>) {
    if (images.size) this.onError(`文档已另存，${images.size} 张图片未能复制，已保留原地址。请检查 ${[...images].slice(0, 3).join('、')}${images.size > 3 ? ' 等图片' : ''}`);
  }
  async organizeImages(windowId: string, id: string) {
    const document = this.requireDocument(windowId, id); const original = document.content; const revision = document.revision;
    const content = await this.images.materialize(original, document.path ?? undefined, document.path);
    if (document.content !== original || document.revision !== revision) throw new Error('整理期间文档发生了变化，请重试');
    if (content !== original) this.update(windowId, id, content, revision + 1);
    await this.persist();
  }
  async closeDocument(windowId: string, id: string) {
    const document = this.requireDocument(windowId, id);
    const timer = this.autoTimers.get(id); if (timer) clearTimeout(timer); this.autoTimers.delete(id);
    if (document.path && document.dirty && this.preferences.autoSave && !document.error) await this.save(id).catch(() => {});
    // Keep a dirty tab open if its current contents cannot reach recovery.
    while (document.dirty && document.draftRevision < document.revision) await this.persist();
    const window = this.requireWindow(windowId); const index = window.documentIds.indexOf(id);
    if (index < 0) return;
    window.documentIds.splice(index, 1);
    if (window.activeId === id) window.activeId = window.documentIds[Math.min(index, window.documentIds.length - 1)] ?? null;
    if ((!document.dirty && document.path) || (!document.path && !document.content)) this.documents.delete(id);
    this.changed(); await this.persist();
  }
  restore(windowId: string, id: string) {
    const document = this.documents.get(id); if (!document) throw new Error('找不到这个草稿');
    if (this.owner(id)) throw new Error('这个文档已经在一个窗口中打开');
    const window = this.requireWindow(windowId); window.documentIds.push(id); window.activeId = id; this.changed();
  }
  moveDocument(windowId: string, id: string, destinationWindowId: string) {
    this.requireDocument(windowId, id);
    const source = this.requireWindow(windowId); const destination = this.requireWindow(destinationWindowId);
    source.documentIds = source.documentIds.filter(value => value !== id); source.activeId = source.documentIds[0] ?? null;
    destination.documentIds.push(id); destination.activeId = id; this.changed();
  }
  async removeWindow(windowId: string) { this.requireWindow(windowId); await this.persist(windowId); }
  setPreferences(preferences: Partial<WorkspaceView['preferences']>) {
    const shortcuts = preferences.shortcuts === undefined ? undefined : validateShortcuts(preferences.shortcuts);
    if (shortcuts) this.preferences.shortcuts = shortcuts;
    if (preferences.print) this.preferences.print = printPreferences(preferences.print);
    if (typeof preferences.autoSave === 'boolean') this.preferences.autoSave = preferences.autoSave;
    if (typeof preferences.formatOnSave === 'boolean') this.preferences.formatOnSave = preferences.formatOnSave;
    if (typeof preferences.codeWrap === 'boolean') this.preferences.codeWrap = preferences.codeWrap;
    for (const [key, minimum, maximum] of [['readingWidth', 640, 1200], ['sidebarWidth', 200, 420]] as const) {
      const value = preferences[key]; if (typeof value === 'number' && Number.isFinite(value)) this.preferences[key] = Math.round(Math.max(minimum, Math.min(maximum, value)));
    }
    if (isTheme(preferences.theme)) this.preferences.theme = preferences.theme;
    if (typeof preferences.windowOpacity === 'number' && Number.isFinite(preferences.windowOpacity)) this.preferences.windowOpacity = windowOpacity(preferences.windowOpacity);
    if (isCodeThemePreference(preferences.codeTheme)) this.preferences.codeTheme = preferences.codeTheme;
    if (typeof preferences.fontSize === 'number' && Number.isFinite(preferences.fontSize)) this.preferences.fontSize = Math.max(14, Math.min(24, preferences.fontSize));
    for (const key of ['sidebar', 'tabs'] as const) if (typeof preferences[key] === 'boolean') this.preferences[key] = preferences[key];
    if (!this.preferences.autoSave) { for (const timer of this.autoTimers.values()) clearTimeout(timer); this.autoTimers.clear(); }
    else for (const document of this.documents.values()) {
      if (!document.path || !document.dirty || document.error || this.autoTimers.has(document.id) || !this.owner(document.id)) continue;
      this.autoTimers.set(document.id, setTimeout(() => { this.autoTimers.delete(document.id); void this.save(document.id).catch(() => {}); }, this.delays.autoSave));
    }
    this.changed();
  }
  view(windowId: string): WorkspaceView {
    const window = this.requireWindow(windowId);
    return { windowId, documents: window.documentIds.map(id => this.publicDocument(this.documents.get(id)!)), activeId: window.activeId, drafts: [...this.documents.values()].filter(doc => !this.owner(doc.id) && doc.dirty).map(doc => this.publicDocument(doc)), recent: [...this.recent], preferences: { ...this.preferences }, recovered: this.recovered };
  }
  workspaceUpdate(windowId: string, knownRevisions: ReadonlyMap<string, number>): WorkspaceUpdate {
    const { documents, drafts, ...workspace } = this.view(windowId);
    const update = ({ content, ...doc }: DocumentView) => knownRevisions.get(doc.id) === doc.revision ? doc : { ...doc, content };
    return { ...workspace, documents: documents.map(update), drafts: drafts.map(update) };
  }
  private publicDocument(document: DocumentRecord): DocumentView {
    const { savedContent, diskHash, eol, bom, ...view } = document; return { ...view };
  }
  // Keep three pre-edit versions per path. A legacy UUID has no reliable
  // association with a path, so it must never be a rotation candidate.
  private async backupOriginal(file: string, bytes: Buffer) {
    const key = hash(Buffer.from(pathKey(file)));
    const slot = (index: number) => path.join(this.directory, 'backups', `${key}.${index}.md`);
    const latest = await fs.readFile(slot(0)).catch(error => { if (!missing(error)) throw error; });
    if (latest?.equals(bytes)) return;
    if (latest) {
      await fs.rename(slot(1), slot(2)).catch(error => { if (!missing(error)) throw error; });
      await atomicWrite(slot(1), latest);
    }
    await atomicWrite(slot(0), bytes);
  }
  private snapshot(): Snapshot { return { version: 1, documents: [...this.documents.values()].map(doc => ({ ...doc })), windows: [...this.windows.values()].map(window => ({ ...window, documentIds: [...window.documentIds] })), preferences: { ...this.preferences }, recent: [...this.recent] }; }
  private async preserveDamagedRecoveryFiles() {
    for (const file of this.damagedRecoveryFiles) {
      const info = await fs.lstat(file).catch(error => { if (!missing(error)) throw error; });
      if (info?.isDirectory()) throw new Error(`恢复文件位置被文件夹占用，请将其移走后重试：${file}`);
      if (info) {
        try { await fs.rename(file, `${file}.damaged-${randomUUID()}`); }
        catch { throw new Error(`无法保留旧恢复文件，请检查目录权限：${file}`); }
      }
      this.damagedRecoveryFiles.delete(file);
    }
  }
  // A small sidecar contains the complete current document order and metadata.
  // Only null text fields refer to the matching immutable baseline. The full
  // file stays readable by previous versions, and is refreshed on normal quit.
  private async writeChanges(snapshot: Snapshot) {
    const base = this.checkpoint;
    if (!base) return false;
    let reused = 0, changed = 0;
    const documents = snapshot.documents.map(doc => {
      const original = base.documents.get(doc.id);
      const text = (key: 'content' | 'savedContent') => {
        if (doc[key] === original?.[key]) { reused += doc[key].length; return null; }
        changed += doc[key].length; return doc[key];
      };
      return { ...doc, content: text('content'), savedContent: text('savedContent') };
    });
    if (reused < minReusableText || changed > reused) return false;
    const backup = this.sessionPath + '.bak';
    if (await fileStamp(this.sessionPath).catch(() => '') !== base.stamp) return false;
    if (base.backupStamp) {
      if (await fileStamp(backup).catch(() => '') !== base.backupStamp) return false;
    } else {
      // Each copy of the changes must still work if one full file is lost.
      const primary = await fs.readFile(this.sessionPath);
      if (hash(primary) !== base.hash) return false;
      await atomicWrite(backup, primary);
      base.backupStamp = await fileStamp(backup);
    }
    const text = JSON.stringify({ ...snapshot, baseHash: base.hash, documents });
    if (base.previousChanges) await atomicWrite(this.changesPath + '.bak', base.previousChanges);
    await atomicWrite(this.changesPath, text);
    base.previousChanges = text;
    return true;
  }
  private async writeFull(snapshot: Snapshot) {
    this.checkpoint = undefined;
    let backupWritten = false;
    const previous = await fs.readFile(this.sessionPath, 'utf8').catch(error => { if (!missing(error)) throw error; });
    if (previous !== undefined) {
      let base: Snapshot | undefined;
      try { base = parseSnapshot(previous); } catch { this.damagedRecoveryFiles.add(this.sessionPath); }
      if (base) {
        const prior = await this.readChanges(previous, base);
        await atomicWrite(this.sessionPath + '.bak', prior === base ? previous : JSON.stringify(prior));
        backupWritten = true;
      }
    }
    if (this.damagedRecoveryFiles.size) await this.preserveDamagedRecoveryFiles();
    const full = JSON.stringify(snapshot);
    await atomicWrite(this.sessionPath, full);
    // A surviving backup can still depend on the sidecars if the primary
    // was missing. Keep them until that backup has also been consolidated.
    if (backupWritten) {
      for (const file of [this.changesPath, this.changesPath + '.bak']) {
        await fs.unlink(file).catch(error => { if (!missing(error)) this.onError('无法清理已合并的草稿记录：' + file); });
      }
    }
    if (snapshot.documents.reduce((n, d) => n + d.content.length + d.savedContent.length, 0) >= minReusableText) {
      this.checkpoint = { documents: new Map(snapshot.documents.map(d => [d.id, d])), hash: hash(Buffer.from(full)), stamp: await fileStamp(this.sessionPath) };
    }
  }
  async persist(closedWindowId?: string, full = false) {
    this.cancelRecoveryTimer();
    // A queued (not yet started) snapshot will see the newest revisions.
    // Never merge across a close, which also changes document ownership.
    if (!closedWindowId && !full && this.queuedSnapshot) return this.queuedSnapshot;
    const task = this.persistence.catch(() => {}).then(async () => {
      if (this.queuedSnapshot === task) this.queuedSnapshot = undefined;
      const snapshot = this.snapshot(); const now = Date.now();
      const removedIds = new Set<string>();
      if (closedWindowId) {
        // Change ownership only after the closed-window state reaches disk.
        const removed = snapshot.windows.find(window => window.id === closedWindowId);
        for (const document of snapshot.documents) if (removed?.documentIds.includes(document.id) && (document.path && !document.dirty || document.path === null && document.content === '')) removedIds.add(document.id);
        snapshot.windows = snapshot.windows.filter(window => window.id !== closedWindowId);
        snapshot.documents = snapshot.documents.filter(document => !removedIds.has(document.id));
      }
      snapshot.documents.forEach(doc => { doc.draftRevision = doc.revision; doc.draftSavedAt = now; });
      if (this.damagedRecoveryFiles.size) await this.preserveDamagedRecoveryFiles();
      if (full || closedWindowId || !await this.writeChanges(snapshot)) await this.writeFull(snapshot);
      if (closedWindowId) {
        this.windows.delete(closedWindowId);
        for (const id of removedIds) this.documents.delete(id);
      }
      snapshot.documents.forEach(saved => { const current = this.documents.get(saved.id); if (current) { current.draftRevision = Math.max(current.draftRevision, saved.revision); current.draftSavedAt = now; } });
      this.onChanged();
    });
    this.persistence = task;
    this.queuedSnapshot = closedWindowId || full ? undefined : task;
    try { await task; } catch (error) { this.onError(`草稿保存失败，请及时手动保存：${(error as Error).message}`); throw error; }
  }
  async flush(saveFiles = true) {
    this.cancelRecoveryTimer();
    for (const timer of this.autoTimers.values()) clearTimeout(timer); this.autoTimers.clear();
    if (saveFiles && this.preferences.autoSave) await Promise.all([...this.documents.values()].filter(doc => doc.path && doc.dirty && !doc.error).map(doc => this.save(doc.id).catch(() => {})));
    await Promise.allSettled([...this.writes.values()]); await this.persist(undefined, true);
  }
  dispose() { this.cancelRecoveryTimer(); for (const timer of this.autoTimers.values()) clearTimeout(timer); this.autoTimers.clear(); }
  private requireWindow(id: string) { const window = this.windows.get(id); if (!window) throw new Error('窗口已关闭'); return window; }
  private requireDocument(windowId: string, id: string) { if (!this.requireWindow(windowId).documentIds.includes(id)) throw new Error('这个文档不属于当前窗口'); return this.documents.get(id)!; }
  private touchRecent(file: string) { this.recent = [path.resolve(file), ...this.recent.filter(item => pathKey(item) !== pathKey(file))].slice(0, 12); }
  private cancelRecoveryTimer() {
    clearTimeout(this.persistTimer);
    this.persistTimer = undefined;
    this.recoveryDeadline = undefined;
  }
  private changed(edit?: Parameters<DocumentStore['onChanged']>[0]) {
    this.onChanged(edit);
    const now = performance.now();
    this.recoveryDeadline ??= now + (this.delays.maxRecovery ?? 2000);
    if (this.persistTimer && now >= this.recoveryDeadline) return;
    clearTimeout(this.persistTimer);
    const wait = Math.min(this.delays.recovery, this.recoveryDeadline - now);
    this.persistTimer = setTimeout(() => { void this.persist().catch(() => {}); }, wait);
  }
}
