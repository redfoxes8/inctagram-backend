import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../core/prisma/client';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { lockGatewayUser } from '../../../core/prisma/transactions/lock-gateway-user';
import { requireGatewayTransaction } from '../../../core/prisma/transactions/require-gateway-transaction';
import {
  FollowRepository,
  type FollowAccount,
  type FollowDirection,
  type FollowListEntry,
  type FollowPair,
  type FollowStats,
} from '../domain/interfaces/follow.repository';

@Injectable()
export class PrismaFollowRepository extends FollowRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async lockAccounts(input: FollowPair & { transaction: unknown }): Promise<{
    actor: FollowAccount | null;
    target: FollowAccount | null;
  }> {
    const transaction = requireGatewayTransaction(input.transaction);
    // Reciprocal follows acquire both User locks in the same order.
    const actorFirst = input.followerId < input.followingId;
    const [firstId, secondId] = actorFirst
      ? [input.followerId, input.followingId]
      : [input.followingId, input.followerId];
    const first = await lockGatewayUser({ transaction, userId: firstId });
    const second = await lockGatewayUser({ transaction, userId: secondId });
    return actorFirst ? { actor: first, target: second } : { actor: second, target: first };
  }

  async exists({ transaction, ...pair }: FollowPair & { transaction: unknown }): Promise<boolean> {
    const edge = await requireGatewayTransaction(transaction).follow.findUnique({
      where: { followerId_followingId: pair },
      select: { followerId: true },
    });
    return edge !== null;
  }

  async add({ transaction, ...pair }: FollowPair & { transaction: unknown }): Promise<void> {
    await requireGatewayTransaction(transaction).follow.createMany({
      data: pair,
      skipDuplicates: true,
    });
  }

  async remove({ transaction, ...pair }: FollowPair & { transaction: unknown }): Promise<void> {
    await requireGatewayTransaction(transaction).follow.deleteMany({ where: pair });
  }

  async findFollowedAuthorIds(followerId: string): Promise<string[]> {
    const edges = await this.prisma.follow.findMany({
      where: { followerId, following: { deletedAt: null } },
      select: { followingId: true },
    });
    return edges.map((edge) => edge.followingId);
  }

  async readStats(input: {
    userIds: [string, ...string[]];
    viewerId?: string;
    transaction?: unknown;
  }): Promise<FollowStats[]> {
    const client =
      input.transaction === undefined ? this.prisma : requireGatewayTransaction(input.transaction);
    return client.$queryRaw<FollowStats[]>(Prisma.sql`
      SELECT owner."userId",
        (SELECT count(*)::int FROM "Follow" edge
          JOIN "User" account ON account."id" = edge."followerId"
          WHERE edge."followingId" = owner."userId" AND account."deletedAt" IS NULL
        ) AS "followersCount",
        (SELECT count(*)::int FROM "Follow" edge
          JOIN "User" account ON account."id" = edge."followingId"
          WHERE edge."followerId" = owner."userId" AND account."deletedAt" IS NULL
        ) AS "followingCount",
        EXISTS (SELECT 1 FROM "Follow" edge
          WHERE edge."followerId" = ${input.viewerId ?? null}
            AND edge."followingId" = owner."userId"
        ) AS "isFollowing"
      FROM unnest(ARRAY[${Prisma.join(input.userIds)}]::text[]) WITH ORDINALITY owner("userId", ordinal)
      ORDER BY owner.ordinal
    `);
  }

  async findPage(input: {
    userId: string;
    direction: FollowDirection;
    after: Pick<FollowListEntry, 'followedAt' | 'userId'> | null;
    limit: number;
  }): Promise<FollowListEntry[]> {
    const [owner, counterpart] =
      input.direction === 'following'
        ? [Prisma.sql`edge."followerId"`, Prisma.sql`edge."followingId"`]
        : [Prisma.sql`edge."followingId"`, Prisma.sql`edge."followerId"`];
    const after = input.after
      ? Prisma.sql`AND (edge."createdAt", ${counterpart}) < (${input.after.followedAt.toISOString()}::timestamp, ${input.after.userId})`
      : Prisma.empty;

    return this.prisma.$queryRaw<FollowListEntry[]>(Prisma.sql`
      SELECT account."id" AS "userId", profile."username", profile."avatarUrl",
        edge."createdAt" AS "followedAt"
      FROM "Follow" edge
      JOIN "User" account ON account."id" = ${counterpart}
      LEFT JOIN "Profile" profile ON profile."userId" = account."id"
      WHERE ${owner} = ${input.userId} AND account."deletedAt" IS NULL
        ${after}
      ORDER BY edge."createdAt" DESC, ${counterpart} DESC
      LIMIT ${input.limit}
    `);
  }
}
