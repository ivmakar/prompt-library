const $ = id => document.getElementById(id);
const form = $('form');
const editor = $('editor');
let library = { tasks: [], prompts: [] };
let selected = Number(location.hash.slice(1));
let editing;
let toastTimer;
let saving = false;

function el(tag, className, value) {
  const node = document.createElement(tag);
  node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function notify(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2500);
}

async function api(path, method = 'GET', data) {
  const response = await fetch('/api/' + path, data ? {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  } : {});
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Проверьте соединение и вход в библиотеку.');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Не удалось выполнить запрос.');
  return result;
}

function selectTask(id) {
  selected = id;
  $('query').value = '';
  history.replaceState(null, '', id ? '#' + id : location.pathname);
  render();
}

async function reload(id = selected) {
  library = await api('library');
  const next = library.tasks.some(t => t.id === id) ? id : library.tasks[0]?.id;
  if (next !== selected) selectTask(next);
  else render();
}

function taskButton(task) {
  const button = el('button', 'task');
  if (task.id === selected) button.setAttribute('aria-current', 'page');
  const icon = el('i', 'folder');
  icon.setAttribute('aria-hidden', 'true');
  button.append(icon, el('span', 'task-name', task.name),
    el('span', 'num', library.prompts.filter(p => p.task_id === task.id).length));
  button.onclick = () => selectTask(task.id);
  return button;
}

function card(prompt) {
  const article = el('article', '');
  const header = el('div', 'card-head');
  const edit = el('button', 'edit', 'Изменить');
  edit.setAttribute('aria-label', 'Изменить промпт «' + prompt.title + '»');
  edit.onclick = () => openEditor('prompts', prompt);
  header.append(el('h3', '', prompt.title), edit);
  article.append(header);
  if (prompt.description) article.append(el('p', 'desc', prompt.description));
  const box = el('div', 'prompt');
  const bar = el('div', 'prompt-head');
  const copy = el('button', 'copy');
  const copyLabel = el('span', '', 'Скопировать');
  copy.append(el('i', ''), copyLabel);
  const body = el('pre', '', prompt.body);
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(prompt.body);
      copyLabel.textContent = 'Скопировано';
      notify('Промпт скопирован');
      setTimeout(() => { copyLabel.textContent = 'Скопировать'; }, 1800);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(body);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      notify('Текст выделен. Выберите «Копировать».');
    }
  };
  bar.append(el('span', 'prompt-label', 'Текст промпта'), copy);
  box.append(bar, body);
  article.append(box);
  return article;
}

function renderCards() {
  const query = $('query').value.trim().toLocaleLowerCase('ru');
  const prompts = library.prompts.filter(p => p.task_id === selected &&
    [p.title, p.description, p.body].some(text => text.toLocaleLowerCase('ru').includes(query)));
  $('count').textContent = prompts.length;
  const empty = query ? 'Совпадений нет. Попробуйте другое слово.' :
    selected ? 'В этой задаче пока нет промптов.' : 'Добавьте задачу, чтобы сохранить первый промпт.';
  $('cards').replaceChildren(...(prompts.length ? prompts.map(card) : [el('p', 'empty', empty)]));
}

function render() {
  const task = library.tasks.find(t => t.id === selected);
  $('tasks').replaceChildren(...library.tasks.map(taskButton));
  $('page-title').textContent = task?.name || 'Мои задачи';
  $('crumb-task').textContent = task?.name || 'Задачи';
  $('edit-task').hidden = !task;
  $('new-prompt').disabled = $('query').disabled = !task;
  renderCards();
}

function openEditor(table, record) {
  editing = { table, record, task: selected };
  form.reset();
  const isPrompt = table === 'prompts';
  $('dialog-title').textContent = isPrompt ? (record ? 'Изменить промпт' : 'Новый промпт') :
    (record ? 'Изменить задачу' : 'Новая задача');
  form.elements.title.maxLength = isPrompt ? 120 : 80;
  form.elements.title.value = record?.title ?? record?.name ?? '';
  $('prompt-fields').hidden = !isPrompt;
  form.elements.body.required = isPrompt;
  form.elements.description.value = record?.description ?? '';
  form.elements.body.value = record?.body ?? '';
  $('delete').hidden = !record;
  $('error').textContent = '';
  editor.showModal();
  form.elements.title.focus();
}

async function save(remove = false) {
  if (saving) return;
  const { table, record, task } = editing;
  if (remove && !window.confirm('Удалить «' + (record.title ?? record.name) + '»?')) return;
  const path = record ? table + '/' + record.id : table;
  let data = table === 'tasks' ? { name: form.elements.title.value } : {
    title: form.elements.title.value, description: form.elements.description.value,
    body: form.elements.body.value, task_id: task
  };
  if (remove) data = {};
  if (record) data.revision = record.revision;
  saving = true;
  for (const button of form.querySelectorAll('button')) button.disabled = true;
  $('error').textContent = '';
  try {
    const result = await api(path, remove ? 'DELETE' : record ? 'PUT' : 'POST', data);
    editor.close();
    if (!remove && table === 'prompts') $('query').value = '';
    await loadLibrary(table === 'tasks' && !remove ? result.id : selected);
  } catch (error) {
    $('error').textContent = error.message;
    // Keep unsaved input in the dialog while refreshing stale revisions behind it.
    try { await reload(); } catch { /* Leave the form available for retry. */ }
  } finally {
    saving = false;
    for (const button of form.querySelectorAll('button')) button.disabled = false;
  }
}

async function loadLibrary(id) {
  try {
    await reload(id);
    $('new-task').disabled = false;
  } catch (error) {
    $('page-title').textContent = 'Библиотека недоступна';
    $('new-prompt').disabled = $('new-task').disabled = true;
    $('edit-task').hidden = true;
    const retry = el('button', '', 'Повторить');
    retry.onclick = () => loadLibrary(id);
    $('cards').replaceChildren(el('p', 'empty', error.message), retry);
  }
}

$('query').oninput = renderCards;
$('new-task').onclick = () => openEditor('tasks');
$('new-prompt').onclick = () => openEditor('prompts');
$('edit-task').onclick = () => openEditor('tasks', library.tasks.find(t => t.id === selected));
form.onsubmit = event => { event.preventDefault(); save(); };
$('delete').onclick = () => save(true);
$('close').onclick = $('cancel').onclick = () => editor.close();
editor.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
await loadLibrary(selected);
