import { Controller, UseInterceptors } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import type {
  GetFollowingFeedRequest,
  GetFollowingFeedResponse,
} from '@inctagram/contracts/generated/post';
import { GrpcExceptionInterceptor } from '../../../../../../libs/common/src/exceptions/grpc-exception.interceptor';
import { FollowingFeedService } from '../application/services/following-feed.service';
import { dateToTimestamp } from './utils/date-to-timestamp.helper';

@Controller()
@UseInterceptors(GrpcExceptionInterceptor)
export class FollowingFeedGrpcController {
  constructor(private readonly feed: FollowingFeedService) {}

  @GrpcMethod('PostService', 'GetFollowingFeed')
  async getFollowingFeed(request: GetFollowingFeedRequest): Promise<GetFollowingFeedResponse> {
    const page = await this.feed.getPage(request);
    return {
      ...page,
      posts: page.posts.map((post) => ({
        ...post,
        createdAt: dateToTimestamp(post.createdAt),
        updatedAt: dateToTimestamp(post.updatedAt),
      })),
    };
  }
}
