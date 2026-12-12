import { Injectable, Logger } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DomainException, DomainExceptionCode } from '../../../../../../../libs/common/src';
import {
  FOLLOWING_FEED_DEFAULT_PAGE_SIZE,
  FOLLOWING_FEED_MAX_PAGE_SIZE,
} from '../../../../../../../libs/common/src/pagination/following-feed-limits';
import {
  FollowingFeedRepository,
  type FollowingFeedImage,
} from '../../domain/interfaces/following-feed.repository';
import type { FileDataViewType, PostViewType } from '../../domain/post.types';
import { FileGrpcClient } from '../../infrastructure/grpc/file-grpc.client';
import {
  decodeFollowingFeedCursor,
  encodeFollowingFeedCursor,
} from '../utils/following-feed-cursor';
import { PostCommentsService } from './post-comments.service';
import { PostLikesService } from './post-likes.service';

type FollowingFeedInput = {
  viewerId: string;
  authorIds?: string[];
  cursor?: string;
  pageSize?: number;
};

type FollowingFeedPage = {
  posts: (PostViewType & { commentsCount: number; likesCount: number; isLiked?: boolean })[];
  nextCursor?: string;
  hasMore: boolean;
};

@Injectable()
export class FollowingFeedService {
  private readonly logger = new Logger(FollowingFeedService.name);

  constructor(
    private readonly feed: FollowingFeedRepository,
    private readonly files: FileGrpcClient,
    private readonly comments: PostCommentsService,
    private readonly likes: PostLikesService,
  ) {}

  async getPage(input: FollowingFeedInput): Promise<FollowingFeedPage> {
    const { viewerId, authorIds = [], pageSize = FOLLOWING_FEED_DEFAULT_PAGE_SIZE, cursor } = input;
    if (
      !isUUID(viewerId) ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > FOLLOWING_FEED_MAX_PAGE_SIZE ||
      authorIds.some((authorId) => !isUUID(authorId))
    ) {
      throw new DomainException({
        code: DomainExceptionCode.BadRequest,
        message: 'Invalid following feed request',
      });
    }

    const after = cursor === undefined ? null : decodeFollowingFeedCursor({ viewerId, cursor });
    if (authorIds.length === 0) return { posts: [], hasMore: false };

    const rows = await this.feed.findPage({ authorIds, after, limit: pageSize + 1 });
    if (rows.length === 0) return { posts: [], hasMore: false };

    const hasMore = rows.length > pageSize;
    const page = rows.slice(0, pageSize);
    const postIds = page.map((post) => post.id);
    const [images, comments, posts] = await Promise.all([
      this.feed.findImages(postIds).then((result) => this.loadImages(result)),
      this.comments.countVisibleByPosts(postIds),
      this.likes.enrich({ kind: 'post', items: page, viewerId }),
    ]);
    const last = page[page.length - 1];
    return {
      posts: posts.map((post) => ({
        ...post,
        images: images.get(post.id) ?? [],
        commentsCount: comments.get(post.id) ?? 0,
      })),
      hasMore,
      nextCursor: hasMore
        ? encodeFollowingFeedCursor({
            viewerId,
            id: last.id,
            createdAt: last.createdAt.toISOString(),
          })
        : undefined,
    };
  }

  private async loadImages(rows: FollowingFeedImage[]): Promise<Map<string, FileDataViewType[]>> {
    const byPost = new Map<string, FileDataViewType[]>();
    if (rows.length === 0) return byPost;

    const fileIds = [...new Set(rows.map((image) => image.fileId))];
    const response = await this.files.getPhotoFilesByIds({ fileIds }).catch(() => {
      this.logger.warn('Image metadata unavailable for following feed page');
      return { files: {} };
    });
    const files: Record<string, { fileUrl: string }> = response.files ?? {};
    for (const { postId, ...image } of rows) {
      const images = byPost.get(postId) ?? [];
      images.push({ ...image, url: files[image.fileId]?.fileUrl ?? '' });
      byPost.set(postId, images);
    }
    return byPost;
  }
}
