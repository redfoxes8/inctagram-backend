import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { ApiDomainError } from '../../../../../../libs/common/src';
import { JwtGuard } from '../../../common/guards/jwt-auth.guard';
import { CurrentUserId } from '../../auth/api/decorators/current-user-id.decorator';
import { PostCommentsService } from '../application/post-comments.service';
import {
  CreatePostCommentDto,
  ListPostCommentsDto,
  PostCommentDto,
  PostCommentPageDto,
} from './dto/post-comments.dto';

@ApiTags('Posts')
@ApiBearerAuth()
@ApiParam({ name: 'postId', format: 'uuid' })
@ApiDomainError(401, 'Unauthorized', 'Unauthorized')
@ApiDomainError(404, 'Post not found', 'Post not found')
@ApiDomainError(503, 'Service unavailable', 'Comment moderation unavailable')
@UseGuards(JwtGuard)
@Controller('posts/:postId/comments')
export class PostCommentsController {
  constructor(private readonly comments: PostCommentsService) {}

  @Post()
  @ApiOperation({ summary: 'Publish a comment or a reply on a post' })
  @ApiCreatedResponse({ type: PostCommentDto })
  @ApiDomainError(400, 'Invalid text or parent', 'Reply requires a visible parent on the same post')
  @ApiDomainError(403, 'Comment author unavailable', 'Comment author unavailable')
  async create(
    @Param('postId', ParseUUIDPipe) postId: string,
    @CurrentUserId() authorId: string,
    @Body() body: CreatePostCommentDto,
  ): Promise<PostCommentDto> {
    return this.comments.create({
      postId,
      authorId,
      text: body.text,
      parentCommentId: body.parentCommentId ?? undefined,
    });
  }

  @Get()
  @ApiOperation({
    summary: 'List comments and replies',
    description:
      'The viewer’s entries appear first. Each group is newest first. Hidden authors are excluded from items and commentsCount.',
  })
  @ApiOkResponse({ type: PostCommentPageDto })
  @ApiDomainError(400, 'Invalid page or cursor', 'Invalid comment cursor')
  async list(
    @Param('postId', ParseUUIDPipe) postId: string,
    @CurrentUserId() viewerId: string,
    @Query() query: ListPostCommentsDto,
  ): Promise<PostCommentPageDto> {
    return this.comments.list({ postId, viewerId, pageSize: query.pageSize, cursor: query.cursor });
  }
}
