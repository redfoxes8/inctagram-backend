import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { DomainException, DomainExceptionCode } from '../../../../../../../libs/common/src';
import {
  FollowRepository,
  type FollowDirection,
  type FollowListEntry,
} from '../../domain/interfaces/follow.repository';

export const FOLLOW_PAGE_DEFAULT_SIZE = 20;
export const FOLLOW_PAGE_MAX_SIZE = 100;
export const FOLLOW_PAGE_MAX_CURSOR_LENGTH = 1024;

type FollowPageScope = { userId: string; direction: FollowDirection };
type FollowPageInput = FollowPageScope & { cursor?: string; pageSize?: number };
type FollowPage = { items: FollowListEntry[]; nextCursor: string | null };
type FollowPosition = Pick<FollowListEntry, 'userId' | 'followedAt'>;

function decodeFollowCursor(input: FollowPageScope & { cursor: string }): FollowPosition {
  try {
    const bytes = Buffer.from(input.cursor, 'base64url');
    if (bytes.toString('base64url') === input.cursor) {
      const value: unknown = JSON.parse(bytes.toString('utf8'));
      if (Array.isArray(value) && value.length === 4) {
        const [ownerId, direction, followedAt, userId]: unknown[] = value;
        if (
          ownerId === input.userId &&
          direction === input.direction &&
          typeof followedAt === 'string' &&
          followedAt.length === 24 &&
          !followedAt.startsWith('0000') &&
          typeof userId === 'string' &&
          userId.length > 0 &&
          !userId.includes(String.fromCharCode(0))
        ) {
          const date = new Date(followedAt);
          if (Number.isFinite(date.getTime()) && date.toISOString() === followedAt) {
            return { userId, followedAt: date };
          }
        }
      }
    }
  } catch {
    // Malformed JSON uses the same response as an invalid cursor.
  }
  throw new DomainException({
    code: DomainExceptionCode.BadRequest,
    message: 'Invalid follow cursor',
  });
}

export class GetFollowPageQuery {
  constructor(public readonly input: FollowPageInput) {}
}

@QueryHandler(GetFollowPageQuery)
export class GetFollowPageHandler implements IQueryHandler<GetFollowPageQuery, FollowPage> {
  constructor(private readonly follows: FollowRepository) {}

  async execute({ input }: GetFollowPageQuery): Promise<FollowPage> {
    const { userId, direction, cursor, pageSize = FOLLOW_PAGE_DEFAULT_SIZE } = input;
    const items = await this.follows.findPage({
      userId,
      direction,
      after: cursor === undefined ? null : decodeFollowCursor({ userId, direction, cursor }),
      limit: pageSize + 1,
    });
    if (items.length > pageSize) {
      const page = items.slice(0, pageSize);
      const last = page[page.length - 1];
      const nextCursor = Buffer.from(
        JSON.stringify([userId, direction, last.followedAt.toISOString(), last.userId]),
      ).toString('base64url');
      return { items: page, nextCursor };
    }
    return { items, nextCursor: null };
  }
}
