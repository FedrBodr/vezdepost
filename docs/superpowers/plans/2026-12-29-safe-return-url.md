Project: vezdepost
Document: implementation-plan

# Безопасный адрес возврата после входа (WOK-1017) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `returnUrl` в ссылке на вход не может увести с нашего сайта или выполнить код.

**Architecture:** Переносим коммит авторов Postiz `9a8895983` дословно: проверка в `return.url.component.tsx` при записи и при чтении. Своего кода, кроме тестов, нет.

**Tech Stack:** Next.js 16, vitest 3 (jsdom через `// @vitest-environment jsdom`), @testing-library/react.

**Spec:** `docs/superpowers/specs/2026-12-29-safe-return-url-design.md`

## Global Constraints

- Спека одобрена владельцем 29.12.2026. Слияние в `prod` — только после отдельного «да».
- `return.url.component.tsx` после правки совпадает с версией авторов байт в байт.
- Ветка `fix/return-address` от свежего `origin/prod`. Спека и план — отдельным коммитом.
- Не трогать `proxy.ts`, `components/auth/login.tsx`, `/m/share/route.ts`: их правит WOK-1015.
- Только pnpm.

## Review Focus

1. Вход из ChatGPT: адрес экрана согласия с закодированным `redirect_uri` возвращается без изменений — задача 1, `returns to the stored page`.
2. Вход через Google: возврат на `/auth?code=…` без `returnUrl` не стирает запомненное — `keeps the page through a sign-in service`.
3. Значение, сохранённое до выкладки, не срабатывает — `ignores an unsupported stored value` и вторая таблица обходов.

---

### Task 1: Перенести правку авторов

**Files:**
- Modify: `apps/frontend/src/app/(app)/auth/return.url.component.tsx`
- Test: `apps/frontend/src/app/(app)/auth/return.url.component.spec.tsx`

**Interfaces:**
- Produces: `useReturnUrl().getAndClear(): string | null` — полный адрес нашего домена или `null`

- [ ] **Step 1: Падающий тест.** Рендерить настоящие `ReturnUrlComponent` и `LayoutContext` с кнопкой, которая через `useFetch` шлёт `/auth/login`. Подменить `next/navigation`, `posthog-js/react`, `delete.dialog`, `variable.context` (`isGeneral: true, isSecured: true`) и `fetch`; `React` задать через `vi.stubGlobal('React', React)`. `window` подменять до обоих рендеров по образцу `navigationWindow` из `posthog.logout.integration.spec.tsx`: `origin: 'https://app.vezdepost.ru'`, `protocol: 'https:'`; сеттер `href` пишет адрес в `went`, `reload` пишет `'RELOAD'`. `visit(search)` рендерит страницу входа с параметрами, `signIn(header)` нажимает кнопку, отвечая этим заголовком, и возвращает `went`.

```ts
const consent =
  'https://app.vezdepost.ru/oauth/authorize?client_id=a&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fcb&state=x';
const link = (value: string) => `returnUrl=${encodeURIComponent(value)}`;

it.each(['reload', 'onboarding'])('returns to the stored page on %s', async (header) => {
  visit(link(consent));
  expect(await signIn(header)).toEqual([consent]);
  expect(localStorage.getItem('returnUrl')).toBeNull();
});

it('keeps the page through a sign-in service', async () => {
  visit(link(consent));
  visit('provider=GOOGLE&code=1&state=login-1');
  expect(await signIn('reload')).toEqual([consent]);
});

it.each([
  ['reload', 'RELOAD'],
  ['onboarding', '/launches?onboarding=true'],
])('ignores an unsupported stored value on %s', async (header, expected) => {
  localStorage.setItem('returnUrl', 'settings');
  expect(await signIn(header)).toEqual([expected]);
  expect(localStorage.getItem('returnUrl')).toBeNull();
});

// "http" is in every value: the old check stored anything that had it
const outside = [
  'https://evil.example/http',
  '//evil.example/http',
  '/\\evil.example/http',
  'javascript:alert("http")',
  'java\nscript:alert("http")',
  'data:text/html,http',
  'blob:https://app.vezdepost.ru/x',
  'https://app.vezdepost.ru@evil.example/',
  'https://app.vezdepost.ru.evil.example/',
  'http://app.vezdepost.ru/',
  'https:\\\\evil.example',
  'https%3A%2F%2Fevil.example/http',
];

it.each(outside)('does not store %j', async (value) => {
  visit(link(value));
  expect(localStorage.getItem('returnUrl')).toBeNull();
  expect(await signIn('reload')).toEqual(['RELOAD']);
});

it.each(outside)('does not follow a stored %j', async (value) => {
  localStorage.setItem('returnUrl', value);
  expect(await signIn('reload')).toEqual(['RELOAD']);
});
```

- [ ] **Step 2:** `pnpm exec vitest run "apps/frontend/src/app/(app)/auth/return.url.component.spec.tsx"` → 3 PASS (страховочные: первые два теста), 26 FAIL.
- [ ] **Step 3:** `git cherry-pick -x 9a8895983`: автор и сообщение остаются авторскими. Конфликтов нет.
- [ ] **Step 4:** `git diff --exit-code 9a8895983 -- "apps/frontend/src/app/(app)/auth/return.url.component.tsx"` → пусто, код 0.
- [ ] **Step 5:** команда шага 2 плюс `apps/frontend/src/components/layout` → PASS, в новом файле 29 тестов.
- [ ] **Step 6:** `git commit -m "test(auth): cover the return address after sign-in (WOK-1017)"`; спека и план — отдельным коммитом `docs:`.

### Task 2: Проверка и запрос на слияние

- [ ] **Step 1:** одновременно `pnpm exec vitest run`, `pnpm exec eslint` по изменённым файлам, `pnpm exec tsc --noEmit -p apps/frontend/tsconfig.json`. Новых ошибок по сравнению с `origin/prod` нет.
- [ ] **Step 2: Браузер, без Docker.** `next dev -p 4917` с `IS_GENERAL=true FRONTEND_URL=http://localhost:4917 NEXT_PUBLIC_BACKEND_URL=http://localhost:3917`. Заглушка на Node на порту 3917: CORS с `Access-Control-Allow-Credentials` и `Access-Control-Expose-Headers: reload,onboarding,activate`; `/auth/login` отвечает `reload: true`, `GET /oauth/authorize` — `{ "app": { "name": "Test" } }`. Отдельный профиль браузера: в общем может быть cookie для `localhost`.

| Действие | Ожидание |
|---|---|
| `/auth/login?returnUrl=http://127.0.0.1:3918/x`, войти | остались на `localhost:4917` |
| `/auth/login?returnUrl=javascript:void(document.title="RAN-http")`, войти | заголовок не изменился |
| `/launches?returnUrl=http://127.0.0.1:3918/x` без входа, войти | остались на `localhost:4917` |
| `/oauth/authorize?client_id=a&response_type=code&redirect_uri=https%3A%2F%2Fexample.com%2Fcb`, «Sign in», войти | вернулись на тот же адрес со всеми параметрами |

- [ ] **Step 3:** ревью кода на Fable 5.2 со ссылкой на спеку.
- [ ] **Step 4:** push ветки и запрос на слияние в `prod` по `.github/PULL_REQUEST_TEMPLATE.md`. `# QA`:
  1. [ ] Выйти, открыть `/oauth/authorize` с параметрами любого подключённого клиента, нажать «Sign in to Vezdepost», войти → снова экран согласия с теми же параметрами.
  2. [ ] Выйти, открыть `/auth/login?returnUrl=https%3A%2F%2Fexample.com%2F`, войти → открывается календарь, а не example.com.
  3. [ ] Выйти и войти обычным способом → открывается календарь.
- [ ] **Step 5:** довести до зелёных проверок, сообщить координатору. Слияние — после «да» владельца.
- [ ] **Step 6: После выкладки** на проде без входа открыть ссылку из QA 2, в консоли `localStorage.getItem('returnUrl')` → `null`; затем QA 1. Если вход сломан, чинить следующим коммитом: откат снова откроет дыру.
