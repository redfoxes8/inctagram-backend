import { isUUID } from 'class-validator';
import { DomainException, DomainExceptionCode } from '../../../../../../../libs/common/src';
import { FOLLOWING_FEED_MAX_CURSOR_LENGTH } from '../../../../../../../libs/common/src/pagination/following-feed-limits';
import type { FollowingFeedCursor } from '../../domain/interfaces/following-feed.repository';

export function encodeFollowingFeedCursor(
  input: FollowingFeedCursor & { viewerId: string },
): string {
  return Buffer.from(JSON.stringify(input)).toString('base64url');
}

export function decodeFollowingFeedCursor(input: {
  viewerId: string;
  cursor: string;
}): FollowingFeedCursor {
  try {
    if (input.cursor.length <= FOLLOWING_FEED_MAX_CURSOR_LENGTH) {
      const bytes = Buffer.from(input.cursor, 'base64url');
      const decoded: unknown = JSON.parse(bytes.toString('utf8'));
      if (decoded && typeof decoded === 'object' && bytes.toString('base64url') === input.cursor) {
        const { id, createdAt, viewerId } = decoded as Record<string, unknown>;
        if (
          viewerId === input.viewerId &&
          typeof id === 'string' &&
          isUUID(id) &&
          typeof createdAt === 'string' &&
          createdAt.length === 24 &&
          !createdAt.startsWith('0000') &&
          new Date(createdAt).toISOString() === createdAt
        ) {
          return { id, createdAt };
        }
      }
    }
  } catch {
    // Malformed values use the same cursor error.
  }
  throw new DomainException({
    code: DomainExceptionCode.BadRequest,
    message: 'Invalid following feed cursor',
  });
}
