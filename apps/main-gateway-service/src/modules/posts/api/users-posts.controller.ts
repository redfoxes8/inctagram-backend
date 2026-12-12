import {
  Controller,
  Get,
  Header,
  Inject,
  Logger,
  Param,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';

import { ApiDomainError } from '../../../../../../libs/common/src';
import { GetFeedQueryDto } from './dto/get-feed-query.dto';
import { GetFeedResponseDto } from './dto/post-response.dto';
import { GetUserPostsQuery } from '../application/queries/get-user-posts.query';
import { OptionalJwtGuard } from '../../../common/guards/optional-jwt-auth.guard';
import type { IAuthRequestInfo } from '../../../common/interfaces/auth-request-info.interface';

const logger = new Logger('UsersPostsController');

@ApiTags('Posts')
@Controller('users')
export class UsersPostsController {
  constructor(@Inject(QueryBus) private readonly queryBus: QueryBus) {}

  @Get(':userId/posts')
  @UseGuards(OptionalJwtGuard)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Get user posts',
    description:
      'Returns posts with visible like counts and cursor-based pagination. A valid token adds isLiked.',
    security: [{}, { bearer: [] }],
  })
  @ApiParam({
    name: 'userId',
    description: 'User identifier',
    example: 'user-id',
  })
  @ApiOkResponse({
    description: 'User posts retrieved successfully',
    type: GetFeedResponseDto,
  })
  @ApiDomainError(404, 'User not found', 'User was not found')
  @ApiDomainError(503, 'Post service unavailable', 'Service unavailable')
  @ApiDomainError(401, 'Invalid bearer credentials if supplied', 'Unauthorized')
  public async getUserPosts(
    @Param('userId') userId: string,
    @Query() query: GetFeedQueryDto,
    @Request() request: Partial<Pick<IAuthRequestInfo, 'user'>>,
  ): Promise<GetFeedResponseDto> {
    logger.debug(
      `Incoming request: userId=${userId}, cursor=${query.cursor}, pageSize=${query.pageSize}`,
    );
    return this.queryBus.execute(
      new GetUserPostsQuery({ userId, query, viewerId: request.user?.userId }),
    );
  }
}
