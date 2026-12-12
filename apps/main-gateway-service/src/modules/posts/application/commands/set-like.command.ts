import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import type { SetLikeResponse } from '@inctagram/contracts/generated/post';
import { PostGrpcClient } from '../../infrastructure/post-grpc.client';

type LikeInput = { postId: string; userId: string; isLiked: boolean; commentId?: string };

export class SetLikeCommand {
  constructor(public readonly input: LikeInput) {}
}

@CommandHandler(SetLikeCommand)
export class SetLikeHandler implements ICommandHandler<SetLikeCommand, SetLikeResponse> {
  constructor(private readonly posts: PostGrpcClient) {}

  async execute({ input }: SetLikeCommand): Promise<SetLikeResponse> {
    const { commentId, ...target } = input;
    const summary =
      commentId === undefined
        ? await this.posts.setPostLike(target)
        : await this.posts.setCommentLike({ ...target, commentId });
    return { likesCount: summary.likesCount ?? 0, isLiked: summary.isLiked ?? false };
  }
}
