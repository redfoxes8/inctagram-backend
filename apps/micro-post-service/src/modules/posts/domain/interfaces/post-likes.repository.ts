export type LikeTarget = { postId: string; commentId?: string };
export type LikeSummary = { likesCount: number; isLiked: boolean };
export type LikeKind = 'post' | 'comment';
export type SetLikeInput = LikeTarget & { userId: string; isLiked: boolean };

export abstract class PostLikesRepository {
  abstract set(input: SetLikeInput): Promise<LikeSummary>;

  abstract read(input: {
    kind: LikeKind;
    ids: string[];
    viewerId?: string;
  }): Promise<Map<string, LikeSummary>>;
}
