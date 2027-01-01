import {
  IsDefined,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { JSONSchema } from 'class-validator-jsonschema';
import { MediaDto } from '@gitroom/nestjs-libraries/dtos/media/media.dto';

// Limits of draft/add:
// https://developers.weixin.qq.com/doc/service/api/draftbox/draftmanage/api_draft_add.html
export class WechatDto {
  @IsDefined({ message: 'Укажите заголовок статьи' })
  @IsString()
  @Matches(/\S/, { message: 'Укажите заголовок статьи' })
  @MaxLength(32, { message: 'Заголовок статьи WeChat — не длиннее 32 знаков' })
  @JSONSchema({
    description: 'Title of the article, up to 32 characters',
  })
  title: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => MediaDto)
  @JSONSchema({
    description:
      'Cover picture of the article, required when the post has no attached picture (the first one is used then)',
  })
  main_image?: MediaDto;

  @IsOptional()
  @IsString()
  @MaxLength(16, { message: 'Имя автора в WeChat — не длиннее 16 знаков' })
  @JSONSchema({
    description: 'Author name shown under the title, up to 16 characters',
  })
  author?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120, {
    message: 'Краткое описание в WeChat — не длиннее 120 знаков',
  })
  @JSONSchema({
    description:
      'Short summary of the article, up to 120 characters, WeChat takes the beginning of the text when it is empty',
  })
  digest?: string;
}
