import { Controller, UseInterceptors } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import type {
  SetCommentLikeRequest,
  SetLikeResponse,
  SetPostLikeRequest,
} from '@inctagram/contracts/generated/post';
import { GrpcExceptionInterceptor } from '../../../../../../libs/common/src/exceptions/grpc-exception.interceptor';
import { PostLikesService } from '../application/services/post-likes.service';

@Controller()
@UseInterceptors(GrpcExceptionInterceptor)
export class PostLikesGrpcController {
  constructor(private readonly likes: PostLikesService) {}

  @GrpcMethod('PostService', 'SetPostLike')
  async setPostLike(request: SetPostLikeRequest): Promise<SetLikeResponse> {
    return this.likes.set({
      postId: request.postId,
      userId: request.userId,
      isLiked: request.isLiked ?? false,
    });
  }

  @GrpcMethod('PostService', 'SetCommentLike')
  async setCommentLike(request: SetCommentLikeRequest): Promise<SetLikeResponse> {
    return this.likes.set({
      postId: request.postId,
      commentId: request.commentId ?? '',
      userId: request.userId,
      isLiked: request.isLiked ?? false,
    });
  }
}
