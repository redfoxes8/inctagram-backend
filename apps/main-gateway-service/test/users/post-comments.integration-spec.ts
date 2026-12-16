import { type INestApplication, type INestMicroservice, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CqrsModule } from '@nestjs/cqrs';
import { JwtService } from '@nestjs/jwt';
import { ClientProxyFactory, Transport, type ClientGrpc } from '@nestjs/microservices';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import request from 'supertest';
import { appSetup } from '../../../../libs/common/src/setup/app-setup';
import { INCTAGRAM_POST_V1_PACKAGE_NAME } from '../../../../libs/contracts/src/generated/post';
import { INCTAGRAM_FILE_V1_PACKAGE_NAME } from '../../../../libs/contracts/src/generated/file';
import { PrismaClient as FilePrismaClient } from '../../../micro-files-service/src/core/prisma/client';
import { PrismaService as FilePrismaService } from '../../../micro-files-service/src/core/prisma/prisma.service';
import { FilesController } from '../../../micro-files-service/src/modules/files/api/files.controller';
import { GetFilesDataHandler } from '../../../micro-files-service/src/modules/files/application/queries/get-files-data.query';
import { IFilesQueryRepository } from '../../../micro-files-service/src/modules/files/domain/interfaces/files.query-repository.interface';
import { FilesQueryRepository } from '../../../micro-files-service/src/modules/files/infrastructure/repositories/files.query-repository';
import { PostConfig } from '../../../micro-post-service/src/core/post.config';
import { Prisma as PostPrisma } from '../../../micro-post-service/src/core/prisma/client';
import type { PrismaClient as PostPrismaClient } from '../../../micro-post-service/src/core/prisma/client';
import { PrismaService as PostPrismaService } from '../../../micro-post-service/src/core/prisma/prisma.service';
import { PostCommentsGrpcController } from '../../../micro-post-service/src/modules/posts/api/post-comments-grpc.controller';
import { FollowingFeedGrpcController } from '../../../micro-post-service/src/modules/posts/api/following-feed-grpc.controller';
import { PostLikesGrpcController } from '../../../micro-post-service/src/modules/posts/api/post-likes-grpc.controller';
import { PostsController as PostsGrpcController } from '../../../micro-post-service/src/modules/posts/api/posts.controller';
import { GetPostByIdHandler as PostByIdUseCase } from '../../../micro-post-service/src/modules/posts/application/queries/get-post-by-id.handler';
import { GetUserPostsHandler as UserPostsUseCase } from '../../../micro-post-service/src/modules/posts/application/queries/get-user-posts.handler';
import { GetLatestPostsHandler as LatestPostsUseCase } from '../../../micro-post-service/src/modules/posts/application/queries/get-latest-posts.query';
import { PostCommentsService as PostCommentsUseCase } from '../../../micro-post-service/src/modules/posts/application/services/post-comments.service';
import { FollowingFeedService } from '../../../micro-post-service/src/modules/posts/application/services/following-feed.service';
import { PostLikesService } from '../../../micro-post-service/src/modules/posts/application/services/post-likes.service';
import { PostCommentsRepository } from '../../../micro-post-service/src/modules/posts/domain/interfaces/post-comments.repository';
import { FollowingFeedRepository } from '../../../micro-post-service/src/modules/posts/domain/interfaces/following-feed.repository';
import { PostLikesRepository } from '../../../micro-post-service/src/modules/posts/domain/interfaces/post-likes.repository';
import { GrpcAdapter } from '../../../micro-post-service/src/modules/posts/infrastructure/grpc/grpc.adapter';
import { FileGrpcClient } from '../../../micro-post-service/src/modules/posts/infrastructure/grpc/file-grpc.client';
import { PostUserProfileConsumer } from '../../../micro-post-service/src/modules/posts/infrastructure/messaging/post-user-profile.consumer';
import { PrismaPostCommentsRepository } from '../../../micro-post-service/src/modules/posts/infrastructure/repositories/post-comments.repository';
import {
  followingFeedPageSql,
  PrismaFollowingFeedRepository,
} from '../../../micro-post-service/src/modules/posts/infrastructure/repositories/following-feed.repository';
import { PrismaPostLikesRepository } from '../../../micro-post-service/src/modules/posts/infrastructure/repositories/post-likes.repository';
import { PostQueryRepository } from '../../../micro-post-service/src/modules/posts/infrastructure/repositories/post.query-repository';
import { createIsolatedPostDatabase } from '../../../micro-post-service/test/isolated-post-database';
import { JwtStrategy } from '../../src/common/strategies/jwt.strategy';
import { swaggerSetup } from '../../src/core/config/swagger.setup';
import { GatewayConfig } from '../../src/core/gateway.config';
import { PrismaService } from '../../src/core/prisma/prisma.service';
import { PrismaTransactionManager } from '../../src/core/prisma/transactions/prisma.transaction.manager';
import { requireGatewayTransaction } from '../../src/core/prisma/transactions/require-gateway-transaction';
import { AuthTokenType } from '../../src/modules/auth/application/interfaces/jwt.service.interface';
import { PostCommentsController } from '../../src/modules/posts/api/post-comments.controller';
import { PostLikesController } from '../../src/modules/posts/api/post-likes.controller';
import { PostsController } from '../../src/modules/posts/api/posts.controller';
import { UsersPostsController } from '../../src/modules/posts/api/users-posts.controller';
import { SetLikeHandler } from '../../src/modules/posts/application/commands/set-like.command';
import { PostCommentsService } from '../../src/modules/posts/application/post-comments.service';
import { GetFeedHandler } from '../../src/modules/posts/application/queries/get-feed.query';
import { GetFollowingFeedHandler } from '../../src/modules/posts/application/queries/get-following-feed.query';
import { GetLatestPostsHandler } from '../../src/modules/posts/application/queries/get-latest-posts.query';
import { GetPostByIdHandler } from '../../src/modules/posts/application/queries/get-post-by-id.query';
import { GetUserPostsHandler } from '../../src/modules/posts/application/queries/get-user-posts.query';
import { IPostGrpcAdapter } from '../../src/modules/posts/infrastructure/interfaces/post-grpc-adapter.interface';
import { PostGrpcAdapter } from '../../src/modules/posts/infrastructure/post-grpc.adapter';
import { PostGrpcClient } from '../../src/modules/posts/infrastructure/post-grpc.client';
import { POST_SERVICE_GRPC_CLIENT } from '../../src/modules/posts/infrastructure/post-grpc.constants';
import { UserAccessModule } from '../../src/modules/sessions/user-access.module';
import { FollowController } from '../../src/modules/users/api/rest/follow.controller';
import { SetFollowHandler } from '../../src/modules/users/application/commands/set-follow.command';
import { FollowRepository } from '../../src/modules/users/domain/interfaces/follow.repository';
import { IProfileQueryRepository } from '../../src/modules/users/domain/interfaces/user-profile.query-repository.interface';
import { PaymentUserProfileRelay } from '../../src/modules/users/infrastructure/outbox/payment-user-profile-relay';
import { PaymentProfileExportQueryRepository } from '../../src/modules/users/infrastructure/payment-profile-export.query-repository';
import { writePaymentUserProfileSnapshot } from '../../src/modules/users/infrastructure/payment-user-profile-snapshot.writer';
import { ProfileQueryRepository } from '../../src/modules/users/infrastructure/profile.query-repository';
import { PrismaFollowRepository } from '../../src/modules/users/infrastructure/follow.repository';
import { PrismaUserModerationRepository } from '../../src/modules/users/infrastructure/user-moderation.repository';
import { UserStateAuditModule } from '../../src/modules/users/user-state-audit.module';
import { IsolatedAdminDatabase } from '../superadmin/isolated-admin-database';
import { IsolatedRabbit } from '../superadmin/isolated-rabbit';

const JWT_SECRET = 'isolated-comments-fixture';
@Module({
  imports: [CqrsModule, PassportModule, UserAccessModule, UserStateAuditModule],
  controllers: [
    PostsController,
    UsersPostsController,
    PostCommentsController,
    PostLikesController,
    FollowController,
  ],
  providers: [
    PostCommentsService,
    PostGrpcClient,
    JwtStrategy,
    GetFeedHandler,
    GetFollowingFeedHandler,
    GetPostByIdHandler,
    GetUserPostsHandler,
    GetLatestPostsHandler,
    SetLikeHandler,
    SetFollowHandler,
    { provide: IPostGrpcAdapter, useClass: PostGrpcAdapter },
    { provide: GatewayConfig, useValue: { jwtSecret: JWT_SECRET } },
    { provide: POST_SERVICE_GRPC_CLIENT, useValue: {} },
    { provide: IProfileQueryRepository, useClass: ProfileQueryRepository },
    { provide: FollowRepository, useClass: PrismaFollowRepository },
  ],
})
class PostCommentsFixtureModule {}

async function grpcAddress(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  return `127.0.0.1:${address.port}`;
}

describe('Post comments from Gateway to Post MS and moderation delivery', () => {
  jest.setTimeout(120000);
  const database = new IsolatedAdminDatabase();
  const rabbit = new IsolatedRabbit();
  let gateway: INestApplication<HttpServer>;
  let postServer: INestMicroservice;
  let fileServer: INestMicroservice;
  let grpcClient: ClientGrpc & { close(): void };
  let fileGrpcClient: ClientGrpc & { close(): void };
  let prisma: PrismaService;
  let post: PostPrismaClient;
  let files: FilePrismaClient;
  let fileQueries: IFilesQueryRepository;
  let feedQueries: FollowingFeedRepository;
  let commentQueries: PostCommentsRepository;
  let likeQueries: PostLikesRepository;
  let consumer: PostUserProfileConsumer;
  let relay: PaymentUserProfileRelay;

  beforeAll(async () => {
    await database.start();
    prisma = database.client();
    post = createIsolatedPostDatabase({ database, beforeProjectionMigration: () => {} });
    const filesUrl = database.createDatabase('files_fixture');
    execFileSync(
      process.execPath,
      [
        'node_modules/prisma/build/index.js',
        'migrate',
        'deploy',
        '--config',
        'apps/micro-files-service/src/core/prisma/prisma.config.ts',
      ],
      {
        env: {
          ...process.env,
          NODE_ENV: 'inctagram-acceptance-isolated',
          PRISMA_DB_URL_DIRECT: filesUrl,
        },
        stdio: 'pipe',
      },
    );
    files = new FilePrismaClient({ adapter: new PrismaPg({ connectionString: filesUrl }) });
    const fileModule = await Test.createTestingModule({
      imports: [CqrsModule],
      controllers: [FilesController],
      providers: [
        GetFilesDataHandler,
        { provide: IFilesQueryRepository, useClass: FilesQueryRepository },
        { provide: FilePrismaService, useValue: files },
      ],
    }).compile();
    fileQueries = fileModule.get(IFilesQueryRepository);
    const fileOptions = {
      transport: Transport.GRPC as const,
      options: {
        package: INCTAGRAM_FILE_V1_PACKAGE_NAME,
        protoPath: join(process.cwd(), 'libs/contracts/src/proto/file.proto'),
        url: await grpcAddress(),
      },
    };
    fileServer = fileModule.createNestMicroservice(fileOptions);
    await fileServer.listen();
    fileGrpcClient = ClientProxyFactory.create(fileOptions);
    await rabbit.start();
    await rabbit.connection();
    const config = new PostConfig(
      new ConfigService({
        NODE_ENV: 'test',
        PORT: '3004',
        GRPC_HOST: '127.0.0.1',
        GRPC_PORT: '50051',
        DATABASE_URL: 'isolated-config-only',
        RABBITMQ_URL: rabbit.url,
        POST_USER_PROJECTION_SYNC_ENABLED: 'true',
        GATEWAY_USER_SERVICE_GRPC_URL: '127.0.0.1:9',
      }),
    );
    const postModule = await Test.createTestingModule({
      imports: [CqrsModule],
      controllers: [
        PostsGrpcController,
        PostCommentsGrpcController,
        PostLikesGrpcController,
        FollowingFeedGrpcController,
      ],
      providers: [
        PostCommentsUseCase,
        FollowingFeedService,
        { provide: FollowingFeedRepository, useClass: PrismaFollowingFeedRepository },
        PostLikesService,
        PostByIdUseCase,
        UserPostsUseCase,
        LatestPostsUseCase,
        PostQueryRepository,
        FileGrpcClient,
        { provide: GrpcAdapter, useValue: { getFilesByIds: jest.fn() } },
        { provide: 'FILE_SERVICE_PACKAGE', useValue: fileGrpcClient },
        { provide: PostCommentsRepository, useClass: PrismaPostCommentsRepository },
        { provide: PostLikesRepository, useClass: PrismaPostLikesRepository },
        { provide: PostPrismaService, useValue: post },
        { provide: PostConfig, useValue: config },
      ],
    }).compile();
    feedQueries = postModule.get(FollowingFeedRepository);
    commentQueries = postModule.get(PostCommentsRepository);
    likeQueries = postModule.get(PostLikesRepository);
    const grpcOptions = {
      transport: Transport.GRPC as const,
      options: {
        package: INCTAGRAM_POST_V1_PACKAGE_NAME,
        protoPath: join(process.cwd(), 'libs/contracts/src/proto/post.proto'),
        url: await grpcAddress(),
      },
    };
    postServer = postModule.createNestMicroservice(grpcOptions);
    await postServer.listen();
    grpcClient = ClientProxyFactory.create(grpcOptions);
    const gatewayModule = await Test.createTestingModule({ imports: [PostCommentsFixtureModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(POST_SERVICE_GRPC_CLIENT)
      .useValue(grpcClient)
      .compile();
    gateway = gatewayModule.createNestApplication();
    appSetup(gateway, PostCommentsFixtureModule, { httpConfig: { enabled: true } });
    swaggerSetup(gateway);
    await gateway.init();

    consumer = new PostUserProfileConsumer(post as PostPrismaService, config);
    await consumer.connect();
    expect(consumer.isConnected()).toBe(true);
    relay = new PaymentUserProfileRelay(prisma, { rabbitmqUrl: rabbit.url } as GatewayConfig);
    relay.onModuleInit();
  });

  afterAll(async () => {
    try {
      await relay?.onModuleDestroy();
      await consumer?.onModuleDestroy();
      await gateway?.close();
      grpcClient?.close();
      await postServer?.close();
      fileGrpcClient?.close();
      await fileServer?.close();
      await files?.$disconnect();
      await post?.$disconnect();
    } finally {
      await Promise.all([database.stop(), rabbit.stop()]);
    }
  });

  async function createAuthor(username: string): Promise<{ userId: string; bearer: string }> {
    const manager = new PrismaTransactionManager(prisma);
    const author = await manager.execute(async (transaction) => {
      const user = await requireGatewayTransaction(transaction).user.create({
        data: {
          email: `${username}@fixture.test`,
          profile: { create: { username, avatarUrl: 'https://fixture.test/avatar' } },
        },
      });
      await writePaymentUserProfileSnapshot({ userId: user.id, transaction });
      return user;
    });
    const deviceId = randomUUID();
    const now = Math.floor(Date.now() / 1000);
    await prisma.session.create({
      data: {
        userId: author.id,
        deviceId,
        deviceName: 'comments',
        ip: '127.0.0.1',
        iat: now,
        exp: now + 300,
      },
    });
    const token = new JwtService({ secret: JWT_SECRET }).sign({
      userId: author.id,
      deviceId,
      tokenType: AuthTokenType.ACCESS,
      exp: now + 300,
    });
    return { userId: author.id, bearer: `Bearer ${token}` };
  }

  async function waitForProjection(input: {
    userId: string;
    version: bigint;
    isBanned: boolean | null;
    isDeleted: boolean;
  }): Promise<void> {
    for (let attempt = 0; attempt < 160; attempt++) {
      const row = await post.postAdminUserProfile.findUnique({ where: { userId: input.userId } });
      if (
        row?.sourceVersion === input.version &&
        row.isBanned === input.isBanned &&
        row.isDeleted === input.isDeleted
      )
        return;
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Moderation snapshot was not projected for version ${input.version}`);
  }

  it('publishes Unicode comments and replies, crosses cursor groups, and applies ban, unblock and delete to the page and count', async () => {
    const viewer = await createAuthor('comments-viewer');
    const other = await createAuthor('comments-other');
    await waitForProjection({
      userId: viewer.userId,
      version: 1n,
      isBanned: false,
      isDeleted: false,
    });
    await waitForProjection({
      userId: other.userId,
      version: 1n,
      isBanned: false,
      isDeleted: false,
    });
    const original = await post.post.create({
      data: { ownerId: viewer.userId, description: 'fixture' },
    });
    const another = await post.post.create({
      data: { ownerId: viewer.userId, description: 'another fixture' },
    });
    const path = `/api/v1/posts/${original.id}/comments`;
    const http = request(gateway.getHttpServer());
    const publish = (input: {
      bearer: string;
      text: string;
      parentCommentId?: string;
    }): request.Test =>
      http
        .post(path)
        .set('Authorization', input.bearer)
        .send({ text: input.text, parentCommentId: input.parentCommentId });
    const list = (query: { pageSize?: number; cursor?: string }): request.Test =>
      http.get(path).set('Authorization', viewer.bearer).query(query);

    await http.get(path).expect(401);
    await list({}).expect(200, { items: [], commentsCount: 0, nextCursor: null });
    await publish({ bearer: viewer.bearer, text: '' }).expect(400);
    await publish({ bearer: viewer.bearer, text: '🙂'.repeat(301) }).expect(400);
    const root = await publish({ bearer: viewer.bearer, text: '🙂'.repeat(300) }).expect(201);
    expect(root.body).toMatchObject({
      parentCommentId: null,
      author: {
        userId: viewer.userId,
        username: 'comments-viewer',
        avatarUrl: 'https://fixture.test/avatar',
      },
    });
    const rootId: string = root.body.id;
    const reply = await publish({
      bearer: other.bearer,
      text: 'A reply',
      parentCommentId: rootId,
    }).expect(201);
    const replyId: string = reply.body.id;
    expect(reply.body.parentCommentId).toBe(rootId);
    const ownReply = await publish({
      bearer: viewer.bearer,
      text: 'Reply to reply',
      parentCommentId: replyId,
    }).expect(201);
    const ownReplyId: string = ownReply.body.id;
    const otherRoot = await publish({ bearer: other.bearer, text: 'Newest' }).expect(201);
    const otherRootId: string = otherRoot.body.id;
    await http
      .post(`/api/v1/posts/${another.id}/comments`)
      .set('Authorization', viewer.bearer)
      .send({ text: 'Wrong post', parentCommentId: rootId })
      .expect(400);

    const tie = new Date('2026-12-12T09:00:00.123Z');
    await post.comment.updateMany({ where: { authorId: viewer.userId }, data: { createdAt: tie } });
    await post.comment.update({
      where: { id: replyId },
      data: { createdAt: new Date('2026-12-12T10:00:00.123Z') },
    });
    await post.comment.update({
      where: { id: otherRootId },
      data: { createdAt: new Date('2026-12-12T11:00:00.123Z') },
    });
    const first = await list({ pageSize: 2 }).expect(200);
    const cursor: string = first.body.nextCursor;
    expect(first.body).toMatchObject({
      items: [rootId, ownReplyId]
        .sort()
        .reverse()
        .map((id) => ({ id })),
      commentsCount: 4,
      nextCursor: expect.any(String),
    });
    const second = await list({ pageSize: 1, cursor }).expect(200);
    expect(second.body).toMatchObject({
      items: [{ id: otherRootId }],
      commentsCount: 4,
      nextCursor: expect.any(String),
    });
    const third = await list({ pageSize: 1, cursor: second.body.nextCursor }).expect(200);
    expect(third.body).toMatchObject({
      items: [{ id: replyId }],
      commentsCount: 4,
      nextCursor: null,
    });

    const transactions = new PrismaTransactionManager(prisma);
    const moderation = new PrismaUserModerationRepository();
    await transactions.execute((transaction) =>
      moderation.setBannedWithReason({
        userId: other.userId,
        reason: null,
        occurredAt: new Date(),
        transaction,
      }),
    );
    await waitForProjection({
      userId: other.userId,
      version: 2n,
      isBanned: true,
      isDeleted: false,
    });
    await expect(
      new PaymentProfileExportQueryRepository(prisma).exportPage({
        limit: 50,
        includeModeration: true,
      }),
    ).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ userId: other.userId, isBanned: true }),
      ]),
    });
    await list({ pageSize: 1, cursor }).expect(200, {
      items: [],
      commentsCount: 2,
      nextCursor: null,
    });
    await publish({
      bearer: viewer.bearer,
      text: 'Hidden parent',
      parentCommentId: replyId,
    }).expect(400);
    await transactions.execute((transaction) =>
      moderation.clearBanAndReason({ userId: other.userId, occurredAt: new Date(), transaction }),
    );
    await waitForProjection({
      userId: other.userId,
      version: 3n,
      isBanned: false,
      isDeleted: false,
    });
    const restored = await list({ cursor }).expect(200);
    expect(restored.body).toMatchObject({
      items: [{ id: otherRootId }, { id: replyId }],
      commentsCount: 4,
      nextCursor: null,
    });
    await transactions.execute((transaction) =>
      moderation.setDeleted({ userId: other.userId, occurredAt: new Date(), transaction }),
    );
    await waitForProjection({
      userId: other.userId,
      version: 4n,
      isBanned: false,
      isDeleted: true,
    });
    await list({ cursor }).expect(200, { items: [], commentsCount: 2, nextCursor: null });

    const swagger = await http.get('/api/v1-json').expect(200);
    expect(swagger.body.paths['/api/v1/posts/{postId}/comments']).toMatchObject({
      post: { security: [{ bearer: [] }], responses: { 201: expect.any(Object) } },
      get: { security: [{ bearer: [] }], responses: { 200: expect.any(Object) } },
    });
    await post.post.delete({ where: { id: original.id } });
    expect(await post.comment.count({ where: { postId: original.id } })).toBe(0);
    await list({}).expect(404);
  });
  it.each(['post', 'comment'] as const)(
    'keeps %s likes idempotent and agrees with reads after ban and unban',
    async (kind) => {
      const owner = await createAuthor(`likes-${kind}-owner`);
      const actor = await createAuthor(`likes-${kind}-actor`);
      for (const author of [owner, actor]) {
        await waitForProjection({
          userId: author.userId,
          version: 1n,
          isBanned: false,
          isDeleted: false,
        });
      }
      const original = await post.post.create({
        data: { ownerId: owner.userId, description: 'Like target' },
      });
      const other = await post.post.create({
        data: { ownerId: owner.userId, description: 'Another post' },
      });
      const http = request(gateway.getHttpServer());
      const postPath = `/api/v1/posts/${original.id}`;
      const commentsPath = `${postPath}/comments`;
      const comment =
        kind === 'comment'
          ? await http
              .post(commentsPath)
              .set('Authorization', owner.bearer)
              .send({ text: 'Like target' })
              .expect(201)
          : null;
      const commentId: string | undefined = comment?.body.id;
      const targetPath = commentId ? `${commentsPath}/${commentId}/like` : `${postPath}/like`;

      if (commentId) {
        await http
          .post(commentsPath)
          .set('Authorization', owner.bearer)
          .send({ text: 'Unliked comment' })
          .expect(201);
        await http
          .put(`/api/v1/posts/${other.id}/comments/${commentId}/like`)
          .set('Authorization', actor.bearer)
          .expect(404);
      }

      const expectRead = async (input: {
        bearer: string;
        likesCount: number;
        isLiked: boolean;
      }): Promise<void> => {
        const { bearer, ...summary } = input;
        if (commentId) {
          const page = await http.get(commentsPath).set('Authorization', bearer).expect(200);
          expect(page.body.items).toHaveLength(2);
          expect(page.body.items).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ id: commentId, ...summary }),
              expect.objectContaining({ text: 'Unliked comment', likesCount: 0, isLiked: false }),
            ]),
          );
        } else {
          const detail = await http.get(postPath).set('Authorization', bearer).expect(200);
          expect(detail.body).toMatchObject(summary);
          const guest = await http.get(postPath).expect(200);
          expect(guest.body.likesCount).toBe(summary.likesCount);
          expect(guest.body).not.toHaveProperty('isLiked');
        }
      };

      await http.put(targetPath).expect(401);
      await expectRead({ bearer: actor.bearer, likesCount: 0, isLiked: false });
      await Promise.all([
        http
          .put(targetPath)
          .set('Authorization', actor.bearer)
          .expect(200, { likesCount: 1, isLiked: true }),
        http
          .put(targetPath)
          .set('Authorization', actor.bearer)
          .expect(200, { likesCount: 1, isLiked: true }),
      ]);
      const countRows = (): Promise<number> =>
        commentId
          ? post.commentLike.count({ where: { commentId } })
          : post.postLike.count({ where: { postId: original.id } });
      expect(await countRows()).toBe(1);
      await expectRead({ bearer: actor.bearer, likesCount: 1, isLiked: true });
      await expectRead({ bearer: owner.bearer, likesCount: 1, isLiked: false });
      await http
        .put(targetPath)
        .set('Authorization', owner.bearer)
        .expect(200, { likesCount: 2, isLiked: true });

      const transactions = new PrismaTransactionManager(prisma);
      const moderation = new PrismaUserModerationRepository();
      await transactions.execute((transaction) =>
        moderation.setBannedWithReason({
          userId: actor.userId,
          reason: null,
          occurredAt: new Date(),
          transaction,
        }),
      );
      await waitForProjection({
        userId: actor.userId,
        version: 2n,
        isBanned: true,
        isDeleted: false,
      });
      await expectRead({ bearer: owner.bearer, likesCount: 1, isLiked: true });
      expect(await countRows()).toBe(2);
      await transactions.execute((transaction) =>
        moderation.clearBanAndReason({
          userId: actor.userId,
          occurredAt: new Date(),
          transaction,
        }),
      );
      await waitForProjection({
        userId: actor.userId,
        version: 3n,
        isBanned: false,
        isDeleted: false,
      });
      await expectRead({ bearer: actor.bearer, likesCount: 2, isLiked: true });

      await Promise.all([
        http
          .delete(targetPath)
          .set('Authorization', actor.bearer)
          .expect(200, { likesCount: 1, isLiked: false }),
        http
          .delete(targetPath)
          .set('Authorization', actor.bearer)
          .expect(200, { likesCount: 1, isLiked: false }),
      ]);
      await expectRead({ bearer: actor.bearer, likesCount: 1, isLiked: false });

      if (commentId) {
        await transactions.execute((transaction) =>
          moderation.setBannedWithReason({
            userId: owner.userId,
            reason: null,
            occurredAt: new Date(),
            transaction,
          }),
        );
        await waitForProjection({
          userId: owner.userId,
          version: 2n,
          isBanned: true,
          isDeleted: false,
        });
        await http.put(targetPath).set('Authorization', actor.bearer).expect(404);
      } else {
        const pageItems = expect.arrayContaining([
          expect.objectContaining({ id: original.id, likesCount: 1, isLiked: true }),
          expect.objectContaining({ id: other.id, likesCount: 0, isLiked: false }),
        ]);
        const profilePosts = await http
          .get(`/api/v1/users/${owner.userId}/posts`)
          .set('Authorization', owner.bearer)
          .expect(200);
        expect(profilePosts.body.posts).toEqual(pageItems);
        const feed = await http
          .get('/api/v1/posts/feed')
          .set('Authorization', owner.bearer)
          .expect(200);
        expect(feed.body.posts).toEqual(pageItems);
        const latest = await http
          .get('/api/v1/posts/latest')
          .set('Authorization', owner.bearer)
          .expect(200);
        expect(latest.body).toEqual(pageItems);
      }

      const swagger = await http.get('/api/v1-json').expect(200);
      const documented = commentId
        ? '/api/v1/posts/{postId}/comments/{commentId}/like'
        : '/api/v1/posts/{postId}/like';
      expect(swagger.body.paths[documented]).toMatchObject({
        put: { security: [{ bearer: [] }], responses: { 200: expect.any(Object) } },
        delete: { security: [{ bearer: [] }], responses: { 200: expect.any(Object) } },
      });
      await post.post.delete({ where: { id: original.id } });
      expect(await countRows()).toBe(0);
    },
  );
  it('pages followed authors across a deleted cursor and refreshes membership after unfollow and follow', async () => {
    const viewer = await createAuthor('following-feed-viewer');
    const firstAuthor = await createAuthor('following-feed-first');
    const secondAuthor = await createAuthor('following-feed-second');
    const outsider = await createAuthor('following-feed-outsider');
    for (const author of [viewer, firstAuthor, secondAuthor, outsider]) {
      await waitForProjection({
        userId: author.userId,
        version: 1n,
        isBanned: false,
        isDeleted: false,
      });
    }

    const http = request(gateway.getHttpServer());
    const path = '/api/v1/posts/following-feed';
    const followPath = (userId: string): string => `/api/v1/users/${userId}/follow`;
    const page = (query: { pageSize?: number; cursor?: string }): request.Test =>
      http.get(path).set('Authorization', viewer.bearer).query(query);
    await http.get(path).expect(401);
    await page({}).expect(200, { posts: [], nextCursor: null, hasMore: false });
    await http.put(followPath(firstAuthor.userId)).set('Authorization', viewer.bearer).expect(200);
    await http.put(followPath(secondAuthor.userId)).set('Authorization', viewer.bearer).expect(200);

    const firstId = '10000000-0000-4000-8000-000000000004';
    const anchorId = '10000000-0000-4000-8000-000000000003';
    const thirdId = '10000000-0000-4000-8000-000000000002';
    const fourthId = '10000000-0000-4000-8000-000000000001';
    const ownId = randomUUID();
    const olderAt = new Date('2026-12-12T09:00:00.123Z');
    const tiedAt = new Date('2026-12-12T10:00:00.123Z');
    const newerAt = new Date('2026-12-12T11:00:00.123Z');
    await post.post.createMany({
      data: [
        { id: firstId, ownerId: firstAuthor.userId, description: 'First', createdAt: tiedAt },
        { id: anchorId, ownerId: secondAuthor.userId, description: 'Anchor', createdAt: tiedAt },
        { id: thirdId, ownerId: firstAuthor.userId, description: 'Third', createdAt: olderAt },
        { id: fourthId, ownerId: secondAuthor.userId, description: 'Fourth', createdAt: olderAt },
        { id: ownId, ownerId: viewer.userId, description: 'Own', createdAt: newerAt },
        {
          ownerId: firstAuthor.userId,
          description: 'Soft-deleted',
          createdAt: newerAt,
          deletedAt: newerAt,
        },
        ...Array.from(
          { length: 1000 },
          (): { ownerId: string; description: string; createdAt: Date } => ({
            ownerId: outsider.userId,
            description: 'Outside the author set',
            createdAt: newerAt,
          }),
        ),
      ],
    });
    const fileId = randomUUID();
    await files.file.create({
      data: {
        id: fileId,
        userId: firstAuthor.userId,
        s3Key: `fixtures/${fileId}.png`,
        bucket: 'fixture-files',
        region: 'us-east-1',
        extension: 'png',
        type: 'POST_IMAGE',
        status: 'UPLOADED',
        size: 64,
      },
    });
    await post.postImage.createMany({
      data: [firstId, anchorId].map((postId) => ({ postId, fileId, order: 0 })),
    });

    for (const author of [viewer, outsider]) {
      const target = `/api/v1/posts/${firstId}`;
      await http
        .post(`${target}/comments`)
        .set('Authorization', author.bearer)
        .send({ text: 'Fixture comment' })
        .expect(201);
      await http.put(`${target}/like`).set('Authorization', author.bearer).expect(200);
    }
    const moderation = new PrismaUserModerationRepository();
    await new PrismaTransactionManager(prisma).execute((transaction) =>
      moderation.setBannedWithReason({
        userId: outsider.userId,
        reason: null,
        occurredAt: new Date(),
        transaction,
      }),
    );
    await waitForProjection({
      userId: outsider.userId,
      version: 2n,
      isBanned: true,
      isDeleted: false,
    });

    const rpc = jest.spyOn(gateway.get(PostGrpcClient), 'getFollowingFeed');
    const profiles = jest.spyOn(gateway.get(IProfileQueryRepository), 'getSummariesByUserIds');
    const authors = jest.spyOn(gateway.get(FollowRepository), 'findFollowedAuthorIds');
    const filesByIds = jest.spyOn(fileQueries, 'getFilesByIds');
    const postsByAuthors = jest.spyOn(feedQueries, 'findPage');
    const imagesByPost = jest.spyOn(feedQueries, 'findImages');
    const visibleComments = jest.spyOn(commentQueries, 'countVisibleByPosts');
    const visibleLikes = jest.spyOn(likeQueries, 'read');
    const first = await page({ pageSize: 2 }).expect(200);
    expect(first.body).toMatchObject({
      posts: [
        {
          id: firstId,
          ownerId: firstAuthor.userId,
          author: {
            userId: firstAuthor.userId,
            username: 'following-feed-first',
            avatarUrl: 'https://fixture.test/avatar',
          },
          images: [
            {
              fileId,
              url: `https://fixture-files.s3.us-east-1.amazonaws.com/fixtures/${fileId}.png`,
              order: 0,
            },
          ],
          commentsCount: 1,
          likesCount: 1,
          isLiked: true,
          isFollowing: true,
        },
        {
          id: anchorId,
          author: { userId: secondAuthor.userId, username: 'following-feed-second' },
          images: [{ fileId }],
          commentsCount: 0,
          likesCount: 0,
          isLiked: false,
        },
      ],
      nextCursor: expect.any(String),
      hasMore: true,
    });
    expect(profiles).toHaveBeenCalledTimes(1);
    expect(profiles).toHaveBeenCalledWith([firstAuthor.userId, secondAuthor.userId]);
    expect(filesByIds).toHaveBeenCalledTimes(1);
    expect(filesByIds).toHaveBeenCalledWith([fileId]);
    for (const call of [
      rpc,
      authors,
      postsByAuthors,
      imagesByPost,
      visibleComments,
      visibleLikes,
    ]) {
      expect(call).toHaveBeenCalledTimes(1);
    }
    const [firstRequest] = rpc.mock.calls[0];
    expect([...firstRequest.authorIds].sort()).toEqual(
      [firstAuthor.userId, secondAuthor.userId].sort(),
    );

    const cursor: string = first.body.nextCursor;
    await post.post.delete({ where: { id: anchorId } });
    const second = await page({ pageSize: 2, cursor }).expect(200);
    expect(second.body).toMatchObject({
      posts: [{ id: thirdId }, { id: fourthId }],
      nextCursor: null,
      hasMore: false,
    });

    const own = await http
      .get('/api/v1/posts/feed')
      .set('Authorization', viewer.bearer)
      .expect(200);
    expect(own.body.posts).toMatchObject([{ id: ownId, ownerId: viewer.userId }]);
    await http
      .delete(followPath(firstAuthor.userId))
      .set('Authorization', viewer.bearer)
      .expect(200);
    const unfollowed = await page({}).expect(200);
    expect(unfollowed.body.posts).toMatchObject([{ id: fourthId }]);
    expect(rpc.mock.lastCall?.[0].authorIds).toEqual([secondAuthor.userId]);
    await http.put(followPath(firstAuthor.userId)).set('Authorization', viewer.bearer).expect(200);
    const followedAgain = await page({}).expect(200);
    expect(followedAgain.body.posts).toMatchObject([
      { id: firstId },
      { id: thirdId },
      { id: fourthId },
    ]);
    expect(rpc.mock.lastCall?.[0].authorIds).toHaveLength(2);
    rpc.mockRestore();
    profiles.mockRestore();
    authors.mockRestore();
    filesByIds.mockRestore();
    postsByAuthors.mockRestore();
    imagesByPost.mockRestore();
    visibleComments.mockRestore();
    visibleLikes.mockRestore();

    const swagger = await http.get('/api/v1-json').expect(200);
    expect(swagger.body.paths[path].get).toMatchObject({
      security: [{ bearer: [] }],
      responses: { 200: expect.any(Object), 401: expect.any(Object) },
    });
    await post.$executeRaw`ANALYZE "Post"`;
    const statement = followingFeedPageSql({
      authorIds: firstRequest.authorIds,
      after: { createdAt: tiedAt.toISOString(), id: anchorId },
      limit: 3,
    });
    const plan = await post.$queryRaw<{ 'QUERY PLAN': string }[]>(
      PostPrisma.sql`EXPLAIN (COSTS OFF) ${statement}`,
    );
    process.stdout.write(
      `Following feed EXPLAIN, ${firstRequest.authorIds.length} author IDs:\n${plan.map((row) => row['QUERY PLAN']).join('\n')}\n`,
    );
  });
  it('drains legacy profile outbox rows without treating missing moderation as active', async () => {
    const user = await prisma.user.create({
      data: {
        email: 'legacy-profile-outbox@fixture.test',
        paymentProfileVersion: 8n,
        isBanned: true,
      },
    });
    const enqueueLegacy = async (version: bigint): Promise<string> => {
      const id = randomUUID();
      const row = await prisma.paymentUserProfileOutbox.create({
        data: {
          id,
          userId: user.id,
          sourceVersion: version,
          payload: {
            eventId: id,
            eventType: 'payment.user-profile.changed.v1',
            schemaVersion: 1,
            occurredAt: new Date().toISOString(),
            userId: user.id,
            sourceVersion: version.toString(),
            username: null,
            profileExists: false,
            isDeleted: false,
          },
        },
      });
      await relay.relay();
      return row.id;
    };

    const superseded = await enqueueLegacy(7n);
    await waitForProjection({ userId: user.id, version: 7n, isBanned: null, isDeleted: false });
    const current = await enqueueLegacy(8n);
    await waitForProjection({ userId: user.id, version: 8n, isBanned: true, isDeleted: false });
    expect(
      await prisma.paymentUserProfileOutbox.count({
        where: { id: { in: [superseded, current] }, publishedAt: { not: null } },
      }),
    ).toBe(2);
  });
});
