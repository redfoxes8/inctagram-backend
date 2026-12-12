import { Injectable } from '@nestjs/common';
import type {
  CreatePostCommentRequest,
  ListPostCommentsRequest,
  PostComment,
} from '@inctagram/contracts/generated/post';
import { IProfileQueryRepository } from '../../users/domain/interfaces/user-profile.query-repository.interface';
import { PostGrpcClient } from '../infrastructure/post-grpc.client';

type CommentView = Pick<PostComment, 'id' | 'postId' | 'text' | 'createdAt'> & {
  likesCount: number;
  isLiked: boolean;
  parentCommentId: string | null;
  author: { userId: string; username: string | null; avatarUrl: string | null };
};

function toCommentView(input: { comment: PostComment; avatarUrl: string | null }): CommentView {
  const { comment, avatarUrl } = input;
  return {
    id: comment.id,
    postId: comment.postId,
    parentCommentId: comment.parentCommentId ?? null,
    text: comment.text,
    createdAt: comment.createdAt,
    likesCount: comment.likesCount ?? 0,
    isLiked: comment.isLiked ?? false,
    author: { userId: comment.authorId, username: comment.authorUsername ?? null, avatarUrl },
  };
}

@Injectable()
export class PostCommentsService {
  constructor(
    private readonly post: PostGrpcClient,
    private readonly profiles: IProfileQueryRepository,
  ) {}

  async create(input: CreatePostCommentRequest): Promise<CommentView> {
    const [author] = await this.profiles.getSummariesByUserIds([input.authorId]);
    const comment = await this.post.createPostComment(input);
    return toCommentView({ comment, avatarUrl: author?.avatarUrl ?? null });
  }

  async list(input: ListPostCommentsRequest): Promise<{
    items: CommentView[];
    commentsCount: number;
    nextCursor: string | null;
  }> {
    const page = await this.post.listPostComments(input);
    return {
      items: await this.withAuthors(page.items ?? []),
      commentsCount: page.commentsCount ?? 0,
      nextCursor: page.nextCursor ?? null,
    };
  }

  private async withAuthors(comments: PostComment[]): Promise<CommentView[]> {
    if (!comments.length) return [];
    const userIds = [...new Set(comments.map((comment) => comment.authorId))];
    const profiles = await this.profiles.getSummariesByUserIds(userIds);
    const avatars = new Map(profiles.map((profile) => [profile.userId, profile.avatarUrl]));

    return comments.map((comment) =>
      toCommentView({ comment, avatarUrl: avatars.get(comment.authorId) ?? null }),
    );
  }
}
