Project: vezdepost
Document: spec

# Отключаем GA и PostHog, Метрика напрямую

Статус: одобрена постановкой задачи WOK-1093 (31.12.2026). Размер: средняя.

## Зачем

Google Analytics и PostHog больше не нужны, остаётся Яндекс Метрика. Сейчас она
загружается только из контейнера GTM, поэтому вместе с GTM пропала бы и она.

## Что должно получиться

1. Лендинг, `/na-vashih-serverah/`, блог (ru, en) и приложение (включая `/auth`
   и `/m`) не обращаются к `google-analytics.com`, `analytics.google.com`,
   `googletagmanager.com`, `doubleclick`, `posthog.com`.
2. На этих же страницах `mc.yandex.ru/metrika/tag.js?id=110559699` загружается
   ровно один раз, параметры `init` те же, что были в контейнере: `ssr`,
   `webvisor`, `clickmap`, `ecommerce: 'dataLayer'`, `referrer`, `url`,
   `accurateTrackBounce`, `trackLinks`. Данные о пользователе не передаём.
   На `/privacy/` и `/terms/` счётчика не было и нет.
3. Цели Метрики на лендинге и в блоге работают как раньше.
4. Всё применяется слиянием одного PR: оставшиеся в `.env` сервера и в GitHub
   `NEXT_PUBLIC_POSTHOG_KEY/HOST`, `GOOGLE_ANALYTICS_ID`, `NEXT_PUBLIC_GTM_ID`
   ни на что не влияют.
5. Вызовы `usePostHog`, `useFireEvents`, `TrialTracker` не падают.
6. `/privacy/` на двух языках называет Метрику и Вебвизор.

## Решения

- **ID счётчика в приложении — runtime-переменная `YANDEX_METRIKA_ID`**,
  значение записано в `docker-compose.override.yaml`, как раньше
  `GOOGLE_ANALYTICS_ID`. Отвергнуто: записать ID в код — тогда чужие установки
  Vezdepost слали бы данные в наш счётчик.
- **`posthog.init` убираем из кода** (`PHProvider`), а не только ключ из
  окружения: иначе забытая переменная включит его снова. `usePostHog` без
  провайдера отдаёт неинициализированный клиент, его методы ничего не
  отправляют, поэтому вызовы и их тесты не трогаем — меньше расхождений с Postiz.
- **`gtm.component.tsx` остаётся ради `TrialTracker`**, компоненты GTM и GA4 из
  него удаляем. `fetch-gtm.mjs` — файл upstream, без переменной он ничего не
  скачивает; переменную убираем из `Dockerfile.vezdepost`, workflow и compose.
- **Телеметрия Mastra**: `@mastra/core` содержит отправку в PostHog своих
  авторов. Наш код её не запускает; на случай обновлений ставим
  `MASTRA_TELEMETRY_DISABLED: '1'` в compose.

## Не трогаем

Вход через Google, накопленные данные и аккаунты GA4 и PostHog, first-touch
cookie, события `dataLayer` в `/m`.

## Шаги

1. Падающие тесты: `deploy/analytics.spec.ts` (страницы и настройки выкатки),
   `metrika.component.spec.tsx`, `use.fire.events` с настоящим `posthog-js`.
2. Лендинг, `/na-vashih-serverah/`, `blog.js`, `build.mjs`; пересборка блога.
3. Приложение: `MetrikaComponent`, `layout.tsx`, удаление `PHProvider`.
4. Выкатка: compose, `Dockerfile.vezdepost`, workflow, `.env.example`.
5. `/privacy/`, `docs/PROJECT.md`, `docs/devops/deployment.md`,
   `deploy/README.md`; удалить `docs/server-scripts/14-configure-posthog*`.
6. Полный прогон тестов и сборка; проверка сетевых запросов в браузере.

## Откат

Отменить merge-коммит в `prod` (revert). Переменные на сервере и в GitHub мы не
меняли, поэтому прежнее поведение вернётся целиком.
