import {
  callTelegramApi,
  callTelegramApiMultipart,
} from '@gitroom/nestjs-libraries/integrations/social/telegram.rich.api';

export type TelegramBusinessConnection = {
  id: string;
  user: {
    id: number;
    first_name?: string;
    last_name?: string;
    username?: string;
    is_premium?: boolean;
  };
  is_enabled: boolean;
  rights?: { can_manage_stories?: boolean };
};

/** Percentages of the story width and height, x and y are the area's center. */
export type TelegramStoryArea = {
  position: {
    x_percentage: number;
    y_percentage: number;
    width_percentage: number;
    height_percentage: number;
    rotation_angle: number;
    corner_radius_percentage: number;
  };
  type: { type: 'link'; url: string };
};

export type PostStoryParams = {
  businessConnectionId: string;
  kind: 'photo' | 'video';
  file: Buffer;
  durationSeconds?: number;
  activePeriod: number;
  caption?: string;
  areas?: TelegramStoryArea[];
};

export class TelegramBusinessApi {
  constructor(private readonly token = process.env.TELEGRAM_TOKEN || '') {}

  getBusinessConnection(id: string) {
    return callTelegramApi<TelegramBusinessConnection>(
      this.token,
      'getBusinessConnection',
      { business_connection_id: id }
    );
  }

  postStory(params: PostStoryParams) {
    const content =
      params.kind === 'photo'
        ? { type: 'photo', photo: 'attach://story' }
        : {
            type: 'video',
            video: 'attach://story',
            duration: params.durationSeconds,
            is_animation: false,
          };
    return callTelegramApiMultipart<{ id: number }>(
      this.token,
      'postStory',
      {
        business_connection_id: params.businessConnectionId,
        content: JSON.stringify(content),
        active_period: String(params.activePeriod),
        ...(params.caption
          ? { caption: params.caption, parse_mode: 'HTML' }
          : {}),
        ...(params.areas?.length
          ? { areas: JSON.stringify(params.areas) }
          : {}),
      },
      {
        field: 'story',
        filename: params.kind === 'photo' ? 'story.jpg' : 'story.mp4',
        contentType: params.kind === 'photo' ? 'image/jpeg' : 'video/mp4',
        data: params.file,
      }
    );
  }
}
