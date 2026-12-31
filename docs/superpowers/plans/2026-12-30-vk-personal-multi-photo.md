Project: vezdepost
Document: plan

# VK personal page, several photos: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** posts and comments with several photos reach a VK personal page.

**Architecture:** all logic stays in `VkProvider`. `unwrapVkResponse` marks error 6 with its own class; one private helper runs every publishing API call and repeats it on that class only. `uploadMedia` becomes a sequential loop.

**Tech Stack:** NestJS library code, axios, vitest.

**Spec:** `docs/superpowers/specs/2026-12-29-vk-personal-multi-photo-design.md` (approved by the owner on 2026-12-30)

## Global Constraints

- Photo upload: 6 attempts, pauses 1000, 3000, 5000, 10000, 15000 ms.
- Error 6: up to 3 repeats, pauses 1000, 3000, 5000 ms, then `BadBody` `VK <method> failed with error 6 (too many requests per second)`.
- `wall.post` and `wall.createComment` are repeated on error 6 only, never after a network failure.
- Error text: integer `response.status` or `code` matching `/^[A-Z0-9_]{1,64}$/`; no `error.message`, URL, host or token, in `console.warn` either.
- Community code is not touched. The task of 2026-12-30 says so directly, so the pause list stays in `vk.provider.ts` instead of moving to `vk.response.ts` as the spec proposed.
- Nothing is merged or deployed.

## Review Focus

- A post that mixes photos and a video: order is kept, a failed video upload is not repeated. Test in Task 2.
- The request repeated after error 6 carries the same body (message, attachments). Test in Task 1.
- Error 5 in the middle of the photos still asks for a token refresh: covered by the existing error 5 test.
- Codes 9 and 29 and `ERR_UPLOAD_*` keep their behaviour: covered by existing tests.

### Task 1: Repeat a single call on error 6

**Files:** `vk.response.ts`, `vk.provider.ts`, tests in `vk.provider.spec.ts` (all in `libraries/nestjs-libraries/src/integrations/social/`)

**Interfaces:** produces `export class VkRateLimitError extends Error` and `private callVk<T>(method: string, request: () => Promise<Response>): Promise<T>`

- [ ] Add the test "repeats wall.post with the same message and attachments after error 6"; see it fail
- [ ] Throw `VkRateLimitError` for code 6 with the present message; codes 9 and 29 stay plain `Error`
- [ ] Run the five publishing calls through `callVk`; analytics keep `callAnalyticsVk`
- [ ] The nine error 6 tests pass, apart from call counts that need Task 2

### Task 2: One file at a time, 6 attempts, reason in the last error

**Files:** `vk.provider.ts`, `vk.provider.spec.ts`, `media.source.contract.spec.ts`, `.github/workflows/tests.yml`

- [ ] Add the test "keeps the order of photos and a video"; see it fail on parallel uploads
- [ ] Change the old test of invalid upload fields from 3 to 6 attempts; see it fail
- [ ] Replace `Promise.all` in `uploadMedia` with a loop, extend the pause list
- [ ] Keep the reason of a failed upload beside the error and add it to the message only when the attempts are over
- [ ] Make the VK line of `media.source.contract.spec.ts` independent of indentation and drop its exclusion from `tests.yml`, as the comment there asks
- [ ] `vk*.spec.ts` and `media.source.contract.spec.ts` pass, `vk.group.provider.*` has no diff

### Task 3: Verify

- [ ] Full vitest run; only failures caused by this computer are allowed, and each is named
- [ ] Type check of the changed files; `build` and `tests` are green on PR #44; then mark it ready for review
