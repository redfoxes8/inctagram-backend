import { type INestApplication, Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { appSetup } from '../../../../libs/common/src/setup/app-setup';
import { JwtStrategy } from '../../src/common/strategies/jwt.strategy';
import { GatewayConfig } from '../../src/core/gateway.config';
import { PrismaService } from '../../src/core/prisma/prisma.service';
import { swaggerSetup } from '../../src/core/config/swagger.setup';
import { AuthTokenType } from '../../src/modules/auth/application/interfaces/jwt.service.interface';
import { UsersPostsController } from '../../src/modules/posts/api/users-posts.controller';
import { GetUserPostsHandler } from '../../src/modules/posts/application/queries/get-user-posts.query';
import { IPostGrpcAdapter } from '../../src/modules/posts/infrastructure/interfaces/post-grpc-adapter.interface';
import { PostGrpcClient } from '../../src/modules/posts/infrastructure/post-grpc.client';
import { UserAccessModule } from '../../src/modules/sessions/user-access.module';
import { ProfileController } from '../../src/modules/users/api/rest/profile.controller';
import { UsersController } from '../../src/modules/users/api/rest/users.controller';
import { CheckUsernameHandler } from '../../src/modules/users/application/queries/check-username.query';
import { GetProfileHandler } from '../../src/modules/users/application/queries/get-profile.query';
import { SearchProfilesHandler } from '../../src/modules/users/application/queries/search-profiles.query';
import { IProfileQueryRepository } from '../../src/modules/users/domain/interfaces/user-profile.query-repository.interface';
import { FollowRepository } from '../../src/modules/users/domain/interfaces/follow.repository';
import { IProfileRepository } from '../../src/modules/users/domain/interfaces/user-profile.repository.interface';
import { IUsersQueryRepository } from '../../src/modules/users/domain/interfaces/users.query-repository.interface';
import { ProfileQueryRepository } from '../../src/modules/users/infrastructure/profile.query-repository';
import { PrismaFollowRepository } from '../../src/modules/users/infrastructure/follow.repository';
import { ProfileRepository } from '../../src/modules/users/infrastructure/profile.repository';
import { PrismaUsersQueryRepository } from '../../src/modules/users/infrastructure/users.query-repository';
import { IsolatedAdminDatabase } from '../superadmin/isolated-admin-database';

const JWT_SECRET = 'isolated-profile-search-fixture';
const getPostsByUserId = jest.fn().mockResolvedValue({ posts: [], hasMore: false });

@Module({
  imports: [CqrsModule, PassportModule, UserAccessModule],
  controllers: [UsersController, ProfileController, UsersPostsController],
  providers: [
    JwtStrategy,
    SearchProfilesHandler,
    CheckUsernameHandler,
    GetProfileHandler,
    GetUserPostsHandler,
    { provide: GatewayConfig, useValue: { jwtSecret: JWT_SECRET } },
    { provide: IProfileQueryRepository, useClass: ProfileQueryRepository },
    { provide: FollowRepository, useClass: PrismaFollowRepository },
    { provide: IProfileRepository, useClass: ProfileRepository },
    { provide: IUsersQueryRepository, useClass: PrismaUsersQueryRepository },
    { provide: IPostGrpcAdapter, useValue: { getPostsCount: jest.fn().mockResolvedValue(0) } },
    { provide: PostGrpcClient, useValue: { getPostsByUserId } },
  ],
})
class ProfileSearchFixtureModule {}

describe('Profile search through Gateway HTTP and isolated PostgreSQL', () => {
  jest.setTimeout(120000);
  const database = new IsolatedAdminDatabase();
  let app: INestApplication<Server>;
  let prisma: PrismaService;

  beforeAll(async () => {
    await database.start();
    prisma = database.client();
    const module = await Test.createTestingModule({ imports: [ProfileSearchFixtureModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    app = module.createNestApplication();
    appSetup(app, ProfileSearchFixtureModule, { httpConfig: { enabled: true } });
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

  it('searches literal usernames across pages and opens the existing profile and posts routes', async () => {
    const viewer = await prisma.user.create({ data: { email: 'viewer@fixture.test' } });
    const deviceId = randomUUID();
    const now = Math.floor(Date.now() / 1000);
    await prisma.session.create({
      data: {
        userId: viewer.id,
        deviceId,
        deviceName: 'Search fixture',
        ip: '127.0.0.1',
        iat: now,
        exp: now + 600,
      },
    });
    const token = new JwtService({ secret: JWT_SECRET }).sign({
      userId: viewer.id,
      deviceId,
      tokenType: AuthTokenType.ACCESS,
      exp: now + 600,
    });
    const exact = await prisma.user.create({
      data: {
        email: 'exact@fixture.test',
        profile: { create: { username: 'Case_User', avatarUrl: 'https://fixture.test/avatar' } },
      },
    });
    const partial = await prisma.user.create({
      data: {
        email: 'partial@fixture.test',
        profile: { create: { username: 'next-case_user' } },
      },
    });
    await prisma.user.create({
      data: {
        email: 'banned@fixture.test',
        isBanned: true,
        profile: { create: { username: 'z-case_user-banned' } },
      },
    });
    await prisma.user.create({
      data: {
        email: 'deleted@fixture.test',
        deletedAt: new Date(),
        profile: { create: { username: 'case_user-deleted' } },
      },
    });
    await prisma.user.create({
      data: {
        email: 'wildcard@fixture.test',
        profile: { create: { username: 'caseXuser' } },
      },
    });

    const http = request(app.getHttpServer());
    const searchPath = '/api/v1/users/search';
    const search = (query: {
      username: string;
      pageSize?: number;
      cursor?: string;
    }): request.Test => http.get(searchPath).query(query).set('Authorization', `Bearer ${token}`);

    await http.get(searchPath).query({ username: 'case_user' }).expect(401);
    await search({ username: 'NEXT-CASE_USER' }).expect(200, {
      items: [{ userId: partial.id, username: 'next-case_user', avatarUrl: null }],
      nextCursor: null,
    });
    await search({ username: '%' }).expect(200, { items: [], nextCursor: null });
    await search({ username: 'case_user', pageSize: 101 }).expect(400);

    const first = await search({ username: 'case_user', pageSize: 1 }).expect(200);
    expect(first.body).toEqual({
      items: [
        { userId: exact.id, username: 'Case_User', avatarUrl: 'https://fixture.test/avatar' },
      ],
      nextCursor: expect.any(String),
    });
    const cursor: string = first.body.nextCursor;
    const second = await search({ username: 'case_user', pageSize: 2, cursor }).expect(200);
    expect(second.body.items.map((item: { username: string }): string => item.username)).toEqual([
      'next-case_user',
      'z-case_user-banned',
    ]);
    expect(second.body.nextCursor).toBeNull();
    await search({ username: 'different', cursor }).expect(400);

    const profile = await http.get(`/api/v1/profile/${partial.id}`).expect(200);
    expect(profile.body).toMatchObject({
      id: partial.id,
      username: 'next-case_user',
      postsCount: 0,
    });
    await http.get(`/api/v1/users/${partial.id}/posts`).expect(200, { posts: [], hasMore: false });
    expect(getPostsByUserId).toHaveBeenCalledWith({ ownerId: partial.id, pageSize: 8 });
    await http
      .get('/api/v1/users/check-username')
      .query({ username: 'Case_User' })
      .expect(200, { available: false });

    const swagger = await http.get('/api/v1-json').expect(200);
    expect(swagger.body.paths[searchPath].get).toMatchObject({
      security: [{ bearer: [] }],
      parameters: expect.arrayContaining([
        expect.objectContaining({ name: 'username', in: 'query', required: true }),
        expect.objectContaining({ name: 'pageSize', in: 'query' }),
        expect.objectContaining({ name: 'cursor', in: 'query' }),
      ]),
      responses: {
        200: expect.any(Object),
        400: expect.any(Object),
        401: expect.any(Object),
      },
    });
  });
});
