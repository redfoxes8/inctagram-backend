import { Injectable, Logger } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DomainException, DomainExceptionCode } from '../../../../../../../libs/common/src';
import {
  POST_COMMENT_DEFAULT_PAGE_SIZE,
  POST_COMMENT_MAX_LENGTH,
  POST_COMMENT_MAX_PAGE_SIZE,
} from '../../../../../../../libs/common/src/validation/post-comment-limits';
import { PostConfig } from '../../../../core/post.config';
import {
  PostCommentsRepository,
  type PostCommentInput,
  type PostCommentPage,
  type PostCommentRecord,
} from '../../domain/interfaces/post-comments.repository';
import { decodeCommentCursor, encodeCommentCursor } from '../utils/post-comment-cursor';

@Injectable()
export class PostCommentsService {
  private readonly logger = new Logger(PostCommentsService.name);

  constructor(
    private readonly comments: PostCommentsRepository,
    private readonly config: PostConfig,
  ) {}

  async create(input: PostCommentInput, requestId?: string): Promise<PostCommentRecord> {
    if (
      !isUUID(input.postId) ||
      !isUUID(input.authorId) ||
      (input.parentCommentId !== undefined && !isUUID(input.parentCommentId)) ||
      !input.text ||
      Array.from(input.text).length > POST_COMMENT_MAX_LENGTH ||
      input.text.includes(String.fromCharCode(0)) ||
      /[\uD800-\uDFFF]/u.test(input.text)
    ) {
      throw new DomainException({
        code: DomainExceptionCode.BadRequest,
        message: 'Invalid comment',
      });
    }
    this.requireModeration({ authorId: input.authorId, postId: input.postId, requestId });
    return this.comments.create(input, requestId);
  }

  async list(input: {
    postId: string;
    viewerId: string;
    cursor?: string;
    pageSize?: number;
  }): Promise<PostCommentPage & { nextCursor?: string }> {
    const { postId, viewerId, cursor, pageSize = POST_COMMENT_DEFAULT_PAGE_SIZE } = input;
    if (
      !isUUID(postId) ||
      !isUUID(viewerId) ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > POST_COMMENT_MAX_PAGE_SIZE
    ) {
      throw new DomainException({
        code: DomainExceptionCode.BadRequest,
        message: 'Invalid comment page',
      });
    }
    const after = cursor === undefined ? null : decodeCommentCursor({ postId, viewerId, cursor });
    this.requireModeration();
    const page = await this.comments.list({ postId, viewerId, limit: pageSize + 1, after });
    if (!page) {
      throw new DomainException({ code: DomainExceptionCode.NotFound, message: 'Post not found' });
    }
    if (page.items.length > pageSize) {
      const items = page.items.slice(0, pageSize);
      const last = items[items.length - 1];
      return {
        items,
        commentsCount: page.commentsCount,
        nextCursor: encodeCommentCursor({
          postId,
          viewerId,
          rank: last.authorId === viewerId ? 0 : 1,
          createdAt: last.createdAt.toISOString(),
          id: last.id,
        }),
      };
    }
    return page;
  }

  async countVisibleByPosts(postIds: string[]): Promise<Map<string, number>> {
    this.requireModeration();
    return this.comments.countVisibleByPosts(postIds);
  }

  private requireModeration(comment?: {
    authorId: string;
    postId: string;
    requestId?: string;
  }): void {
    if (!this.config.userProjectionSyncEnabled) {
      if (comment) {
        this.logger.warn({
          event: 'post.comment.create.moderation_unavailable',
          reason: 'profile_sync_disabled',
          ...comment,
        });
      }
      throw new DomainException({
        code: DomainExceptionCode.ServiceUnavailable,
        message: 'Comment moderation unavailable',
      });
    }
  }
}
