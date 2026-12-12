import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { PostsController } from './api/posts.controller';
import { UsersPostsController } from './api/users-posts.controller';
import { CreatePostHandler } from './application/commands/create-post.command';
import { DeletePostHandler } from './application/commands/delete-post.command';
import { UpdatePostHandler } from './application/commands/update-post.command';
import { GetFeedHandler } from './application/queries/get-feed.query';
import { GeneratePostImageUploadUrlHandler } from './application/commands/generate-post-image-upload-url.command';
import { PostGrpcClientModule } from './infrastructure/post-grpc-client.module';
import { FileGrpcClientModule } from '../files/infrastructure/file-grpc-client.module';
import { GetLatestPostsHandler } from './application/queries/get-latest-posts.query';
import { GetPostByIdHandler } from './application/queries/get-post-by-id.query';
import { GetUserPostsHandler } from './application/queries/get-user-posts.query';
import { PostGrpcAdapter } from './infrastructure/post-grpc.adapter';
import { IPostGrpcAdapter } from './infrastructure/interfaces/post-grpc-adapter.interface';
import { UsersModule } from '../users/users.module';
import { PostCommentsController } from './api/post-comments.controller';
import { PostCommentsService } from './application/post-comments.service';
import { PostLikesController } from './api/post-likes.controller';
import { SetLikeHandler } from './application/commands/set-like.command';
import { GetFollowingFeedHandler } from './application/queries/get-following-feed.query';

const commandHandlers = [
  CreatePostHandler,
  UpdatePostHandler,
  DeletePostHandler,
  GeneratePostImageUploadUrlHandler,
  SetLikeHandler,
];
const queryHandlers = [
  GetFeedHandler,
  GetFollowingFeedHandler,
  GetLatestPostsHandler,
  GetPostByIdHandler,
  GetUserPostsHandler,
];
const adapters = [
  {
    provide: IPostGrpcAdapter,
    useClass: PostGrpcAdapter,
  },
];
@Module({
  imports: [CqrsModule, PostGrpcClientModule, FileGrpcClientModule, UsersModule],
  controllers: [PostsController, UsersPostsController, PostCommentsController, PostLikesController],
  providers: [...commandHandlers, ...queryHandlers, ...adapters, PostCommentsService],
})
export class PostsModule {}
