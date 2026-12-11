# Проверки выкладки 2026-12-12 (MSK)

- SSH к `root@185.255.133.201` работает в новой сессии, прежние `tausik_memory_preflight` и `HOST_CONTEXT_HARD` не повторились.
- Источник: отдельный Git в `home-viewer/prompt-library`, без коммитов. Целевой Git имел только пустой `c2e3ab5`. Обе метаданные сохранены в игнорируемом `.migration/`; физический перенос `.git` завершает `scripts/finish-migration.py` из терминала владельца.
- Владелец остановил локальный процесс Node.js PID 6123 после запрета `kill` в песочнице; отсутствие открытых SQLite-файлов проверено через `lsof` перед копированием. SQLite integrity_check — `ok`; перенесены 4 задачи, 6 промптов.
- `node --test` локально на Node.js 24.14.0: 1 passed, 0 failed. В контейнере на VPS, Node.js 24.24.0: 1 passed, 0 failed. Проверены HTTP CRUD, пробелы/переносы, чужой Origin, пустые значения, конфликт ревизий, сохранность после перезапуска и ограничения удаления.
- DNS A: `185.255.133.201`; AAAA отсутствует.
- Контейнер `prompt-library-app-1` healthy, в `proxy_net`, без опубликованных портов. Проверено через Docker inspect. База в `prompt-library_library`, существующие данные импортированы до первого старта.
- Изменение общего Caddyfile: только точный блок `Caddyfile.snippet`. Backup `/opt/proxy/Caddyfile.bak.prompt-library.20261211-211012`, `caddy validate` = valid, `caddy reload` = success. Контрольные суммы — `caddy-change.json`.
- TinyAuth v5 использует существующий вход `auth-home.ivmak.ru`; его конфигурация и учётные данные не изменялись. Анонимные GET `/`, GET `/api/library`, POST `/api/tasks`, PUT `/api/tasks/999999`, DELETE `/api/prompts/999999` с API-клиентом возвращают 401, библиотеку не выдают. С браузерным User-Agent GET `/` и GET `/api/library` возвращают 307 на существующий login. Такое различие браузера и API соответствует [документации заголовков TinyAuth](https://tinyauth.app/docs/reference/headers/).
- HTTPS проверен системным TLS-клиентом, без отключения проверки сертификата.
- Контрольная сумма ответа production `/api/library` совпала до и после `docker compose restart app`. Подробности — `runtime-checks.json`.
- После reload проверены соседние адреса: auth-home = 200, home = 401 без входа, kapi `/` = 404, camp = 200. Их конфигурация не менялась.
- Браузерная проверка в песочнице блокируется macOS (`MachPortRendezvousServer: Permission denied`); Paradev сообщает `Not logged in`. Владелец запускает `node scripts/verify-browser.mjs --public` вне песочницы. Успешный запуск создаёт `browser-checks.json` с результатами локальной и публичной проверок, включая создание/редактирование, сравнение реального буфера обмена, обновление страницы и мобильные ширины 390/320 px. Пока этот файл отсутствует, эти проверки не подтверждены.
- Базы, `.env`, ключи, browser storage, screenshots и backup не публикуются в Git.
