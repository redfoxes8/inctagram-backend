import { Controller, Logger, UseInterceptors } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { GrpcMethod } from '@nestjs/microservices';
import {
  type CreatePostRequest,
  type CreatePostResponse,
  type UpdatePostRequest,
  type UpdatePostResponse,
  type DeletePostRequest,
  type DeletePostResponse,
  type GetPostsByUserIdRequest,
  type GetPostsByUserIdResponse,
  type GetPostsCountByUserIdRequest,
  type GetPostsCountByUserIdResponse,
  type GetPostByIdRequest,
  type GetPostByIdResponse,
  type Post,
} from '../../../../../../libs/contracts/src';
import { GrpcExceptionInterceptor } from '../../../../../../libs/common/src/exceptions/grpc-exception.interceptor';
import { CreatePostCommand } from '../application/commands/create-post.command';
import { UpdatePostCommand } from '../application/commands/update-post.command';
import { DeletePostCommand } from '../application/commands/delete-post.command';
import { GetUserPostsQuery } from '../application/queries/get-user-posts.query';
import { GetPostsCountByUserIdQuery } from '../application/queries/get-posts-count-by-user-id.query';
import { GetPostByIdQuery } from '../application/queries/get-post-by-id.query';
import type {
  GetLatestPostsRequest,
  GetLatestPostsResponse,
} from '../../../../../../libs/contracts/src/generated/post';
import { GetLatestPostsQuery } from '../application/queries/get-latest-posts.query';
import { PostViewType } from '../domain/post.types';
import { GrpcResponseMapper } from './mappers/grpc-response.mapper';
import { PostLikesService } from '../application/services/post-likes.service';

@Controller()
@UseInterceptors(GrpcExceptionInterceptor)
export class PostsController {
  private readonly logger = new Logger(PostsController.name);

  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
    private readonly likes: PostLikesService,
  ) {}

  @GrpcMethod('PostService', 'CreatePost')
  async createPost(data: CreatePostRequest): Promise<CreatePostResponse> {
    this.logger.log(`[Post MS] gRPC CreatePost received for user: ${data.ownerId}`);

    const postId = await this.commandBus.execute(
      new CreatePostCommand({
        ownerId: data.ownerId,
        description: data.description,
        images: data.fileIds.map((fileId) => ({ fileId })),
      }),
    );

    const now = new Date();
    const timestamp = {
      seconds: Math.floor(now.getTime() / 1000),
      nanos: (now.getTime() % 1000) * 1000000,
    };

    return {
      post: {
        id: postId,
        ownerId: data.ownerId,
        description: data.description,
        images: data.fileIds.map((id, index) => ({ id: '', fileId: id, url: '', order: index })),
        createdAt: timestamp as any,
        updatedAt: timestamp as any,
      },
    };
  }

  @GrpcMethod('PostService', 'UpdatePost')
  async updatePost(data: UpdatePostRequest): Promise<UpdatePostResponse> {
    this.logger.log(`[Post MS] gRPC UpdatePost received for post: ${data.postId}`);

    await this.commandBus.execute(
      new UpdatePostCommand(data.postId, data.ownerId, data.description),
    );

    const now = new Date();
    const timestamp = {
      seconds: Math.floor(now.getTime() / 1000),
      nanos: (now.getTime() % 1000) * 1000000,
    };

    const result: UpdatePostResponse = {
      post: {
        id: data.postId,
        ownerId: data.ownerId,
        description: data.description,
        images: [], // В реальности нужно получить актуальные картинки из БД
        createdAt: timestamp as any,
        updatedAt: timestamp as any,
      },
    };

    return result;
  }

  @GrpcMethod('PostService', 'GetPostsByUserId')
  async getPostsByUserId(data: GetPostsByUserIdRequest): Promise<GetPostsByUserIdResponse> {
    this.logger.log(`[Post MS] gRPC GetPostsByUserId received for user: ${data.ownerId}`);
    const result = await this.queryBus.execute(
      new GetUserPostsQuery(data.ownerId, data.pageSize || 8, data.cursor),
    );
    const posts: Post[] = result.posts.map((post) => ({
      id: post.id,
      ownerId: post.ownerId,
      description: post.description,
      images: post.images,
      createdAt: {
        seconds: Math.floor(post.createdAt.getTime() / 1000),
        nanos: (post.createdAt.getTime() % 1000) * 1000000,
      } as any,
      updatedAt: {
        seconds: Math.floor(post.updatedAt.getTime() / 1000),
        nanos: (post.updatedAt.getTime() % 1000) * 1000000,
      } as any,
    }));
    return {
      posts: await this.likes.enrich({ kind: 'post', items: posts, viewerId: data.viewerId }),
      nextCursor: result.nextCursor,
      hasMore: result.hasMore,
    };
  }

  @GrpcMethod('PostService', 'DeletePost')
  async deletePost(data: DeletePostRequest): Promise<DeletePostResponse> {
    this.logger.log(`[Post MS] gRPC DeletePost received for post: ${data.postId}`);

    await this.commandBus.execute(new DeletePostCommand(data.postId, data.ownerId));

    return { success: true };
  }

  @GrpcMethod('PostService', 'Ping')
  ping(data: any): any {
    this.logger.log(`[Post MS] gRPC Ping received: ${data.message}`);

    return {
      reply: `Pong from Post-MS! Received: [${data.message}]`,
    };
  }

  @GrpcMethod('PostService', 'GetLatestPosts')
  async getLatestPosts(data: GetLatestPostsRequest): Promise<GetLatestPostsResponse> {
    this.logger.log(`[Post MS] gRPC GetLatestPosts received`);
    const result: PostViewType[] | null = await this.queryBus.execute(
      new GetLatestPostsQuery(data),
    );
    const { posts } = GrpcResponseMapper.getLatestPostsResponse(result);
    return {
      posts: await this.likes.enrich({ kind: 'post', items: posts, viewerId: data.viewerId }),
    };
  }

  @GrpcMethod('PostService', 'GetPostsCountByUserId')
  async getPostsCountByUserId(
    data: GetPostsCountByUserIdRequest,
  ): Promise<GetPostsCountByUserIdResponse> {
    this.logger.log(`[Post MS] gRPC GetPostsCountByUserId received for user: ${data.ownerId}`);
    const count = await this.queryBus.execute(new GetPostsCountByUserIdQuery(data.ownerId));
    return { count };
  }

  @GrpcMethod('PostService', 'GetPostById')
  async getPostById(data: GetPostByIdRequest): Promise<GetPostByIdResponse> {
    this.logger.log(`[Post MS] gRPC GetPostById received for post: ${data.postId}`);
    const post = await this.queryBus.execute(new GetPostByIdQuery(data.postId));
    const [view] = await this.likes.enrich({
      kind: 'post',
      viewerId: data.viewerId,
      items: [
        {
          id: post.id,
          ownerId: post.ownerId,
          description: post.description,
          images: post.images,
          createdAt: {
            seconds: Math.floor(post.createdAt.getTime() / 1000),
            nanos: (post.createdAt.getTime() % 1000) * 1000000,
          } as any,
          updatedAt: {
            seconds: Math.floor(post.updatedAt.getTime() / 1000),
            nanos: (post.updatedAt.getTime() % 1000) * 1000000,
          } as any,
        },
      ],
    });
    return { post: view };
  }
}
