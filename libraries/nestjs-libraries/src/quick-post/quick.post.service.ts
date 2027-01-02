import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import {
  PostValidationResult,
  selectPostValidationFailure,
} from '@gitroom/nestjs-libraries/database/prisma/posts/post.validation';
import type { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import type { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import type { CapabilityDiagnostic } from '@gitroom/helpers/utils/platform.capability.types';
import {
  POST_CONTENT_MAX_DEPTH,
  postContentDepth,
  postContentPlainText,
  sanitizeQuickPostContent,
} from '@gitroom/helpers/utils/sanitize.post.content';
import { appUrl, urlLabel } from '@gitroom/helpers/utils/site.url';

/** A problem the user can fix; its message is shown as is. */
export class QuickPostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuickPostError';
  }
}

export type QuickPostSchedule =
  | { type: 'now' }
  | { type: 'queue' }
  | { type: 'date'; date: string };

export type QuickPostMedia = { id: string; path: string };

export type QuickPostInput = {
  text: string;
  /**
   * Editor HTML from the phone; optional, sanitized, wins over `text`.
   * Missing, null or '' all mean plain `text`.
   */
  html?: string | null;
  media: QuickPostMedia[];
  integrationIds: string[];
  schedule: QuickPostSchedule;
};

export type QuickPostChannel = {
  id: string;
  name: string;
  providerIdentifier: string;
};

export type QuickPostResult = {
  published: Array<{ id: string; name: string }>;
  failed: Array<{ id: string; name: string; error: string }>;
};

export type QuickPostDeps = {
  integrationService: Pick<
    IntegrationService,
    'getIntegrationsList' | 'findFreeDateTime'
  >;
  postsService: Pick<
    PostsService,
    'validatePosts' | 'mapTypeToPost' | 'createPost' | 'findFreeDateTime'
  >;
  now?: () => Date;
};

// Verbatim from telegram.assistant.draft.ts: only these three characters.
const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The phone's formatted body after sanitizing, or '' when there is none to
 * use: missing, null, '', or nothing visible left once cleaned (spaces,
 * &nbsp;, invisible format characters such as U+200B/U+2060/U+FEFF, <p></p>,
 * <p><br></p>, only stripped tags). The check only answers "anything
 * visible?"; the kept html is never altered by it. Markup nested deeper than
 * any editor produces is refused.
 */
export const formattedQuickPostContent = (html?: string | null) => {
  if (!html) {
    return '';
  }
  if (postContentDepth(html) > POST_CONTENT_MAX_DEPTH) {
    throw new QuickPostError('Слишком сложное оформление текста');
  }
  const clean = sanitizeQuickPostContent(html);
  return postContentPlainText(clean).replace(/[\s\p{Z}\p{Cf}]/gu, '')
    ? clean
    : '';
};

/**
 * The post body as editor HTML: the formatted body when it has visible text,
 * otherwise the plain-text conversion, exactly as for callers that never send
 * html (the chat assistant, older clients).
 */
export const quickPostContent = (
  input: Pick<QuickPostInput, 'text' | 'html'>
) => formattedQuickPostContent(input.html) || plainTextToHtml(input.text);

/** Plain text to the editor's HTML: one paragraph per non-empty line. */
export const plainTextToHtml = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('');

/**
 * The shared content check words its errors in English for the dashboard;
 * the phone and the assistant show them as is, so the common ones are
 * reworded by diagnostic code. Unknown codes keep the original text.
 */
const contentErrorMessage = (
  item: PostValidationResult & {
    contentMessages?: Pick<CapabilityDiagnostic, 'code' | 'severity' | 'limit'>[];
  }
) => {
  const diagnostic = item.contentMessages?.find(
    ({ severity }) => severity === 'error'
  );
  switch (diagnostic?.code) {
    case 'text-too-long':
      return `слишком длинный текст (максимум ${diagnostic.limit})`;
    case 'too-many-media':
      return `слишком много вложений (максимум ${diagnostic.limit})`;
    case 'unsupported-media':
      return 'канал не принимает такие вложения';
    default:
      return item.contentError || 'контент не подходит для канала';
  }
};

export const validationMessage = (
  item: Parameters<typeof contentErrorMessage>[0]
) => {
  const failure = selectPostValidationFailure([item], false);
  switch (failure?.category) {
    case 'empty-content':
      return 'пустой пост';
    case 'invalid-settings':
      return (
        item.settingsError ||
        `нужны настройки канала — опубликуйте его через ${urlLabel(appUrl())}`
      );
    case 'provider-validity':
      return String(item.errors);
    case 'too-long':
      return `слишком длинный текст (максимум ${item.maximumCharacters})`;
    case 'content-error':
      return contentErrorMessage(item);
    default:
      return undefined;
  }
};

// Nest HTTP exceptions keep the useful text in their response body.
export const errorText = (error: unknown) => {
  const response = (error as { getResponse?: () => unknown }).getResponse?.();
  const message = (response as { message?: unknown } | undefined)?.message;
  if (Array.isArray(message)) {
    return message.join('; ');
  }
  if (typeof message === 'string') {
    return message;
  }
  return (error as Error)?.message || 'ошибка публикации';
};

/** Creates one dashboard post per selected channel with default settings. */
export class QuickPostService {
  constructor(private readonly deps: QuickPostDeps) {}

  private now() {
    return (this.deps.now ?? (() => new Date()))();
  }

  private async activeIntegrations(organizationId: string) {
    const integrations = await this.deps.integrationService.getIntegrationsList(
      organizationId
    );
    return integrations.filter(
      (integration) =>
        !integration.disabled &&
        !integration.refreshNeeded &&
        !integration.inBetweenSteps
    );
  }

  async listChannels(organizationId: string): Promise<QuickPostChannel[]> {
    return (await this.activeIntegrations(organizationId)).map(
      ({ id, name, providerIdentifier }) => ({ id, name, providerIdentifier })
    );
  }

  /**
   * One date for every channel, resolved before any post is created, so
   * "queue" behaves like the editor's main flow (a single organization-wide
   * slot) rather than staggering the same post across channels.
   */
  private async resolveSchedule(
    organizationId: string,
    schedule: QuickPostSchedule
  ): Promise<{ type: 'now' | 'schedule'; date: string }> {
    switch (schedule.type) {
      case 'now':
        return { type: 'now', date: this.now().toISOString() };
      case 'queue': {
        // findFreeDateTime recurses day by day until it finds a slot, so an
        // organization without posting times would never return.
        const times = await this.deps.integrationService.findFreeDateTime(
          organizationId
        );
        if (!times.length) {
          throw new QuickPostError(
            'У каналов нет расписания — задайте время публикации'
          );
        }
        return {
          type: 'schedule',
          date: await this.deps.postsService.findFreeDateTime(organizationId),
        };
      }
      case 'date':
        return { type: 'schedule', date: schedule.date };
    }
  }

  async publish(
    organizationId: string,
    input: QuickPostInput,
    creationMethod: 'WEB' | 'API'
  ): Promise<QuickPostResult> {
    const ids = Array.from(new Set(input.integrationIds));
    if (!ids.length) {
      throw new QuickPostError('Выберите хотя бы один канал');
    }
    // A formatted body is only used when it has visible text, so the empty
    // post rule is the one from before html existed, on `text` and media.
    const formatted = formattedQuickPostContent(input.html);
    const content = formatted || plainTextToHtml(input.text);
    if (!formatted && !input.text.trim() && !input.media.length) {
      throw new QuickPostError('Пустой пост');
    }
    if (
      input.schedule.type === 'date' &&
      new Date(input.schedule.date).getTime() <= this.now().getTime()
    ) {
      throw new QuickPostError('Дата публикации уже прошла');
    }

    const integrations = (await this.activeIntegrations(organizationId)).filter(
      (integration) => ids.includes(integration.id)
    );
    if (!integrations.length) {
      throw new QuickPostError(
        'Выбранные каналы недоступны — подключите их заново'
      );
    }

    const when = await this.resolveSchedule(organizationId, input.schedule);
    const image = input.media.map(({ id, path }) => ({ id, path }));

    const result: QuickPostResult = { published: [], failed: [] };
    for (const integration of integrations) {
      const settings = { __type: integration.providerIdentifier };
      const channel = { id: integration.id, name: integration.name };
      try {
        const [validation] = await this.deps.postsService.validatePosts(
          organizationId,
          [
            {
              integration: { id: integration.id },
              settings,
              value: [{ content, image }],
            },
          ]
        );
        const problem = validationMessage(validation);
        if (problem) {
          result.failed.push({ ...channel, error: problem });
          continue;
        }
        const body = await this.deps.postsService.mapTypeToPost(
          {
            ...when,
            shortLink: false,
            tags: [],
            posts: [
              {
                integration,
                group: makeId(10),
                settings,
                value: [{ content, id: makeId(10), delay: 0, image }],
              },
            ],
          } as any,
          organizationId
        );
        await this.deps.postsService.createPost(
          organizationId,
          body,
          creationMethod
        );
        result.published.push(channel);
      } catch (error) {
        result.failed.push({ ...channel, error: errorText(error) });
      }
    }
    return result;
  }
}
