import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';
import { DocumentStore, FileConflictError } from '../electron/store';

async function fixture(t: TestContext, timings?: { autoSave: number; recovery: number; maxRecovery?: number }) {
  const parent = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(parent, 'moye-save-'));
  const store = new DocumentStore(path.join(dir, 'recovery'), timings);
  await store.initialize();
  t.after(async () => {
    store.dispose();
    assert.equal(await fs.realpath(dir), dir);
    assert.equal(path.dirname(dir), parent);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { dir, store, win: store.newWindow() };
}

test('附件处理期间改写、删除或替换原文件均停止保存，另存也不能覆盖新出现的文件', async t => {
  const { dir, store, win } = await fixture(t);
  store.setPreferences({ autoSave: false });
  const file = path.join(dir, '笔记.md');
  await fs.writeFile(file, '原文');
  const { id } = await store.openFile(win, file);
  store.update(win, id, '编辑稿', 1);
  const real = store.images.materialize.bind(store.images);
  let duringSave = async () => { await fs.writeFile(file, '外部刚写入'); };
  store.images.materialize = async (...args) => { await duringSave(); return real(...args); };
  await assert.rejects(store.save(id), FileConflictError);
  assert.equal(await fs.readFile(file, 'utf8'), '外部刚写入');
  assert.equal(store.documents.get(id)?.status, 'conflict');
  await store.flush();
  const restart = new DocumentStore(store.directory);
  await restart.initialize();
  assert.equal(restart.documents.get(id)?.content, '编辑稿');
  restart.dispose();
  duringSave = async () => { await fs.rename(file, file + '.original'); await fs.writeFile(file, '外部刚写入'); };
  await assert.rejects(store.save(id, undefined, true), FileConflictError);
  duringSave = () => fs.unlink(file);
  await assert.rejects(store.save(id, undefined, true), FileConflictError);
  const dest = path.join(dir, '新位置.md');
  duringSave = () => fs.writeFile(dest, '其他人');
  await assert.rejects(store.save(id, dest, true), /目标文件/);
  assert.equal(await fs.readFile(dest, 'utf8'), '其他人');
  assert.equal(store.documents.get(id)?.path, file);
  assert.equal(store.documents.get(id)?.content, '编辑稿');
  assert.ok(!(await fs.readdir(dir)).some(f => f.endsWith('.tmp')));
  store.images.materialize = real;
  await store.save(id, undefined, true);
  assert.equal(await fs.readFile(file, 'utf8'), '编辑稿');
});

test('多标签恢复只写更改的正文，重启能合并修改，正常退出兼容完整旧格式', async t => {
  const { store, win } = await fixture(t);
  const large = '原文'.repeat(135000);
  const untouched = store.newDocument(win, large);
  const draft = store.newDocument(win, '原稿');
  await store.flush();
  const initial = await fs.readFile(store.sessionPath);
  const changes = path.join(store.directory, 'workspace.changes.json');
  store.update(win, draft, '中间版本', 1); await store.persist();
  store.update(win, draft, '最新版本', 2); await store.persist();
  assert.deepEqual(await fs.readFile(store.sessionPath), initial);
  assert.ok((await fs.stat(changes)).size + (await fs.stat(changes + '.bak')).size < 10000);
  const restart = new DocumentStore(store.directory);
  await restart.initialize();
  assert.equal(restart.documents.get(untouched)?.content, large);
  assert.equal(restart.documents.get(draft)?.content, '最新版本');
  restart.dispose();
  await store.flush();
  for (const file of [store.sessionPath, store.sessionPath + '.bak']) {
    const restored = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.deepEqual(restored.documents.map((d: { content: string }) => d.content), [large, '最新版本']);
  }
  await assert.rejects(fs.stat(changes), { code: 'ENOENT' });
});

test('完整记录损坏时使用匹配备份，增量损坏时取上一份，不与其他工作区混用', async t => {
  for (const problem of ['base', 'changes', 'different']) {
    const { store, win } = await fixture(t);
    store.newDocument(win, 'x'.repeat(300000));
    const draft = store.newDocument(win, '原稿');
    await store.flush();
    store.update(win, draft, '次新', 1); await store.persist();
    store.update(win, draft, '最新', 2); await store.persist(); store.dispose();
    if (problem === 'different') {
      const full = await fs.readFile(store.sessionPath, 'utf8');
      await fs.writeFile(store.sessionPath, full.replace('原稿', '另一个工作区'));
    } else await fs.writeFile(problem === 'base' ? store.sessionPath : path.join(store.directory, 'workspace.changes.json'), '{bad');
    const restored = new DocumentStore(store.directory);
    await restored.initialize();
    assert.equal(restored.documents.get(draft)?.content, problem === 'base' ? '最新' : problem === 'changes' ? '次新' : '另一个工作区');
    if (problem !== 'different') assert.ok(restored.recoveryNotices.length > 0);
    await restored.flush(); restored.dispose();
  }
});

test('同一路径仅保留最近三次打开前的原件，不清理旧版备份或其他文件', async t => {
  const { dir, store, win } = await fixture(t);
  store.setPreferences({ autoSave: false });
  const backups = path.join(store.directory, 'backups'), file = path.join(dir, '历史.md');
  await fs.writeFile(path.join(backups, 'legacy.md'), '旧版文件');
  await fs.writeFile(file, '第0次');
  for (let n = 1; n <= 5; n++) {
    const { id } = await store.openFile(win, file);
    store.update(win, id, '过渡稿', 1); await store.save(id);
    store.update(win, id, '第' + n + '次', 2); await store.save(id);
    await store.closeDocument(win, id);
  }
  const filenames = (await fs.readdir(backups)).sort();
  assert.deepEqual(await Promise.all(filenames.map(file => fs.readFile(path.join(backups, file), 'utf8'))),
    ['第4次', '第3次', '第2次', '旧版文件']);
});

test('连续输入即使没有停顿也会写恢复记录，关闭文件自动保存时不改原件', async t => {
  const { dir, store, win } = await fixture(t, { autoSave: 40, recovery: 500, maxRecovery: 125 });
  store.setPreferences({ autoSave: false });
  const file = path.join(dir, '文档.md');
  await fs.writeFile(file, '原文');
  const { id } = await store.openFile(win, file);
  await store.flush();
  for (let i = 1; i <= 28; i++) { store.update(win, id, '输入' + i, i); await pause(18); }
  const recovered = new DocumentStore(store.directory);
  await recovered.initialize();
  assert.ok(recovered.documents.get(id)!.revision > 0);
  assert.equal(await fs.readFile(file, 'utf8'), '原文');
  recovered.dispose();
  await store.flush();
  assert.equal(store.documents.get(id)!.draftRevision, 28);
});
