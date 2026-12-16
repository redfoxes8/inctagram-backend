import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import {
  FOLLOW_PAGE_DEFAULT_SIZE,
  FOLLOW_PAGE_MAX_CURSOR_LENGTH,
  FOLLOW_PAGE_MAX_SIZE,
} from '../../../application/queries/get-follow-page.query';

class FollowCountsDto {
  @ApiProperty({ format: 'uuid' })
  userId: string;

  @ApiProperty({ description: 'Number of followers with an existing, non-deleted account' })
  followersCount: number;

  @ApiProperty({ description: 'Number of followed accounts that are not deleted' })
  followingCount: number;
}

export class SetFollowResponseDto {
  @ApiProperty()
  isFollowing: boolean;

  @ApiProperty({ type: FollowCountsDto })
  actor: FollowCountsDto;

  @ApiProperty({ type: FollowCountsDto })
  target: FollowCountsDto;
}

export class FollowPageQueryDto {
  @ApiPropertyOptional({
    default: FOLLOW_PAGE_DEFAULT_SIZE,
    minimum: 1,
    maximum: FOLLOW_PAGE_MAX_SIZE,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(FOLLOW_PAGE_MAX_SIZE)
  pageSize?: number;

  @ApiPropertyOptional({
    description: 'Cursor returned for the previous page of this list',
    maxLength: FOLLOW_PAGE_MAX_CURSOR_LENGTH,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(FOLLOW_PAGE_MAX_CURSOR_LENGTH)
  cursor?: string;
}

class FollowListItemDto {
  @ApiProperty({ format: 'uuid' })
  userId: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null for an account without a profile',
  })
  username: string | null;

  @ApiProperty({ type: String, nullable: true })
  avatarUrl: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  followedAt: Date;
}

export class FollowPageResponseDto {
  @ApiProperty({ type: [FollowListItemDto] })
  items: FollowListItemDto[];

  @ApiProperty({ type: String, nullable: true, description: 'Null on the last or empty page' })
  nextCursor: string | null;
}
