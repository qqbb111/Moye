import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DocumentStore, FileConflictError } from '../electron/store';
async function setup() { const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'moye-store-')); const store = new DocumentStore(path.join(directory, 'recovery'), { autoSave: 35, recovery: 10 }); await store.initialize(); const windowId = store.newWindow(); return { directory, store, windowId }; }

test('打印偏好在重启后保留两套字号，文档和编辑主题保持原样', async () => {
  const { store, windowId } = await setup();
  try {
    const id = store.newDocument(windowId, '打印偏好不会改变代码');
    store.setPreferences({ print: { layout: 'landscape-two-column', color: 'light', lineNumbers: false, fonts: { portrait: 10.5, 'landscape-two-column': 9.5 } } }); await store.flush();
    const restored = new DocumentStore(store.directory); await restored.initialize();
    try { assert.deepEqual(restored.preferences.print, store.preferences.print); assert.equal(restored.preferences.theme, 'light'); assert.equal(restored.documents.get(id)?.content, '打印偏好不会改变代码'); } finally { restored.dispose(); }
  } finally { store.dispose(); }
});

test('恢复旧版模式设置时移除专注和打字机标记，草稿及其他偏好保留', async () => {
  const { store, windowId } = await setup();
  try {
    const id = store.newDocument(windowId, '旧草稿不能改变'); await store.flush();
    const snapshot = JSON.parse(await fs.readFile(store.sessionPath, 'utf8'));
    Object.assign(snapshot.preferences, { focus: true, typewriter: true, readingWidth: 1080 });
    await fs.writeFile(store.sessionPath, JSON.stringify(snapshot));
    const restored = new DocumentStore(store.directory); await restored.initialize();
    try {
      assert.equal('focus' in restored.preferences, false); assert.equal('typewriter' in restored.preferences, false);
      assert.equal(restored.preferences.readingWidth, 1080); assert.equal(restored.documents.get(id)?.content, '旧草稿不能改变');
    } finally { restored.dispose(); }
  } finally { store.dispose(); }
});

test('阅读宽度、侧栏宽度和代码折行校验范围，恢复时保留草稿和显示偏好', async () => {
  const { store, windowId } = await setup();
  try {
    const id = store.newDocument(windowId, '显示偏好不能影响草稿');
    store.setPreferences({ readingWidth: Infinity, sidebarWidth: NaN });
    assert.equal(store.preferences.readingWidth, 900); assert.equal(store.preferences.sidebarWidth, 256);
    store.setPreferences({ readingWidth: 50000, sidebarWidth: 0, codeWrap: true });
    assert.equal(store.preferences.readingWidth, 1200); assert.equal(store.preferences.sidebarWidth, 200);
    store.setPreferences({ readingWidth: 720, sidebarWidth: 310 }); await store.flush();
    const restored = new DocumentStore(store.directory); await restored.initialize();
    try { assert.equal(restored.preferences.readingWidth, 720); assert.equal(restored.preferences.sidebarWidth, 310); assert.equal(restored.preferences.codeWrap, true); assert.equal(restored.view(windowId).documents.find(doc => doc.id === id)?.content, '显示偏好不能影响草稿'); } finally { restored.dispose(); }
  } finally { store.dispose(); }
});

test('旧版首次升级默认启用 WorkBuddy，保留文档与保存设置，之后尊重用户主题选择', async () => {
  const { store, windowId } = await setup();
  try {
    const id = store.newDocument(windowId, '旧草稿 **一字不改**'); store.setPreferences({ autoSave: false, fontSize: 20, sidebarWidth: 310 }); await store.flush();
    const snapshot = JSON.parse(await fs.readFile(store.sessionPath, 'utf8')); delete snapshot.preferences.appearanceRevision;
    Object.assign(snapshot.preferences, { theme: 'copilot', codeTheme: 'modern-dark', readingWidth: 880, codeWrap: false }); await fs.writeFile(store.sessionPath, JSON.stringify(snapshot));
    const restored = new DocumentStore(store.directory); await restored.initialize();
    try {
      assert.equal(restored.preferences.theme, 'workbuddy'); assert.equal(restored.preferences.codeTheme, 'theme'); assert.equal(restored.preferences.codeWrap, true); assert.equal(restored.preferences.readingWidth, 900);
      assert.equal(restored.preferences.autoSave, false); assert.equal(restored.preferences.fontSize, 20); assert.equal(restored.preferences.sidebarWidth, 310);
      assert.equal(restored.documents.get(id)?.content, snapshot.documents[0].content); assert.equal(restored.documents.get(id)?.revision, snapshot.documents[0].revision);
      restored.setPreferences({ theme: 'light', codeTheme: 'modern-dark' }); await restored.flush();
      const again = new DocumentStore(store.directory); await again.initialize();
      try { assert.equal(again.preferences.theme, 'light'); assert.equal(again.preferences.codeTheme, 'modern-dark'); assert.equal(again.preferences.appearanceRevision, 1); assert.equal(again.documents.get(id)?.content, '旧草稿 **一字不改**'); } finally { again.dispose(); }
    } finally { restored.dispose(); }
  } finally { store.dispose(); }
});

test('代码配色默认跟随主题，已选择的独立配色在恢复时保留', async () => {
  const { store } = await setup();
  try {
    assert.equal(store.preferences.codeTheme, 'theme');
    for (const codeTheme of ['github-dark', 'vscode', 'theme'] as const) {
      store.setPreferences({ codeTheme }); await store.flush();
      const restored = new DocumentStore(store.directory); await restored.initialize();
      try { assert.equal(restored.preferences.codeTheme, codeTheme); } finally { restored.dispose(); }
    }
  } finally { store.dispose(); }
});

test('拖动排序只接受当前窗口的完整标签集合，并持久化顺序和活动文档', async () => {
  const { store, windowId } = await setup();
  try {
    const first = store.newDocument(windowId, '第一份正文'), second = store.newDocument(windowId), third = store.newDocument(windowId, '第三份正文');
    store.update(windowId, second, '排序不能丢掉我的内容', 1); store.activate(windowId, second);
    const other = store.newDocument(store.newWindow());
    for (const invalid of [[first, second], [first, second, second], [first, second, other]]) assert.throws(() => store.reorderDocuments(windowId, invalid));
    store.reorderDocuments(windowId, [third, first, second]); await store.flush();
    const restored = new DocumentStore(store.directory); await restored.initialize();
    try { const view = restored.view(windowId); assert.deepEqual(view.documents.map(doc => doc.id), [third, first, second]); assert.equal(view.activeId, second); assert.equal(view.documents[2].content, '排序不能丢掉我的内容'); } finally { restored.dispose(); }
  } finally { store.dispose(); }
});

test('未命名草稿和窗口标签顺序可以在新进程中恢复', async () => {
  const { directory, store, windowId } = await setup();
  try {
    const first = store.newDocument(windowId); const second = store.newDocument(windowId, '第二份草稿正文');
    store.update(windowId, first, '# 中文草稿\n\n还没有命名。', 1); store.activate(windowId, first); await store.flush();
    const restored = new DocumentStore(path.join(directory, 'recovery')); await restored.initialize();
    try { const view = restored.view(windowId); assert.deepEqual(view.documents.map(doc => doc.id), [first, second]); assert.equal(view.activeId, first); assert.equal(view.documents[0].content, '# 中文草稿\n\n还没有命名。'); assert.equal(view.documents[0].dirty, true); } finally { restored.dispose(); }
  } finally { store.dispose(); }
});
test('重启后新建草稿沿用未命名编号，保留已关闭草稿的名称', async () => {
  const { store, windowId } = await setup();
  try {
    const first = store.newDocument(windowId, '第一份草稿');
    const second = store.newDocument(windowId, '第二份草稿');
    await store.closeDocument(windowId, second);
    await store.flush();
    const restored = new DocumentStore(store.directory);
    try {
      await restored.initialize();
      const third = restored.newDocument(windowId);
      assert.equal(restored.documents.get(first)?.title, '未命名 1');
      assert.equal(restored.documents.get(second)?.title, '未命名 2');
      assert.equal(restored.documents.get(third)?.title, '未命名 3');
    } finally { restored.dispose(); }
  } finally { store.dispose(); }
});
test('恢复时忽略空白未保存标签和无主空记录，保留正文、空白内容及已保存空文件', async () => {
  const { store, directory, windowId } = await setup();
  try {
    const draft = store.newDocument(windowId, '真实草稿');
    const whitespace = store.newDocument(windowId, ' \t\n');
    const empty = store.newDocument(windowId);
    const orphan = store.newDocument(windowId);
    const file = path.join(directory, '空文件.md'); await fs.writeFile(file, '');
    const saved = await store.openFile(windowId, file);
    store.activate(windowId, empty); await store.flush();
    const snapshot = JSON.parse(await fs.readFile(store.sessionPath, 'utf8'));
    snapshot.windows[0].documentIds = snapshot.windows[0].documentIds.filter((id: string) => id !== orphan);
    snapshot.documents.find((document: { id: string }) => document.id === orphan).title = '未命名 99';
    await fs.writeFile(store.sessionPath, JSON.stringify(snapshot));
    const restored = new DocumentStore(store.directory);
    try {
      await restored.initialize();
      assert.deepEqual(restored.view(windowId).documents.map(document => document.id), [draft, whitespace, saved.id]);
      assert.equal(restored.view(windowId).activeId, draft);
      assert.equal(restored.documents.has(empty), false); assert.equal(restored.documents.has(orphan), false);
      assert.equal(restored.documents.get(draft)?.content, '真实草稿');
      assert.equal(restored.documents.get(whitespace)?.content, ' \t\n');
      assert.equal(restored.documents.get(saved.id)?.path, file); assert.equal(restored.documents.get(saved.id)?.content, '');
      const next = restored.newDocument(windowId); assert.equal(restored.documents.get(next)?.title, '未命名 3');
    } finally { restored.dispose(); }
  } finally { store.dispose(); }
});
test('恢复时不重建多个旧空窗口，新建时不延续空记录的编号', async () => {
  const { store, windowId } = await setup();
  try {
    store.newDocument(windowId); store.newDocument(windowId);
    store.newDocument(store.newWindow()); store.newWindow(); await store.flush();
    const restored = new DocumentStore(store.directory);
    try {
      await restored.initialize();
      assert.equal(restored.documents.size, 0); assert.equal(restored.windows.size, 0);
      const emptyWindow = restored.newWindow();
      assert.deepEqual(restored.view(emptyWindow).documents, []); assert.equal(restored.view(emptyWindow).activeId, null);
      assert.deepEqual(restored.view(emptyWindow).drafts, []);
      const next = restored.newDocument(emptyWindow); assert.equal(restored.documents.get(next)?.title, '未命名 1');
    } finally { restored.dispose(); }
  } finally { store.dispose(); }
});
test('恢复旧窗口时跳过空窗口，保留有正文窗口及已保存空文件窗口', async () => {
  const { store, directory, windowId } = await setup();
  try {
    store.newDocument(windowId);
    const populated = store.newWindow(); const draft = store.newDocument(populated, '需要恢复的正文');
    store.newDocument(populated);
    const empty = store.newWindow(); store.newDocument(empty);
    const fileWindow = store.newWindow(); const file = path.join(directory, '保存过的空文件.md'); await fs.writeFile(file, '');
    const saved = await store.openFile(fileWindow, file); await store.flush();
    const restored = new DocumentStore(store.directory);
    try {
      await restored.initialize();
      assert.deepEqual([...restored.windows.keys()], [populated, fileWindow]);
      assert.deepEqual(restored.view(populated).documents.map(document => document.id), [draft]);
      assert.equal(restored.view(populated).activeId, draft); assert.equal(restored.documents.get(draft)?.content, '需要恢复的正文');
      assert.deepEqual(restored.view(fileWindow).documents.map(document => document.id), [saved.id]);
      assert.equal(restored.view(fileWindow).activeId, saved.id); assert.equal(restored.documents.get(saved.id)?.content, '');
    } finally { restored.dispose(); }
  } finally { store.dispose(); }
});
test('关闭窗口只移除其空白未保存草稿，其他窗口和有内容草稿仍保留', async () => {
  const { store, windowId } = await setup();
  try {
    const empty = store.newDocument(windowId);
    const draft = store.newDocument(windowId, '关闭后的草稿');
    const whitespace = store.newDocument(windowId, ' \n');
    const remaining = store.newWindow(); const otherEmpty = store.newDocument(remaining);
    await store.removeWindow(windowId);
    assert.equal(store.documents.has(empty), false); assert.equal(store.owner(empty), undefined);
    assert.equal(store.documents.has(otherEmpty), true); assert.equal(store.owner(otherEmpty), remaining);
    assert.equal(store.documents.get(draft)?.content, '关闭后的草稿'); assert.equal(store.owner(draft), undefined);
    assert.equal(store.documents.get(whitespace)?.content, ' \n');
    assert.deepEqual(store.view(remaining).drafts.map(document => document.id), [draft, whitespace]);
    const snapshot = JSON.parse(await fs.readFile(store.sessionPath, 'utf8'));
    assert.equal(snapshot.documents.some((document: { id: string }) => document.id === empty), false);
    assert.equal(snapshot.documents.some((document: { id: string }) => document.id === otherEmpty), true);
  } finally { store.dispose(); }
});

test('关闭未命名标签保留草稿，恢复时仍然包含完整内容', async () => {
  const { store, windowId } = await setup();
  try { const id = store.newDocument(windowId); store.update(windowId, id, '未保存的灵感', 1); await store.closeDocument(windowId, id); assert.equal(store.view(windowId).documents.length, 0); assert.equal(store.view(windowId).drafts[0].content, '未保存的灵感'); store.restore(windowId, id); assert.equal(store.view(windowId).documents[0].content, '未保存的灵感'); } finally { store.dispose(); }
});
test('磁盘重命名与保存串行，保留 UTF-8 格式、草稿、最近文件和相对图片链接', async () => {
  const { directory, store, windowId } = await setup();
  const original = path.join(directory, '原文.markdown');
  const renamed = path.join(directory, '新文件.markdown');
  const content = '# 修改\n\n![附件](原文.assets/picture.png)\n';
  await fs.writeFile(original, '\uFEFF# 原文\r\n');
  try {
    store.setPreferences({ autoSave: false });
    const { id } = await store.openFile(windowId, original);
    store.update(windowId, id, content, 1);
    await Promise.all([store.save(id), store.renameDocument(windowId, id, '新文件')]);
    const document = store.view(windowId).documents[0];
    assert.equal(document.path, renamed);
    assert.equal(document.content, content);
    assert.equal(store.recent[0], renamed);
    assert.equal(await fs.readFile(renamed, 'utf8'), '\uFEFF' + content.replaceAll('\n', '\r\n'));
    await assert.rejects(fs.access(original), { code: 'ENOENT' });

    const draft = store.newDocument(windowId, '草稿正文');
    await store.closeDocument(windowId, draft);
    await store.renameDocument(windowId, draft, '草稿新名');
    await store.flush();
    const restored = new DocumentStore(store.directory);
    await restored.initialize();
    try {
      assert.equal(restored.view(windowId).drafts[0].title, '草稿新名');
      assert.equal(restored.view(windowId).drafts[0].content, '草稿正文');
    } finally { restored.dispose(); }
  } finally { store.dispose(); }
});
test('自动保存写回 UTF-8 文件并保留 BOM 和 CRLF，同时保存原文件备份', async () => {
  const { directory, store, windowId } = await setup();
  const file = path.join(directory, '中文.md');
  const original = '\uFEFF# 原文\r\n\r\n正文\r\n';
  try {
    await fs.writeFile(file, original);
    const { id } = await store.openFile(windowId, file);
    const document = store.documents.get(id)!;
    store.update(windowId, id, '# 新标题\n\n自动保存正文\n', 1);
    const deadline = performance.now() + 5_000;
    while (document.savedRevision < 1 && !document.error && performance.now() < deadline) await delay(20);
    assert.equal(document.savedRevision, 1, document.error ?? '自动保存尚未完成');
    assert.equal(await fs.readFile(file, 'utf8'), '\uFEFF# 新标题\r\n\r\n自动保存正文\r\n');
    assert.equal(document.dirty, false);
    const backupFolder = path.join(store.directory, 'backups');
    const files = await fs.readdir(backupFolder);
    assert.equal(files.length, 1);
    assert.equal(await fs.readFile(path.join(backupFolder, files[0]), 'utf8'), original);
  } finally {
    store.dispose();
    await store.flush(false);
    await fs.rm(directory, { recursive: true, force: true });
  }
});
test('外部修改不会被自动保存覆盖，本地草稿仍可恢复', async () => {
  const { directory, store, windowId } = await setup(); const file = path.join(directory, '冲突.md'); await fs.writeFile(file, '原文');
  try { const { id } = await store.openFile(windowId, file); store.setPreferences({ autoSave: false }); store.update(windowId, id, '墨页的修改', 1); await fs.writeFile(file, '其他程序的修改'); await assert.rejects(store.save(id), FileConflictError); await store.flush(); assert.equal(await fs.readFile(file, 'utf8'), '其他程序的修改'); const restored = new DocumentStore(store.directory); await restored.initialize(); try { assert.equal(restored.view(windowId).documents[0].content, '墨页的修改'); assert.equal(restored.view(windowId).documents[0].status, 'conflict'); } finally { restored.dispose(); } } finally { store.dispose(); }
});
test('显式确认覆盖后保存成功，保存失败不会清除修改状态', async () => {
  const { directory, store, windowId } = await setup(); const file = path.join(directory, '文档.md'); await fs.writeFile(file, '旧');
  try { const { id } = await store.openFile(windowId, file); store.setPreferences({ autoSave: false }); store.update(windowId, id, '新内容', 1); await fs.writeFile(file, '外部'); await store.save(id, undefined, true); assert.equal(await fs.readFile(file, 'utf8'), '新内容'); store.update(windowId, id, '仍待保存', 2); await assert.rejects(store.save(id, path.join(directory, '不存在的目录', '文件.md'))); assert.equal(store.documents.get(id)!.content, '仍待保存'); assert.equal(store.documents.get(id)!.dirty, true); assert.equal(store.documents.get(id)!.path, file); } finally { store.dispose(); }
});
test('移动标签到新窗口不会复制内容或让其他窗口修改它', async () => {
  const { store, windowId } = await setup();
  try { const id = store.newDocument(windowId); store.update(windowId, id, '移动前的草稿', 1); const second = store.newWindow(); store.moveDocument(windowId, id, second); assert.equal(store.view(windowId).documents.length, 0); assert.equal(store.view(second).documents[0].content, '移动前的草稿'); assert.throws(() => store.update(windowId, id, '非法写入', 2)); } finally { store.dispose(); }
});
test('损坏的恢复记录可以从备份读取，损坏文件不覆盖有效备份', async () => {
  const { store, windowId } = await setup();
  try { const id = store.newDocument(windowId); store.update(windowId, id, '需要保留的草稿', 1); await store.flush(); await store.persist(); store.dispose(); await fs.writeFile(store.sessionPath, '{损坏的 JSON'); const restored = new DocumentStore(store.directory); await restored.initialize(); try { assert.equal(restored.view(windowId).documents[0].content, '需要保留的草稿'); await restored.persist(); assert.equal(JSON.parse(await fs.readFile(`${store.sessionPath}.bak`, 'utf8')).documents[0].content, '需要保留的草稿'); } finally { restored.dispose(); } } finally { store.dispose(); }
});
test('运行期间结构损坏的恢复文件不会覆盖最后一份有效备份', async () => {
  const { directory, store, windowId } = await setup();
  const primary = store.sessionPath;
  const backup = `${primary}.bak`;
  try {
    const id = store.newDocument(windowId, '最后一份有效备份');
    await store.flush();
    store.update(windowId, id, '内存中的最新草稿', 1);
    await store.flush();
    const originalBackup = await fs.readFile(backup);
    const damagedSnapshot = JSON.parse(await fs.readFile(primary, 'utf8'));
    delete damagedSnapshot.documents[0].content;
    const damagedBytes = Buffer.from(JSON.stringify(damagedSnapshot));
    await fs.writeFile(primary, damagedBytes);

    await store.persist();

    assert.deepEqual(await fs.readFile(backup), originalBackup);
    const preserved = (await fs.readdir(store.directory)).find(file => file.startsWith('workspace.json.damaged-'));
    assert.ok(preserved);
    assert.deepEqual(await fs.readFile(path.join(store.directory, preserved)), damagedBytes);
    const restored = new DocumentStore(store.directory);
    try {
      await restored.initialize();
      assert.equal(restored.documents.get(id)?.content, '内存中的最新草稿');
    } finally { restored.dispose(); }
  } finally {
    store.dispose();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
test('主恢复文件与备份均损坏时保留原始字节，新草稿仍可写入并重启恢复', async () => {
  const { store } = await setup();
  const primary = Buffer.from([0x7b, 0xff, 0x00]);
  const backup = Buffer.from(JSON.stringify({ version: 1, windows: [], documents: [{ content: '残留的草稿内容' }] }));
  store.dispose();
  await fs.writeFile(store.sessionPath, primary);
  await fs.writeFile(`${store.sessionPath}.bak`, backup);
  const replacement = new DocumentStore(store.directory);
  try {
    await replacement.initialize();
    assert.equal(replacement.recovered, false);
    assert.match(replacement.recoveryNotices.join(' '), /\.damaged-/);
    const windowId = replacement.newWindow();
    replacement.newDocument(windowId, '这是新的草稿');
    await replacement.flush();
    await replacement.persist();
    const files = await fs.readdir(store.directory);
    const damaged = (prefix: string) => path.join(store.directory, files.find(file => file.startsWith(prefix))!);
    assert.deepEqual(await fs.readFile(damaged('workspace.json.damaged-')), primary);
    assert.deepEqual(await fs.readFile(damaged('workspace.json.bak.damaged-')), backup);
    const restored = new DocumentStore(store.directory);
    try {
      await restored.initialize();
      assert.equal(restored.view(windowId).documents[0].content, '这是新的草稿');
    } finally { restored.dispose(); }
  } finally { replacement.dispose(); }
});
test('恢复位置被目录占用时保留原始文件并拒绝写入，清除障碍后可重新保存', async () => {
  const { store } = await setup();
  store.dispose();
  const primary = store.sessionPath;
  const backup = primary + '.bak';
  await fs.mkdir(primary);
  await fs.writeFile(backup, '损坏但需要保留的备份');
  const restored = new DocumentStore(store.directory);
  try {
    await restored.initialize();
    assert.match(restored.recoveryNotices.join(' '), /被文件夹占用/);
    const windowId = restored.newWindow();
    restored.newDocument(windowId, '等待保存');
    await assert.rejects(restored.flush(), /被文件夹占用/);
    assert.equal(await fs.readFile(backup, 'utf8'), '损坏但需要保留的备份');
    await fs.rename(primary, primary + '.obstructed');
    await restored.flush();
    const saved = JSON.parse(await fs.readFile(primary, 'utf8'));
    assert.equal(saved.documents[0].content, '等待保存');
    const files = await fs.readdir(store.directory);
    const quarantined = files.find(file => file.startsWith('workspace.json.bak.damaged-'));
    assert.equal(await fs.readFile(path.join(store.directory, quarantined!), 'utf8'), '损坏但需要保留的备份');
  } finally { restored.dispose(); }
});
test('关闭窗口写入失败保留文档归属与草稿，恢复写入后关闭并可重新打开草稿', async () => {
  const { store, windowId } = await setup();
  try {
    const id = store.newDocument(windowId, '关闭前草稿');
    const remainingWindow = store.newWindow();
    await store.flush();
    await store.persist();
    const backup = store.sessionPath + '.bak';
    const stashed = backup + '.stashed';
    await fs.rename(backup, stashed);
    await fs.mkdir(backup);
    await assert.rejects(store.removeWindow(windowId));
    assert.equal(store.owner(id), windowId);
    store.update(windowId, id, '失败后仍可编辑', 1);
    await assert.rejects(store.closeDocument(windowId, id));
    assert.equal(store.owner(id), windowId);
    await fs.rmdir(backup);
    await fs.rename(stashed, backup);
    await store.removeWindow(windowId);
    assert.equal(store.owner(id), undefined);
    const restored = new DocumentStore(store.directory);
    try {
      await restored.initialize();
      assert.equal(restored.windows.has(windowId), false);
      assert.equal(restored.windows.has(remainingWindow), false);
      const reopenedWindow = restored.newWindow();
      assert.equal(restored.view(reopenedWindow).drafts[0].content, '失败后仍可编辑');
      restored.restore(reopenedWindow, id);
      assert.equal(restored.view(reopenedWindow).documents[0].content, '失败后仍可编辑');
    } finally { restored.dispose(); }
  } finally { store.dispose(); }
});
test('两个窗口打开同一路径会找到同一份文档，禁止另存为覆盖其他标签', async () => {
  const { directory, store, windowId } = await setup(); const file = path.join(directory, '唯一.md'); await fs.writeFile(file, '文档');
  try { const first = await store.openFile(windowId, file); const secondWindow = store.newWindow(); const second = await store.openFile(secondWindow, file); assert.deepEqual(second, first); const untitled = store.newDocument(secondWindow, '另一份内容'); await assert.rejects(store.save(untitled, file), /其他标签页/); assert.equal(await fs.readFile(file, 'utf8'), '文档'); } finally { store.dispose(); }
});
test('两个窗口同时打开同一路径只创建一份文档和归属', async () => {
  const { directory, store, windowId } = await setup();
  const file = path.join(directory, '并发打开.md');
  try {
    await fs.writeFile(file, '同一份文档');
    const other = store.newWindow();
    const opened = await Promise.all([store.openFile(windowId, file), store.openFile(other, file)]);
    assert.deepEqual(opened[0], opened[1]);
    assert.equal(store.documents.size, 1);
    assert.equal([...store.windows.values()].reduce((count, window) => count + window.documentIds.length, 0), 1);
  } finally { store.dispose(); }
});
test('两个窗口同时另存为同一路径时保留一份归属及另一份未保存内容', async () => {
  const { directory, store, windowId } = await setup();
  const original = [path.join(directory, '第一份.md'), path.join(directory, '第二份.md')];
  const target = path.join(directory, '共同目标.md');
  try {
    store.setPreferences({ autoSave: false });
    await fs.writeFile(original[0], '第一份原文');
    await fs.writeFile(original[1], '第二份原文');
    const windows = [windowId, store.newWindow()];
    const documents = await Promise.all(original.map((file, index) => store.openFile(windows[index], file)));
    documents.forEach(({ id }, index) => store.update(windows[index], id, `${index + 1} 的未保存修改`, 1));
    const results = await Promise.allSettled(documents.map(({ id }) => store.save(id, target, true)));
    const winner = results.findIndex(result => result.status === 'fulfilled');
    const rejected = results.find(result => result.status === 'rejected');
    assert.ok(winner >= 0);
    assert.ok(rejected);
    assert.match(rejected.reason.message, /其他标签页/);
    assert.equal([...store.documents.values()].filter(document => document.path === target).length, 1);
    assert.equal(await fs.readFile(target, 'utf8'), `${winner + 1} 的未保存修改`);
    const other = 1 - winner;
    assert.equal(store.documents.get(documents[other].id)?.path, original[other]);
    assert.equal(store.documents.get(documents[other].id)?.content, `${other + 1} 的未保存修改`);
    assert.equal(store.documents.get(documents[other].id)?.dirty, true);
    assert.equal(await fs.readFile(original[0], 'utf8'), '第一份原文');
    assert.equal(await fs.readFile(original[1], 'utf8'), '第二份原文');
  } finally { store.dispose(); }
});
test('另存为写盘期间打开目标时等待保存完成并复用文档', async () => {
  const { directory, store, windowId } = await setup();
  const target = path.join(directory, '保存后打开.md');
  const id = store.newDocument(windowId, '写盘中的草稿');
  const otherWindow = store.newWindow();
  let entered!: () => void, release!: () => void;
  const materializing = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = store.images.materialize.bind(store.images);
  store.images.materialize = async (...args) => { entered(); await gate; return original(...args); };
  try {
    const saving = store.save(id, target, true);
    await materializing;
    const opening = store.openFile(otherWindow, target);
    release();
    await saving;
    assert.deepEqual(await opening, { id, windowId });
    assert.equal(store.documents.size, 1);
    assert.equal(await fs.readFile(target, 'utf8'), '写盘中的草稿');
  } finally { release(); store.dispose(); }
});
test('关闭自动保存后只保存草稿，较早的编辑消息不会回滚新内容', async () => {
  const { directory, store, windowId } = await setup(); const file = path.join(directory, '手动.md'); await fs.writeFile(file, '原文');
  try { const { id } = await store.openFile(windowId, file); store.setPreferences({ autoSave: false }); store.update(windowId, id, '最新', 2); store.update(windowId, id, '过期', 1); await store.flush(); assert.equal(await fs.readFile(file, 'utf8'), '原文'); assert.equal(store.documents.get(id)!.content, '最新'); } finally { store.dispose(); }
});


test('快捷键冲突不会部分写入设置，重启保留自定义和清除的快捷键', async () => {
  const { store, windowId } = await setup();
  try {
    const id = store.newDocument(windowId, '快捷键不改原文');
    assert.throws(() => store.setPreferences({ shortcuts: { bold: 'Ctrl+I' }, fontSize: 23 }));
    assert.equal(store.preferences.fontSize, 16);
    store.setPreferences({ shortcuts: { bold: 'Ctrl+Alt+B', highlight: '', 'toggle-source': 'Alt+S' } }); await store.flush();
    const restored = new DocumentStore(store.directory); await restored.initialize();
    try { assert.deepEqual(restored.preferences.shortcuts, store.preferences.shortcuts); assert.equal(restored.documents.get(id)?.content, '快捷键不改原文'); } finally { restored.dispose(); }
  } finally { store.dispose(); }
});
