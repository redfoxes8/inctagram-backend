import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../core/prisma/prisma.service';
import {
  IProfileQueryRepository,
  type ProfileSearchFilter,
  type ProfileSearchItem,
  type ProfileViewType,
} from '../domain/interfaces/user-profile.query-repository.interface';
import { ProfilePrismaMapper } from './mappers/profile.prisma.mapper';
import { Prisma, type Profile } from '../../../core/prisma/client';

const logger = new Logger('PrismaUserProfileQueryRepository');

@Injectable()
export class ProfileQueryRepository implements IProfileQueryRepository {
  constructor(private readonly prismaService: PrismaService) {}

  public async getSummariesByUserIds(userIds: string[]): Promise<ProfileSearchItem[]> {
    return this.prismaService.profile.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true, username: true, avatarUrl: true },
    });
  }

  public async searchByUsername(filter: ProfileSearchFilter): Promise<ProfileSearchItem[]> {
    const after =
      filter.after === null ? Prisma.empty : Prisma.sql`AND profile."username" > ${filter.after}`;

    return this.prismaService.$queryRaw<ProfileSearchItem[]>(Prisma.sql`
      SELECT profile."userId", profile."username", profile."avatarUrl"
      FROM "Profile" profile
      JOIN "User" account ON account."id" = profile."userId"
      WHERE account."deletedAt" IS NULL
        AND strpos(lower(profile."username"), lower(${filter.username})) > 0
        ${after}
      ORDER BY profile."username" ASC
      LIMIT ${filter.limit}
    `);
  }

  public async getProfileByUserId(userId: string): Promise<ProfileViewType | null> {
    logger.debug(`getPublicProfile userId=${userId}`);

    const userProfile: Profile | null = await this.prismaService.profile.findUnique({
      where: {
        userId,
      },
    });

    if (!userProfile) {
      return null;
    }

    return ProfilePrismaMapper.toViewType(userProfile);
  }
}
