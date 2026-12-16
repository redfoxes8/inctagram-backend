import { type INestApplication, Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { appSetup } from '../../../../libs/common/src/setup/app-setup';
import { JwtStrategy } from '../../src/common/strategies/jwt.strategy';
import { swaggerSetup } from '../../src/core/config/swagger.setup';
import { GatewayConfig } from '../../src/core/gateway.config';
import { PrismaService } from '../../src/core/prisma/prisma.service';
import { AuthTokenType } from '../../src/modules/auth/application/interfaces/jwt.service.interface';
import { IPostGrpcAdapter } from '../../src/modules/posts/infrastructure/interfaces/post-grpc-adapter.interface';
import { UserAccessModule } from '../../src/modules/sessions/user-access.module';
import { FollowController } from '../../src/modules/users/api/rest/follow.controller';
import { ProfileController } from '../../src/modules/users/api/rest/profile.controller';
import { SetFollowHandler } from '../../src/modules/users/application/commands/set-follow.command';
import { GetFollowPageHandler } from '../../src/modules/users/application/queries/get-follow-page.query';
import { GetProfileHandler } from '../../src/modules/users/application/queries/get-profile.query';
import { FollowRepository } from '../../src/modules/users/domain/interfaces/follow.repository';
import { IProfileQueryRepository } from '../../src/modules/users/domain/interfaces/user-profile.query-repository.interface';
import { IUsersQueryRepository } from '../../src/modules/users/domain/interfaces/users.query-repository.interface';
import { PrismaFollowRepository } from '../../src/modules/users/infrastructure/follow.repository';
import { ProfileQueryRepository } from '../../src/modules/users/infrastructure/profile.query-repository';
import { PrismaUsersQueryRepository } from '../../src/modules/users/infrastructure/users.query-repository';
import { UserStateAuditModule } from '../../src/modules/users/user-state-audit.module';
import { IsolatedAdminDatabase } from '../superadmin/isolated-admin-database';

const JWT_SECRET = 'isolated-follow-fixture';
const FOLLOW_MIGRATION = '20261212120000_add_follow';

@Module({
  imports: [CqrsModule, PassportModule, UserAccessModule, UserStateAuditModule],
  controllers: [FollowController, ProfileController],
  providers: [
    JwtStrategy,
    SetFollowHandler,
    GetFollowPageHandler,
    GetProfileHandler,
    { provide: GatewayConfig, useValue: { jwtSecret: JWT_SECRET } },
    { provide: FollowRepository, useClass: PrismaFollowRepository },
    { provide: IProfileQueryRepository, useClass: ProfileQueryRepository },
    { provide: IUsersQueryRepository, useClass: PrismaUsersQueryRepository },
    { provide: IPostGrpcAdapter, useValue: { getPostsCount: jest.fn().mockResolvedValue(7) } },
  ],
})
class FollowFixtureModule {}

describe('Follow through Gateway HTTP and isolated PostgreSQL', () => {
  jest.setTimeout(120000);
  const database = new IsolatedAdminDatabase();
  let app: INestApplication<Server>;
  let prisma: PrismaService;

  beforeAll(async () => {
    await database.start({ deployFromMigration: FOLLOW_MIGRATION });
    prisma = database.client();
    const module = await Test.createTestingModule({ imports: [FollowFixtureModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    app = module.createNestApplication();
    appSetup(app, FollowFixtureModule, { httpConfig: { enabled: true } });
    swaggerSetup(app);
    await app.init();
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await database.stop();
    }
  });

  async function createAccount(username: string): Promise<string> {
    const user = await prisma.user.create({
      data: { email: `${username}@fixture.test`, profile: { create: { username } } },
    });
    return user.id;
  }

  async function authorization(userId: string): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const deviceId = randomUUID();
    await prisma.session.create({
      data: {
        userId,
        deviceId,
        iat: now,
        exp: now + 600,
        deviceName: 'Follow fixture',
        ip: '127.0.0.1',
      },
    });
    const token = new JwtService({ secret: JWT_SECRET }).sign({
      userId,
      deviceId,
      tokenType: AuthTokenType.ACCESS,
      exp: now + 600,
    });
    return `Bearer ${token}`;
  }

  it('keeps mutations, both list directions and profile counts consistent across retries and visibility changes', async () => {
    const actorId = await createAccount('follow-actor');
    const targetId = await createAccount('follow-target');
    const secondId = await createAccount('follow-second');
    const deletedId = await createAccount('follow-deleted');
    const actorAuth = await authorization(actorId);
    const targetAuth = await authorization(targetId);
    const http = request(app.getHttpServer());
    const targetPath = `/api/v1/users/${targetId}/follow`;
    const profilePath = `/api/v1/profile/${targetId}`;
    const followingPath = '/api/v1/users/me/following';
    const followersPath = '/api/v1/users/me/followers';

    await http.put(targetPath).expect(401);
    await http.get(followersPath).expect(401);
    await http.put(`/api/v1/users/${actorId}/follow`).set('Authorization', actorAuth).expect(400);
    await expect(
      prisma.$executeRaw`INSERT INTO "Follow" ("followerId", "followingId") VALUES (${actorId}, ${actorId})`,
    ).rejects.toThrow('Follow_distinct_users_check');

    const followed = {
      isFollowing: true,
      actor: { userId: actorId, followersCount: 0, followingCount: 1 },
      target: { userId: targetId, followersCount: 1, followingCount: 0 },
    };
    await Promise.all(
      [1, 2].map(() => http.put(targetPath).set('Authorization', actorAuth).expect(200, followed)),
    );
    expect(
      await prisma.follow.count({ where: { followerId: actorId, followingId: targetId } }),
    ).toBe(1);
    await expect(
      prisma.follow.create({ data: { followerId: actorId, followingId: targetId } }),
    ).rejects.toMatchObject({ code: 'P2002' });

    const anonymousProfile = await http.get(profilePath).expect(200);
    expect(anonymousProfile.body).toMatchObject({
      followersCount: 1,
      followingCount: 0,
      postsCount: 7,
    });
    expect(anonymousProfile.body).not.toHaveProperty('isFollowing');
    await http.get(profilePath).set('Authorization', 'Bearer invalid').expect(401);
    const viewerProfile = await http.get(profilePath).set('Authorization', actorAuth).expect(200);
    expect(viewerProfile.body).toMatchObject({
      followersCount: 1,
      followingCount: 0,
      isFollowing: true,
    });

    const followers = await http.get(followersPath).set('Authorization', targetAuth).expect(200);
    expect(followers.body.items).toEqual([
      expect.objectContaining({ userId: actorId, username: 'follow-actor', avatarUrl: null }),
    ]);
    await http.put(`/api/v1/users/${secondId}/follow`).set('Authorization', actorAuth).expect(200);
    const followedAt = new Date('2026-12-12T10:10:10.123Z');
    await prisma.follow.updateMany({
      where: { followerId: actorId },
      data: { createdAt: followedAt },
    });
    await prisma.follow.createMany({
      data: [
        { followerId: actorId, followingId: deletedId },
        { followerId: deletedId, followingId: targetId },
      ],
    });
    await prisma.user.update({ where: { id: deletedId }, data: { deletedAt: new Date() } });
    await http.put(`/api/v1/users/${deletedId}/follow`).set('Authorization', actorAuth).expect(404);

    const first = await http
      .get(followingPath)
      .query({ pageSize: 1 })
      .set('Authorization', actorAuth)
      .expect(200);
    const cursor: string = first.body.nextCursor;
    expect(cursor).toEqual(expect.any(String));
    const second = await http
      .get(followingPath)
      .query({ pageSize: 1, cursor })
      .set('Authorization', actorAuth)
      .expect(200);
    const expectedOrder = [targetId, secondId].sort().reverse();
    expect(first.body.items).toEqual([
      expect.objectContaining({ userId: expectedOrder[0], followedAt: followedAt.toISOString() }),
    ]);
    expect(second.body.items).toEqual([expect.objectContaining({ userId: expectedOrder[1] })]);
    expect(second.body.nextCursor).toBeNull();
    await http.get(followersPath).query({ cursor }).set('Authorization', actorAuth).expect(400);
    const visibleFollowers = await http
      .get(followersPath)
      .set('Authorization', targetAuth)
      .expect(200);
    expect(visibleFollowers.body.items).toEqual([expect.objectContaining({ userId: actorId })]);

    await prisma.user.update({ where: { id: targetId }, data: { isBanned: true } });
    const retained = await http.get(followingPath).set('Authorization', actorAuth).expect(200);
    expect(retained.body.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ userId: targetId })]),
    );
    await http
      .put(targetPath)
      .set('Authorization', actorAuth)
      .expect(200, {
        ...followed,
        actor: { ...followed.actor, followingCount: 2 },
      });
    const unfollowed = {
      isFollowing: false,
      actor: { ...followed.actor, followingCount: 1 },
      target: { ...followed.target, followersCount: 0 },
    };
    await Promise.all(
      [1, 2].map(() =>
        http.delete(targetPath).set('Authorization', actorAuth).expect(200, unfollowed),
      ),
    );
    await http.put(targetPath).set('Authorization', actorAuth).expect(403);
    const updatedProfile = await http.get(profilePath).set('Authorization', actorAuth).expect(200);
    expect(updatedProfile.body).toMatchObject({
      followersCount: 0,
      followingCount: 0,
      isFollowing: false,
    });
    expect(
      await prisma.follow.count({ where: { followerId: actorId, followingId: targetId } }),
    ).toBe(0);

    await prisma.user.update({ where: { id: targetId }, data: { isBanned: false } });
    await http
      .put(targetPath)
      .set('Authorization', actorAuth)
      .expect(200, {
        ...followed,
        actor: { ...followed.actor, followingCount: 2 },
      });

    const swagger = await http.get('/api/v1-json').expect(200);
    expect(swagger.body.paths['/api/v1/users/{userId}/follow']).toMatchObject({
      put: {
        security: [{ bearer: [] }],
        responses: { 200: expect.any(Object), 401: expect.any(Object) },
      },
      delete: {
        security: [{ bearer: [] }],
        responses: { 200: expect.any(Object), 401: expect.any(Object) },
      },
    });
    for (const path of [followingPath, followersPath]) {
      expect(swagger.body.paths[path].get).toMatchObject({ security: [{ bearer: [] }] });
    }
    expect(swagger.body.paths['/api/v1/profile/{userId}'].get.security).toEqual([
      {},
      { bearer: [] },
    ]);
  });
});
