Project: vezdepost
Document: plan

# YouTube for the owner and the cover image: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** every step is done on 2026-12-31, except what the pull request lists as not verified.

**Goal:** the owner's organization connects YouTube on the hosted app and publishes videos with a sharp cover; everybody else keeps seeing "Request".

**Architecture:** a provider may answer `isAvailableForOrg(orgId)`; `IntegrationManager` asks it in one generic place, and every connection path goes through the manager. A cover failure becomes a `notice` on the `completed` response, which the generic `finalizePost` activity turns into a notification.

**Tech Stack:** NestJS, Temporal activities, React with SWR, Uppy, vitest, bash.

**Spec:** `docs/superpowers/specs/2026-12-30-youtube-connect-and-large-video-design.md`, sections 4 and 5.1, approved by the owner on 2026-12-31. Stage 2b (5.2 and further) is out of scope.

## Global Constraints

- No provider names in generic files; no schema change; no new packages; workflows and activity parameters stay as they are.
- `YOUTUBE_ORG_IDS`: blank or unset allows everybody; any other value allows only the listed ids; production falls back to `none`.
- Scopes, exactly four: `userinfo.profile`, `youtube.readonly`, `youtube.upload`, `yt-analytics.readonly`.
- Error for a foreign organization: 403 `Integration not available`, before any provider call.
- `ENABLED_SOCIAL_INTEGRATIONS` in the override: the present list plus `youtube` at the end.
- Notice: `Видео опубликовано, обложка не установлена: <reason>. Добавьте её в YouTube Studio`. The reason is one of our own texts, never a raw Google answer: the notification list renders HTML.
- The repository is public: no keys, emails, organization ids or server address in new files.
- Stage 1 and stage 2a are separate commits, each revertible alone, so their provider tests live in separate files.

## Review Focus

- `YOUTUBE_ORG_IDS=","` is a broken list, not a blank one: nobody may connect. Task 1.
- `/integrations/availability` answers with an error body: the picker keeps working. Task 2.
- A 401 on the cover whose body matches no known text still asks for a token refresh. Task 5.
- The cover file cannot be read: the notice must not say "it was not published". Task 5.
- The organization script gets an id that was not offered, or an empty answer: `.env` stays untouched. Task 3.

## Stage 1

### Task 1: Server gate per organization

**Files:** `libraries/nestjs-libraries/src/integrations/social/social.integrations.interface.ts`, `youtube.provider.ts`, `telegram.stories.provider.ts`, `../integration.manager.ts`, `database/prisma/integrations/integration.service.ts`, `apps/backend/src/api/routes/{enterprise,integrations}.controller.ts`. Tests: `integration.manager.spec.ts`, new `social/youtube.provider.spec.ts`, `telegram.stories.provider.spec.ts`, `integration.service.spec.ts`, new `apps/backend/src/api/routes/youtube.availability.routes.spec.ts`.

**Interfaces:** `SocialProvider.isAvailableForOrg?(orgId: string): boolean`; `IntegrationManager.isSocialIntegrationAllowedForOrg(identifier, orgId)` keeps its signature; `IntegrationsController.getAvailability(org): { unavailable: string[] }` at `GET /integrations/availability`.

- [ ] Failing tests: `isAvailableForOrg` for unset, blank, `none`, one id, a list with spaces, a foreign id, `,`; Stories with a blank value is closed
- [ ] Failing tests: outside the global list the allowed organization is refused too; a provider without the method stays open
- [ ] Failing tests: web start, public API start, Enterprise start, OAuth callback and `saveProviderPage` give 403 to a foreign organization, no provider call; the allowed one gets through
- [ ] Failing tests: `getAvailability` returns only identifiers; its route is declared before `/:id` (a request through a Nest app)
- [ ] Failing test: the Google address asks for exactly the four scopes
- [ ] Implement; the Stories check moves into its provider; run the specs of both folders

### Task 2: Picker and the default access

**Files:** `apps/frontend/src/components/launches/add.provider.component.tsx`, new `use.integrations.availability.ts` beside it, `new-launch/providers/youtube/youtube.provider.tsx`. Tests: new `use.integrations.availability.spec.tsx`, new `youtube.provider.spec.tsx`.

**Interfaces:** `useIntegrationsAvailability()` (SWR key `integrations-availability`); `withOrgAvailability(item, unavailable: unknown)` returns the item, with `canConnect: false` when its identifier is listed.

- [ ] Failing tests on the rendered picker: YouTube listed as unavailable shows "Request"; with an error body or a rejected request the catalogue applies
- [ ] Failing tests on a real form: a new post gets `private`, a stored `public` stays
- [ ] Implement

### Task 3: Configuration and scripts

**Files:** `docker-compose.override.yaml`, `docker-compose.yaml`, `.env.example`, `docs/server-scripts/39-configure-social-app.sh` with a new spec, new `docs/server-scripts/52-configure-youtube-orgs.sh` with a spec. Test: `deploy/production-config.spec.ts`.

**Interfaces:** `52-configure-youtube-orgs.sh --email <address>` lists that person's organizations and asks which ids to write; `52-configure-youtube-orgs.sh <org-id>...` writes them at once; `52-configure-youtube-orgs.sh none` closes YouTube.

- [ ] Failing config test: the list, both keys, `none`
- [ ] Failing script specs: second run changes nothing, no secret in the output, other `.env` lines intact, an organization that was offered but not confirmed is not written, an unknown id and an empty answer change nothing
- [ ] Implement; `shellcheck` both scripts

### Task 4: Privacy policy and documents

**Files:** `deploy/landing/privacy/index.html`, `deploy/landing/index.spec.ts`, `deploy/README.md`, `docs/PROJECT.md`, `docs/decisions.md`, `docs/adding-a-provider.md`

- [ ] Failing test: a `#youtube` section in both languages with links to `https://www.youtube.com/t/terms`, `https://policies.google.com/privacy` and `https://security.google.com/settings/security/permissions`
- [ ] Write the section from what the code does; update the documents
- [ ] Commit stage 1

## Stage 2a

### Task 5: A cover failure no longer spoils the post

**Files:** `youtube.provider.ts`, `social.integrations.interface.ts`, `apps/orchestrator/src/activities/post.activity.ts`. Tests: new `social/youtube.thumbnail.spec.ts`, new `post.activity.notice.spec.ts`.

**Interfaces:** `PendingCheckResponse` `completed` gains `notice?: string`; `private setThumbnail(accessToken: string, videoId: string, thumbnail: string): Promise<string | undefined>` returns the reason of a failure.

- [ ] Failing tests: a rejected cover gives `completed`, the link and the notice after one attempt; a 503 is repeated and succeeds; three failures give the notice; 401 throws `RefreshToken`, the next run sets the cover and uploads no second video; an error before the video exists fails as before; an unreadable cover has its own reason
- [ ] Failing test: `checkValidity` refuses a WebP cover, accepts JPG, JPEG and PNG
- [ ] Failing tests: the activity notifies when there is a notice, stays silent without it, and returns the result when the notification fails
- [ ] Implement: 3 attempts, 2 s apart, only for no answer, 429, 5xx and `rateLimitExceeded`

### Task 6: The cover is not shrunk

**Files:** `new.uploader.tsx`, `media.component.tsx`, `youtube.provider.tsx`, `locales/{en,ru}/translation.json`. Test: new `apps/frontend/src/components/media/new.uploader.spec.tsx`, new `youtube/youtube.thumbnail.spec.tsx`.

**Interfaces:** `disableCompression?: boolean` on `MediaComponent`, `MediaBox` and `useUppyUploader`.

- [ ] Failing tests: the uploader has the compressor by default and none with `disableCompression`; the YouTube form passes the flag down to the uploader
- [ ] Implement, with the hint "JPEG or PNG, 16:9, up to 10 MB"
- [ ] Commit stage 2a

## Finish

- [ ] Full vitest, types, build; the same failures on a clean `origin/prod` if any
- [ ] Reverting stage 2a alone and stage 1 alone leaves a tree that passes its tests
- [ ] Browser check with a local database and test keys only
- [ ] PR #54: description, QA, order of switching on, rollback; checks green; stays a draft
