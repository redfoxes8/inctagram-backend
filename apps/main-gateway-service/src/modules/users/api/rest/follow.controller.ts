import {
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { ApiDomainError } from '../../../../../../../libs/common/src';
import { JwtGuard } from '../../../../common/guards/jwt-auth.guard';
import { CurrentUserId } from '../../../auth/api/decorators/current-user-id.decorator';
import { SetFollowCommand } from '../../application/commands/set-follow.command';
import { GetFollowPageQuery } from '../../application/queries/get-follow-page.query';
import { FollowPageQueryDto, FollowPageResponseDto, SetFollowResponseDto } from './dto/follow.dto';

@ApiTags('Users')
@ApiBearerAuth()
@ApiDomainError(401, 'Unauthorized', 'Unauthorized')
@UseGuards(JwtGuard)
@Controller('users')
export class FollowController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Put(':userId/follow')
  @ApiOperation({
    summary: 'Follow a user',
    description:
      'An existing follow is retained on retry. A new follow requires a target who is not blocked.',
  })
  @ApiParam({ name: 'userId', format: 'uuid' })
  @ApiOkResponse({ type: SetFollowResponseDto })
  @ApiDomainError(400, 'Invalid target or self-follow', 'Validation failed')
  @ApiDomainError(403, 'Target is blocked', 'Cannot follow a blocked user')
  @ApiDomainError(404, 'Target is unavailable', 'User not found')
  async follow(
    @Param('userId', ParseUUIDPipe) followingId: string,
    @CurrentUserId() followerId: string,
  ): Promise<SetFollowResponseDto> {
    return this.commandBus.execute(
      new SetFollowCommand({ followerId, followingId, isFollowing: true }),
    );
  }

  @Delete(':userId/follow')
  @ApiOperation({
    summary: 'Unfollow a user',
    description: 'Repeated requests return the final state. The target may be blocked.',
  })
  @ApiParam({ name: 'userId', format: 'uuid' })
  @ApiOkResponse({ type: SetFollowResponseDto })
  @ApiDomainError(400, 'Invalid target or self-unfollow', 'Validation failed')
  @ApiDomainError(404, 'Target is unavailable', 'User not found')
  async unfollow(
    @Param('userId', ParseUUIDPipe) followingId: string,
    @CurrentUserId() followerId: string,
  ): Promise<SetFollowResponseDto> {
    return this.commandBus.execute(
      new SetFollowCommand({ followerId, followingId, isFollowing: false }),
    );
  }

  @Get('me/following')
  @ApiOperation({
    summary: 'List accounts followed by the current user',
    description: 'Ordered by newest follow.',
  })
  @ApiOkResponse({ type: FollowPageResponseDto })
  @ApiDomainError(400, 'Invalid page size or cursor', 'Validation failed')
  async following(
    @Query() query: FollowPageQueryDto,
    @CurrentUserId() userId: string,
  ): Promise<FollowPageResponseDto> {
    return this.queryBus.execute(
      new GetFollowPageQuery({ ...query, userId, direction: 'following' }),
    );
  }

  @Get('me/followers')
  @ApiOperation({
    summary: 'List followers of the current user',
    description: 'Ordered by newest follow.',
  })
  @ApiOkResponse({ type: FollowPageResponseDto })
  @ApiDomainError(400, 'Invalid page size or cursor', 'Validation failed')
  async followers(
    @Query() query: FollowPageQueryDto,
    @CurrentUserId() userId: string,
  ): Promise<FollowPageResponseDto> {
    return this.queryBus.execute(
      new GetFollowPageQuery({ ...query, userId, direction: 'followers' }),
    );
  }
}
