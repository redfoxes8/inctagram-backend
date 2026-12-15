export type PostCommentRecord = {
  id: string;
  postId: string;
  authorId: string;
  parentCommentId: string | null;
  text: string;
  createdAt: Date;
  authorUsername: string | null;
};

export type PostCommentInput = {
  postId: string;
  authorId: string;
  parentCommentId?: string;
  text: string;
};

export type CommentPosition = {
  rank: 0 | 1;
  createdAt: string;
  id: string;
};

export type PostCommentPage = { items: PostCommentRecord[]; commentsCount: number };

export abstract class PostCommentsRepository {
  abstract create(input: PostCommentInput, requestId?: string): Promise<PostCommentRecord>;

  abstract countVisibleByPosts(postIds: string[]): Promise<Map<string, number>>;

  abstract list(input: {
    postId: string;
    viewerId: string;
    limit: number;
    after: CommentPosition | null;
  }): Promise<PostCommentPage | null>;
}
