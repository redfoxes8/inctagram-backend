import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import {
  FOLLOWING_FEED_DEFAULT_PAGE_SIZE,
  FOLLOWING_FEED_MAX_CURSOR_LENGTH,
  FOLLOWING_FEED_MAX_PAGE_SIZE,
} from '../../../../../../../libs/common/src/pagination/following-feed-limits';
import { PostWriteResponseDto } from './post-response.dto';

export class FollowingFeedQueryDto {
  @ApiPropertyOptional({
    default: FOLLOWING_FEED_DEFAULT_PAGE_SIZE,
    minimum: 1,
    maximum: FOLLOWING_FEED_MAX_PAGE_SIZE,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(FOLLOWING_FEED_MAX_PAGE_SIZE)
  pageSize?: number;

  @ApiPropertyOptional({
    description: 'Opaque cursor from the previous page for this viewer',
    maxLength: FOLLOWING_FEED_MAX_CURSOR_LENGTH,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(FOLLOWING_FEED_MAX_CURSOR_LENGTH)
  cursor?: string;
}

class FollowingFeedAuthorDto {
  @ApiProperty({ format: 'uuid' })
  userId: string;

  @ApiProperty({ type: String, nullable: true })
  username: string | null;

  @ApiProperty({ type: String, nullable: true })
  avatarUrl: string | null;
}

export class FollowingFeedPostDto extends PostWriteResponseDto {
  @ApiProperty({ type: FollowingFeedAuthorDto })
  author: FollowingFeedAuthorDto;

  @ApiProperty({ description: 'Number of visible comments and replies' })
  commentsCount: number;

  @ApiProperty({ description: 'Number of visible likes' })
  likesCount: number;

  @ApiProperty({ description: 'Whether the viewer likes the post' })
  isLiked: boolean;

  @ApiProperty({ example: true, description: 'Follow state used to load this page' })
  isFollowing: boolean;
}

export class FollowingFeedResponseDto {
  @ApiProperty({ type: [FollowingFeedPostDto] })
  posts: FollowingFeedPostDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor: string | null;

  @ApiProperty()
  hasMore: boolean;
}
