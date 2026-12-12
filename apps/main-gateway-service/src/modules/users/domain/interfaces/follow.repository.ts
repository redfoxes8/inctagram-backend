export type FollowPair = {
  followerId: string;
  followingId: string;
};

export type FollowAccount = { isBanned: boolean; deletedAt: Date | null };

export type FollowCounts = {
  userId: string;
  followersCount: number;
  followingCount: number;
};

export type FollowStats = FollowCounts & { isFollowing: boolean };

export type FollowDirection = 'followers' | 'following';

export type FollowListEntry = {
  userId: string;
  username: string | null;
  avatarUrl: string | null;
  followedAt: Date;
};

export abstract class FollowRepository {
  abstract lockAccounts(input: FollowPair & { transaction: unknown }): Promise<{
    actor: FollowAccount | null;
    target: FollowAccount | null;
  }>;

  abstract exists(input: FollowPair & { transaction: unknown }): Promise<boolean>;

  abstract add(input: FollowPair & { transaction: unknown }): Promise<void>;

  abstract remove(input: FollowPair & { transaction: unknown }): Promise<void>;

  abstract findFollowedAuthorIds(followerId: string): Promise<string[]>;

  abstract readStats(input: {
    userIds: [string, ...string[]];
    viewerId?: string;
    transaction?: unknown;
  }): Promise<FollowStats[]>;

  abstract findPage(input: {
    userId: string;
    direction: FollowDirection;
    after: Pick<FollowListEntry, 'followedAt' | 'userId'> | null;
    limit: number;
  }): Promise<FollowListEntry[]>;
}
