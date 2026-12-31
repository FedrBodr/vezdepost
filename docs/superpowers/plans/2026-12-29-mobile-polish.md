Project: vezdepost
Document: implementation-plan

# Доводка `/m` (WOK-1015) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Закрыть 9 пунктов WOK-1015: черновик, закачка, кадр видео, ошибки, ленты каналов, дата и кнопка, шапка полной версии, поле ссылки, вход и язык.

**Architecture:** Состояние поста (текст, файлы, каналы, отправка) живёт в провайдере на уровне оболочки `/m`, поэтому смена вкладки ничего не рвёт. Экран «Пост» становится видом: плитки, лента каналов, кнопка. Прогресс даёт XHR-ветка внутри общего `customFetch`. Правила входа и языка — чистые функции, прокси их только вызывает.

**Tech Stack:** Next 16, React, TipTap, Tailwind 3, vitest + @testing-library/react (jsdom).

**Spec:** `docs/superpowers/specs/2026-12-29-mobile-polish-design.md`

**Статус:** не начинать до одобрения итоговой спеки владельцем. План написан под решения раздела 4 спеки. Правки по ревью Fable 5.2 внесены.

## Global Constraints

- Вести по Superpowers: `test-driven-development` (сначала падающий тест), перед словом «готово» — `verification-before-completion`.
- Только pnpm. В новом worktree: `pnpm install --frozen-lockfile`, затем `pnpm run verify:workspace`. Без `--ignore-scripts`.
- Тесты из корня: `pnpm vitest run <path>`. Клиентские спеки начинаются с `// @vitest-environment jsdom`, явно импортируют React, `cleanup` в `beforeEach`.
- Тексты русские, `useT('mobile_…', 'текст')`. Файлы локалей не менять: ключей `mobile_*` там нет, и их правит PR #35.
- Tailwind-токены `new*`; `--color-custom*` не использовать. Компоненты свои, пакетов не добавлять. Зоны нажатия не меньше 44 px.
- SWR — по одному вызову на хук, через `useFetch`. Без `eslint-disable`.
- Не трогать: `platform.capability.profiles.ts`, проверку вложений, схему Prisma, workflow, контракт `POST /posts/quick`.
- Не публиковать в настоящие каналы. В prod не пушить и не сливать.
- Коммиты заканчиваются строкой `Co-Authored-By` исполнителя. PR — по `.github/PULL_REQUEST_TEMPLATE.md` с разделом `# QA`.

## Review Focus

1. **Ответ на отправку пришёл на другой вкладке:** черновика в хранилище нет, второй раз тот же пост не уйдёт (задача 5, «clears the stored draft when the response arrives on another tab»).
2. **Восстановление не затирает черновик:** пустой экран до загрузки ничего не пишет (задача 5, «does not overwrite a stored draft before it is restored»).
3. **Дата прошла, пока черновик лежал:** режим «Дата» и пустое поле, не «Сейчас» (задача 5, «keeps date mode but empties a past date»).
4. **Готовый файл с сервера не стирается:** он мог уже уйти в пост (задача 3, «removing a ready file never calls the server»).
5. **Отмена между 100 % и ответом сервера:** файл не остаётся в медиатеке (задача 2, «drops the stored file when cancelled after the last byte»).
6. **Приглашение в команду с телефона:** второй заход идёт на `/` уже без `org`, только с cookie; человек видит регистрацию (задача 10, «an invite cookie still opens registration»).

## Порядок и параллельность

| Воркер | Задачи по порядку | Запрос на слияние |
|---|---|---|
| A | 1 → 2 → 3 → 4 → 5 → 6 → 7 | «Экран Пост» |
| B | 8 → 9 | «Шапка и поле ссылки» |
| C | 10 → 11 | «Вход и язык» |
| любой, после A–C | 12 | проверка и документация |

A, B и C не пересекаются по файлам. Внутри A параллелить нельзя: задачи 3–7 правят одни и те же `mobile.composer.tsx` и `mobile.post.screen.tsx`. Больше трёх воркеров не нужно.

Тесты на имена классов ловят только удаление класса. Поэтому снимки 360 и 390 px до и после обязательны в `# QA` запросов A и B.

## Файлы

| Файл | Роль |
|---|---|
| `libraries/helpers/src/utils/xhr.fetch.ts` (новый) | `fetch` поверх XHR с ходом отправки |
| `libraries/helpers/src/utils/custom.fetch.func.ts` | выбор XHR при `onUploadProgress` |
| `libraries/react-shared-libraries/src/helpers/wait.for.media.ts` | экспорт `cancelMedia` |
| `components/mobile/use.mobile.upload.tsx` | один файл: сжать, отправить, дождаться, отменить |
| `components/mobile/use.mobile.attachments.tsx` (новый) | очередь файлов, состояния, ошибки |
| `components/mobile/mobile.composer.tsx` (новый) | провайдер: пост, файлы, каналы, отправка |
| `components/mobile/mobile.media.strip.tsx` (новый) | плитки, проценты, кадр видео |
| `components/mobile/mobile.channel.strip.tsx` (новый) | плашки каналов и «Ещё N» |
| `components/mobile/mobile.draft.ts` (новый) | единственное место, знающее о хранилище черновика |
| `components/mobile/mobile.entry.ts` (новый) | куда вести невошедшего |

`components/` здесь и ниже — `apps/frontend/src/components/`.

---

### Task 1: Ход отправки в общем fetch

**Files:** Create `libraries/helpers/src/utils/xhr.fetch.ts`, `xhr.fetch.spec.ts`; Modify `libraries/helpers/src/utils/custom.fetch.func.ts`; Test `custom.fetch.func.spec.ts` рядом.

**Interfaces — Produces:**

```ts
export type UploadProgress = { loaded: number; total: number };
export type UploadRequestInit = RequestInit & {
  onUploadProgress?: (progress: UploadProgress) => void;
};
export const xhrFetch: (url: string, init: UploadRequestInit) => Promise<Response>;
// customFetch(...) возвращает (url: string, options?: UploadRequestInit) => Promise<Response>
```

- [ ] **Step 1: Падающие тесты** с поддельным `XMLHttpRequest`:
  - `reports progress and resolves to a Response`: события 50/100 и 100/100 переданы; `status` 201, `json()` и `headers.get('reload')` читаются.
  - `rejects with a TypeError when the network fails`.
  - `aborts the request and rejects with AbortError`; сигнал, отменённый заранее, не открывает запрос.
  - `sends cookies when credentials are included`: `withCredentials === true`.
  - в `customFetch`: `uses XHR only when onUploadProgress is given` — без него вызван `fetch` с прежними аргументами; с ним `afterRequest` получил ответ, заголовок `Content-Type` для `FormData` не выставлен.
- [ ] **Step 2:** `pnpm vitest run libraries/helpers/src/utils/xhr.fetch.spec.ts libraries/helpers/src/utils/custom.fetch.func.spec.ts` → FAIL, модуля нет.
- [ ] **Step 3: Реализовать.** В `customFetch` меняется только функция отправки; сборка заголовков и `afterRequest` общие. Ответы 204 и 304 собираются в `Response` без тела.
- [ ] **Step 4:** та же команда → PASS.
- [ ] **Step 5: Commit** `feat(fetch): optional upload progress over XHR (WOK-1015)`

### Task 2: Загрузчик одного файла

**Files:** Modify `components/mobile/use.mobile.upload.tsx`, `components/mobile/image.compression.ts`, `libraries/react-shared-libraries/src/helpers/wait.for.media.ts`; Test `use.mobile.upload.spec.tsx`, `image.compression.spec.ts`.

**Interfaces:**
- Consumes: `onUploadProgress` из задачи 1.
- Produces:

```ts
export type UploadPhase = 'sending' | 'saving' | 'processing';
export type UploadOptions = {
  onPhase?: (phase: UploadPhase, percent: number) => void; // percent 0–100
  onProcessing?: (mediaId: string) => void;
  signal?: AbortSignal;
};
export const useMobileUpload: () => {
  upload: (file: File, options?: UploadOptions) => Promise<QuickPostMedia | null>;
  resume: (mediaId: string, signal?: AbortSignal) => Promise<QuickPostMedia | null>;
}; // null — отменено
// wait.for.media.ts
export const cancelMedia: (fetch, id: string, interval?: number) => Promise<void>; // interval = 2000
```

- [ ] **Step 1: Падающие тесты.** Старые перевести на новую форму вызова, добавить:
  - `reports percent, then saving, then processing`: 50/100 → `('sending', 50)`, 100/100 → `('saving', 100)`, статус `processing` → `('processing', 100)` и `onProcessing('m1')`.
  - `aborts the request when cancelled while sending`: результат `null`, `/cancel` не вызван.
  - `drops the stored file when cancelled after the last byte`: `null` сразу, запрос не оборван, после ответа `{id:'m1'}` вызван `POST /media/m1/cancel`.
  - `says the connection was lost`: `TypeError` → «Связь прервалась — добавьте файл ещё раз».
  - `resumes a conversion by id`: `resume('m1')` опрашивает `/media/m1/status` и отдаёт `{id, path}`; `failed` даёт русскую ошибку.
  - тексты: `TOO_LONG` → «Видео длиннее 5 минут — сократите его или пришлите в формате MP4»; `TOO_LARGE` и проверка до отправки → «Видео больше 500 МБ — сократите его или пришлите в формате MP4».
- [ ] **Step 2:** `pnpm vitest run apps/frontend/src/components/mobile/use.mobile.upload.spec.tsx apps/frontend/src/components/mobile/image.compression.spec.ts` → FAIL.
- [ ] **Step 3: Реализовать.** Сигнал пользователя обрывает XHR, только пока фаза `sending`. `upload` и `resume` используют один разбор готового ответа.
- [ ] **Step 4:** та же команда и `pnpm vitest run libraries/react-shared-libraries/src/helpers` → PASS.
- [ ] **Step 5: Commit** `feat(mobile): upload progress and cancel at any stage (WOK-1015)`

### Task 3: Состояние поста в провайдере

Поведение экрана для пользователя меняется в одном: переход между вкладками `/m` не теряет пост.

**Files:** Create `components/mobile/use.mobile.attachments.tsx`, `mobile.composer.tsx` и спеки; Modify `mobile.layout.component.tsx`, `mobile.post.screen.tsx`, `mobile.post.screen.spec.tsx`.

**Interfaces:**
- Consumes: `useMobileUpload` (задача 2).
- Produces:

```ts
export type PendingFile = {
  key: string;
  phase: 'waiting' | UploadPhase;
  percent: number;
  mediaId?: string; // есть с начала обработки
};
export type AttachmentError = { key: string; message: string };
export const useMobileAttachments: (onReady: (media: QuickPostMedia) => void) => {
  pending: PendingFile[];
  errors: AttachmentError[];
  add: (files: File[]) => void;
  resume: (mediaId: string) => void;
  cancel: (key: string) => void;
  cancelProcessing: () => void;
  cancelAll: () => void;
  clearErrors: () => void;
};

// mobile.composer.tsx; Channel, Result и работа с vz-mobile-channels переезжают сюда с экрана
export const MobileComposerProvider: FC<{ children: ReactNode }>;
export const useMobileComposer: () => {
  draft: QuickPostDraft;
  setDraft: Dispatch<SetStateAction<QuickPostDraft>>;
  dateValue: string;
  setDateValue: (value: string) => void;
  attachments: ReturnType<typeof useMobileAttachments>;
  removeMedia: (id: string) => void; // только локально
  toggleChannel: (id: string) => void;
  sending: boolean;
  result: Result | null;
  serverError: string | null;
  send: () => Promise<void>;
};
```

- [ ] **Step 1: Падающие тесты хука:** `shows every picked file at once and uploads one by one`; `cancels one file and keeps the rest in order`; `numbers errors only for several files` — «Файл 2 из 3: Фото больше 10 МБ» и просто «Фото больше 10 МБ» для одного; `clears old errors when new files are picked`; `cancelAll stops the queue`: идущий файл отменён, ждущие не начинаются, для обработки вызван `/cancel`.
- [ ] **Step 2: Падающие тесты провайдера** (экран внутри провайдера, экран размонтируем, провайдер нет): `keeps text, media and date while another tab is open`; `keeps uploading while another tab is open`; `handles the send response while another tab is open` — успех очищает пост, частичный успех оставляет в выбранных и в `vz-mobile-channels` только отказавшие каналы; `removing a ready file never calls the server`; `sends once` на двойное нажатие.
- [ ] **Step 3:** `pnpm vitest run apps/frontend/src/components/mobile` → новые FAIL.
- [ ] **Step 4: Реализовать.** Провайдер стоит внутри `MantineWrapper` и оборачивает `<main>`. Переносить `send` и состояние без смены поведения. Приём «Поделиться» и чистка выбранных каналов остаются эффектами экрана. Режим «Текст / Как будет» остаётся на экране.
- [ ] **Step 5:** та же команда → PASS, прежние тесты экрана проходят в обёртке провайдера. **Commit** `refactor(mobile): composer state survives tab changes (WOK-1015)`

### Task 4: Плитки, кадр видео, ошибки

**Files:** Create `components/mobile/mobile.media.strip.tsx` и спеку; Modify `mobile.post.screen.tsx`, `mobile.post.screen.spec.tsx`.

**Interfaces:**
- Consumes: `attachments`, `removeMedia` (задача 3).
- Produces:

```ts
export const MobileMediaStrip: FC<{
  media: QuickPostMedia[]; pending: PendingFile[];
  onAdd: (files: File[]) => void; onRemove: (id: string) => void; onCancel: (key: string) => void;
}>;
export const formatDuration: (seconds: number) => string; // 11.9 → '0:11', 3671 → '1:01:11'
```

- [ ] **Step 1: Падающие тесты плиток:** «42 %», «Ждёт», «Сохраняем…», «Обработка»; крестик `aria-label="Отменить загрузку"`; `loadedmetadata` при `duration` 11.9 → `0:11`; при `duration` `Infinity` времени нет; 🎬 всегда есть и стоит в разметке раньше `<video>`; после `error` `<video>` нет, 🎬 есть.
- [ ] **Step 2: Падающие тесты экрана:** имени файла в ошибке нет; при загрузке кнопка неактивна и видно «Дождитесь загрузки файлов»; «Отменить» у обработки работает.
- [ ] **Step 3:** `pnpm vitest run apps/frontend/src/components/mobile` → новые FAIL.
- [ ] **Step 4: Реализовать.** Видео: `muted playsInline preload="metadata"`, `src` + `#t=0.1`, как в `VideoFrame`, `absolute inset-0` поверх подложки с 🎬. Показ видео не привязывать к `loadeddata`. Плитки переносятся на новые строки.
- [ ] **Step 5:** та же команда → PASS. **Commit** `feat(mobile): media tiles with progress, video frame and clean errors (WOK-1015)`

### Task 5: Черновик в хранилище

**Files:** Create `components/mobile/mobile.draft.ts` и спеку; Modify `mobile.composer.tsx`, `mobile.post.screen.tsx` и их спеки.

**Interfaces:**
- Consumes: провайдер (задача 3); `useUser()` из `components/layout/user.context` (`id`, `orgId`); `deleteDialog`, как в `mobile.queue.screen.tsx`.
- Produces:

```ts
export type StoredDraft = {
  v: 1; savedAt: number;
  text: string; html: string; media: QuickPostMedia[];
  schedule: 'now' | 'queue' | 'date'; dateValue: string; // значение datetime-local
  processing: string[]; // media id
  interrupted: number;  // файлы, которые не успели дойти
  sending?: boolean;
};
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const draftKey: (userId: string, orgId: string) => string; // vz-mobile-draft:<userId>:<orgId>
export const loadDraft: (key: string, now?: number) => StoredDraft | null;
export const saveDraft: (key: string, draft: StoredDraft) => void; // пустой черновик удаляет ключ
export const clearDraft: (key: string) => void;
export const sweepDrafts: (now?: number) => void; // удаляет просроченные всех пользователей
// useMobileComposer дополнительно отдаёт:
//   notices: string[];
//   checkingMedia: boolean;           // пока true, отправка закрыта
//   appendShared: (shared: { text?: string; media?: QuickPostMedia[] }) => void;
//   startOver: (() => void) | null;   // есть только после дописывания к непустому черновику
//   clear: () => void;
```

- [ ] **Step 1: Падающие тесты модуля:** запись и чтение; другой `userId` или `orgId` → `null`; битый JSON и `v: 2` → `null`; старше 30 дней → `null` и ключ удалён; `sweepDrafts` удаляет просроченный черновик другого пользователя, свежий и чужие ключи не трогает; `localStorage` бросает → ни одна функция не бросает.
- [ ] **Step 2: Падающие тесты восстановления** (размонтировать провайдер целиком, как при перезагрузке):
  - `restores text, formatting, media and date after a reload`
  - `does not overwrite a stored draft before it is restored`
  - `saves right away on pagehide`; обычная запись через 500 мс (fake timers)
  - `keeps date mode but empties a past date`, кнопка неактивна
  - `takes the media path from the server`: в хранилище чужой `path`, в `/posts/quick` ушёл путь из `/media/:id/status`; до ответа кнопка неактивна
  - `drops media deleted from the library`: 404 → «Файл удалён из медиатеки»; отказ сети → файл и прежний путь остаются
  - `checks media once per page load`: уход на другую вкладку и возврат новых запросов не дают
  - `resumes a video that was being converted`
  - `tells about files that did not finish uploading`: «Файл не успел загрузиться — добавьте его ещё раз»
- [ ] **Step 3: Падающие тесты отправки:**
  - `clears the stored draft when the response arrives on another tab`: экран размонтирован до ответа, после ответа `localStorage` пуст без ожидания 500 мс
  - `keeps the stored draft for the failed channels after a partial success`
  - `marks the draft before sending and unmarks it after a server error`: 400, 500
  - `keeps the mark when the outcome is unknown`: `TypeError`, 502, 504 → метка осталась, на экране «Проверьте вкладку «Посты»: пост мог уйти»
  - `warns when the previous send was cut off`: `sending: true` в хранилище → «Прошлая отправка оборвалась. Проверьте вкладку «Посты»: пост мог уйти»
- [ ] **Step 4: Падающие тесты «Поделиться» и очистки:**
  - `appends shared text and files to the draft`: `<p>Моё</p><p>Из галереи</p>`, видно «Добавлено к черновику»; при пустом черновике строки и кнопки нет
  - `start over keeps only the shared content`: «Начать заново» → подтверждение → только присланное
  - `asks before clearing`: «Очистить» → подтверждение → пусто
  - `clearing cancels running uploads but not ready files`: `/cancel` вызван для обработки, для готового файла — нет
- [ ] **Step 5:** `pnpm vitest run apps/frontend/src/components/mobile` → FAIL.
- [ ] **Step 6: Реализовать.** Черновик читается один раз, в ленивом начальном состоянии провайдера: он монтируется только в браузере, когда пользователь уже известен. Метка `sending` пишется синхронно до запроса, итог — синхронно в разборе ответа. Провайдер получает `key` из `draftKey`, чтобы смена организации не смешала черновики. Выбранные каналы остаются в `vz-mobile-channels`.
- [ ] **Step 7:** та же команда → PASS. **Commit** `feat(mobile): keep the draft on the phone (WOK-1015)`

### Task 6: Ленты каналов без прокрутки и прыжка

**Files:** Create `components/mobile/mobile.channel.strip.tsx`, `mobile.channel.strip.spec.tsx`; Modify `mobile.composer.tsx`, `mobile.post.screen.tsx`, `mobile.preview.tsx` и их спеки.

**Interfaces — Produces:**

```ts
export const VISIBLE_CHANNELS = 6;
export const isActive: (channel: Channel) => boolean; // переезжает из `mobile.composer.tsx` вместе с типом Channel
export const MobileChannelStrip: FC<{
  channels: Channel[]; selected: string[]; onToggle: (id: string) => void;
}>;
// MobilePreview получает minHeight?: number
```

- [ ] **Step 1: Падающие тесты:** 6 каналов — кнопки «Ещё» нет; 7 — «Ещё 1», нажатие показывает все; выбранный седьмой виден без раскрытия; у ленты и вкладок класс `flex-wrap`, нет `overflow-x-auto`; `preview keeps the editor height`: `offsetHeight` редактора подменён на 172 → у блока `min-height: 172px`; переход с высокой вкладки (300) на низкую оставляет 300.
- [ ] **Step 2:** `pnpm vitest run apps/frontend/src/components/mobile` → FAIL.
- [ ] **Step 3: Реализовать.** Высоту редактора снимать в обработчике переключения. `centerTab` удалить вместе с его тестом.
- [ ] **Step 4:** та же команда → PASS. **Commit** `feat(mobile): channels wrap, preview keeps its height (WOK-1015)`

### Task 7: Дата и кнопка «Опубликовать»

**Files:** Modify `components/mobile/mobile.post.screen.tsx`, `mobile.layout.component.tsx`, `mobile.post.screen.spec.tsx`.

- [ ] **Step 1: Падающие тесты:** в режиме «Дата» при пустом значении видно «Выберите дату и время», после выбора подсказки нет; поле с классом `w-full`; пояснение стоит раньше кнопки (`compareDocumentPosition`); блок кнопки (`data-testid="publish-bar"`) имеет `sticky` и отступ `bottom-[calc(56px+env(safe-area-inset-bottom))]`.
- [ ] **Step 2:** `pnpm vitest run apps/frontend/src/components/mobile/mobile.post.screen.spec.tsx` → FAIL.
- [ ] **Step 3: Реализовать.** Подсказка — слой поверх поля с `pointer-events-none`. `z-index` блока ниже 50, чтобы панель оформления была сверху. Нижний отступ `main`: `calc(80px + env(safe-area-inset-bottom))`. Результат и ошибка сервера — над кнопкой, в том же блоке.
- [ ] **Step 4:** та же команда → PASS. **Commit** `feat(mobile): date hint and a publish button that stays in view (WOK-1015)`

### Task 8: Поле адреса без автозаполнения

**Files:** Modify `components/mobile/mobile.editor.tsx`, `mobile.editor.spec.tsx`.

- [ ] **Step 1: Падающие тесты:** у поля `type="text"`, `inputmode="url"`, `autocomplete="off"`, `name="post-link"`; Enter ставит ссылку; `javascript:alert(1)` показывает «Нужен адрес сайта, например vezdepost.ru».
- [ ] **Step 2:** `pnpm vitest run apps/frontend/src/components/mobile/mobile.editor.spec.tsx` → FAIL по атрибутам.
- [ ] **Step 3: Реализовать** → PASS.
- [ ] **Step 4: Проверить на Android-эмуляторе** (Chrome): открыть шторку ссылки, снять экран. Полоска паролей и карт осталась → `type="search"`, затем `textarea rows={1}` (Enter отправляет форму); тест атрибутов привести к сработавшему варианту. Не помог ни один — записать в PR, не объявлять пункт готовым.
- [ ] **Step 5: Commit** `fix(mobile): no password autofill on the link address (WOK-1015)`

### Task 9: Полная версия на телефоне

**Files:** Modify `components/new-layout/layout.component.tsx`, `components/mobile/mobile.version.link.tsx`, `components/layout/telegram.assistant.button.tsx`, `components/layout/max.assistant.button.tsx` и их спеки.

**Interfaces — Produces:** `TelegramAssistantButton: FC<{ compact?: boolean }>`, `MaxAssistantButton: FC<{ compact?: boolean }>`.

- [ ] **Step 1: Падающие тесты:** ссылка имеет `whitespace-nowrap`; `compact` прячет подпись, но `getByRole('button', { name: 'Постить из Telegram' })` находит кнопку, и она вызывает `/telegram-assistant/link`; то же для MAX и `/assistant/link/max`; без `compact` подпись видна.
- [ ] **Step 2:** `pnpm vitest run apps/frontend/src/components/layout apps/frontend/src/components/mobile/mobile.version.link.spec.tsx` → FAIL.
- [ ] **Step 3: Реализовать.** В шапке ссылка и обе кнопки в обёртке `contents mobile:hidden`. Под шапкой строка `hidden mobile:flex`: слева ссылка, справа обе кнопки `compact` 44×44. `<CopilotKit enableInspector={false}>`.
- [ ] **Step 4:** та же команда → PASS. **Commit** `fix(layout): phone header fits in one line (WOK-1015)`

### Task 10: Вход вместо регистрации, язык

**Files:** Create `components/mobile/mobile.entry.ts`, `mobile.entry.spec.ts`; Modify `apps/frontend/src/proxy.ts`, `proxy.mobile.spec.ts`, `proxy.localization.spec.ts`, `apps/frontend/src/app/(app)/(mobile)/m/share/route.ts`, `route.spec.ts`, `components/mobile/use.mobile.goal.tsx`, `components/auth/login.tsx`, `libraries/nestjs-libraries/src/assistant/assistant.router.ts`, `assistant.router.spec.ts`; Create `components/auth/login.goal.spec.tsx`.

**Interfaces — Produces:**

```ts
export const RETURNING_COOKIE = 'vz-returning';
export const resolveAnonymousEntry: (input: {
  pathname: string; searchParams: URLSearchParams;
  appHost: string; // host из FRONTEND_URL, не из nextUrl
  referer: string | null; userAgent: string | null | undefined;
  returning: boolean; invited: boolean; enabled: boolean;
}) => '/auth' | '/auth/login';
// proxy.ts, третий параметр необязателен
export const resolveProxyLanguage: (
  cookieLanguage: string | undefined, acceptLanguageHeader: string | null,
  options?: { phone?: boolean; requested?: string | null }
) => string;
```

- [ ] **Step 1: Падающие тесты входа.** iPhone, флаг включён, если не сказано иное:

| Случай | Куда |
|---|---|
| `/` без источника | `/auth/login` |
| `/m`, `/launches` без источника или с чужим | `/auth/login` |
| `/` с `https://vezdepost.ru/` | `/auth` |
| `/` со своим адресом `https://app.vezdepost.ru/x` | `/auth/login` |
| `/` с `https://app.vezdepost.ru.evil.com/` | `/auth` (источник чужой) |
| `/` с нечитаемым `Referer` | `/auth/login`, без исключения |
| `/?utm_source=vk`, `/launches?utm_source=vk` | `/auth`, параметры на месте |
| `/?utm_source=vk` + `vz-returning=1` | `/auth/login?utm_source=vk` |
| `/?org=x`; `/` с cookie `org` (`an invite cookie still opens registration`), даже при `vz-returning=1` | `/auth` |
| `/settings?code=1` | `/auth?code=1&provider=GITHUB` |
| `/settings` без `code` | `/auth/login`; с компьютера `/auth` без `provider` |
| `/?lang=en` | `/auth/login?lang=en` (`keeps lang through the redirect`) |
| `/auth`, `/auth?provider=GOOGLE&code=1` | не меняется |
| компьютер, планшет, флаг выключен | `/auth` |

  Плюс: ответ вошедшему ставит `vz-returning=1` на 31536000 с, `Path=/`, `SameSite=Lax`; `/m/share` без входа ведёт на `/auth/login` без параметров. Тест «auth redirect wins over mobile redirect» теперь ждёт `/auth/login`.
- [ ] **Step 2: Падающие тесты языка** (телефон, без cookie): `en-US` → `ru`; пусто → `ru`; `bn-BD` → `ru`; `de-DE` → `de`; `ru-RU` → `ru`; `?lang=en` → `en`; `?lang=en` + cookie `ru` → `en`; `?lang=xx` не влияет; cookie `en` → `en`; `/oauth/authorize` с `en-US` → `en`; компьютер с `en-US` → `en`; флаг выключен → `en`.
- [ ] **Step 3: Падающие тесты службы входа** `a sign-in service needs both the path and a code`: `/?utm_source=google` с телефона и с компьютера → `/auth?utm_source=google` без `provider`; `/?utm_source=google&code=1` → без `provider`; `/integrations/social/google?state=login&code=1` по-прежнему получает `provider=GOOGLE`. Эта правка — отдельным коммитом, первым: `fix(auth): detect the sign-in service by path and code (WOK-1015)`.
- [ ] **Step 4: Падающие тесты вокруг входа:** `linkInstructions` в `assistant.router` даёт непривязанному `https://app.vezdepost.ru/auth`, в Telegram и MAX, остальные подсказки прежние; на странице входа нажатие «Зарегистрироваться» с телефона шлёт `mobile_login_to_register`, с компьютера — нет.
- [ ] **Step 5:** `pnpm vitest run apps/frontend/src/proxy.mobile.spec.ts apps/frontend/src/proxy.localization.spec.ts apps/frontend/src/proxy.first-touch.spec.ts apps/frontend/src/components/mobile/mobile.entry.spec.ts "apps/frontend/src/app/(app)/(mobile)/m/share/route.spec.ts" apps/frontend/src/components/auth libraries/nestjs-libraries/src/assistant libraries/nestjs-libraries/src/telegram-assistant` → FAIL.
- [ ] **Step 6: Реализовать** по порядку правил спеки 3.9. Служба входа (`providers.find`) проверяется раньше `resolveAnonymousEntry`: искать в `nextUrl.pathname` и требовать `code`. `MobileGoal` дополнить значением `mobile_login_to_register`. Язык на телефоне: `phone` = `isPhoneUserAgent` и флаг, кроме `/oauth/authorize`.
- [ ] **Step 7:** та же команда → PASS. **Commit** `feat(mobile): sign-in for returning phones, Russian by default (WOK-1015)`

### Task 11: Выбранный язык с лендинга

**Files:** Modify `deploy/landing/index.html`, `deploy/landing/index.spec.ts`.

- [ ] **Step 1: Падающие тесты:** после нажатия «EN» клик по ссылке на `https://app.vezdepost.ru` ведёт на `https://app.vezdepost.ru/?lang=en`; без нажатия адрес не меняется, даже если язык угадан; параметры ссылки сохраняются; ссылка внутри текста шага «Почта и пароль на…» работает так же.
- [ ] **Step 2:** `pnpm vitest run deploy/landing/index.spec.ts` → FAIL.
- [ ] **Step 3: Реализовать** один обработчик клика на `document`; язык брать из `localStorage['vezdepost-language']`, туда пишется только ручной выбор.
- [ ] **Step 4:** та же команда → PASS. **Commit** `feat(landing): pass the chosen language to the app (WOK-1015)`

### Task 12: Проверка и документация

**Files:** Modify `docs/PROJECT.md` (раздел «Мобильная версия `/m`»).

- [ ] **Step 1:** все тесты `pnpm vitest run apps/frontend libraries/helpers libraries/react-shared-libraries libraries/nestjs-libraries/src/assistant libraries/nestjs-libraries/src/telegram-assistant deploy` → PASS; `pnpm run build:frontend` → код 0.
- [ ] **Step 2: Стенд без Docker**, как в проверке 28.12.2026 (Postgres, Redis и Temporal локально, каналы-заглушки). Снимки 360 и 390 px до и после: три канала; «Как будет»; «Дата» с длинным постом; закачка на середине; видео с кадром; шапка полной версии; шторка ссылки; вход с телефона (перед проверкой языка очистить cookie эмулятора, иначе останется прежний).
- [ ] **Step 3: Руками на эмуляторе:** черновик через «Полную версию», вкладки и перезагрузку; отмена закачки на медленной сети и сразу после 100 %, в медиатеке лишнего нет; MOV → MP4; уход на «Посты» во время закачки и во время отправки; трафик кадра видео по сетевой панели. Кнопку «Опубликовать» проверять только на заглушках.
- [ ] **Step 4: Документация:** где лежит черновик, правила входа и языка, `onUploadProgress`; раздел «Решения» с причинами из спеки.
- [ ] **Step 5:** сверка нового кода с соседним (правило из `CLAUDE.md`). Ревью на Fable 5.2 — для задач 1 и 10: новая ветка `customFetch` несёт заголовки входа, прокси решает, кого куда пускать. **Commit** `docs: mobile polish notes (WOK-1015)`

Что эмулятор не покажет: кадр видео и прилипающую кнопку в Safari на iPhone. Проверка владельцем на iPhone обязательна перед слиянием запроса «Экран Пост», это около двух минут.

## Оценка

- Объём: 12 задач, 3 запроса на слияние, 7 новых файлов кода без учёта тестов, около 20 изменённых. Примерно 1000 строк кода и 1300 строк тестов.
- Время агентов: около 1,5 часа тремя воркерами, 2,5 часа одним. Больше всего уходит на установку зависимостей, прогоны, стенд и снимки, а не на код.
- От владельца: одобрение итоговой спеки, проверка на iPhone, «да» на каждое слияние, цель `mobile_login_to_register` в GTM и Метрике.
- Самые рискованные места: задача 10 (регистрации) и задача 5 (повторная отправка).
