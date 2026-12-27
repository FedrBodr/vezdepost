import { IsOptional, IsString } from 'class-validator';

export class IntegrationGroupDto {
  // empty removes the channel from its group
  @IsOptional()
  @IsString()
  group?: string;
}
