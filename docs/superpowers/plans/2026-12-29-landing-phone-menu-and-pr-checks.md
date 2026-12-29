# Phone Menu and PR Checks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show «Платформы · Цены · Блог» on phones and run vitest plus the blog build check on every pull request.

**Architecture:** The existing `<nav class="nav-links">` wraps onto a second header row at 720px and below, in both header stylesheets. The button carries a full and a short label, CSS shows one. Tests run in a new workflow.

**Tech Stack:** static HTML/CSS, `deploy/blog/build.mjs`, vitest + jsdom, GitHub Actions.

**Spec:** docs/superpowers/specs/2026-12-29-landing-phone-menu-and-pr-checks-design.md

## Global Constraints

- Nothing changes from 721px up.
- First row 60px, second row 40px.
- Short label up to 480px: «Открыть» / «Open». Full label, also the `aria-label`: «Открыть приложение» / «Open the app».
- `build.yml`, `vezdepost-image.yml`, secrets and deploy scripts stay untouched.

## Review Focus

- Language switched on the landing: the short label changes too (Task 1 test).
- 320px with the Russian label: one line, no sideways scroll (browser check, Task 3).
- Widths just above the short-label breakpoint: the button must not drop to its own row (browser sweep, Task 3).
- `/#pricing` and an article's contents link on a phone: heading visible under the 100px header (Task 3).
- CI without ffmpeg would skip the video tests silently (Task 2 installs it).

---

### Task 1: Second header row and one-line button

**Files:** Modify `deploy/landing/index.html`, `deploy/landing/blog/blog.css`, `deploy/blog/build.mjs`, generated `deploy/landing/blog/**/index.html`, `docs/PROJECT.md`. Test `deploy/blog/build.spec.ts`.

**Interfaces:** Produces classes `.nav-cta-full` and `.nav-cta-short`; i18n key `nav.openAppShort`; `LOCALES[*].openAppShort`.

- [ ] Add tests to `build.spec.ts`: at 320 and 720px, on the landing and in the blog, the visible `.nav-links a` are exactly the three short-menu items in RU and EN, and `.nav` wraps; at 721px `.nav` does not wrap; at 320 and 480px only the short label is visible, at 481 and 1024px only the full one; both labels match between landing and blog per language.
- [ ] Run `pnpm exec vitest run deploy/blog` and see them fail because the menu is hidden and the short label is missing.
- [ ] Implement the CSS and markup, rebuild with `node deploy/blog/build.mjs`.
- [ ] Run `pnpm exec vitest run deploy` — all pass. Record the decision in `docs/PROJECT.md`. Commit.

### Task 2: Tests workflow

**Files:** Create `.github/workflows/tests.yml`.

- [ ] Prove `--check` fails on a stale page and passes on a fresh build.
- [ ] Add the workflow: checkout, Node 22.12.0, pnpm, ffmpeg, `pnpm install --frozen-lockfile`, `pnpm run verify:workspace`, `node deploy/blog/build.mjs --check`, vitest with the one VK test excluded by name and the reason next to it.
- [ ] Commit, open the PR, confirm in the log that the test count matches the local run minus one.

### Task 3: Browser check

- [ ] Chrome, Firefox and WebKit at 320, 360, 375, 390, 720, 721, 1024 on the landing, blog index and an article, RU and EN: rows, one-line button, no sideways scroll, links and language switch work, anchors clear the header. Sweep 320–760 for the button wrapping.
