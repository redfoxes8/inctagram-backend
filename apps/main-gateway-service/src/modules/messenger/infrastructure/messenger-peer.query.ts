import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { Prisma } from '../../../core/prisma/client';

export type MessengerPeer = {
  userId: string;
  username: string | null;
  avatarUrl: string | null;
  state: 'ACTIVE' | 'BLOCKED' | 'DELETED' | 'UNAVAILABLE';
};

@Injectable()
export class MessengerPeerQuery {
  constructor(private readonly prisma: PrismaService) {}
  async findActive(userId: string): Promise<MessengerPeer | null> {
    const peer = (await this.findByUserIds([userId])).get(userId);
    return peer?.state === 'ACTIVE' ? peer : null;
  }

  async findByUserIds(userIds: string[]): Promise<Map<string, MessengerPeer>> {
    const uniqueIds = [...new Set(userIds)];
    if (uniqueIds.length === 0) return new Map();
    const peers = await this.prisma.$queryRaw<MessengerPeer[]>`
      SELECT account."id" AS "userId",
        CASE WHEN account."deletedAt" IS NULL THEN profile."username" END AS "username",
        CASE WHEN account."deletedAt" IS NULL THEN profile."avatarUrl" END AS "avatarUrl",
        CASE WHEN account."deletedAt" IS NOT NULL THEN 'DELETED'
             WHEN account."isBanned" THEN 'BLOCKED' ELSE 'ACTIVE' END AS "state"
      FROM "User" account LEFT JOIN "Profile" profile ON profile."userId"=account."id"
      WHERE account."id" IN (${Prisma.join(uniqueIds)})
    `;
    const byId = new Map(peers.map((peer) => [peer.userId, peer]));
    for (const userId of uniqueIds) {
      if (!byId.has(userId))
        byId.set(userId, { userId, username: null, avatarUrl: null, state: 'UNAVAILABLE' });
    }
    return byId;
  }
}
