'use client';

import React, { FC, useCallback, useMemo } from 'react';
import dayjs from 'dayjs';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import {
  QueueItem,
  useMobileQueue,
} from '@gitroom/frontend/components/mobile/use.mobile.queue';
import {
  HistoryItem,
  useMobileHistory,
} from '@gitroom/frontend/components/mobile/use.mobile.history';

const stripHtml = (html: string) =>
  html
    // the end of a line, of a heading or of a list item
    .replace(/<\/(p|h[1-6]|li|blockquote|pre|div)>|<br\s*\/?>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

const excerpt = (html: string) => {
  const text = stripHtml(html);
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
};

/**
 * One row per post: a desktop post spans several channels under one group,
 * and a quick post (/posts/quick) creates one group per channel with the same
 * text and the same date. Rows merge both for display only: nothing in the
 * data proves that same-text, same-time groups came from one quick post (the
 * quick post service, shared with the chat assistant, stays as it is), so a
 * merged row never deletes on a guess — see `MergedDeleteChoice`.
 */
type QueuePart = { group: string; channels: QueueItem['integration'][] };
type QueueGroup = {
  /** First group of the row, used as the React key; delete uses `parts`. */
  group: string;
  /** Post groups in the row, each with its channels; one per real post. */
  parts: QueuePart[];
  firstId: string;
  content: string;
  publishDate: string;
  releaseURL: string;
  states: string[];
  channels: QueueItem['integration'][];
};

const sameMoment = (post: HistoryItem) =>
  `${new Date(post.publishDate).getTime()}|${post.content}`;

export const groupQueue = (posts: HistoryItem[]): QueueGroup[] => {
  const byGroup = new Map<string, QueueGroup>();
  const byMoment = new Map<string, QueueGroup>();
  const rows: QueueGroup[] = [];
  for (const post of posts) {
    const state = post.state || 'QUEUE';
    const moment = sameMoment(post);
    // Merge by moment only for a post with text going to a channel the row
    // does not have yet: two posts in one channel, or two media-only posts,
    // are separate posts and must stay separate rows (and separate deletes).
    const sibling = byMoment.get(moment);
    const existing =
      byGroup.get(post.group) ||
      (stripHtml(post.content) &&
      sibling &&
      !sibling.channels.some((c) => c.id === post.integration.id)
        ? sibling
        : undefined);
    if (existing) {
      existing.channels.push(post.integration);
      existing.states.push(state);
      existing.releaseURL = existing.releaseURL || post.releaseURL || '';
      const part = existing.parts.find((p) => p.group === post.group);
      if (part) {
        part.channels.push(post.integration);
      } else {
        existing.parts.push({ group: post.group, channels: [post.integration] });
      }
      byGroup.set(post.group, existing);
      continue;
    }
    const row: QueueGroup = {
      group: post.group,
      parts: [{ group: post.group, channels: [post.integration] }],
      firstId: post.id,
      content: post.content,
      publishDate: post.publishDate,
      releaseURL: post.releaseURL || '',
      states: [state],
      channels: [post.integration],
    };
    byGroup.set(post.group, row);
    if (!byMoment.has(moment)) {
      byMoment.set(moment, row);
    }
    rows.push(row);
  }
  return rows;
};

type FeedStatus = 'scheduled' | 'publishing' | 'error' | 'published';

/** Status of a past group; a failure in any channel wins. */
export const pastStatus = (group: QueueGroup): FeedStatus =>
  group.states.includes('ERROR')
    ? 'error'
    : group.states.includes('QUEUE')
    ? 'publishing'
    : 'published';

const statusLabels: Record<
  FeedStatus,
  { key: string; fallback: string; className: string }
> = {
  scheduled: {
    key: 'mobile_feed_scheduled',
    fallback: 'Scheduled',
    className: 'text-textItemBlur',
  },
  publishing: {
    key: 'mobile_feed_publishing',
    fallback: 'Publishing',
    className: 'text-amber-400',
  },
  error: {
    key: 'mobile_feed_error',
    fallback: 'Error',
    className: 'text-red-400',
  },
  published: {
    key: 'mobile_feed_published',
    fallback: 'Published',
    className: 'text-green-400',
  },
};

const FeedRow: FC<{
  group: QueueGroup;
  status: FeedStatus;
  onDelete: (group: QueueGroup) => void;
}> = ({ group, status, onDelete }) => {
  const t = useT();
  const label = statusLabels[status];
  const href =
    status === 'published' && group.releaseURL
      ? group.releaseURL
      : `/p/${group.firstId}?share=true`;
  const deletable = status === 'scheduled' || status === 'error';
  return (
    <li className="flex flex-col gap-[8px] rounded-[12px] bg-newBgColorInner p-[12px]">
      <div className="flex items-center gap-[10px]">
        <div className="flex -space-x-[8px]">
          {group.channels.map((channel) => (
            <img
              key={channel.id}
              src={channel.picture}
              alt=""
              className="w-[32px] h-[32px] rounded-full object-cover border-2 border-newBgColorInner"
            />
          ))}
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-[14px] font-[600] truncate">
            {group.channels.map((c) => c.name).join(', ')}
          </div>
          <div className="text-[12px] text-textItemBlur">
            <span className={label.className}>
              {t(label.key, label.fallback)}
            </span>
            {' · '}
            {dayjs(group.publishDate).format('DD.MM HH:mm')}
          </div>
        </div>
      </div>
      <div className="text-[14px]">{excerpt(group.content)}</div>
      <div className="flex gap-[8px]">
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="flex-1 flex items-center justify-center h-[44px] rounded-[10px] bg-btnSimple text-btnText text-[13px] font-[600]"
        >
          {t('mobile_queue_open', 'Open')}
        </a>
        {deletable && (
          <button
            type="button"
            onClick={() => onDelete(group)}
            className="flex-1 h-[44px] rounded-[10px] bg-btnSimple text-amber-400 text-[13px] font-[600]"
          >
            {t('mobile_queue_delete', 'Delete')}
          </button>
        )}
      </div>
    </li>
  );
};

const channelNames = (channels: QueueItem['integration'][]) =>
  channels.map((c) => c.name).join(', ');

/**
 * Delete choice for a row that merges several post groups. The merge is only
 * a display guess (same text, same time), so the person picks explicitly:
 * every listed channel, or a single one; nothing is deleted on cancel.
 */
export const MergedDeleteChoice: FC<{
  parts: QueuePart[];
  onChoose: (groups: string[]) => void;
}> = ({ parts, onChoose }) => {
  const t = useT();
  const all = parts.flatMap((part) => part.channels);
  return (
    <div className="flex flex-col gap-[12px]">
      <p className="text-[15px]">
        {t(
          'mobile_feed_delete_merged',
          'These are identical posts in several channels. What should be deleted?'
        )}
      </p>
      <button
        type="button"
        onClick={() => onChoose(parts.map((part) => part.group))}
        className="min-h-[44px] px-[12px] rounded-[10px] bg-red-800 text-white text-[14px] font-[600]"
      >
        {`${t('mobile_feed_delete_in', 'Delete in')} ${all.length} ${t(
          'mobile_feed_delete_channels_count',
          'channels'
        )}: ${channelNames(all)}`}
      </button>
      {parts.map((part) => (
        <button
          key={part.group}
          type="button"
          onClick={() => onChoose([part.group])}
          className="min-h-[44px] px-[12px] rounded-[10px] bg-btnSimple text-amber-400 text-[14px] font-[600]"
        >
          {`${t('mobile_feed_delete_only', 'Only')}: ${channelNames(
            part.channels
          )}`}
        </button>
      ))}
      <button
        type="button"
        onClick={() => onChoose([])}
        className="min-h-[44px] px-[12px] rounded-[10px] bg-btnSimple text-btnText text-[14px] font-[600]"
      >
        {t('mobile_feed_delete_cancel', 'Cancel')}
      </button>
    </div>
  );
};

/**
 * One feed for every post: upcoming ones first (soonest on top), then sent,
 * failed and overdue ones, newest first.
 */
export const MobileQueueScreen: FC = () => {
  const t = useT();
  const fetch = useFetch();
  const modal = useModals();
  const { data, isLoading, mutate } = useMobileQueue();
  const history = useMobileHistory();
  const upcoming = useMemo(() => groupQueue(data?.posts || []), [data]);
  // A slot can pass between the two fetches; the past list wins then.
  const past = useMemo(() => groupQueue(history.posts), [history.posts]);
  const upcomingOnly = useMemo(() => {
    const seen = new Set(
      past.flatMap((group) => group.parts.map((part) => part.group))
    );
    return upcoming.filter(
      (group) => !group.parts.some((part) => seen.has(part.group))
    );
  }, [upcoming, past]);

  const askMerged = useCallback(
    (parts: QueuePart[]) =>
      new Promise<string[]>((resolve) => {
        modal.openModal({
          title: t('mobile_feed_delete_title', 'Delete the post?'),
          onClose: () => resolve([]),
          children: (close: () => void) => (
            <MergedDeleteChoice
              parts={parts}
              onChoose={(groups) => {
                resolve(groups);
                close();
              }}
            />
          ),
        });
      }),
    [modal, t]
  );

  const remove = useCallback(
    async (group: QueueGroup) => {
      let groups: string[];
      if (group.parts.length > 1) {
        groups = await askMerged(group.parts);
      } else {
        const yes = await deleteDialog(
          `${t('mobile_feed_delete_confirm', 'Delete this post?')} ${t(
            'mobile_queue_delete_channels',
            'Channels: '
          )}${channelNames(group.channels)}`,
          t('mobile_queue_delete_yes', 'Delete')
        );
        groups = yes ? [group.group] : [];
      }
      if (!groups.length) {
        return;
      }
      await Promise.all(
        groups.map((id) => fetch(`/posts/${id}`, { method: 'DELETE' }))
      );
      mutate();
      history.mutate();
    },
    [askMerged, fetch, mutate, history.mutate, t]
  );

  const empty =
    !isLoading &&
    !history.isLoading &&
    upcomingOnly.length === 0 &&
    past.length === 0;

  return (
    <div className="flex flex-col gap-[16px] pt-[16px]">
      <h1 className="text-[22px] font-[600]">
        {t('mobile_feed_title', 'Posts')}
      </h1>
      {empty ? (
        <p className="text-textItemBlur text-[15px]">
          {t('mobile_feed_empty', 'No posts yet')}
        </p>
      ) : (
        <ul className="flex flex-col gap-[8px]">
          {upcomingOnly.map((group) => (
            <FeedRow
              key={group.group}
              group={group}
              status="scheduled"
              onDelete={remove}
            />
          ))}
          {past.map((group) => (
            <FeedRow
              key={group.group}
              group={group}
              status={pastStatus(group)}
              onDelete={remove}
            />
          ))}
        </ul>
      )}
      {history.hasMore && (
        <button
          type="button"
          onClick={history.loadMore}
          className="h-[44px] rounded-[10px] bg-btnSimple text-btnText text-[14px] font-[600]"
        >
          {t('mobile_history_more', 'Show more')}
        </button>
      )}
    </div>
  );
};
