#!/bin/sh
# Run on the Moscow VPS after the app is healthy. Preserve the bind-mounted inode.
set -eu
cd /opt/prompt-library
python3 - <<'PY'
from datetime import datetime, timezone
from pathlib import Path
import hashlib
import json
import subprocess

config = Path('/opt/proxy/Caddyfile')
snippet = Path('Caddyfile.snippet').read_text().strip() + '\n'
original = config.read_bytes()
if b'prompts.ivmak.ru' in original:
    if snippet.strip() not in original.decode():
        raise SystemExit('Existing prompts vhost differs; review before changing it.')
    print('The exact vhost is already present; no change needed.')
    raise SystemExit(0)
stamp = datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')
backup = config.with_name('Caddyfile.bak.prompt-library.' + stamp)
backup.write_bytes(original)
backup.chmod(0o600)
if config.read_bytes() != original:
    raise SystemExit('Caddyfile changed during preparation; retry after reviewing.')
config.write_bytes(original.rstrip() + b'\n\n' + snippet.encode())
try:
    for action in ['validate', 'reload']:
        subprocess.run(['docker', 'exec', 'proxy-caddy-1', 'caddy', action,
                        '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile'], check=True)
except BaseException:
    config.write_bytes(original)
    subprocess.run(['docker', 'exec', 'proxy-caddy-1', 'caddy', 'validate',
                    '--config', '/etc/caddy/Caddyfile'], check=True)
    subprocess.run(['docker', 'exec', 'proxy-caddy-1', 'caddy', 'reload',
                    '--config', '/etc/caddy/Caddyfile'], check=True)
    raise
Path('deploy').mkdir(exist_ok=True)
Path('deploy/caddy-change.json').write_text(json.dumps({
    'applied_at_utc': stamp, 'backup': str(backup),
    'before_sha256': hashlib.sha256(original).hexdigest(),
    'after_sha256': hashlib.sha256(config.read_bytes()).hexdigest(),
    'vhost_sha256': hashlib.sha256(snippet.encode()).hexdigest(),
    'validation': 'passed', 'reload': 'passed',
    'change': 'Added only the prompts.ivmak.ru vhost from Caddyfile.snippet'
}, indent=2) + '\n')
print('Applied prompts.ivmak.ru; backup:', backup)
PY
