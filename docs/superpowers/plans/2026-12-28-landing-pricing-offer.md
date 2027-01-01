# Landing pricing and offer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Одинаковые цены и лимиты на лендинге и в оферте, RU и EN, без заглушек.

**Architecture:** Статичный HTML с i18n-словарями. Эталон значений — таблица `TARIFFS` в `deploy/landing/index.spec.ts`; тесты сверяют с ней карточки, оферту и `llms.txt`.

**Tech Stack:** HTML, vitest, jsdom.

**Spec:** `docs/superpowers/specs/2026-12-28-landing-pricing-offer-design.md`

## Global Constraints

- Не менять `pricing.ts`, compose и код оплаты.
- Слова «зарплата» нет нигде (`docs/PROJECT.md`).
- Текст в разметке равен русскому словарю: без JS страница должна читаться.

## Review Focus

- Страница без JS (робот банка) показывает старый текст — тест «разметка = словарь ru».
- Число поменяли в RU и забыли в EN — тест идёт по обоим языкам.
- Тариф обещает AI при выключенном ключе — тест сверяется с `docker-compose.yaml`.
- Карточки не помещаются на 360 px — проверка в браузере.

### Task 1: Перенос PR #20 и #11

- [x] cherry-pick `72decd978`, `b7b92c960`; конфликты в пользу prod плюс ссылка на `/terms/`; `node deploy/blog/build.mjs`.
- [x] `pnpm exec vitest run deploy/landing deploy/blog deploy/production-config.spec.ts`

### Task 2: Цены и лимиты совпадают

**Files:** Modify `deploy/landing/index.html`, `deploy/landing/terms/index.html`, `deploy/landing/llms.txt`; Test `deploy/landing/index.spec.ts`

**Interfaces:** `.price-card[data-plan="free|plus|team"]`; ключи оферты `price.now`, `price.free`, `price.paid`, `price.count`, `price.early`.

- [x] Тесты блока «tariffs» с таблицей `TARIFFS`: карточки, оферта, `llms.txt`, счёт публикаций, «оплата не включена», 30 дней, нет заглушек и НДС, нет AI, разметка = словарь ru. Тест PR #11 «publishes no prices of its own» удалить: он охранял отсутствие цен.
- [x] Запустить, убедиться, что падают по сути.
- [x] Править тексты до зелёного.
- [x] Обновить `docs/PROJECT.md`, коммит.

### Task 3: Проверка в браузере

- [x] Скриншоты `#pricing`, FAQ и `/terms/` на 360, 390, 768, 1280 px, RU и EN; горизонтальной прокрутки нет.

### Task 4: Утверждённые значения (31.12.2026)

- [x] Слить свежий `origin/prod`: реквизиты, контакты и банк из prod, цены из ветки.
- [x] `TARIFFS`: 300 / 3 000 и 1 190 / 11 900; льгота ранним до 30 каналов; отдельный тариф по запросу; определение публикации. Увидеть падение, затем править лендинг, оферту и `llms.txt`.
- [x] Скриншоты `#pricing`, FAQ и `/terms/` на 390 и 1280 px, RU и EN.

### Task 5: Ответы владельца (01.01.2027)

- [x] Тесты: одно определение публикации во всех местах, новый текст «Честно», прежних обещаний нет. Увидеть падение, затем править тексты.
- [x] Скриншоты `#pricing`, FAQ и раздела «Стоимость» на 390 и 1280 px, RU и EN.

### Task 6: Ответы владельца после ревью (01.01.2027)

- [x] Тесты: месяц лимита и в FAQ, каналы сверх 3, льгота с даты запуска оплаты; лимиты 10 и 30 проверяются по тарифу. Увидеть падение, затем править тексты.
- [x] Скриншоты `#pricing`, FAQ и раздела «Стоимость» на 390 и 1280 px, RU и EN.

### Task 7: Льгота — один месяц (01.01.2027)

- [x] Тест льготы: один месяц полного доступа, дальше бесплатный тариф. Увидеть падение, затем править лендинг, FAQ, оферту и `llms.txt`.
- [ ] Ответ владельца: с какого дня идёт месяц и остаётся ли условие «не больше 30 каналов».
