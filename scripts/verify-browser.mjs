// Runs in a fresh browser profile. No passwords, cookies or storage state are saved.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const artifacts = join(root, 'artifacts');
await mkdir(artifacts, { recursive: true });
let playwright;
try { playwright = await import('playwright'); } catch {
  const cache = join(homedir(), '.npm/_npx');
  for (const dir of await readdir(cache).catch(() => [])) {
    const file = join(cache, dir, 'node_modules/playwright/index.mjs');
    if (existsSync(file)) { playwright = await import(pathToFileURL(file)); break; }
  }
}
if (!playwright) throw new Error('Playwright отсутствует. Укажите установленный пакет playwright.');
let executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
if (!executablePath && process.platform === 'darwin') {
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (existsSync(chrome)) executablePath = chrome;
}
const browser = await playwright.chromium.launch({
  executablePath, headless: !process.argv.includes('--public')
});
const results = [];
const errors = [];
const temp = await mkdtemp(join(tmpdir(), 'prompt-library-browser-'));
let child;
try {
  child = spawn(process.execPath, [join(root, 'server.mjs')], {
    cwd: root, env: { ...process.env, HOST: '127.0.0.1', PORT: '0', DB_FILE: join(temp, 'library.sqlite') },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const [output] = await once(child.stdout, 'data');
  const port = /port (\d+)/.exec(output.toString())[1];
  await verify('http://127.0.0.1:' + port, 'local');
  if (process.argv.includes('--public')) await verify('https://prompts.ivmak.ru', 'public');
  console.log(JSON.stringify({ status: 'passed', results, errors }, null, 2));
  await writeFile(join(artifacts, 'browser-results.json'), JSON.stringify({ status: 'passed', results, errors }, null, 2));
  if (process.argv.includes('--public')) {
    await writeFile(join(root, 'deploy/browser-checks.json'), JSON.stringify({
      checked_at: new Date().toISOString(), status: 'passed', results, errors
    }, null, 2) + '\n');
  }
} catch (error) {
  await writeFile(join(artifacts, 'browser-results.json'), JSON.stringify({ status: 'failed', error: error.stack, results, errors }, null, 2));
  throw error;
} finally {
  if (child && child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
  await browser.close();
  await rm(temp, { recursive: true, force: true });
}

async function verify(base, label) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(label + ': ' + e.message));
  page.on('dialog', dialog => dialog.accept());
  if (label === 'public') {
    const response = await context.request.get(base + '/api/library', { maxRedirects: 0 });
    assert(response.status() >= 300, 'Anonymous API must require login');
    assert(!/"tasks"\s*:/.test(await response.text()), 'Anonymous API leaked the library');
    results.push('public: anonymous API is protected');
  }
  const initial = await page.goto(base);
  if (label === 'public' && initial.status() === 401) {
    await page.goto('https://auth-home.ivmak.ru/login?redirect_uri=' + encodeURIComponent(base + '/'));
  }
  if (label === 'public' && new URL(page.url()).host !== new URL(base).host) {
    assert.equal(new URL(page.url()).host, 'auth-home.ivmak.ru');
    console.log('В открывшемся Chrome войдите через TinyAuth (логин ivmak, пароль из вашего менеджера). Ожидание — 5 минут.');
  }
  await page.locator('#page-title').waitFor({ state: 'visible', timeout: 300000 });
  await page.waitForFunction(() => {
    const title = document.querySelector('#page-title');
    return title && title.textContent !== 'Загрузка…' && !document.querySelector('#new-task').disabled;
  });
  const suffix = Date.now();
  const taskName = 'Проверка браузера ' + suffix;
  const taskEdited = taskName + ' — изменено';
  const body = '  Первая строка с пробелами\n\nТретья строка: ё, «кавычки», 😀\nБуквальное \\n и <tag>\nПоследняя строка  ';
  const editedBody = body + '\nДобавлено при редактировании.';
  let taskId;
  try {
    await page.locator('#new-task').click();
    await page.locator('input[name=title]').fill(taskName);
    await save();
    await page.waitForFunction(name => document.querySelector('#page-title').textContent === name, taskName);
    taskId = Number(new URL(page.url()).hash.slice(1));
    await page.locator('#edit-task').click();
    await page.locator('input[name=title]').fill(taskEdited);
    await save();
    await page.waitForFunction(name => document.querySelector('#page-title').textContent === name, taskEdited);
    await page.locator('#new-prompt').click();
    await page.locator('input[name=title]').fill('Многострочный промпт');
    await page.locator('textarea[name=description]').fill('Проверка создания и редактирования');
    await page.locator('textarea[name=body]').fill(body);
    await save();
    await page.locator('article pre').waitFor();
    assert.equal(await page.locator('article pre').textContent(), body);
    await copy(body);
    await page.locator('article .edit').click();
    await page.locator('input[name=title]').fill('Многострочный промпт — изменено');
    await page.locator('textarea[name=description]').fill('Описание после редактирования');
    await page.locator('textarea[name=body]').fill(editedBody);
    await save();
    await page.reload();
    await page.locator('article pre').waitFor();
    assert.equal(await page.locator('#page-title').textContent(), taskEdited);
    assert.equal(await page.locator('article h3').textContent(), 'Многострочный промпт — изменено');
    assert.equal(await page.locator('article .desc').textContent(), 'Описание после редактирования');
    assert.equal(await page.locator('article pre').textContent(), editedBody);
    await copy(editedBody);
    await page.screenshot({ path: join(artifacts, label + '-desktop.png'), fullPage: true });
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.locator('#new-prompt').scrollIntoViewIfNeeded();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Horizontal page overflow at ' + width);
      await page.screenshot({ path: join(artifacts, label + '-mobile-' + width + '.png'), fullPage: true });
      await page.locator('article .edit').click();
      assert(await page.evaluate(() => {
        const d = document.querySelector('dialog');
        const r = d.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && d.scrollWidth <= d.clientWidth;
      }), 'Editor overflow at ' + width);
      await page.screenshot({ path: join(artifacts, label + '-editor-' + width + '.png') });
      await page.locator('#cancel').click();
      await copy(editedBody);
    }
    results.push(label + ': create/edit task and prompt, exact multiline clipboard, reload persistence, mobile 390/320 and dialogs passed');
    assert.equal(errors.length, 0, 'Browser JavaScript errors');
  } finally {
    if (taskId) {
      const cleanup = await page.evaluate(async id => {
        const library = await (await fetch('/api/library')).json();
        const remove = (type, row) => fetch('/api/' + type + '/' + row.id, {
          method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: row.revision })
        }).then(r => r.ok);
        for (const row of library.prompts.filter(p => p.task_id === id)) {
          if (!await remove('prompts', row)) return false;
        }
        const task = library.tasks.find(t => t.id === id);
        return !task || await remove('tasks', task);
      }, taskId);
      assert(cleanup, 'Failed to remove browser test records');
    }
    await context.close();
  }
  async function save() {
    await page.locator('#form button.primary').click();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !document.querySelector('#form button.primary').disabled);
  }
  async function copy(expected) {
    await page.locator('article .copy').click();
    await page.waitForFunction(() => document.querySelector('#toast').textContent === 'Промпт скопирован');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
  }
}
