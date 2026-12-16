import type { Metadata } from '@grpc/grpc-js';
import { Controller, UseInterceptors } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { isUUID } from 'class-validator';
import type {
  CreatePostCommentRequest,
  ListPostCommentsRequest,
  ListPostCommentsResponse,
  PostComment,
} from '@inctagram/contracts/generated/post';
import { PostCommentsService } from '../application/services/post-comments.service';
import { PostLikesService } from '../application/services/post-likes.service';
import type { PostCommentRecord } from '../domain/interfaces/post-comments.repository';
import { GrpcExceptionInterceptor } from '../../../../../../libs/common/src/exceptions/grpc-exception.interceptor';

function toGrpcComment(comment: PostCommentRecord): PostComment {
  return {
    id: comment.id,
    postId: comment.postId,
    authorId: comment.authorId,
    parentCommentId: comment.parentCommentId ?? undefined,
    text: comment.text,
    createdAt: comment.createdAt.toISOString(),
    authorUsername: comment.authorUsername ?? undefined,
  };
}

@Controller()
@UseInterceptors(GrpcExceptionInterceptor)
export class PostCommentsGrpcController {
  constructor(
    private readonly comments: PostCommentsService,
    private readonly likes: PostLikesService,
  ) {}

  @GrpcMethod('PostService', 'CreatePostComment')
  async createPostComment(
    request: CreatePostCommentRequest,
    metadata?: Metadata,
  ): Promise<PostComment> {
    const requestId = metadata?.get('x-request-id')[0];
    const comment = await this.comments.create(
      request,
      typeof requestId === 'string' && isUUID(requestId, '4') ? requestId : undefined,
    );
    return { ...toGrpcComment(comment), likesCount: 0, isLiked: false };
  }

  @GrpcMethod('PostService', 'ListPostComments')
  async listPostComments(request: ListPostCommentsRequest): Promise<ListPostCommentsResponse> {
    const page = await this.comments.list(request);
    const items = await this.likes.enrich({
      kind: 'comment',
      items: page.items.map(toGrpcComment),
      viewerId: request.viewerId,
    });
    return { ...page, items };
  }
}
