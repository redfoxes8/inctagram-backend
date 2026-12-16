import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  POST_COMMENT_DEFAULT_PAGE_SIZE,
  POST_COMMENT_MAX_CURSOR_LENGTH,
  POST_COMMENT_MAX_LENGTH,
  POST_COMMENT_MAX_PAGE_SIZE,
} from '../../../../../../../libs/common/src/validation/post-comment-limits';
import { LikeStateDto } from './post-likes.dto';

export class CreatePostCommentDto {
  @ApiProperty({ minLength: 1, maxLength: POST_COMMENT_MAX_LENGTH })
  @IsString()
  @Length(1, POST_COMMENT_MAX_LENGTH)
  text: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Visible parent on this post',
  })
  @IsOptional()
  @IsUUID()
  parentCommentId?: string | null;
}

export class ListPostCommentsDto {
  @ApiPropertyOptional({
    default: POST_COMMENT_DEFAULT_PAGE_SIZE,
    minimum: 1,
    maximum: POST_COMMENT_MAX_PAGE_SIZE,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(POST_COMMENT_MAX_PAGE_SIZE)
  pageSize?: number;

  @ApiPropertyOptional({
    description: 'Opaque cursor for this post and viewer',
    maxLength: POST_COMMENT_MAX_CURSOR_LENGTH,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(POST_COMMENT_MAX_CURSOR_LENGTH)
  cursor?: string;
}

class CommentAuthorDto {
  @ApiProperty({ format: 'uuid' })
  userId: string;

  @ApiProperty({ type: String, nullable: true })
  username: string | null;

  @ApiProperty({ type: String, nullable: true })
  avatarUrl: string | null;
}

export class PostCommentDto extends LikeStateDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  postId: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  parentCommentId: string | null;

  @ApiProperty()
  text: string;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  @ApiProperty({ type: CommentAuthorDto })
  author: CommentAuthorDto;
}

export class PostCommentPageDto {
  @ApiProperty({ type: [PostCommentDto] })
  items: PostCommentDto[];

  @ApiProperty({ description: 'Visible comments and replies across all pages' })
  commentsCount: number;

  @ApiProperty({ type: String, nullable: true })
  nextCursor: string | null;
}
