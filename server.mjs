import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { collection } from './seed.mjs';

const dbFile = resolve(process.env.DB_FILE || 'data/library.sqlite');
mkdirSync(dirname(dbFile), { recursive: true });
const db = new DatabaseSync(dbFile);
db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; BEGIN IMMEDIATE;');
try {
  if (!db.prepare('PRAGMA user_version').get().user_version) {
    db.exec('CREATE TABLE tasks(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1)');
    db.exec('CREATE TABLE prompts(id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL REFERENCES tasks(id), title TEXT NOT NULL, description TEXT NOT NULL, body TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1)');
    if (process.env.SEED_EXAMPLES === '1') {
      for (const [name, prompts] of collection) {
        const id = db.prepare('INSERT INTO tasks(name) VALUES (?)').run(name).lastInsertRowid;
        for (const prompt of prompts) db.prepare('INSERT INTO prompts(task_id,title,description,body) VALUES (?,?,?,?)').run(id, ...prompt);
      }
    }
    db.exec('PRAGMA user_version=1');
  }
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

const files = new Map([
  ['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']]
].map(([path, [file, type]]) => [path, { type, content: readFileSync(new URL('./public/' + file, import.meta.url)) }]));

function fail(status, message) { throw Object.assign(new Error(message), { status }); }

function field(input, key, limit, required = true) {
  const value = input[key];
  if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) {
    fail(400, 'Проверьте заполненные поля и длину текста.');
  }
  return key === 'body' ? value : value.trim();
}

async function parseInput(req) {
  const origin = req.headers.origin;
  if (origin && URL.parse(origin)?.host !== req.headers.host) fail(403, 'Запрос с другого сайта.');
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, 'Ожидается JSON.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 524288) fail(413, 'Слишком большой запрос.');
    chunks.push(chunk);
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString());
    if (input && typeof input === 'object' && !Array.isArray(input)) return input;
  } catch { /* Handled below. */ }
  fail(400, 'Некорректный запрос.');
}

function mutate(table, id, method, input) {
  if (id) {
    const record = db.prepare('SELECT revision FROM ' + table + ' WHERE id=?').get(id);
    if (!record) fail(404, 'Запись уже удалена.');
    if (input.revision !== record.revision) fail(409, 'Запись изменилась. Скопируйте свои правки и откройте её заново.');
    if (method === 'DELETE') {
      if (table === 'tasks' && db.prepare('SELECT 1 FROM prompts WHERE task_id=? LIMIT 1').get(id)) {
        fail(409, 'Сначала удалите промпты этой задачи.');
      }
      db.prepare('DELETE FROM ' + table + ' WHERE id=?').run(id);
      return { id };
    }
  }
  if (table === 'tasks') {
    const name = field(input, 'name', 80);
    if (id) db.prepare('UPDATE tasks SET name=?, revision=revision+1 WHERE id=?').run(name, id);
    else id = Number(db.prepare('INSERT INTO tasks(name) VALUES (?)').run(name).lastInsertRowid);
  } else {
    const fields = [field(input, 'title', 120), field(input, 'description', 600, false), field(input, 'body', 60000)];
    if (id) db.prepare('UPDATE prompts SET title=?,description=?,body=?,revision=revision+1 WHERE id=?').run(...fields, id);
    else {
      if (!Number.isSafeInteger(input.task_id) || !db.prepare('SELECT id FROM tasks WHERE id=?').get(input.task_id)) fail(404, 'Задача не найдена.');
      id = Number(db.prepare('INSERT INTO prompts(title,description,body,task_id) VALUES (?,?,?,?)').run(...fields, input.task_id).lastInsertRowid);
    }
  }
  return { id };
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    const url = new URL(req.url, 'http://localhost');
    const file = files.get(url.pathname);
    if (req.method === 'GET' && file) {
      res.writeHead(200, { 'Content-Type': file.type + '; charset=utf-8' }).end(file.content);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/library') {
      return json(res, 200, {
        tasks: db.prepare('SELECT * FROM tasks ORDER BY id').all(),
        prompts: db.prepare('SELECT * FROM prompts ORDER BY id').all()
      });
    }
    const route = /^\/api\/(tasks|prompts)(?:\/([1-9]\d*))?$/.exec(url.pathname);
    if (!route) fail(404, 'Страница не найдена.');
    const [, table, rawId] = route;
    if (!(rawId ? ['PUT', 'DELETE'] : ['POST']).includes(req.method)) fail(405, 'Метод недоступен.');
    const input = await parseInput(req);
    return json(res, rawId ? 200 : 201, mutate(table, Number(rawId), req.method, input));
  } catch (error) {
    if (!error.status) console.error(error);
    json(res, error.status || 500, error.status ? { error: error.message } : { error: 'Ошибка сервера.' });
  }
});
server.requestTimeout = 30000;
server.listen(Number(process.env.PORT ?? 8080), process.env.HOST || '127.0.0.1', () =>
  console.log('Prompt Library listening on port ' + server.address().port));

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    server.close(() => {
      db.close();
    });
    server.closeIdleConnections();
    setTimeout(() => process.exit(1), 10000).unref();
  });
}
