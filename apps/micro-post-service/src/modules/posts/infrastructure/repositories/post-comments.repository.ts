import { Injectable, Logger } from '@nestjs/common';
import { DomainException, DomainExceptionCode } from '../../../../../../../libs/common/src';
import { Prisma } from '../../../../core/prisma/client';
import { PrismaService } from '../../../../core/prisma/prisma.service';
import {
  PostCommentsRepository,
  type CommentPosition,
  type PostCommentInput,
  type PostCommentPage,
  type PostCommentRecord,
} from '../../domain/interfaces/post-comments.repository';

type CommentAuthor = { username: string | null; isBanned: boolean | null; isDeleted: boolean };
type CommentPageRow = (PostCommentRecord | { id: null }) & { commentsCount: number };
const VISIBLE_AUTHOR = Prisma.sql`NOT profile."is_deleted" AND profile."is_banned" = false`;

@Injectable()
export class PrismaPostCommentsRepository extends PostCommentsRepository {
  private readonly logger = new Logger(PrismaPostCommentsRepository.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async create(input: PostCommentInput, requestId?: string): Promise<PostCommentRecord> {
    return this.prisma.$transaction(async (transaction): Promise<PostCommentRecord> => {
      const posts = await transaction.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Post" WHERE "id" = ${input.postId}::uuid AND "deletedAt" IS NULL FOR SHARE
      `;
      if (!posts.length) {
        throw new DomainException({
          code: DomainExceptionCode.NotFound,
          message: 'Post not found',
        });
      }
      const [author] = await transaction.$queryRaw<CommentAuthor[]>`
        SELECT "username", "is_banned" AS "isBanned", "is_deleted" AS "isDeleted"
        FROM "post_admin_user_profile" WHERE "user_id" = ${input.authorId} FOR SHARE
      `;
      if (author?.isDeleted || author?.isBanned === true) {
        throw new DomainException({
          code: DomainExceptionCode.Forbidden,
          message: 'Comment author unavailable',
        });
      }
      if (!author || author.isBanned === null) {
        this.logger.warn({
          event: 'post.comment.create.moderation_unavailable',
          reason: author ? 'ban_status_unknown' : 'author_projection_missing',
          requestId,
          authorId: input.authorId,
          postId: input.postId,
        });
        throw new DomainException({
          code: DomainExceptionCode.ServiceUnavailable,
          message: 'Comment moderation unavailable',
        });
      }

      if (input.parentCommentId !== undefined) {
        const parents = await transaction.$queryRaw<{ id: string }[]>(Prisma.sql`
          SELECT parent."id" FROM "Comment" parent
          JOIN "post_admin_user_profile" profile ON profile."user_id" = parent."authorId"
          WHERE parent."id" = ${input.parentCommentId}::uuid AND parent."postId" = ${input.postId}::uuid
            AND ${VISIBLE_AUTHOR}
          FOR SHARE OF parent, profile
        `);
        if (!parents.length) {
          throw new DomainException({
            code: DomainExceptionCode.BadRequest,
            message: 'Reply requires a visible parent on the same post',
          });
        }
      }
      const comment = await transaction.comment.create({ data: input });
      return { ...comment, authorUsername: author.username };
    });
  }

  async countVisibleByPosts(postIds: string[]): Promise<Map<string, number>> {
    if (postIds.length === 0) return new Map();
    const ids = Prisma.join(postIds.map((postId) => Prisma.sql`${postId}::uuid`));
    const rows = await this.prisma.$queryRaw<{ postId: string; count: number }[]>(Prisma.sql`
      SELECT comment."postId", count(*)::int AS count
      FROM "Comment" comment
      JOIN "post_admin_user_profile" profile ON profile."user_id" = comment."authorId"
      WHERE comment."postId" IN (${ids}) AND ${VISIBLE_AUTHOR}
      GROUP BY comment."postId"
    `);
    return new Map(rows.map((row) => [row.postId, row.count]));
  }

  async list(input: {
    postId: string;
    viewerId: string;
    limit: number;
    after: CommentPosition | null;
  }): Promise<PostCommentPage | null> {
    const after = input.after
      ? Prisma.sql`WHERE rank > ${input.after.rank} OR (
          rank = ${input.after.rank} AND
          ("createdAt", id) < (${input.after.createdAt}::timestamptz, ${input.after.id}::uuid)
        )`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<CommentPageRow[]>(Prisma.sql`
      WITH post AS (
        SELECT "id" FROM "Post" WHERE "id" = ${input.postId}::uuid AND "deletedAt" IS NULL
      ), visible AS (
        SELECT comment.*, profile."username" AS "authorUsername",
          CASE WHEN comment."authorId" = ${input.viewerId} THEN 0 ELSE 1 END AS rank
        FROM "Comment" comment
        JOIN post ON post.id = comment."postId"
        JOIN "post_admin_user_profile" profile ON profile."user_id" = comment."authorId"
        WHERE ${VISIBLE_AUTHOR}
      ), page AS (
        SELECT * FROM visible ${after}
        ORDER BY rank, "createdAt" DESC, id DESC LIMIT ${input.limit}
      )
      SELECT page.*, (SELECT count(*)::int FROM visible) AS "commentsCount"
      FROM post LEFT JOIN page ON true
      ORDER BY page.rank, page."createdAt" DESC, page.id DESC
    `);
    if (!rows.length) return null;
    const items = rows.filter(
      (row): row is PostCommentRecord & { commentsCount: number } => row.id !== null,
    );
    return { items, commentsCount: rows[0].commentsCount };
  }
}
