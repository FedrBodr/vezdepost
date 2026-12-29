Project: vezdepost
Document: plan

# План: новый продавец и оферта без цен

Спека: `docs/superpowers/specs/2026-12-29-seller-fedorenko-offer-design.md`

- [x] Тесты: `deploy/landing/index.spec.ts` (эталон реквизитов, белый список,
      раздел оферты, отсутствие цен), `deploy/blog/build.spec.ts` (ссылка на
      оферту), `deploy/production-config.spec.ts` (строка в compose). Убедиться,
      что они падают по нужной причине.
- [x] `deploy/landing/terms/index.html`: разделы оферты в разметке и в словарях RU и EN.
- [x] `deploy/landing/index.html`, `privacy/index.html`: реквизиты, дата, ссылка на оферту.
- [x] `deploy/blog/build.mjs`: реквизиты и ссылка, `node deploy/blog/build.mjs`.
- [x] `sitemap.xml`, `llms.txt`, `docker-compose.override.yaml`, `docs/PROJECT.md`.
- [x] Проверка: vitest по трём наборам, `git grep` прежних данных, страницы в
      браузере RU и EN, PR в prod с QA.
