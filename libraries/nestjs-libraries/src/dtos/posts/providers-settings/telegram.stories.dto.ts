import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { JSONSchema } from 'class-validator-jsonschema';
import { Type } from 'class-transformer';
import {
  TELEGRAM_STORY_ACTIVE_PERIODS,
  TELEGRAM_STORY_LINK_MAX,
  TELEGRAM_STORY_LINK_POSITIONS,
  TELEGRAM_STORY_LINK_URL,
  TELEGRAM_STORY_MAX_FRAMES,
} from '@gitroom/helpers/utils/telegram.stories.constants';

export class TelegramStoryFrameDto {
  @IsOptional()
  @IsString()
  mediaId?: string;

  @IsIn(['post', 'none', 'custom'])
  text: 'post' | 'none' | 'custom';

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  caption?: string;

  @ValidateIf((o) => o.link)
  @MaxLength(TELEGRAM_STORY_LINK_MAX)
  @IsUrl(TELEGRAM_STORY_LINK_URL, {
    message: 'The story link must be a full https:// address',
  })
  @JSONSchema({
    description:
      'Optional https:// address. A link sticker with this address is drawn on the story and opens it on tap',
  })
  link?: string;

  @IsOptional()
  @IsIn([...TELEGRAM_STORY_LINK_POSITIONS])
  @JSONSchema({
    description: 'Where the link sticker is drawn, bottom by default',
  })
  linkPosition?: 'bottom' | 'center' | 'top';
}

export class TelegramStoriesDto {
  @IsOptional()
  @IsIn([...TELEGRAM_STORY_ACTIVE_PERIODS])
  active_period?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(TELEGRAM_STORY_MAX_FRAMES)
  @ValidateNested({ each: true })
  @Type(() => TelegramStoryFrameDto)
  frames?: TelegramStoryFrameDto[];
}
