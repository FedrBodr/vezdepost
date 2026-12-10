import { IsOptional, IsString } from 'class-validator';

export class DeleteAccountDto {
  // accounts with a password confirm with it
  @IsString()
  @IsOptional()
  password?: string;

  // accounts without a password (social sign-in) type their email address
  @IsString()
  @IsOptional()
  email?: string;
}
