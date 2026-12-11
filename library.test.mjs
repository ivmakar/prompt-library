import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(), 'prompt-library-'));
  let child;
  let base;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  async function start(seedExamples = '0') {
    child = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0', DB_FILE: join(temp, 'db'), SEED_EXAMPLES: seedExamples },
      stdio: ['ignore', 'pipe', 'inherit']
    });
    const output = await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(() => { throw new Error('Сервер завершился до запуска'); })
    ]);
    const port = /port (\d+)/.exec(output[0].toString())[1];
    base = 'http://127.0.0.1:' + port;
  }
  t.after(async () => { await stop(); await rm(temp, { recursive: true, force: true }); });
  const api = (path, method, data, headers = {}) => fetch(base + '/api/' + path, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data)
  });
  const read = async () => (await fetch(base + '/api/library')).json();
  return { start, stop, api, read, dbFile: join(temp, 'db') };
}

test('Запись и чтение через HTTP, конфликт правок и перезапуск', async t => {
  const { start, stop, api, read } = await fixture(t);
  await start();
  assert.deepEqual(await read(), { tasks: [], prompts: [] });
  assert.equal((await api('tasks', 'POST', { name: '  ' })).status, 400);
  assert.equal((await api('tasks', 'POST', { name: 'xyz' }, { Origin: 'https://other.invalid' })).status, 403);
  const task = await (await api('tasks', 'POST', { name: 'Новая задача' })).json();
  assert.equal((await api('tasks/' + task.id, 'PUT', { name: 'Письма', revision: 1 })).status, 200);
  const fields = { title: 'Ответ', description: 'Письмо клиенту', body: '  \\n\nПривет!  ', task_id: task.id };
  assert.equal((await api('prompts', 'POST', { ...fields, body: ' ' })).status, 400);
  const prompt = await (await api('prompts', 'POST', fields)).json();
  fields.body += '\nЕщё строка.';
  assert.equal((await api('prompts/' + prompt.id, 'PUT', { ...fields, revision: 1 })).status, 200);
  assert.equal((await api('prompts/' + prompt.id, 'PUT', { ...fields, body: 'устарело', revision: 1 })).status, 409);
  await stop();
  await start();
  const after = await read();
  assert.equal(after.tasks.find(row => row.id === task.id).name, 'Письма');
  assert.equal(after.prompts.find(row => row.id === prompt.id).body, fields.body);
  assert.equal((await api('tasks/' + task.id, 'DELETE', { revision: 2 })).status, 409);
  assert.equal((await api('prompts/' + prompt.id, 'DELETE', { revision: 2 })).status, 200);
  assert.equal((await api('tasks/' + task.id, 'DELETE', { revision: 2 })).status, 200);
  assert.deepEqual(await read(), { tasks: [], prompts: [] });
  await stop();
  // An initialized, empty production library stays empty even if demo mode is enabled later.
  await start('1');
  assert.deepEqual(await read(), { tasks: [], prompts: [] });
});

test('Удаление стартовых примеров сохраняет пользовательские записи и backup', async t => {
  const { start, stop, api, read, dbFile } = await fixture(t);
  await start('1');
  assert.equal((await read()).tasks.length, 4);
  assert.equal((await read()).prompts.length, 6);
  assert.equal((await api('tasks/1', 'PUT', { name: 'Мои тексты', revision: 1 })).status, 200);
  const original = (await read()).prompts.find(p => p.id === 4);
  assert.equal((await api('prompts/4', 'PUT', { ...original, body: 'Мой промпт', revision: 1 })).status, 200);
  const customTask = await (await api('tasks', 'POST', { name: 'Моя задача' })).json();
  const customPrompt = await (await api('prompts', 'POST', {
    task_id: 3, title: 'Мой промпт', description: '', body: 'Сохранить этот текст'
  })).json();
  const before = await read();
  await stop();
  const cleanup = apply => JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(new URL('./scripts/remove-examples.mjs', import.meta.url)), ...(apply ? ['--apply'] : [])],
    { env: { ...process.env, DB_FILE: dbFile }, encoding: 'utf8' }));
  const preview = cleanup(false);
  assert.deepEqual(preview.removed, { tasks: [4], prompts: [5, 6] });
  await start();
  assert.deepEqual(await read(), before, 'Dry run must not change any records');
  await stop();
  const result = cleanup(true);
  assert.deepEqual(result.removed, preview.removed);
  const backup = new DatabaseSync(result.backup, { readOnly: true });
  assert.equal(backup.prepare('SELECT count(*) AS n FROM tasks').get().n, before.tasks.length);
  assert.equal(backup.prepare('SELECT body FROM prompts WHERE id=4').get().body, 'Мой промпт');
  backup.close();
  await start('1');
  const after = await read();
  assert.deepEqual(after.tasks, before.tasks.filter(row => row.id !== 4));
  assert.deepEqual(after.prompts, before.prompts.filter(row => ![5, 6].includes(row.id)));
  assert(after.tasks.some(row => row.id === customTask.id));
  assert(after.prompts.some(row => row.id === customPrompt.id));
});
