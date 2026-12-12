import type { PostViewType } from '../post.types';

export type FollowingFeedCursor = { createdAt: string; id: string };

export type FollowingFeedPageFilter = {
  authorIds: string[];
  after: FollowingFeedCursor | null;
  limit: number;
};

export type FollowingFeedPost = Omit<PostViewType, 'images'>;

export type FollowingFeedImage = {
  postId: string;
  id: string;
  fileId: string;
  order: number;
};

export abstract class FollowingFeedRepository {
  abstract findPage(filter: FollowingFeedPageFilter): Promise<FollowingFeedPost[]>;

  abstract findImages(postIds: string[]): Promise<FollowingFeedImage[]>;
}
