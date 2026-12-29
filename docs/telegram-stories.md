Project: vezdepost
Document: runbook

# Telegram Stories connector

Publishes a post's photos and videos as a series of personal Telegram Stories
through the Telegram Business Bot API (`postStory`). Design:
`docs/superpowers/specs/2026-09-25-telegram-business-stories-design.md`.

## How it works

- Channel identifier `telegram-stories`; it reuses the Vezdepost bot
  (`TELEGRAM_TOKEN`).
- The user opens the bot through a personal link (`/start <nonce>`), then adds
  it in `Settings → Telegram Business → Chatbots` with "Manage stories"
  enabled. Since Bot API 10.0 (2026-05-08) bots can also manage accounts
  without Telegram Premium, so Premium is not a requirement of the connector.
- The integration stores the owner's Telegram user ID (`internalId`) and the
  `business_connection_id` (`token`).
- Every attached file becomes one story (1–10 per post). Photos become
  1080×1920 JPEG; videos are transcoded with ffmpeg to 720×1280 H.265, at most
  60 s and 30 MB.
- Post text goes on the first story by default; each story can use the post
  text, no text or its own text. Lifetime: 6/12/24 (default)/48 hours.
- Retries skip stories already published (per-frame progress in Redis,
  30 days). A story whose outcome is unknown after a timeout is not re-sent;
  the post error asks the user to check their stories.
- If the user disables the bot or revokes "Manage stories", the next
  publication marks the channel for reconnection.
- Premium: the channel card still shows a "Premium" badge. Before each publication
  the connector reads `user.is_premium` from `getBusinessConnection`; without
  Premium it publishes with a 24-hour lifetime (custom lifetimes are a Premium
  feature). If Telegram refuses a story without a link with a `PREMIUM` error,
  the channel is marked for reconnection with "Telegram Premium expired".
- MCP: `integrationSchema` exposes `active_period` and `frames`
  (`{ text: 'post' | 'none' | 'custom', caption, link, linkPosition }` by media
  position).

## Link sticker

Each story can have one tappable link (Telegram allows up to 3 per story):
`frames[].link`, a full `https://` address, and `frames[].linkPosition`,
`bottom` (default), `center` or `top`. In the editor these are the "Link"
field and the position select of every story.

![Link sticker on a light, dark and colored photo and on a video](images/telegram-stories-link-sticker.jpg)

- Telegram does not draw anything for a link: `StoryAreaTypeLink` is an
  invisible tappable rectangle. Vezdepost draws the sticker itself while
  preparing the photo or video (`telegram.stories.media.ts`) and puts the area
  exactly over it. Both come from the same `stickerBox`, in pixels of a
  1080×1920 story.
- The sticker shows the address in capitals without `https://`, `www.`, the
  query and the hash; a long one is cut with "…". The tap opens the full
  address.
- The letters are outlines in `telegram.stories.link.glyphs.ts` (Golos Text
  Bold: Latin, Cyrillic, digits, URL punctuation), so the result does not depend
  on the fonts of the server. Other scripts are shown in their encoded form.
- The sticker stays out of the top 280 px and the bottom 340 px of the 1920,
  where Telegram shows the author, the caption and the reply field. These
  margins are an estimate, to be checked on a real story.
- Not confirmed: whether the account needs Premium for a link posted through
  the Bot API (its documentation does not say). If Telegram answers with a
  `PREMIUM` error to a story with a link, the post fails with that reason and
  the channel stays connected.

## Errors

The user sees the text of `bad_body` failures only, so the provider ends every
failure of a publication as one: "Published 0/1 stories. Story 1: Telegram
rejected the story: …". Exception: a lost connection to the business account
marks the channel for reconnection. Only network failures, 429 and 5xx are
tried again (3 attempts, 10 seconds apart); a broken file or a refusal fails at
once. Stories that went out, or may have, are never re-sent. An unexpected error
is shown as a general text, its details are in the orchestrator log
("Telegram Stories publication failed").

## Telegram updates

All Telegram connection wizards now read bot updates through one Redis-locked
poller (`telegram.updates.hub.ts`) with
`allowed_updates = message, channel_post, business_connection`. The client
offset parameter of `/integrations/telegram/updates` is ignored.

## Rollout

1. Deploy with `TELEGRAM_STORIES_ORG_IDS` empty (connector hidden). Check that
   connecting a Telegram group/channel still works.
2. Owner: in @BotFather → `/mybots` → the Vezdepost bot
   (`@fedrbodr_postiz_bot`) → Bot Settings → **Secretary Mode** → Turn on
   (formerly "Business Mode").
3. After the autodeploy of the compose change, run
   `docs/server-scripts/26-configure-telegram-stories.sh` (usage in its
   header). It finds the owner's organizations by email, writes
   `TELEGRAM_STORIES_ORG_IDS`, recreates `postiz` and verifies it.
   Production's provider allowlist is hard-coded in
   `docker-compose.override.yaml` (`ENABLED_SOCIAL_INTEGRATIONS`), so
   `telegram-stories` is listed there.
4. Owner acceptance (personal account, manual):
   - connect Telegram Stories from "Add channel";
   - publish one photo and one video; check order, lifetime and texts;
   - set custom text on the second story and "no text" on the first;
   - revoke "Manage stories" and publish again: the channel asks for
     reconnection.

The production image now includes `ffmpeg` (`Dockerfile.dev`).
