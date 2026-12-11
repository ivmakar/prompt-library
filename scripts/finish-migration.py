"""Run from the owner's terminal: finish the move and publish the reviewed files.

Codex's current sandbox cannot modify .git or the original parent directory.
The original working tree and the target's empty Git history are retained as backups.
"""
import hashlib
import json
import shutil
import subprocess
from datetime import datetime
from pathlib import Path

root = Path(__file__).resolve().parent.parent
source = root.parent / 'home-viewer' / 'prompt-library'
stamp = datetime.now().strftime('%Y%m%d-%H%M%S')


def run(*args, **kwargs):
    return subprocess.run(args, cwd=root, check=True, text=True, **kwargs)


result = json.loads((root / 'artifacts/browser-results.json').read_text())
if result['status'] != 'passed' or not any(s.startswith('public: create/edit') for s in result['results']):
    raise SystemExit('Complete node scripts/verify-browser.mjs --public first.')

if source.exists():
    opened = subprocess.run(['lsof', str(source / 'data/library.sqlite'),
                             str(source / 'data/library.sqlite-wal')], capture_output=True, text=True)
    if opened.stdout.strip():
        raise SystemExit('The original SQLite database is still open; stop its server first.')
    manifest = json.loads((root / '.migration/source-manifest.json').read_text())
    current = {str(p.relative_to(source)): hashlib.sha256(p.read_bytes()).hexdigest()
               for p in source.rglob('*') if p.is_file()}
    if current != manifest:
        raise SystemExit('Original files changed after copying; reconcile them before moving.')
    old_head = run('git', 'rev-parse', 'HEAD', capture_output=True).stdout.strip()
    if run('git', 'ls-tree', '-r', '--name-only', 'HEAD', capture_output=True).stdout.strip():
        raise SystemExit('The target now contains committed files; merge its history before moving.')
    backup_git = root / '.migration' / ('target-original-' + stamp + '.git')
    shutil.move(str(root / '.git'), str(backup_git))
    try:
        shutil.move(str(source / '.git'), str(root / '.git'))
    except Exception:
        shutil.move(str(backup_git), str(root / '.git'))
        raise
    # Keep the target's original empty commit reachable in the transferred Git repository.
    run('git', 'fetch', str(backup_git), old_head + ':refs/migration/target-initial')
    backup_source = source.with_name('prompt-library.migrated-' + stamp)
    shutil.move(str(source), str(backup_source))
    print('Original working files retained at:', backup_source)

remote = 'git@github.com:ivmakar/prompt-library.git'
if run('git', 'remote', capture_output=True).stdout.split():
    existing = run('git', 'remote', 'get-url', 'origin', capture_output=True).stdout.strip()
    if existing not in {remote, 'https://github.com/ivmakar/prompt-library.git', 'https://github.com/ivmakar/prompt-library'}:
        raise SystemExit('Unexpected origin; review before publishing: ' + existing)
else:
    run('git', 'remote', 'add', 'origin', remote)

run('node', '--test')
run('git', 'add', '--', '.gitignore', '.dockerignore', 'Caddyfile.snippet', 'Dockerfile',
    'README.md', 'compose.yaml', 'library.test.mjs', 'package.json', 'public', 'seed.mjs',
    'server.mjs', 'scripts', 'deploy')
staged = run('git', 'diff', '--cached', '--name-only', capture_output=True).stdout.splitlines()
if any(name.startswith(('data/', '.migration/', 'artifacts/', '.env')) or
       name.endswith(('.sqlite', '.key', '.pem')) for name in staged):
    raise SystemExit('Unexpected private file in the index; review before committing.')
if staged:
    run('git', 'commit', '-m', 'Publish prompt library with SQLite and TinyAuth deployment')
run('git', 'push', '-u', 'origin', 'main')
commit = run('git', 'rev-parse', 'HEAD', capture_output=True).stdout.strip()
print('Published commit:', commit)

# The old project's memory is outside the agent's writable roots too.
memory_marker = root / '.migration/tausik-recorded.json'
home_viewer = root.parent / 'home-viewer'
cli = home_viewer / '.tausik/tausik'
if cli.exists() and not memory_marker.exists():
    def remember(*args):
        subprocess.run([str(cli), *args], cwd=home_viewer, check=True)

    remember('memory', 'add', 'context', 'Промптотека опубликована отдельным проектом',
             'Подтверждено проверками 2026-12-12: https://prompts.ivmak.ru, исходники в '
             '/Users/ivmak/work/pet-projects/prompt-library, GitHub ivmakar/prompt-library, '
             '/opt/prompt-library на московском VPS; Node.js 24.24.0, SQLite в '
             'prompt-library_library, proxy_net, Caddy forward_auth существующего TinyAuth. '
             'Анонимные API-запросы закрыты; HTTP-тесты и публичная браузерная проверка '
             'CRUD/clipboard/reload/mobile прошли. Commit ' + commit + '. '
             'Backup Caddyfile.bak.prompt-library.20261211-211012; применены validate и reload.',
             '--task', 'prompt-library', '--provenance', 'observed')
    remember('decide', 'По указанию владельца Промптотека перенесена из home-viewer '
             'в самостоятельный каталог prompt-library; основной GitHub-репозиторий '
             'https://github.com/ivmakar/prompt-library. Локальный коммит явно разрешён.',
             '--task', 'prompt-library', '--rationale', 'Прямое указание владельца в треде публикации.')
    remember('memory', 'add', 'dead_end', 'Публикация Промптотеки: ограничения локальной песочницы',
             'В новой сессии SSH работает, прежний HOST_CONTEXT_HARD не повторился. '
             'Песочница запрещает kill старого PID, запись в .git/исходный каталог/базу TAUSIK '
             'и запуск Chromium MachPortRendezvousServer. Владелец остановил процесс и '
             'запустил браузерную проверку и завершение переноса из обычного терминала. '
             'Серверная выкладка и проверка HTTPS выполнены через SSH.',
             '--task', 'prompt-library', '--provenance', 'observed')
    remember('task', 'log', 'prompt-library',
             'Публикация завершена: prompts.ivmak.ru, GitHub ivmakar/prompt-library, commit ' + commit +
             '; HTTP/SQLite/restart/auth/public browser CRUD/clipboard/mobile passed. '
             'Исходный .git сохранён, прежний пустой target commit — refs/migration/target-initial. '
             'Сторонние изменения home-viewer и ru-server-manage сохранены.')
    remember('memory', 'search', 'Промптотека опубликована отдельным проектом')
    remember('decisions', '--task', 'prompt-library')
    memory_marker.write_text(json.dumps({'commit': commit, 'saved_and_read_back': True}) + '\n')
