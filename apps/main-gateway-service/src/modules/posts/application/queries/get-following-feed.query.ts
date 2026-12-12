import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { FollowRepository } from '../../../users/domain/interfaces/follow.repository';
import { IProfileQueryRepository } from '../../../users/domain/interfaces/user-profile.query-repository.interface';
import type {
  FollowingFeedPostDto,
  FollowingFeedResponseDto,
} from '../../api/dto/following-feed.dto';
import { PostResponseMapper } from '../../api/mappers/post-response.mapper';
import { PostGrpcClient } from '../../infrastructure/post-grpc.client';

export class GetFollowingFeedQuery {
  constructor(public readonly input: { viewerId: string; pageSize?: number; cursor?: string }) {}
}

@QueryHandler(GetFollowingFeedQuery)
export class GetFollowingFeedHandler implements IQueryHandler<
  GetFollowingFeedQuery,
  FollowingFeedResponseDto
> {
  constructor(
    private readonly follows: FollowRepository,
    private readonly profiles: IProfileQueryRepository,
    private readonly posts: PostGrpcClient,
  ) {}

  async execute({ input }: GetFollowingFeedQuery): Promise<FollowingFeedResponseDto> {
    const authorIds = await this.follows.findFollowedAuthorIds(input.viewerId);
    const page = await this.posts.getFollowingFeed({ ...input, authorIds });
    const posts = page.posts ?? [];
    if (posts.length === 0) return { posts: [], hasMore: false, nextCursor: null };

    const ownerIds = [...new Set(posts.map((post) => post.ownerId))];
    const profiles = await this.profiles.getSummariesByUserIds(ownerIds);
    const byUserId = new Map(profiles.map((profile) => [profile.userId, profile]));
    return {
      posts: posts.map((post): FollowingFeedPostDto => {
        const view = PostResponseMapper.toPostWriteResponse(post);
        return {
          ...view,
          images: view.images.map((image) => ({ ...image, url: image.url ?? '' })),
          author: byUserId.get(post.ownerId) ?? {
            userId: post.ownerId,
            username: null,
            avatarUrl: null,
          },
          commentsCount: post.commentsCount ?? 0,
          likesCount: post.likesCount ?? 0,
          isLiked: post.isLiked ?? false,
          isFollowing: true,
        };
      }),
      hasMore: page.hasMore ?? false,
      nextCursor: page.nextCursor ?? null,
    };
  }
}
