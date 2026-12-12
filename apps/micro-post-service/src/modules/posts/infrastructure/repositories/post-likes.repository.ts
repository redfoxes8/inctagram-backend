import { Injectable } from '@nestjs/common';
import { DomainException, DomainExceptionCode } from '../../../../../../../libs/common/src';
import { Prisma } from '../../../../core/prisma/client';
import { PrismaService } from '../../../../core/prisma/prisma.service';
import {
  PostLikesRepository,
  type LikeKind,
  type LikeSummary,
  type SetLikeInput,
} from '../../domain/interfaces/post-likes.repository';

type LikeRow = LikeSummary & { targetId: string };

@Injectable()
export class PrismaPostLikesRepository extends PostLikesRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async set(input: SetLikeInput): Promise<LikeSummary> {
    return this.prisma.$transaction(async (transaction): Promise<LikeSummary> => {
      const { postId, commentId, userId, isLiked } = input;
      const postLock =
        commentId === undefined ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.sql`FOR SHARE`;
      const posts = await transaction.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT "id" FROM "Post" WHERE "id" = ${postId}::uuid AND "deletedAt" IS NULL ${postLock}
      `);
      if (!posts.length) {
        throw new DomainException({
          code: DomainExceptionCode.NotFound,
          message: 'Post not found',
        });
      }

      if (commentId !== undefined) {
        const comments = await transaction.$queryRaw<{ id: string }[]>`
          SELECT comment.id FROM "Comment" comment
          JOIN "post_admin_user_profile" author ON author."user_id" = comment."authorId"
          WHERE comment.id = ${commentId}::uuid AND comment."postId" = ${postId}::uuid
            AND NOT author."is_deleted" AND author."is_banned" = false
          FOR NO KEY UPDATE OF comment FOR SHARE OF author
        `;
        if (!comments.length) {
          throw new DomainException({
            code: DomainExceptionCode.NotFound,
            message: 'Comment not found',
          });
        }
      }

      const [actor] = await transaction.$queryRaw<
        { isBanned: boolean | null; isDeleted: boolean }[]
      >`
        SELECT "is_banned" AS "isBanned", "is_deleted" AS "isDeleted"
        FROM "post_admin_user_profile" WHERE "user_id" = ${userId} FOR SHARE
      `;
      if (actor?.isDeleted || actor?.isBanned === true) {
        throw new DomainException({
          code: DomainExceptionCode.Forbidden,
          message: 'Like author unavailable',
        });
      }
      if (!actor || actor.isBanned === null) {
        throw new DomainException({
          code: DomainExceptionCode.ServiceUnavailable,
          message: 'Like moderation unavailable',
        });
      }

      if (commentId === undefined) {
        const pair = { postId, userId };
        if (isLiked) await transaction.postLike.createMany({ data: pair, skipDuplicates: true });
        else await transaction.postLike.deleteMany({ where: pair });
      } else {
        const pair = { commentId, userId };
        if (isLiked) await transaction.commentLike.createMany({ data: pair, skipDuplicates: true });
        else await transaction.commentLike.deleteMany({ where: pair });
      }

      const [summary] = await this.readRows({
        client: transaction,
        kind: commentId === undefined ? 'post' : 'comment',
        ids: [commentId ?? postId],
        viewerId: userId,
      });
      return { likesCount: summary?.likesCount ?? 0, isLiked: summary?.isLiked ?? false };
    });
  }

  async read(input: {
    kind: LikeKind;
    ids: string[];
    viewerId?: string;
  }): Promise<Map<string, LikeSummary>> {
    if (!input.ids.length) return new Map();
    const rows = await this.readRows({ ...input, client: this.prisma });
    return new Map(
      rows.map(({ targetId, likesCount, isLiked }) => [targetId, { likesCount, isLiked }]),
    );
  }

  private async readRows(input: {
    client: Prisma.TransactionClient;
    kind: LikeKind;
    ids: string[];
    viewerId?: string;
  }): Promise<LikeRow[]> {
    const [table, target] =
      input.kind === 'post'
        ? [Prisma.sql`"PostLike"`, Prisma.sql`edge."postId"`]
        : [Prisma.sql`"CommentLike"`, Prisma.sql`edge."commentId"`];
    return input.client.$queryRaw<LikeRow[]>(Prisma.sql`
      SELECT ${target} AS "targetId", count(*)::int AS "likesCount",
        COALESCE(bool_or(edge."userId" = ${input.viewerId ?? null}), false) AS "isLiked"
      FROM ${table} edge
      JOIN "post_admin_user_profile" actor ON actor."user_id" = edge."userId"
      WHERE ${target} IN (${Prisma.join(input.ids.map((id) => Prisma.sql`${id}::uuid`))})
        AND NOT actor."is_deleted" AND actor."is_banned" = false
      GROUP BY ${target}
    `);
  }
}
