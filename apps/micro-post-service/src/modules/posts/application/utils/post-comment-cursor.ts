import { isUUID } from 'class-validator';
import { DomainException, DomainExceptionCode } from '../../../../../../../libs/common/src';
import { POST_COMMENT_MAX_CURSOR_LENGTH } from '../../../../../../../libs/common/src/validation/post-comment-limits';
import type { CommentPosition } from '../../domain/interfaces/post-comments.repository';

type CommentCursorScope = { postId: string; viewerId: string };

export function encodeCommentCursor(input: CommentCursorScope & CommentPosition): string {
  return Buffer.from(JSON.stringify(input)).toString('base64url');
}

export function decodeCommentCursor(
  input: CommentCursorScope & { cursor: string },
): CommentPosition {
  try {
    if (input.cursor.length <= POST_COMMENT_MAX_CURSOR_LENGTH) {
      const bytes = Buffer.from(input.cursor, 'base64url');
      const value: unknown = JSON.parse(bytes.toString('utf8'));
      if (value && typeof value === 'object' && bytes.toString('base64url') === input.cursor) {
        const cursor = value as Record<string, unknown>;
        if (
          cursor.postId === input.postId &&
          cursor.viewerId === input.viewerId &&
          (cursor.rank === 0 || cursor.rank === 1) &&
          typeof cursor.id === 'string' &&
          isUUID(cursor.id) &&
          typeof cursor.createdAt === 'string' &&
          cursor.createdAt.length === 24 &&
          !cursor.createdAt.startsWith('0000') &&
          new Date(cursor.createdAt).toISOString() === cursor.createdAt
        ) {
          return { id: cursor.id, rank: cursor.rank, createdAt: cursor.createdAt };
        }
      }
    }
  } catch {
    // Invalid JSON and invalid timestamps use the same cursor error.
  }
  throw new DomainException({
    code: DomainExceptionCode.BadRequest,
    message: 'Invalid comment cursor',
  });
}
