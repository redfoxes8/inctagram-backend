import { Controller, Get, Inject, Query, UseGuards, Request } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';

import { ApiDomainError } from '../../../../../../../libs/common/src';
import { JwtGuard } from '../../../../common/guards/jwt-auth.guard';
import { CheckUsernameQuery } from '../../application/queries/check-username.query';
import { GetMeQuery } from '../../application/queries/get-me.query';
import { SearchProfilesQuery } from '../../application/queries/search-profiles.query';
import { SearchProfilesQueryDto, SearchProfilesResponseDto } from './dto/search-profiles.dto';
import { UserMeResponseDto } from './dto/user-me.dto';
import { CountUsersQuery } from '../../application/queries/count-users.query';
import type { IAuthRequestInfo } from '../../../../common/interfaces/auth-request-info.interface';

@ApiTags('Users')
@Controller('users')
export class UsersController {
  constructor(@Inject(QueryBus) private readonly queryBus: QueryBus) {}

  @Get('search')
  @UseGuards(JwtGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Search public profiles by username',
    description:
      'Matches full usernames and literal substrings regardless of case. Results are ordered by username. Use userId to open the public profile and its posts.',
  })
  @ApiOkResponse({ type: SearchProfilesResponseDto })
  @ApiDomainError(400, 'Invalid search query or cursor', 'Validation failed')
  @ApiDomainError(401, 'Unauthorized', 'Unauthorized')
  public async search(@Query() query: SearchProfilesQueryDto): Promise<SearchProfilesResponseDto> {
    return this.queryBus.execute(new SearchProfilesQuery(query));
  }

  @Get('me')
  @UseGuards(JwtGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get current user profile' })
  @ApiOkResponse({ description: 'Current user profile', type: UserMeResponseDto })
  @ApiDomainError(401, 'Unauthorized', 'Unauthorized')
  @ApiDomainError(404, 'User not found', 'User was not found')
  @ApiDomainError(404, 'Profile not found', 'Profile was not found')
  public async getMe(@Request() req: IAuthRequestInfo): Promise<UserMeResponseDto> {
    const userId: string = req.user.userId;
    return this.queryBus.execute(new GetMeQuery(userId));
  }

  @Get('check-username')
  @ApiOperation({
    summary: 'Check if username is available',
    description: 'Checks whether the provided username is already taken by another user.',
  })
  @ApiQuery({
    name: 'username',
    description: 'The username to check',
    example: 'cool_user',
    required: true,
  })
  @ApiOkResponse({
    description: 'Username availability status',
    schema: {
      example: { available: true },
      properties: { available: { type: 'boolean' } },
    },
  })
  @ApiDomainError(400, 'Validation error', 'Validation failed', [
    { message: 'Invalid username format', field: 'username' },
  ])
  public async checkUsername(@Query('username') username: string): Promise<{ available: boolean }> {
    return this.queryBus.execute(new CheckUsernameQuery(username));
  }

  @Get('count')
  @ApiOperation({
    summary: 'Return count of active users',
    description: 'Count users in DB who are not banned and returns this value',
  })
  @ApiOkResponse({
    description: 'Count of active users',
    schema: {
      example: { totalCount: 100 },
      properties: { totalCount: { type: 'number' } },
    },
  })
  async count(): Promise<{ totalCount: number }> {
    return this.queryBus.execute(new CountUsersQuery());
  }
}
