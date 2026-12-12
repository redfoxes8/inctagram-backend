import { Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DomainException, DomainExceptionCode } from '../../../../../../../libs/common/src';
import { PostConfig } from '../../../../core/post.config';
import {
  PostLikesRepository,
  type LikeKind,
  type LikeSummary,
  type SetLikeInput,
} from '../../domain/interfaces/post-likes.repository';

@Injectable()
export class PostLikesService {
  constructor(
    private readonly likes: PostLikesRepository,
    private readonly config: PostConfig,
  ) {}

  async set(input: SetLikeInput): Promise<LikeSummary> {
    if (
      !isUUID(input.postId) ||
      !isUUID(input.userId) ||
      (input.commentId !== undefined && !isUUID(input.commentId))
    ) {
      throw new DomainException({
        code: DomainExceptionCode.BadRequest,
        message: 'Invalid like target or author',
      });
    }
    if (!this.config.userProjectionSyncEnabled) {
      throw new DomainException({
        code: DomainExceptionCode.ServiceUnavailable,
        message: 'Like moderation unavailable',
      });
    }
    return this.likes.set(input);
  }

  async enrich<Item extends { id: string }>(input: {
    kind: LikeKind;
    items: Item[];
    viewerId?: string;
  }): Promise<(Item & { likesCount: number; isLiked?: boolean })[]> {
    const { kind, items, viewerId } = input;
    const stats = this.config.userProjectionSyncEnabled
      ? await this.likes.read({ kind, ids: items.map((item) => item.id), viewerId })
      : new Map<string, LikeSummary>();

    return items.map((item) => {
      const summary = stats.get(item.id);
      return {
        ...item,
        likesCount: summary?.likesCount ?? 0,
        isLiked: viewerId === undefined ? undefined : (summary?.isLiked ?? false),
      };
    });
  }
}
