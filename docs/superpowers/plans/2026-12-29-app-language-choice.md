# Язык приложения: план

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Шаги отмечать `- [ ]`.

**Goal:** один раз переключить давний угаданный английский на русский и передавать в приложение только явный выбор языка.

**Architecture:** рядом с `i18next` живёт cookie `i18next-source` (`chosen` | `auto`). Решение принимает `resolveProxyLanguage` в прокси, выбор помечает `persistLanguageCookie`. Лендинг и блог хранят явный выбор отдельным ключом.

**Spec:** `docs/superpowers/specs/2026-12-29-app-language-choice-design.md`

## Global Constraints

- Cookie `i18next-source`, год, `SameSite=Lax`, `Path=/`; годны только `chosen` и `auto`.
- Ключ лендинга `vezdepost-language-choice`; старый `vezdepost-language` остаётся для показа лендинга.
- Не трогать `auth/return.url.component.tsx` и `integrations.controller.ts`.

## Review Focus

- Отметка с мусорным значением: как будто её нет (Task 1).
- `/launches?lang=en` в адресе после выбора русского в приложении: остаётся русский (Task 1).
- Новый человек сначала попал на `/oauth/authorize`: угаданный английский позже не меняем (Task 1).
- Перенаправление не ставит отметку без языка (Task 1).
- Хранилище браузера недоступно: ссылки лендинга и блога работают (Task 2).

### Task 1: Отметка источника и порядок выбора языка

**Files:** `libraries/react-shared-libraries/src/translation/i18n.config.ts`, `language.cookie.ts`, `language.contract.spec.ts`; `apps/frontend/src/proxy.ts`, `proxy.localization.spec.ts`, `proxy.mobile.spec.ts`; `components/layout/language.component.spec.tsx`.

**Interfaces:** `languageSourceCookieName = 'i18next-source'`; `resolveProxyLanguage(cookieLanguage, acceptLanguageHeader, { phone, requested, source, keepUnmarked }): { language: string; source?: 'chosen' | 'auto' }` — `source` пуст, когда давнюю cookie на `/oauth/authorize` не помечаем.

- [ ] Тесты: таблица из раздела 2 спеки через `proxy()`; второй заход; `/?lang=` → `/launches?lang=`; переключатель пишет `chosen`. Прогон → FAIL.
- [ ] Код, прогон → PASS, коммит.

### Task 2: Лендинг и блог

**Files:** `deploy/landing/index.html`, `privacy/index.html`, `terms/index.html`, `blog/blog.js`, `index.spec.ts`; `deploy/blog/build.spec.ts`.

- [ ] Тесты: старый ключ в ссылку не попадает; кнопка на главной, в `/privacy/`, `/terms/` и RU/EN в блоге пишет новый ключ; ссылка блога получает `?lang=` только после выбора; недоступное хранилище. Прогон → FAIL.
- [ ] Код, прогон → PASS, коммит.

### Task 3: Регистрация при `code` без `provider`

**Files:** `components/auth/register.tsx`, новый `register.code.spec.tsx`.

- [ ] Тест: `?code=1` показывает форму; `?code=1&provider=GOOGLE` по-прежнему ждёт службу. Прогон → FAIL.
- [ ] Условие `!provider`, прогон → PASS, коммит.

### Task 4: Проверка

- [ ] `docs/PROJECT.md`: правила языка. Полный прогон, сборка фронтенда, запуск собранного фронтенда и проверка адресов, запрос в `prod`.
