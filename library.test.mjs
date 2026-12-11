import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('Запись и чтение через HTTP, конфликт правок и перезапуск', async t => {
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
