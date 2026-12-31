Project: vezdepost (Postiz fork)
Document: project-overview

# Vezdepost — обзор проекта для агентов

Актуальные связи с Personal OS, Linear и очередь задач (10.09.2026):
[CONTROL_HUB.md](CONTROL_HUB.md). Датированные хвосты ниже — исторический срез.

Ориентировочная дока: что это за проект, где что лежит и какие решения уже
приняты. Прочитай перед любой работой над лендингом, продуктом или копирайтом.
Серверные операции — в [devops/README.md](devops/README.md) (runbooks) и
[server-scripts/](server-scripts/) (готовые скрипты).

---

## Что это

**Vezdepost** — открытый AI-developed форк [Postiz](https://github.com/gitroomhq/postiz-app)
(AGPL-3.0): планировщик постов в 30+ соцсетей и мессенджеров с фокусом на
российские платформы (добавлен мессенджер MAX от VK, интерфейс на русском,
хостинг в РФ). Один мейнтейнер (FedrBodr / Дмитрий Федоренко), большую часть
кода пишет Claude Code под его контролем.

- Продукт: https://app.vezdepost.ru (приложение), https://vezdepost.ru (лендинг)
- Репозиторий: https://github.com/FedrBodr/vezdepost — **публичный**, ничего
  секретного в коммиты и доки не класть
- Апстрим Postiz синхронизируется еженедельно

## Репозиторий

Монорепо Postiz (PNPM): `apps/backend` (NestJS API), `apps/orchestrator`
(Temporal jobs), `apps/frontend` (Vite React), `libraries/` (общий код) — см.
корневой CLAUDE.md. Специфика форка живёт в:

- `deploy/landing/index.html` — **весь лендинг vezdepost.ru одним файлом**
  (self-contained: инлайн CSS/JS, без сборки)
- `deploy/autodeploy.sh` + compose-файлы — прод-инфраструктура
- `docs/devops/`, `docs/server-scripts/` — runbooks и скрипты сервера
- `docs/superpowers/` — планы/спеки фич (например, MAX-провайдер)
- `docs/decisions.md` — решения с причинами и отвергнутыми вариантами

### Quick post API

`POST /posts/quick` создаёт по одному посту на каждый выбранный канал с
настройками сети по умолчанию. Тело:
`{ text, media: [{id, path}], integrationIds, schedule: {type: 'now'|'queue'|'date', date?} }`.
Ответ: `{ published: [{id, name}], failed: [{id, name, error}] }`.
Логика в `libraries/nestjs-libraries/src/quick-post/`; Telegram-ассистент
публикует через тот же сервис с creation method `API`. Спека:
`docs/superpowers/specs/2026-10-12-mobile-version-design.md`.

### Мобильная версия `/m`

Отдельный маршрут для телефонов (`apps/frontend/src/app/(app)/(mobile)/m`,
компоненты в `apps/frontend/src/components/mobile/`). Детект по user-agent
живёт в `apps/frontend/src/proxy.ts` и включается переменной
`MOBILE_ROUTE_ENABLED=true` (compose override; переключатель
`docs/server-scripts/35-toggle-mobile-route.sh on|off`). Cookie `vz-desktop=1`
отключает редирект для пользователя («Полная версия»). Планшеты и десктоп не
редиректятся. Спека: `docs/superpowers/specs/2026-10-12-mobile-version-design.md`.

Доработки 2026-12-29 (WOK-1015), спека
`docs/superpowers/specs/2026-12-29-mobile-polish-design.md`:

- **Черновик** лежит в `localStorage` телефона, ключ
  `vz-mobile-draft:<userId>:<orgId>`, до 30 дней (`mobile.draft.ts`). Состояние
  держит `MobileComposerProvider` на уровне оболочки `/m`, поэтому ответ на
  отправку дойдёт и при другой открытой вкладке. Метка `sending` ставится до
  запроса и остаётся, только если исход неизвестен (обрыв, 502, 504): серверной
  защиты от повтора нет. Выход из аккаунта черновик не стирает.
- **Прогресс закачки** — параметр `onUploadProgress` у общего `customFetch`: с
  ним запрос идёт через `xhr.fetch.ts`, без него всё как раньше. Путь годится
  только для отправки файла с ответом JSON. Причина: заголовки входа и разбор
  ответов остаются общими; Uppy и закачка кусками отвергнуты.
- **`alwaysAnswer`** у `customFetch`: отдать ответ, даже если приложение само
  показало окно оплаты (402, 406). Без него такой запрос не завершается никогда,
  на этом построены остальные экраны, поэтому общее поведение не меняли.
- **Вход без сессии** с телефона (`mobile.entry.ts`): приглашение — регистрация;
  на телефоне уже входили (`vz-returning`) — вход; `utm_*` или корень с чужого
  сайта — регистрация; остальное — вход. Причина: вернувшиеся попадали на
  регистрацию, а вести на вход всех нельзя из-за кнопок лендинга. В своих постах
  давать ссылку с `utm_source` или сразу на `/auth`.
- **Известный предел:** отмена в последние миллисекунды закачки или потеря
  ответа сервера оставляет файл в медиатеке без поста. Нужен ключ закачки от
  клиента и удаление по нему на сервере.

Экран «Пост» отправляет в `POST /posts/quick`; медиа грузится через
`/media/upload-simple` с клиентским сжатием картинок (>1.5 МБ или >2048 px →
JPEG 0.85, GIF не трогаем). Вкладка «Посты» (`/m/queue`) — одна лента:
сверху запланированные (`/posts/list?state=scheduled`, ближайший первым),
ниже прошедшие (`state=past`: PUBLISHED, ERROR и просроченные QUEUE, новые
первыми, по 20 штук, `use.mobile.history.tsx`) со статусом в строке
(Запланирован / Публикуется / Ошибка / Опубликован). Удалять
(`DELETE /posts/:group`) можно запланированные и упавшие; опубликованный ведёт
на `releaseURL`. Решение 2026-10-21: раньше были два блока «Очередь» и
«Опубликованные» — владелец счёл разделение лишним, а посты с ошибкой и
просроченные не попадали ни в один блок; вариант с переключателем вкладок
отвергнут. Web-манифест `/manifest.webmanifest`
(иконки `public/icons/vezdepost-*.png`) объявляет Share Target: Android
отправляет файлы POST-ом в `/m/share`, который заливает их в медиатеку и
редиректит на `/m?shared=<payload>`. Цели продукта: события
`mobile_channel_added` и `mobile_quick_post_sent` уходят в PostHog и в
`dataLayer` (для GTM/Метрики).

### Язык интерфейса (WOK-1015)

Язык выбирает `resolveProxyLanguage` в `apps/frontend/src/proxy.ts`. Рядом с
cookie `i18next` лежит `i18next-source`: `chosen` — человек выбрал язык
переключателем в приложении (`persistLanguageCookie`), `auto` — всё остальное.
Любое другое значение равно отсутствию отметки. Порядок: `chosen` → `?lang=` →
cookie → язык браузера (на телефоне английский становится русским).

Cookie без отметки осталась с прежних времён. `en` при английском браузере
поставил прокси по угадыванию, его один раз меняем на `ru`; язык, который прокси
не угадал бы, считаем выбором человека. `/oauth/authorize` давнюю cookie не
меняет и не помечает.

Решения 2026-12-29: переключить один раз на всех устройствах (владелец).
Отвергнуто: менять `en` у всех подряд — сбило бы сделанный выбор; отличать
новичков по `vp_first_touch` — у давних вошедших этой cookie нет. Спека:
`docs/superpowers/specs/2026-12-29-app-language-choice-design.md`.

### Видео с iPhone: MOV → MP4 (WOK-903)

`/media/upload-simple` (`/m`) и `/media/upload-server` (обычный редактор,
медиатека) принимают MOV при `STORAGE_PROVIDER=local`. Файл ложится в
`/uploads`, запись `Media` получает `status=processing`, существующий
`processMediaWorkflow` вызывает `LocalMediaProcessor`
(`libraries/nestjs-libraries/src/upload/local.media.processor.ts`), и ffmpeg в
процессе orchestrator делает MP4: H.264 до 1080p, AAC, faststart, поворот
применён к кадрам, HDR сведён в SDR, геометка удалена. Клиент опрашивает
`GET /media/:id/status` (`wait.for.media.ts`). Исходный MOV удаляется и после
успеха, и после ошибки; неудавшиеся ролики в медиатеке не показываются.

Состояние задания и очередь лежат в Redis (`mediaJob:<id>`, `mediaJobs`), право
кодировать — один замок `mediaEncodeLock` на все процессы, общий с Telegram
Stories (`upload/ffmpeg.ts`). Отдельного обработчика очереди нет: опрос
`checkMediaProcessing` запускает ролик, чья очередь подошла. Замок живёт 30
секунд без продления, поэтому после смерти orchestrator следующий опрос
запускает ролик заново, исходник при этом на месте. Второй обрыв подряд —
ошибка `INTERRUPTED` с просьбой загрузить ещё раз.

Продлить или снять замок может только его токен, одной Lua-командой. Кто потерял
замок, прекращает работу; убирать чужие ffmpeg (`removeAbandonedEncodes`) вправе
только держатель замка.

Отмена: крестик в полосе загрузки и «Отменить» в `/m` шлют
`POST /media/:id/cancel`: это снимает задание, останавливает ffmpeg (в пределах
двух секунд, после смерти процесса — до полуминуты) и удаляет запись и файлы,
даже если ролик успел стать готовым. Закрытая вкладка ничего не отменяет.

Пределы (`quicktime.constants.ts` и сам процессор): 500 МБ, 5 минут, таймаут
кодирования 20 минут, ожидание в очереди 20 минут, не больше 10 роликов в
очереди. На выходе не больше 30 кадров/с. Слишком тяжёлые ролики (кадр ×
частота × длина больше 4K60 на 2 минуты, то есть 4K30 на 4 минуты; кадры считаются по файлу, а
не по заголовку) получают
отказ `TOO_HEAVY` до очереди. Кодируется один ролик за раз, 2–2,5 ядра из 4,
`nice 19`. Коды ошибок (`TOO_LONG`, `INVALID`, …) лежат в
`Media.processingError`, русские тексты на фронтенде.

MOV по-прежнему не принимают: публичный API, MCP и виджет загрузки, Share
Target `/m/share`, ассистент в Telegram/MAX. Там отправитель не ждёт обработки.

Решения (2026-12-26): свой ffmpeg, потому что он уже есть в образе; RunPod и
перенос в R2 отвергнуты как платная инфраструктура, конвертация в браузере — как
медленная на телефоне, конвертация внутри запроса — потому что nginx рвёт
ответ через 60 секунд. Замок и состояние в Redis, а не в
памяти процесса: на проде один контейнер с одним orchestrator, но его память не
переживает выкатку, и ролик терялся. Очередь Temporal отвергнута: её
`maxConcurrent` действует на один процесс, а не на все. 30 кадров/с, а не 60:
вдвое меньше работы фильтрам и кодеру; порог веса — чтобы отказ приходил сразу,
а не через 20 минут.

### YouTube только для выбранных организаций (WOK-1022)

YouTube есть в `ENABLED_SOCIAL_INTEGRATIONS`, но подключить его могут только
организации из `YOUTUBE_ORG_IDS`. На проде незаданное значение превращается в
`none`: закрыто для всех. Пустое значение открывает YouTube всем, так работают
чужие установки. Правило живёт в провайдере (`isAvailableForOrg`), общий код
спрашивает его в `IntegrationManager.isSocialIntegrationAllowedForOrg`: старт в
вебе, публичном API и Enterprise, возврат от Google, выбор канала. Интерфейс
узнаёт закрытые сети из `GET /integrations/availability` и показывает
«Запросить». Уже подключённый канал публикует и после удаления из списка.

Ключи `YOUTUBE_*` — отдельный проект Google в режиме Personal, вход через Google
работает на `GOOGLE_*`. Порядок включения и команды: `deploy/README.md`,
раздел YouTube. Новый ролик по умолчанию «Private».

### Ассистент в мессенджерах (Telegram + MAX)

Общая логика в `libraries/nestjs-libraries/src/assistant/` (роутер, события,
транспорт); Telegram — адаптер в `telegram-assistant/`, MAX — `assistant/max.*`.
Привязки в таблице `TelegramAssistantLink` с колонкой `transport`
(`telegram` | `max`), уникальность по паре. Перед деплоем сборки с этой
колонкой прогнать `docs/server-scripts/36-preapply-assistant-transport.sql`
на копии прода. MAX-ассистент включается `MAX_ASSISTANT_TOKEN`
(`docs/server-scripts/37-configure-max-assistant.sh`) и именем
`MAX_ASSISTANT_BOT_NAME`; это отдельный бот от `MAX_TOKEN` (провайдер каналов
читает его `getUpdates`). Ссылка привязки: `POST /assistant/link/:transport`.
Ограничение первой версии: из MAX принимаются текст и фото; видео отклоняется
с подсказкой, пока не проверен URL скачивания видео на живом боте. Имя бота
`MAX_ASSISTANT_BOT_NAME` никогда не задаётся вручную: скрипт 37 берёт его из
`/me` и кладёт в `.env`; кнопка «Постить из MAX» показывается только когда
заданы и токен, и имя. Чеклист проверки на живом боте: диплинк
`https://max.ru/<bot>?start=<code>` приходит как `bot_started.payload` (иначе
пользователь шлёт `/start <code>` вручную); альбом из нескольких фото;
скачивание фото по `payload.url`; тост `answerOnCallback`; редактирование
панели.

### Токены и сессии (с 2026-12-10, WOK-883)

- Сессию выдаёт только `AuthChecker.signSessionJWT` (`libraries/helpers/src/auth/auth.service.ts`),
  проверяет только `verifySessionJWT`: свой ключ, производный от `JWT_SECRET`, метка
  `typ: 'session'`, `exp` 365 дней (как у cookie `auth`). `AuthMiddleware` другие JWT не принимает.
- Ссылки в письмах (отписка, сброс пароля, активация) — `signPurposeJWT(purpose, …)` /
  `verifyPurposeJWT`: у каждой цели свой производный ключ. Новый вид ссылки — новая цель,
  не `signJWT` и не сессионный токен.
- Решение: производные ключи, а не новые секреты в env и не таблица токенов — не нужна
  новая переменная в compose и миграция; одной метки в payload недостаточно, ключ разделяет
  виды токенов надёжнее.
- Cookie `auth` — `SameSite=Lax`; изменяющие запросы с cookie и чужим `Origin`/`Referer`
  получают 403 (`isCrossSiteCookieRequest` в `auth.middleware.ts`). Запросы с заголовком
  `auth`/API-ключом не затрагиваются.
- Удаление аккаунта требует JSON-тело с паролем (аккаунты без пароля вводят свою почту).

## Деплой и проверка изменений

- Ветка **prod** — продакшн. `git push` в prod = деплой: на сервере cron
  каждые **3 минуты** запускает `/root/postiz-app/deploy/autodeploy.sh`.
- Правка лендинга обычно live через 30–120 секунд после пуша. Проверка:
  ```sh
  curl -s https://vezdepost.ru | grep -q "<новый текст>" && echo LIVE
  ```
- Доступ на сервер: `ssh vezdepost` (alias). State-changing операции — только
  через скрипты из `docs/server-scripts/`, см. devops-доки.

### Что считать реально задеплоенным

Не считать deploy завершённым только потому, что `origin/prod`, серверный Git
HEAD или лендинг/страница приложения уже показывают новый commit. Для
production-кода обязательны все сигналы:

1. `/var/lib/vezdepost-deployed-rev` равен целевому commit;
2. `/var/log/vezdepost-autodeploy.log` содержит свежую строку `deploy finished`;
3. контейнер `postiz` пересоздан и имеет новое `StartedAt`;
4. внутри контейнера слушают порты backend/frontend/nginx: `3000`, `4200`,
   `5000`;
5. в Temporal task queue `main` зарегистрирован workflow poller.

HTTP 200 от `/launches` подтверждает только frontend: backend при этом может
возвращать 502. Полные команды и recovery-процедуры — в
[`devops/deployment.md`](devops/deployment.md) и
[`devops/diagnostics.md`](devops/diagnostics.md). Никогда не вставляй в чат или
логи полный `Cookie`, `Authorization`, `auth`, JWT, OAuth/session token или
секрет; заменяй значение на `<redacted>`.

### Ops-алерты владельцу в Telegram

Cron раз в 5 минут запускает `docs/server-scripts/ops-alerts.sh` из
задеплоенного checkout. Скрипт пишет через бота ассистента
(`TELEGRAM_ASSISTANT_TOKEN`) в Telegram, привязанный к суперадмину в
ассистенте, или во все чаты из `OPS_ALERT_CHAT_ID` из `.env` (один id или
список через запятую; окно сдвигается, если доставлено хотя бы в один чат). В сообщении: отвалившиеся
каналы (`refreshNeeded`), ошибки публикации, посты, зависшие в `QUEUE` дольше
15 минут, `Refresh failed for` из логов, рестарты от watchdog, падение
контейнера вне деплоя, новые регистрации. Если событий нет, скрипт молчит.
Установка: `ssh vezdepost 'bash /root/postiz-app/docs/server-scripts/33-install-ops-alerts.sh'`,
лог: `/var/log/vezdepost-ops-alerts.log`, состояние:
`/var/lib/vezdepost-ops-alerts/`. Тест: `bash docs/server-scripts/ops-alerts.spec.sh`.

Серверные алерты `deploy/check-alerts.sh` (бот `TELEGRAM_TOKEN`) и off-box
watchdog `.github/workflows/vezdepost-uptime-watchdog.yml` (secret
`TELEGRAM_ALERT_CHAT_ID`) тоже принимают список chat id через запятую.
Добавить получателя во все серверные списки:
`docs/server-scripts/49-add-alert-recipient.sh <chat_id>`, затем `--test`.
Список chat id в `.env` пишется только в кавычках (`"111,222"`): `check-alerts.sh` делает `source .env`.
Получатель должен нажать Start у обоих ботов (`vezde_post_bot` и
`fedrbodr_postiz_bot`), иначе Telegram ответит `chat not found`.

## Лендинг vezdepost.ru

Один файл `deploy/landing/index.html`. Тёмная тема, CSS-переменные в `:root`
(`--accent1` фиолетовый, `--accent2` бирюза), секции чередуются `section` /
`section.alt`. Структура: hero → #preview (CSS-мокап календаря) → #steps →
#platforms → #pricing → #faq → #services → final CTA → footer. Отдельные
страницы: `/privacy/`, `/terms/`, `/na-vashih-serverah/`.

### Аналитика

- GTM: `GTM-5JNQTLP2` (head + noscript)
- Яндекс Метрика счётчик `110559699`, цели шлются кликовым слушателем внизу
  файла: `cta_app_click` (app.vezdepost.ru), `github_click`
  (github.com/FedrBodr), `services_click` (t.me/FedrBodr внутри #services),
  `tg_footer_click` (t.me/FedrBodr вне #services, т.е. футер).
  Новая конверсия = новая ветка в этом слушателе + цель в интерфейсе Метрики.
- Google Analytics 4: ресурс «Vezdepost (vezdepost.ru)» (property 558479479,
  аккаунт AhMiranami 408932779), поток `G-NG6Q7F0Z9N`. Тег gtag.js — прямо в
  head лендинга и в `GTM_HEAD` генератора блога (не через GTM — так он в репо и
  под тестом). Тот же кликовый слушатель шлёт одноимённые события GA4
  (`gtag('event', goal, {link_url})`), `language_switch` — с параметром
  `language`. Хранение данных — 14 мес. Ключевое событие — `cta_app_click`
  (отмечено 2026-10-21; новое событие можно отметить в Admin → Events только
  после того, как оно появится в списке, до 24 ч).
  Приложение app.vezdepost.ru шлёт в тот же поток: `GoogleAnalyticsComponent`
  в `apps/frontend/src/components/layout/gtm.component.tsx`, ID — runtime-env
  `GOOGLE_ANALYTICS_ID` (литерал в `docker-compose.override.yaml`). Контейнер
  GTM-5JNQTLP2 (его тоже грузит приложение через `/g.js`) принадлежит другому
  Google-аккаунту, поэтому GA4 подключён не через GTM.
- Search Console: основной ресурс `sc-domain:vezdepost.ru` (владелец — другой
  Google-аккаунт; сервис-аккаунт — Full user). Для связки с GA4 добавлен
  ресурс `https://vezdepost.ru/` (URL-prefix), подтверждён через тег GA4 —
  **не удалять gtag с главной**, иначе подтверждение слетит. GA4 ↔ GSC связаны,
  в отчётах GA4 опубликованы коллекции Life cycle и Search Console.

### Атрибуция пользователей (WOK-523)

Метрика и PostHog не видят посетителей с блокировщиками, а поисковые фразы в
Метрике скрыты. Поэтому источник регистрации хранится у нас:

- **First-touch cookie** `vp_first_touch` на `.vezdepost.ru`, 180 дней,
  пишется один раз: на лендинге — inline-скрипт в `deploy/landing/index.html`,
  в приложении — серверно в Next proxy (`apps/frontend/src/proxy.ts`, по HTTP
  Referer, блокировщики не мешают). Формат и парсер —
  `libraries/helpers/src/utils/first.touch.ts`.
- При регистрации (email и OAuth: Google, VK и т.д.) бэкенд копирует cookie в
  `User.signupSource` (JSON: `src`, `ref`, `path`, `utm`, `at`). У
  пользователей, зарегистрированных до 2026-10-02, поле пустое.
- Отчёт: `ssh vezdepost 'bash -s' < docs/server-scripts/28-signup-sources.sh`.
- **Access-лог Caddy** (JSON, с Referer и User-Agent, Cookie/Authorization
  редактируются): `/data/access-logs/access.log` в контейнере `caddy`
  (volume `caddy-data`), ротация 50 MiB × 20, хранение 30 дней. Поиск:
  `ssh vezdepost "docker exec caddy sh -c 'grep -h <IP> /data/access-logs/*'"`.
- **Изменения `deploy/Caddyfile` автодеплой не применяет**: файл смонтирован
  одиночным bind mount, после `git reset` контейнер видит старый inode
  (`--watch` не помогает). После деплоя такого коммита:
  `ssh vezdepost 'bash -s' < docs/server-scripts/29-apply-caddyfile.sh`.
- **Поисковые запросы** — только в Search Console (сервисный аккаунт из
  `~/.config/fedrbodr/gsc-sa.json` должен иметь доступ к ресурсу vezdepost.ru)
  и Яндекс Вебмастере (`~/.config/fedrbodr/yandex-webmaster.token`).

**UTM для собственных ссылок** (без них переход считается «прямым»):

| Где ссылка | URL |
|---|---|
| LinkedIn, профиль | `https://vezdepost.ru/?utm_source=linkedin&utm_medium=social&utm_campaign=profile` |
| LinkedIn, посты | `https://vezdepost.ru/?utm_source=linkedin&utm_medium=social&utm_campaign=post` |
| VK | `https://vezdepost.ru/?utm_source=vk&utm_medium=social&utm_campaign=profile` |
| spros.work | `https://vezdepost.ru/?utm_source=spros&utm_medium=referral&utm_campaign=profile` |
| Telegram (канал/профиль) | `https://vezdepost.ru/?utm_source=telegram&utm_medium=social&utm_campaign=profile` |
| fedrbodr.com | `https://vezdepost.ru/?utm_source=fedrbodr&utm_medium=referral&utm_campaign=site` |
| GitHub README | `https://vezdepost.ru/?utm_source=github&utm_medium=referral&utm_campaign=readme` |

Для разовой публикации меняй `utm_campaign` (например `post-2026-10-belovo`).

### Тон и принятые копирайт-решения (не откатывать молча)

- **Слово «зарплата» на лендинге не используем** — жена мейнтейнера отметила,
  что «серверы + 1 зарплата» пугает. Формула: «сейчас бесплатно; подписка,
  если понадобится, покроет только серверы — без инвесторов и наценки».
- Оплата времени мейнтейнера упоминается только в FAQ «Это правда бесплатно?»
  с ориентиром «рыночная зарплата **founding engineer**» (не Lead, не CTO —
  обсуждалось и выбрано осознанно 2026-07-10).
- Про ИИ пишем «под контролем **опытного инженера-практика**».
- Общий тон — скромный и честный («это не бизнес, а открытый проект»),
  обещания проверяемые.

### Секция услуг (#services)

Анонс платной услуги «Личный контент-конвейер на ваших серверах» (с 2026-12-30):
заголовок, строка с ценами установки и поддержки, кнопка «Условия и цены» на
страницу `/na-vashih-serverah/`. Шаги под ценой перечисляют только то, что
входит в установку (сервер, до пяти каналов и страниц в Telegram, MAX и
ВКонтакте, публикация), и отдельно платную поддержку. Строка под шагами:
ИИ-агенты и зарубежные площадки обсуждаются отдельно. Почему так: шаги стоят
прямо под ценой и читаются как её состав, поэтому в них нет ничего сверх
решений владельца (тест «lists … only what the price covers»). Кнопки связи:
Telegram https://t.me/FedrBodr и MAX; оба клика внутри #services → цель
`services_click`. До 2026-12-30 блок назывался «Vezdepost на ваших серверах —
под ключ» и был без цен (с 2026-10-27; до того — «MVP и кастомные решения — до
7 дней»).

### Страница /na-vashih-serverah/ (с 2026-12-30)

`deploy/landing/na-vashih-serverah/index.html` — установка Vezdepost на сервер
клиента и поддержка, с ценами. Каркас и скрипт языков — как у `/terms/`
(`#install-i18n`, `window.__installI18n`); GTM, GA4, first-touch cookie и
обработчик целей (`#install-goals`) повторяют главную. Кнопки «Написать в
Telegram» и «Написать в MAX» — те же ссылки, что в `#services`, клик шлёт
`services_click`.

Цены утвердил владелец 30.12.2026, менять только по его решению:

- установка — от 90 000 ₽ разово: сервер клиента, адрес и HTTPS, до пяти
  каналов и страниц в Telegram, MAX и ВКонтакте; аренда сервера в цену не входит;
- поддержка (обновления, правки, наблюдение за серверами) — от 10 000 ₽ в месяц;
- приоритетная поддержка — ровно 100 000 ₽ в месяц: примерно треть времени
  разработчиков на доработки клиента, менеджер, на вопросы отвечает живой человек;
- зарубежные площадки — по договорённости.

Те же суммы стоят в `#services` главной и в `llms.txt`; эталон — `INSTALL_PRICES`
в `deploy/landing/index.spec.ts` («client server install page»). Другая сумма в
блоке цен роняет тест.

Решения и причины:

- **Отдельная страница, а не расширение `#services`.** У страницы свой адрес для
  постов и переписки, а на главной рядом с «облако 0 ₽» цены услуги читались бы
  как цена сервиса. Статья в блоге отвергнута: блог — гайды под поисковые запросы.
- **Из площадок названы только Telegram, MAX и ВКонтакте** — решение владельца.
  Остальные идут как «зарубежные площадки»; тест не пускает их названия в текст,
  заголовок, мета-теги и оба словаря страницы, в анонс и в строки `llms.txt`.
- **Обновления и наблюдение за сервером — это поддержка, а не установка.** В
  заголовке, описании для поиска, первом абзаце и анонсе они названы отдельно, с
  ценой поддержки. Резервные копии и разбор обращений вне очереди не обещаем:
  владелец их не называл.
- **Про облако — «сейчас бесплатно»**, не «купите подписку»: оплата в облаке не
  включена. `/terms/` и `#pricing` не менялись, на странице сказано, что её цены
  к облаку не относятся.
- **Настройка ИИ-агентов в цену не входит**, срок установки не называем, порядок
  оплаты — «согласуем до начала работ»: владелец их не назначал.
- **Цель `services_click` переиспользована**: вопрос тот же — сколько людей
  нажали «написать», новая цель в Метрике и GA4 не нужна.
- **Конкуренты — SMMplanner, SmmBox, Postiz**: их цены уже сверяются для блога.
  Цены взяты с официальных сайтов 30.12.2026, дата стоит на странице и в
  `COMPETITORS_CHECKED` теста. У всех трёх — цена при оплате за один месяц
  (при оплате за год у каждого дешевле), основание подписано на странице. Правишь цены конкурентов — сверь заново и обнови
  дату в обоих языках. Про чужой сервер пишем только «варианта на сайте нет».
- Адрес в `sitemap.xml` (сборка блога его сохраняет) и строка в `llms.txt`.

### Реквизиты продавца (с 2026-12-29)

Все публичные реквизиты — ИП Федоренко Дмитрий Александрович (ИНН 772373964340,
ОГРНИП 326774600702237), адрес «г. Москва» / «Moscow», телефон
+7 (926) 580-33-41, Telegram @FedrBodr. Почему: владелец решил оформить
Вездепост на своё ИП, эквайринг — в Т-Банке, а реквизиты на сайте должны
совпадать с продавцом. С 2026-12-09 по 2026-12-29 стояли реквизиты другого ИП;
их убрали отовсюду, кроме исторических docs/superpowers.

- Адрес — только город, без улицы и дома: домашний адрес не публикуем.
- Где живут: подвал и i18n-словари (`footer.legal`/`footer.body`,
  `intro.operator`, `contacts.body`) в `deploy/landing/index.html`,
  `privacy/index.html`, `terms/index.html`; строка «Продавец» в
  `deploy/landing/llms.txt`; `LEGAL_CONTACTS` (телефон и Telegram) и
  `LOCALES.ru.legal` / `LOCALES.en.legal` (ИП, ИНН, ОГРНИП, город) в
  `deploy/blog/build.mjs` (после правки — `node deploy/blog/build.mjs`);
  `LEGAL_REQUISITES` в `docker-compose.override.yaml` (подвал приложения).
- В английских версиях имя дано как «D. A. Fedorenko».
- `deploy/landing/index.spec.ts` («public seller requisites») держит эталон и
  белый список: другой ИНН, ОГРНИП, телефон, аккаунт Telegram, область или улица
  на любой странице роняют тест. Списка прежних реквизитов нет намеренно: он
  хранил бы чужие данные в репозитории. Строку в compose проверяет
  `deploy/production-config.spec.ts`.

### Публичная оферта /terms/ (с 2026-12-29)

`/terms/` — публичная оферта и условия использования. Цен в ней нет: оплата не
включена, цены опубликуем до её запуска и предупредим заранее. Почему без цен:
владелец их не утвердил, а банку нужны реквизиты, порядок оплаты и возврат.

- Приём платежей — АО «ТБанк» (на платёжной странице бренд «Т-Банк»).
- Не обещаем: срок предупреждения в днях, льготу ранним пользователям. Не
  указываем: налоговый режим и НДС. Меняется только по решению владельца.
- Дата действия стоит на странице и в `sitemap.xml` (`EFFECTIVE` в
  `index.spec.ts`): правишь условия — обнови её везде.

## Блог vezdepost.ru/blog/

SEO-гайды под реальные запросы (исследование и частотности Wordstat —
[content/blog-keyword-research.md](content/blog-keyword-research.md)).

- Исходники статей: `deploy/blog/articles/<slug>.html` — JSON-метаданные в
  первом комментарии (`title`, `h1`, `description`, `published`, `updated`,
  `lead`, `card`, необязательные `order`, `related`) + тело статьи. У каждого
  `<h2>` обязателен `id` — из них собирается оглавление.
- Сборка: `node deploy/blog/build.mjs` пишет `deploy/landing/blog/**/index.html`,
  индекс блога и **обновляет `deploy/landing/sitemap.xml`**. Результат
  коммитится; `deploy/blog/build.spec.ts` падает, если сборка устарела, sitemap
  неполный или есть битые внутренние ссылки.
- В pull request это проверяет `.github/workflows/tests.yml`: `build.mjs --check`
  и весь vitest. Исключённые тесты перечислены там же с причиной.
- Исходники лежат вне `deploy/landing`, поэтому Caddy их не раздаёт.
- Общие `deploy/landing/blog/blog.css` / `blog.js` (first-touch cookie с
  `path=/blog/...` и те же цели Метрики, что на лендинге; GTM — инлайн в head).
- Меню блога — копия меню лендинга (`LOCALES` и `head` в `build.mjs`): тот же
  состав и порядок, якоря через `/#…`; новый пункт на лендинге = новый пункт в
  сборщике (сверяет `build.spec.ts`). Решение 2026-12-27: короткое меню из трёх
  пунктов отвергнуто — при переходе шапка перестраивалась и сайт казался
  сломанным. Уже 1060px и лендинг, и блог показывают только «Платформы, Цены,
  Блог» (`.nav-wide` скрыт): полное меню не помещается в строку. Гамбургер
  отвергнут: лишний код ради ссылок на ту же страницу.
  До 720px эти три пункта стоят второй строкой шапки (решение владельца
  2026-12-29, раньше меню на телефоне не было): тот же `<nav>`, перенесённый
  через `flex-wrap`, а не второе меню — пункты не разойдутся. До 480px кнопка
  подписана «Открыть»: полная подпись переносилась на две строки, «Приложение»
  не помещается на 320px.
  Плавная прокрутка лендинга включается после `load`, чтобы `/#pricing` из блога
  открывался сразу на разделе.
- Английский блог (с 2026-12-28): `/blog/en/<slug>/`, исходники
  `deploy/blog/articles/en/*.html`, поле `translationOf` — slug русской статьи.
  Новая русская статья без перевода не собирается: иначе переключатель RU / EN
  вёл бы в 404. Правишь факты в русской — правь и перевод. Почему `/blog/en/`,
  а не `/en/blog/`: у лендинга нет страницы `/en/`, языки он меняет на месте.
  Из блога на главную язык переносит `blog.js` (localStorage `vezdepost-language`).
  В приложение (`?lang=`) уходит только нажатие RU/EN: ключ
  `vezdepost-language-choice`, его пишут кнопки лендинга, `/privacy/`, `/terms/`
  и переключатель блога. Причина: язык прочитанной статьи — не выбор языка.
- Правило контента: только проверяемые факты о продукте (нет ОК/Дзена, нет
  импорта истории TG→MAX, нет «зеркала»); цены конкурентов не публикуем без
  проверки. Даты `updated` обновлять при правке фактов — правила MAX меняются.
- После деплоя новых статей: `node deploy/blog/indexnow.mjs` (без аргументов —
  все URL из sitemap, или конкретные URL аргументами) — уведомляет Яндекс и Bing
  по IndexNow. Ключ публичный: `deploy/landing/<KEY>.txt`, KEY — в скрипте.
  Дополнительно можно отправить URL на переобход в Яндекс Вебмастере.
- `deploy/landing/llms.txt` — описание сервиса для ИИ-поисковиков (ChatGPT и
  др.). Новая статья = новая строка в разделе «Гайды» (тест в
  `deploy/blog/build.spec.ts` проверяет, что там есть все статьи). Факты — только
  то, что реально включено в облаке (`ENABLED_SOCIAL_INTEGRATIONS`).
  Решение (2026-10-21): с 18.10 приходят регистрации с `utm_source=chatgpt.com`
  без каких-либо действий с нашей стороны; вероятная причина — IndexNow → индекс
  Bing, на который опирается поиск ChatGPT. llms.txt добавлен, чтобы ИИ описывал
  сервис точно (лендинг обещает 30+ платформ, а в облаке включено 6).

## Почта и онбординг новичков

Почта — Unisender Go по SMTP (nodemailer). Включается скриптом
`docs/server-scripts/39-configure-email.sh` (пишет EMAIL_PROVIDER, логин,
пароль, адреса From/Reply-To в серверный `.env`); хост, порт, имя отправителя
«Дмитрий из Vezdepost» и `EMAIL_ACTIVATION_DISABLED=true` — литералы в
`docker-compose.override.yaml`. Активация по почте выключена намеренно: лишний
шаг теряет новичков.

Каждому новому пользователю стартует Temporal `onboardingWorkflow`
(`onboarding_<userId>`): приветствие через 10 минут, напоминания на 1-й и 3-й
день без каналов, «первый пост» через день после первого канала; цепочка
останавливается на первом посте или отписке (`User.sendOnboardingEmails`).
Тексты — `libraries/nestjs-libraries/src/onboarding/onboarding.emails.ts`.
Привязавшим бота-ассистента то же уходит в Telegram/MAX. Модалка онбординга:
каналы → «Готово» (шаг с MCP-агентами и видео Postiz убран). Решения и причины —
`docs/superpowers/specs/2026-10-21-onboarding-activation-design.md`.

## Текущие хвосты (на 2026-07-11)

- Бэкапы Postgres на сервере ещё не настроены.
- Оптимизация Dockerfile (pnpm fetch) — запланирована, не сделана.
