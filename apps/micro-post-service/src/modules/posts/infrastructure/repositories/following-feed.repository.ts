import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../../core/prisma/client';
import { PrismaService } from '../../../../core/prisma/prisma.service';
import {
  FollowingFeedRepository,
  type FollowingFeedImage,
  type FollowingFeedPageFilter,
  type FollowingFeedPost,
} from '../../domain/interfaces/following-feed.repository';

export function followingFeedPageSql(filter: FollowingFeedPageFilter): Prisma.Sql {
  const after = filter.after
    ? Prisma.sql`AND ("createdAt", "id") < (${filter.after.createdAt}::timestamp, ${filter.after.id}::uuid)`
    : Prisma.empty;
  // One bound SQL value for the full set of validated UUIDs.
  return Prisma.sql`
    SELECT "id", "ownerId", "description", "createdAt", "updatedAt"
    FROM "Post"
    WHERE "ownerId" = ANY(string_to_array(${filter.authorIds.join(',')}, ',')::uuid[])
      AND "deletedAt" IS NULL
      ${after}
    ORDER BY "createdAt" DESC, "id" DESC
    LIMIT ${filter.limit}
  `;
}

@Injectable()
export class PrismaFollowingFeedRepository extends FollowingFeedRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async findPage(filter: FollowingFeedPageFilter): Promise<FollowingFeedPost[]> {
    return this.prisma.$queryRaw<FollowingFeedPost[]>(followingFeedPageSql(filter));
  }

  async findImages(postIds: string[]): Promise<FollowingFeedImage[]> {
    return this.prisma.postImage.findMany({
      where: { postId: { in: postIds } },
      orderBy: [{ order: 'asc' }, { id: 'asc' }],
      select: { postId: true, id: true, fileId: true, order: true },
    });
  }
}
