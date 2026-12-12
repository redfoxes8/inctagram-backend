import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Patch,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  UseGuards,
  Request,
  Logger,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { ApiDomainError } from '../../../../../../libs/common/src';
import { JwtGuard } from '../../../common/guards/jwt-auth.guard';
import { OptionalJwtGuard } from '../../../common/guards/optional-jwt-auth.guard';
import { CurrentUserId } from '../../auth/api/decorators/current-user-id.decorator';
import { CreatePostDto } from './dto/create-post.dto';
import { GetFeedQueryDto } from './dto/get-feed-query.dto';
import {
  CreatePostResponseDto,
  GetFeedResponseDto,
  PostResponseDto,
} from './dto/post-response.dto';
import { UpdatePostDto } from './dto/update-post.dto';
import { GeneratePostImageUploadUrlDto } from './dto/generate-post-image-upload-url.dto';
import { GeneratePostImageUploadUrlResponseDto } from './dto/generate-post-image-upload-url-response.dto';
import { CreatePostCommand } from '../application/commands/create-post.command';
import { DeletePostCommand } from '../application/commands/delete-post.command';
import { UpdatePostCommand } from '../application/commands/update-post.command';
import { GeneratePostImageUploadUrlCommand } from '../application/commands/generate-post-image-upload-url.command';
import { GetFeedQuery } from '../application/queries/get-feed.query';
import { GetFollowingFeedQuery } from '../application/queries/get-following-feed.query';
import { FollowingFeedQueryDto, FollowingFeedResponseDto } from './dto/following-feed.dto';
import { GetLatestPostsQueryDto, PostViewType } from './dto/get-latest.dto';
import { GetLatestPostsQuery } from '../application/queries/get-latest-posts.query';
import { GetPostByIdQuery } from '../application/queries/get-post-by-id.query';
import type { IAuthRequestInfo } from '../../../common/interfaces/auth-request-info.interface';

const logger = new Logger('PostsController');

@ApiTags('Posts')
@Controller('posts')
export class PostsController {
  constructor(
    @Inject(CommandBus) private readonly commandBus: CommandBus,
    @Inject(QueryBus) private readonly queryBus: QueryBus,
  ) {}

  @Post()
  @UseGuards(JwtGuard)
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Create post',
    description: 'Creates a post through Post-MS. The ownerId is taken from JWT only.',
  })
  @ApiBody({ type: CreatePostDto })
  @ApiCreatedResponse({ description: 'Post created successfully', type: CreatePostResponseDto })
  @ApiDomainError(400, 'Validation error', 'Validation failed')
  @ApiDomainError(401, 'Unauthorized', 'Unauthorized')
  @ApiDomainError(503, 'Post service unavailable', 'Service unavailable')
  async createPost(
    @Body() dto: CreatePostDto,
    @CurrentUserId() ownerId: string,
  ): Promise<CreatePostResponseDto> {
    return this.commandBus.execute(new CreatePostCommand({ dto, ownerId }));
  }

  @Post('images/upload-url')
  @UseGuards(JwtGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Generate signed upload URL for Post Image',
    description: `
      Requests a signed upload URL from File-MS explicitly for the \`POST_IMAGE\` domain type.
      The \`ownerId\` is securely extracted from the JWT token.
    `,
  })
  @ApiBody({ type: GeneratePostImageUploadUrlDto })
  @ApiOkResponse({
    description: 'Signed upload URL generated successfully',
    type: GeneratePostImageUploadUrlResponseDto,
  })
  @ApiDomainError(
    400,
    'Validation error',
    'Validation failed: Invalid file extension (must be one of the supported image formats like .jpeg, .png, .webp) OR file size exceeds the allowed limits.',
  )
  @ApiDomainError(401, 'Unauthorized', 'Unauthorized')
  @ApiDomainError(503, 'File service unavailable', 'Service unavailable')
  async generateUploadUrl(
    @Body() dto: GeneratePostImageUploadUrlDto,
    @CurrentUserId() ownerId: string,
  ): Promise<GeneratePostImageUploadUrlResponseDto> {
    return this.commandBus.execute(new GeneratePostImageUploadUrlCommand({ dto, ownerId }));
  }

  @Get('feed')
  @UseGuards(JwtGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get current user feed',
    description:
      'Returns current user posts through Post-MS. Cursor is opaque and passed to Post-MS without parsing.',
  })
  @ApiOkResponse({ description: 'Posts returned successfully', type: GetFeedResponseDto })
  @ApiDomainError(400, 'Validation error', 'Validation failed')
  @ApiDomainError(401, 'Unauthorized', 'Unauthorized')
  @ApiDomainError(503, 'Post service unavailable', 'Service unavailable')
  async getFeed(@Query() query: GetFeedQueryDto, @Request() req: IAuthRequestInfo): Promise<void> {
    return this.queryBus.execute(new GetFeedQuery({ query, ownerId: req.user.userId }));
  }

  @Get('following-feed')
  @UseGuards(JwtGuard)
  @Header('Cache-Control', 'private, no-store')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get posts by accounts followed by the viewer',
    description:
      'Orders posts from newest to oldest across all followed authors. Use the returned cursor for the next page. Follow and unfollow use the existing user routes.',
  })
  @ApiOkResponse({ type: FollowingFeedResponseDto })
  @ApiDomainError(400, 'Invalid page size or cursor', 'Invalid following feed request')
  @ApiDomainError(401, 'Unauthorized', 'Unauthorized')
  @ApiDomainError(503, 'Post service or moderation unavailable', 'Service unavailable')
  async getFollowingFeed(
    @Query() query: FollowingFeedQueryDto,
    @CurrentUserId() viewerId: string,
  ): Promise<FollowingFeedResponseDto> {
    return this.queryBus.execute(
      new GetFollowingFeedQuery({ viewerId, pageSize: query.pageSize, cursor: query.cursor }),
    );
  }

  @Delete(':postId')
  @UseGuards(JwtGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Delete post',
    description:
      'Deletes a post through Post-MS. Post-MS makes the final ownership decision using ownerId from JWT.',
  })
  @ApiParam({
    name: 'postId',
    description: 'Post identifier',
    example: 'post-id',
  })
  @ApiNoContentResponse({ description: 'Post deleted successfully' })
  @ApiDomainError(401, 'Unauthorized', 'Unauthorized')
  @ApiDomainError(403, 'Forbidden to delete another user post', 'Forbidden')
  @ApiDomainError(404, 'Post not found', 'Not Found')
  @ApiDomainError(503, 'Post service unavailable', 'Service unavailable')
  async deletePost(
    @Param('postId') postId: string,
    @CurrentUserId() ownerId: string,
  ): Promise<void> {
    await this.commandBus.execute(new DeletePostCommand({ postId, ownerId }));
  }

  @Get('latest')
  @UseGuards(OptionalJwtGuard)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Get latest posts',
    description:
      'Returns latest posts with visible like counts. A valid bearer token also adds isLiked.',
    security: [{}, { bearer: [] }],
  })
  @ApiOkResponse({
    description: 'Return posts with images urls succsessfully',
    type: PostViewType,
    isArray: true,
  })
  @ApiDomainError(503, 'Post service unavailable', 'Service unavailable')
  @ApiDomainError(401, 'Invalid bearer credentials if supplied', 'Unauthorized')
  async getLatestPosts(
    @Query() query: GetLatestPostsQueryDto,
    @Request() request: Partial<Pick<IAuthRequestInfo, 'user'>>,
  ): Promise<PostViewType[]> {
    const result: PostViewType[] | null = await this.queryBus.execute(
      new GetLatestPostsQuery({ ...query, viewerId: request.user?.userId }),
    );
    if (!result) {
      return [];
    }
    return result;
  }

  @Patch(':postId')
  @UseGuards(JwtGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update post description',
    description:
      'Updates post description through Post-MS. Post-MS makes the final ownership decision using ownerId from JWT.',
  })
  @ApiBody({ type: UpdatePostDto })
  @ApiParam({ name: 'postId', description: 'Post identifier', example: 'post-id' })
  @ApiOkResponse({ description: 'Post updated successfully', type: CreatePostResponseDto })
  @ApiDomainError(401, 'Unauthorized', 'Unauthorized')
  @ApiDomainError(403, 'Forbidden to edit another user post', 'Forbidden')
  @ApiDomainError(404, 'Post not found', 'Not Found')
  @ApiDomainError(503, 'Post service unavailable', 'Service unavailable')
  async updatePost(
    @Param('postId') postId: string,
    @Body() dto: UpdatePostDto,
    @CurrentUserId() ownerId: string,
  ): Promise<CreatePostResponseDto> {
    return this.commandBus.execute(new UpdatePostCommand({ postId, dto, ownerId }));
  }

  @Get(':postId')
  @UseGuards(OptionalJwtGuard)
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get post by ID',
    description:
      'Returns a post with its visible like count. A valid bearer token also adds isLiked.',
    security: [{}, { bearer: [] }],
  })
  @ApiParam({
    name: 'postId',
    description: 'Post identifier',
    example: 'post-id',
  })
  @ApiOkResponse({
    description: 'Post retrieved successfully',
    type: PostResponseDto,
  })
  @ApiDomainError(404, 'Post not found', 'Not Found')
  @ApiDomainError(503, 'Post service unavailable', 'Service unavailable')
  @ApiDomainError(401, 'Invalid bearer credentials if supplied', 'Unauthorized')
  async getPostById(
    @Param('postId') postId: string,
    @Request() request: Partial<Pick<IAuthRequestInfo, 'user'>>,
  ): Promise<PostResponseDto> {
    logger.debug(`Incoming request: postId=${postId}`);
    return this.queryBus.execute(new GetPostByIdQuery({ postId, viewerId: request.user?.userId }));
  }
}
