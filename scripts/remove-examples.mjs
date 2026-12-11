// Explicit maintenance command. Deletes only original, unedited seed records.
// Without --apply this prints the proposed changes and does not change the database.
import { DatabaseSync } from 'node:sqlite';
import { chmodSync } from 'node:fs';
import { resolve } from 'node:path';
import { collection } from '../seed.mjs';

const apply = process.argv.includes('--apply');
const dbFile = resolve(process.env.DB_FILE || 'data/library.sqlite');
const db = new DatabaseSync(dbFile, { readOnly: !apply });
db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000;');
let backup;
try {
  if (apply) {
    backup = dbFile + '.before-remove-examples-' + Date.now() + '.sqlite';
    db.prepare('VACUUM INTO ?').run(backup);
    chmodSync(backup, 0o600);
    db.exec('BEGIN IMMEDIATE');
  }
  let promptId = 0;
  const removed = { tasks: [], prompts: [] };
  for (const [index, [name, prompts]] of collection.entries()) {
    const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(index + 1);
    const uneditedTask = task?.name === name && task.revision === 1;
    for (const [title, description, body] of prompts) {
      promptId++;
      if (!uneditedTask) continue;
      const row = db.prepare('SELECT * FROM prompts WHERE id=?').get(promptId);
      if (row && row.task_id === task.id && row.revision === 1 &&
          row.title === title && row.description === description && row.body === body) {
        removed.prompts.push(row.id);
        if (apply) db.prepare('DELETE FROM prompts WHERE id=?').run(row.id);
      }
    }
    if (uneditedTask) {
      const remaining = db.prepare('SELECT id FROM prompts WHERE task_id=?').all(task.id)
        .filter(row => !removed.prompts.includes(row.id));
      if (!remaining.length) {
        removed.tasks.push(task.id);
        if (apply) db.prepare('DELETE FROM tasks WHERE id=?').run(task.id);
      }
    }
  }
  if (apply) db.exec('COMMIT');
  console.log(JSON.stringify({ applied: apply, backup, removed }, null, 2));
} catch (error) {
  if (apply) { try { db.exec('ROLLBACK'); } catch { /* No transaction was started. */ } }
  throw error;
} finally { db.close(); }
