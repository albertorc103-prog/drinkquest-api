import { IsOptional, IsString, MaxLength } from 'class-validator';

export class SyncBarSubscriptionDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  sessionId?: string | null;
}
