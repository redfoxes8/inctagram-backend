import { Controller, Delete, Param, ParseUUIDPipe, Put, UseGuards } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { ApiDomainError } from '../../../../../../libs/common/src';
import { JwtGuard } from '../../../common/guards/jwt-auth.guard';
import { CurrentUserId } from '../../auth/api/decorators/current-user-id.decorator';
import { SetLikeCommand } from '../application/commands/set-like.command';
import { LikeStateDto } from './dto/post-likes.dto';

@ApiTags('Posts')
@ApiBearerAuth()
@ApiParam({ name: 'postId', format: 'uuid' })
@ApiOkResponse({ type: LikeStateDto })
@ApiDomainError(400, 'Invalid like target', 'Validation failed')
@ApiDomainError(401, 'Unauthorized', 'Unauthorized')
@ApiDomainError(403, 'Like author unavailable', 'Like author unavailable')
@ApiDomainError(404, 'Like target not found', 'Not found')
@ApiDomainError(503, 'Service unavailable', 'Like moderation unavailable')
@UseGuards(JwtGuard)
@Controller('posts/:postId')
export class PostLikesController {
  constructor(private readonly commandBus: CommandBus) {}

  @Put('like')
  @ApiOperation({
    summary: 'Like a post',
    description: 'Repeating the operation returns the final like state.',
  })
  async likePost(
    @Param('postId', ParseUUIDPipe) postId: string,
    @CurrentUserId() userId: string,
  ): Promise<LikeStateDto> {
    return this.commandBus.execute(new SetLikeCommand({ postId, userId, isLiked: true }));
  }

  @Delete('like')
  @ApiOperation({
    summary: 'Remove a post like',
    description: 'Repeating the operation returns the final like state.',
  })
  async unlikePost(
    @Param('postId', ParseUUIDPipe) postId: string,
    @CurrentUserId() userId: string,
  ): Promise<LikeStateDto> {
    return this.commandBus.execute(new SetLikeCommand({ postId, userId, isLiked: false }));
  }

  @Put('comments/:commentId/like')
  @ApiParam({ name: 'commentId', format: 'uuid' })
  @ApiOperation({ summary: 'Like a visible comment on this post' })
  async likeComment(
    @Param('postId', ParseUUIDPipe) postId: string,
    @Param('commentId', ParseUUIDPipe) commentId: string,
    @CurrentUserId() userId: string,
  ): Promise<LikeStateDto> {
    return this.commandBus.execute(
      new SetLikeCommand({ postId, commentId, userId, isLiked: true }),
    );
  }

  @Delete('comments/:commentId/like')
  @ApiParam({ name: 'commentId', format: 'uuid' })
  @ApiOperation({ summary: 'Remove a like from a visible comment on this post' })
  async unlikeComment(
    @Param('postId', ParseUUIDPipe) postId: string,
    @Param('commentId', ParseUUIDPipe) commentId: string,
    @CurrentUserId() userId: string,
  ): Promise<LikeStateDto> {
    return this.commandBus.execute(
      new SetLikeCommand({ postId, commentId, userId, isLiked: false }),
    );
  }
}
