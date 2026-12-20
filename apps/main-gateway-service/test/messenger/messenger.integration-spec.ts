import {
  type CallHandler,
  type ExecutionContext,
  type INestApplication,
  type INestMicroservice,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Transport, type MicroserviceOptions } from '@nestjs/microservices';
import { JwtService } from '@nestjs/jwt';
import { timer, mergeMap, type Observable } from 'rxjs';
import { io, type Socket } from 'socket.io-client';
import { execFileSync, fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { IsolatedAdminDatabase } from '../superadmin/isolated-admin-database';
import { IsolatedRabbit } from '../superadmin/isolated-rabbit';
import { GatewayConfig } from '../../src/core/gateway.config';
import { PrismaService } from '../../src/core/prisma/prisma.service';
import { NotificationSocketIoAdapter } from '../../src/core/notification-socket-io.adapter';
import { NotificationRealtimePublisher } from '../../src/modules/notifications/realtime/notification-realtime.publisher';
import { MessengerGateway } from '../../src/modules/messenger/api/messenger.gateway';
import { MessengerGrpcClient } from '../../src/modules/messenger/infrastructure/messenger-grpc.client';
import { GlobalDomainExceptionFilter } from '../../../../libs/common/src/exceptions/global-domain-exception.filter';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { IPostGrpcAdapter } from '../../src/modules/posts/infrastructure/interfaces/post-grpc-adapter.interface';
import { MESSENGER_MESSAGE_CREATED } from '../../../../libs/contracts/src/events/messenger-message-created.event';
import { AppModule as MessengerAppModule } from '../../../micro-messenger-service/src/app.module';
import { MessengerConfig } from '../../../micro-messenger-service/src/core/messenger.config';
import { MessengerPrismaService } from '../../../micro-messenger-service/src/core/prisma/prisma.service';
import { MessengerOutboxRelay } from '../../../micro-messenger-service/src/modules/messenger/infrastructure/messenger-outbox.relay';
import { PaymentUserProfileRelay } from '../../src/modules/users/infrastructure/outbox/payment-user-profile-relay';
import { UserAccessRevokeRelay } from '../../src/modules/users/infrastructure/outbox/user-access-revoke-relay';
import { AvatarOutboxRelayCron } from '../../src/modules/users/infrastructure/outbox/avatar-outbox-relay.cron';
import { resetSql, measureSql, explainMessengerQueries } from './messenger-budget.fixture';
import { MessengerRepository } from '../../../micro-messenger-service/src/modules/messenger/domain/messenger.repository';
import { PaymentProfileConfirmPublisher } from '../../../../libs/common/src/messaging/payment-profile-confirm-publisher';
import {
  INCTAGRAM_MESSENGER_V1_PACKAGE_NAME,
  type MessengerMessage,
} from '../../../../libs/contracts/src/generated/inctagram/messenger/v1/messenger';

const origin = 'http://localhost:3000';
const jwtSecret = 'isolated-messenger-test';
const measureBudget = process.env.MESSENGER_MEASUREMENTS === 'true';
type Ack<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
type Author = { userId: string; deviceId: string; token: string };
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}
function ack<T>(socket: Socket, event: string, input: unknown): Promise<Ack<T>> {
  return socket.timeout(6000).emitWithAck(event, input) as Promise<Ack<T>>;
}
function success<T>(result: Ack<T>): T {
  if (!result.ok) throw new Error(result.error.code + ': ' + result.error.message);
  return result.data;
}
function nextEvent<T>(socket: Socket, event: string, timeoutMs = 7000): Promise<T> {
  return new Promise((resolve, reject) => {
    const handler = (value: T): void => {
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error('Missing ' + event));
    }, timeoutMs);
    socket.once(event, handler);
  });
}
async function eventually(check: () => boolean | Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Fixture condition did not become true');
}
function idleDelay(relay: object): number {
  return Number(Reflect.get(relay, 'scheduledAt')) - Date.now();
}
describe('Messenger with real PostgreSQL, RabbitMQ, internal gRPC and WebSocket', () => {
  jest.setTimeout(120000);
  const db = new IsolatedAdminDatabase();
  const rabbit = new IsolatedRabbit();
  let gateway: INestApplication;
  let messenger: INestMicroservice;
  let messengerClosed = false;
  let delayHealth = false;
  let delayedHealthCalls = 0;
  let prisma: PrismaService;
  let messages: MessengerPrismaService;
  let address: string;
  let messengerAddress: string;
  let messengerDatabaseUrl: string;
  const clients: Socket[] = [];
  const rabbitControl = (args: string[]): string =>
    execFileSync(
      'docker',
      ['exec', '-e', 'ERL_FLAGS=+S 1:1 +SDcpu 1 +SDio 1', rabbit.container, 'rabbitmqctl', ...args],
      { encoding: 'utf8' },
    );
  function messengerQueues(): string[] {
    const bindings = JSON.parse(
      rabbitControl([
        'list_bindings',
        'destination_name',
        'routing_key',
        '--quiet',
        '--formatter',
        'json',
      ]),
    ) as { destination_name: string; routing_key: string }[];
    return bindings
      .filter((binding) => binding.routing_key === MESSENGER_MESSAGE_CREATED)
      .map((binding) => binding.destination_name);
  }
  function startReplica(): ChildProcess {
    return fork(join(__dirname, 'gateway-replica.fixture.ts'), [], {
      execArgv: ['-r', 'ts-node/register/transpile-only', '-r', 'tsconfig-paths/register'],
      env: { ...process.env, ...gatewayEnvironment(true), TEST_DB_SCHEMA: 'public' },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
  }
  function replicaAddress(replica: ChildProcess): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Replica startup timed out')), 20000);
      replica.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Replica exited: ${code}`));
      });
      replica.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      replica.once('message', (message: { address?: string; error?: string }) => {
        clearTimeout(timer);
        if (message.address) resolve(message.address);
        else reject(new Error(message.error ?? 'Invalid replica response'));
      });
    });
  }
  async function stopReplica(replica: ChildProcess): Promise<void> {
    if (replica.exitCode !== null || replica.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => replica.kill(), 5000);
      replica.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      if (replica.connected) replica.send('close');
      else replica.kill();
    });
  }
  function gatewayEnvironment(enabled: boolean): Record<string, string> {
    return {
      NODE_ENV: 'test',
      PORT: '3000',
      GATEWAY_GRPC_PORT: '50050',
      INCLUDE_TESTING_MODULE: 'false',
      FILES_SERVICE_URL: 'http://127.0.0.1:1',
      FRONTEND_URL: origin,
      NOTIFICATION_WS_ALLOWED_ORIGINS: origin,
      SUCCESS_PAYMENT_URL: origin,
      CANCEL_PAYMENT_URL: origin,
      PRISMA_DB_URL: db.url,
      POST_SERVICE_GRPC_URL: '127.0.0.1:1',
      FILE_SERVICE_GRPC_URL: '127.0.0.1:1',
      PAYMENT_SERVICE_GRPC_URL: '127.0.0.1:1',
      NOTIFICATION_SERVICE_GRPC_URL: '127.0.0.1:1',
      JWT_SECRET: jwtSecret,
      ACCESS_TOKEN_EXPIRE_TIME: '300',
      REFRESH_TOKEN_EXPIRE_TIME: '600',
      RABBITMQ_URL: rabbit.url,
      NOTIFICATION_QUEUE_NAME: 'messenger-test-notifications',
      PAYMENT_ACCOUNT_QUEUE_NAME: 'messenger-test-payment',
      GOOGLE_CLIENT_ID: 'fixture',
      GOOGLE_CLIENT_SECRET: 'fixture',
      GOOGLE_REDIRECT_URI: origin,
      RECAPTCHA_SECRET: 'fixture',
      MESSENGER_ENABLED: String(enabled),
      ...(enabled
        ? {
            MESSENGER_SERVICE_GRPC_URL: messengerAddress,
          }
        : {}),
    };
  }
  function gatewayConfig(enabled: boolean): GatewayConfig {
    return new GatewayConfig(
      new ConfigService<Record<string, string>, true>(gatewayEnvironment(enabled)),
    );
  }
  async function startGateway(config: GatewayConfig): Promise<INestApplication> {
    process.env.PAYMENT_ACCOUNT_QUEUE_NAME = config.paymentAccountQueueName;
    const { AppModule: GatewayAppModule } =
      jest.requireActual<typeof import('../../src/app.module')>('../../src/app.module');
    const module = await Test.createTestingModule({ imports: [GatewayAppModule.forRoot(config)] })
      .overrideProvider(GatewayConfig)
      .useValue(config)
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(IPostGrpcAdapter)
      .useValue({ getPostsCount: (): Promise<number> => Promise.resolve(0) })
      .compile();
    const app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new GlobalDomainExceptionFilter());
    app.useWebSocketAdapter(new NotificationSocketIoAdapter(app, config));
    let ready: Promise<void> | undefined;
    if (config.messenger) {
      const live = app.get(MessengerGateway);
      const original = live.setReady.bind(live);
      ready = new Promise<void>((resolve) => {
        jest.spyOn(live, 'setReady').mockImplementation((value) => {
          original(value);
          if (value) resolve();
        });
      });
    }
    await app.listen(0, '127.0.0.1');
    if (ready) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          ready,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('Messenger subscription unavailable')),
              10000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    return app;
  }
  async function author(): Promise<Author> {
    const userId = randomUUID(),
      deviceId = randomUUID(),
      now = Math.floor(Date.now() / 1000);
    await prisma.user.create({
      data: {
        id: userId,
        email: userId + '@fixture.test',
        profile: { create: { username: userId.slice(0, 8) } },
      },
    });
    await prisma.session.create({
      data: { userId, deviceId, deviceName: 'fixture', ip: '127.0.0.1', iat: now, exp: now + 300 },
    });
    return {
      userId,
      deviceId,
      token: new JwtService({ secret: jwtSecret }).sign({
        userId,
        deviceId,
        tokenType: 'ACCESS',
        exp: now + 300,
      }),
    };
  }
  async function socket(
    author: Author,
    namespace = '/messenger',
    target = address,
  ): Promise<Socket> {
    const connection = io(target + namespace, {
      transports: ['websocket'],
      auth: { accessToken: author.token },
      extraHeaders: { Origin: origin },
      autoConnect: false,
      reconnection: false,
      forceNew: true,
    });
    clients.push(connection);
    const ready = nextEvent(connection, namespace === '/messenger' ? 'messenger.ready' : 'connect');
    connection.connect();
    await ready;
    return connection;
  }
  async function pair(): Promise<{
    a: Author;
    b: Author;
    first: Socket;
    second: Socket;
    id: string;
  }> {
    const a = await author(),
      b = await author(),
      first = await socket(a),
      second = await socket(b);
    const [opened, opposite] = (
      await Promise.all([
        ack<{ conversation: { id: string } }>(first, 'messenger.conversation.open', {
          peerUserId: b.userId,
        }),
        ack<{ conversation: { id: string } }>(second, 'messenger.conversation.open', {
          peerUserId: a.userId,
        }),
      ])
    ).map(success);
    expect(opposite.conversation.id).toBe(opened.conversation.id);
    return { a, b, first, second, id: opened.conversation.id };
  }
  beforeAll(async () => {
    await db.start({ trackStatements: true });
    db.sql('CREATE EXTENSION pg_stat_statements');
    if (measureBudget) {
      const cleanGateway = db.createDatabase('gateway_clean_fixture');
      const cli = join(process.cwd(), 'node_modules/prisma/build/index.js');
      const configPath = 'apps/main-gateway-service/src/core/prisma/prisma.config.ts';
      const env = {
        ...process.env,
        NODE_ENV: 'messenger-isolated',
        PRISMA_DB_URL_DIRECT: cleanGateway,
      };
      execFileSync(process.execPath, [cli, 'migrate', 'deploy', '--config', configPath], {
        env,
        stdio: 'pipe',
      });
      const status = execFileSync(
        process.execPath,
        [cli, 'migrate', 'status', '--config', configPath],
        { env, stdio: 'pipe' },
      );
      expect(status.toString()).toContain('Database schema is up to date');
      const applied = execFileSync(
        'docker',
        [
          'exec',
          db.container,
          'psql',
          '-U',
          'postgres',
          '-d',
          'gateway_clean_fixture',
          '-Atc',
          'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL',
        ],
        { encoding: 'utf8' },
      ).trim();
      console.log('GATEWAY_MIGRATION clean deploy, applied: ' + applied);
    }
    await rabbit.start();
    prisma = db.client();
    const url = db.createDatabase('messenger_fixture');
    messengerDatabaseUrl = url;
    if (measureBudget) {
      const empty = execFileSync(
        'docker',
        [
          'exec',
          db.container,
          'psql',
          '-U',
          'postgres',
          '-d',
          'messenger_fixture',
          '-Atc',
          "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'",
        ],
        { encoding: 'utf8' },
      ).trim();
      expect(empty).toBe('0');
      console.log('MESSENGER_MIGRATION empty public schema: ' + empty);
    }
    execFileSync(
      process.execPath,
      [
        join(process.cwd(), 'node_modules/prisma/build/index.js'),
        'migrate',
        'deploy',
        '--config',
        'apps/micro-messenger-service/src/core/prisma/prisma.config.ts',
      ],
      {
        env: { ...process.env, NODE_ENV: 'messenger-isolated', PRISMA_DB_URL: url },
        stdio: 'pipe',
      },
    );
    if (measureBudget) {
      const applied = execFileSync(
        'docker',
        [
          'exec',
          db.container,
          'psql',
          '-U',
          'postgres',
          '-d',
          'messenger_fixture',
          '-Atc',
          'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL',
        ],
        { encoding: 'utf8' },
      ).trim();
      expect(applied).toBe('20261219120000_add_messenger');
      console.log('MESSENGER_MIGRATION applied: ' + applied);
      const status = execFileSync(
        process.execPath,
        [
          join(process.cwd(), 'node_modules/prisma/build/index.js'),
          'migrate',
          'status',
          '--config',
          'apps/micro-messenger-service/src/core/prisma/prisma.config.ts',
        ],
        {
          env: { ...process.env, NODE_ENV: 'messenger-isolated', PRISMA_DB_URL: url },
          stdio: 'pipe',
        },
      );
      expect(status.toString()).toContain('Database schema is up to date');
    }
    const grpcPort = await freePort();
    messengerAddress = 'localhost:' + grpcPort;
    const config = new MessengerConfig(
      new ConfigService({
        PORT: '4355',
        GRPC_HOST: '127.0.0.1',
        GRPC_PORT: String(grpcPort),
        PRISMA_DB_URL: url,
        RABBITMQ_URL: rabbit.url,
      }),
    );
    const module = await Test.createTestingModule({ imports: [MessengerAppModule] })
      .overrideProvider(MessengerConfig)
      .useValue(config)
      .compile();
    messenger = module.createNestMicroservice<MicroserviceOptions>(
      {
        transport: Transport.GRPC,
        options: {
          package: INCTAGRAM_MESSENGER_V1_PACKAGE_NAME,
          protoPath: join(
            process.cwd(),
            'libs/contracts/src/proto/inctagram/messenger/v1/messenger.proto',
          ),
          url: '127.0.0.1:' + grpcPort,
          credentials: config.credentials,
        },
      },
      { logger: false },
    );
    messenger.useGlobalInterceptors({
      intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        if (delayHealth && context.getHandler().name === 'health') {
          delayedHealthCalls++;
          return timer(2000).pipe(mergeMap(() => next.handle()));
        }
        return next.handle();
      },
    });
    if (measureBudget) await resetSql(prisma);
    await messenger.listen();
    messages = messenger.get(MessengerPrismaService);
    if (measureBudget) {
      const relay = messenger.get(MessengerOutboxRelay);
      await eventually(() => idleDelay(relay) > 1000);
      await measureSql({ prisma, label: 'messenger-startup' });
      console.log('MESSENGER_TIMER ' + JSON.stringify({ startupIdleDelayMs: idleDelay(relay) }));
      await resetSql(prisma);
    }
    gateway = await startGateway(gatewayConfig(true));
    address = await gateway.getUrl();
    if (measureBudget) {
      await eventually(
        () =>
          idleDelay(gateway.get(PaymentUserProfileRelay)) > 1000 &&
          idleDelay(gateway.get(UserAccessRevokeRelay)) > 1000,
      );
      await measureSql({ prisma, label: 'gateway-startup-enabled' });
      console.log(
        'GATEWAY_TIMERS ' +
          JSON.stringify({
            profileMs: idleDelay(gateway.get(PaymentUserProfileRelay)),
            revokeMs: idleDelay(gateway.get(UserAccessRevokeRelay)),
          }),
      );
    }
  });
  afterEach(() => {
    for (const client of clients.splice(0)) client.disconnect();
  });
  afterAll(async () => {
    try {
      await gateway?.close();
      if (!messengerClosed) await messenger?.close();
    } finally {
      await Promise.all([db.stop(), rabbit.stop()]);
    }
  });
  (measureBudget ? it : it.skip)(
    'measures Messenger SQL budget and query plans on disposable databases',
    async () => {
      const relay = messenger.get(MessengerOutboxRelay);
      const begin = async (): Promise<void> => resetSql(prisma);
      const end = async (label: string): Promise<void> => measureSql({ prisma, label });
      const waitUntilIdle = async (): Promise<void> =>
        eventually(() => idleDelay(relay) > 1000 && Reflect.get(relay, 'running') === null);
      await begin();
      await new Promise((resolve) => setTimeout(resolve, 5000));
      await end('idle-5-seconds-no-users');
      await begin();
      relay.wake();
      await waitUntilIdle();
      await end('one-empty-messenger-pass');
      console.log('MESSENGER_TIMER ' + JSON.stringify({ afterEmptyPassMs: idleDelay(relay) }));
      await begin();
      await gateway.get(AvatarOutboxRelayCron).handleOutboxRelay();
      await end('existing-gateway-avatar-empty-pass');

      const a = await author();
      const b = await author();
      await begin();
      const first = await socket(a);
      const second = await socket(b);
      await end('two-handshakes');
      await begin();
      const search = await fetch(
        `${address}/api/v1/users/search?username=${b.userId.slice(0, 8)}`,
        { headers: { Authorization: `Bearer ${a.token}` } },
      );
      expect(search.status).toBe(200);
      await end('username-search');
      await begin();
      success(await ack(first, 'messenger.conversations.list', {}));
      await end('empty-list');
      await begin();
      const opened = success(
        await ack<{ conversation: { id: string } }>(first, 'messenger.conversation.open', {
          peerUserId: b.userId,
        }),
      );
      await end('open-new');
      await begin();
      success(await ack(second, 'messenger.conversation.open', { peerUserId: a.userId }));
      await end('open-existing');
      const request = {
        conversationId: opened.conversation.id,
        peerUserId: b.userId,
        clientMessageId: randomUUID(),
        text: 'stage4 budget',
      };
      await begin();
      const sender = nextEvent<{ message: MessengerMessage }>(first, 'messenger.message.created');
      const recipient = nextEvent<{ message: MessengerMessage }>(
        second,
        'messenger.message.created',
      );
      const sent = success(
        await ack<{ message: MessengerMessage }>(first, 'messenger.message.send', request),
      );
      expect(await sender).toMatchObject(sent);
      expect(await recipient).toMatchObject(sent);
      await waitUntilIdle();
      await end('send-commit-relay-two-live-sessions');
      await begin();
      expect(success(await ack(first, 'messenger.message.send', request))).toEqual(sent);
      await end('duplicate-send');
      await begin();
      success(await ack(first, 'messenger.conversations.list', { pageSize: 20, cursor: null }));
      await end('list-dialogues');
      await begin();
      success(
        await ack(second, 'messenger.messages.list', { conversationId: request.conversationId }),
      );
      await end('history-latest');
      await begin();
      success(
        await ack(second, 'messenger.messages.list', {
          conversationId: request.conversationId,
          afterSeq: '0',
        }),
      );
      await end('history-catch-up');
      await begin();
      expect(
        (
          await fetch(`${address}/api/v1/messenger/health`, {
            headers: { Authorization: `Bearer ${a.token}` },
          })
        ).status,
      ).toBe(200);
      await end('manual-health');

      // Only the first broker confirm is forced to fail. The actual 30 s retry runs normally.
      const publisher = Reflect.get(relay, 'publisher') as PaymentProfileConfirmPublisher;
      const failOnce = jest
        .spyOn(publisher, 'publish')
        .mockRejectedValueOnce(new Error('fixture confirm failure'));
      await begin();
      const failed = success(
        await ack<{ message: MessengerMessage }>(first, 'messenger.message.send', {
          ...request,
          clientMessageId: randomUUID(),
          text: 'stage4 retry',
        }),
      );
      await eventually(
        () =>
          Number(Reflect.get(relay, 'retryAt')) > Date.now() &&
          Reflect.get(relay, 'running') === null,
      );
      await end('send-commit-failed-confirm');
      console.log('MESSENGER_TIMER ' + JSON.stringify({ firstRetryDelayMs: idleDelay(relay) }));
      failOnce.mockRestore();
      const retryStart = Date.now();
      const retriedSender = nextEvent<{ message: MessengerMessage }>(
        first,
        'messenger.message.created',
        40000,
      );
      const retriedRecipient = nextEvent<{ message: MessengerMessage }>(
        second,
        'messenger.message.created',
        40000,
      );
      await begin();
      expect(await retriedSender).toMatchObject(failed);
      expect(await retriedRecipient).toMatchObject(failed);
      await waitUntilIdle();
      console.log(
        'MESSENGER_TIMER ' + JSON.stringify({ actualRetryWaitMs: Date.now() - retryStart }),
      );
      await end('outbox-retry-success-two-live-sessions');
      first.disconnect();
      second.disconnect();

      await explainMessengerQueries(messengerDatabaseUrl);
      await gateway.close();
      await begin();
      gateway = await startGateway(gatewayConfig(false));
      await eventually(
        () =>
          idleDelay(gateway.get(PaymentUserProfileRelay)) > 1000 &&
          idleDelay(gateway.get(UserAccessRevokeRelay)) > 1000,
      );
      await end('gateway-startup-disabled-baseline');
    },
  );
  it('delivers committed text to sender and recipient', async () => {
    const { a, b, first, second, id } = await pair();
    const sender = nextEvent<{ message: MessengerMessage }>(first, 'messenger.message.created'),
      recipient = nextEvent<{ message: MessengerMessage }>(second, 'messenger.message.created');
    const result = success(
      await ack<{ message: MessengerMessage }>(first, 'messenger.message.send', {
        conversationId: id,
        peerUserId: b.userId,
        clientMessageId: randomUUID(),
        text: 'hello',
      }),
    );
    expect(result.message.senderId).toBe(a.userId);
    expect(await sender).toMatchObject({ message: result.message });
    expect(await recipient).toMatchObject({ message: result.message });
    expect(await messages.message.count({ where: { conversationId: id } })).toBe(1);
    for (let attempt = 0; attempt < 50; attempt++) {
      if ((await messages.messageOutbox.count({ where: { messageId: result.message.id } })) === 0)
        break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(await messages.messageOutbox.count({ where: { messageId: result.message.id } })).toBe(0);
    expect(
      success(await ack(second, 'messenger.messages.list', { conversationId: id })),
    ).toMatchObject({ items: [result.message] });
    await messages.$executeRawUnsafe(
      `CREATE FUNCTION fixture_reject_message_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture rollback'; END $$`,
    );
    await messages.$executeRawUnsafe(
      `CREATE TRIGGER fixture_reject_message_outbox BEFORE INSERT ON "MessageOutbox" FOR EACH ROW EXECUTE FUNCTION fixture_reject_message_outbox()`,
    );
    try {
      expect(
        await ack(first, 'messenger.message.send', {
          conversationId: id,
          peerUserId: b.userId,
          clientMessageId: randomUUID(),
          text: 'rollback',
        }),
      ).toMatchObject({ ok: false });
      expect(await messages.message.count({ where: { conversationId: id } })).toBe(1);
      expect(await messages.conversation.findUnique({ where: { id } })).toMatchObject({
        lastSeq: 1n,
      });
    } finally {
      await messages.$executeRawUnsafe(
        'DROP TRIGGER fixture_reject_message_outbox ON "MessageOutbox"',
      );
      await messages.$executeRawUnsafe('DROP FUNCTION fixture_reject_message_outbox()');
    }
  });
  it('rejects empty text, outsider read/send, banned peer and invalid sessions', async () => {
    const { a, b, first, second, id } = await pair();
    const outsider = await author(),
      third = await socket(outsider);
    const input = {
      conversationId: id,
      peerUserId: b.userId,
      clientMessageId: randomUUID(),
      text: '   ',
    };
    expect(await ack(first, 'messenger.message.send', input)).toMatchObject({
      ok: false,
      error: { code: 'BAD_REQUEST' },
    });
    expect(
      await ack(third, 'messenger.messages.list', { conversationId: id, actorId: a.userId }),
    ).toMatchObject({
      ok: false,
      error: { code: 'NOT_FOUND' },
    });
    expect(
      await ack(third, 'messenger.message.send', {
        ...input,
        text: 'intrusion',
        actorId: a.userId,
      }),
    ).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    await prisma.user.update({ where: { id: b.userId }, data: { isBanned: true } });
    expect(await ack(first, 'messenger.message.send', { ...input, text: 'blocked' })).toMatchObject(
      { ok: false, error: { code: 'FORBIDDEN' } },
    );
    const disconnected = nextEvent(second, 'disconnect');
    second.emit('messenger.messages.list', { conversationId: id });
    await disconnected;
    await prisma.user.update({
      where: { id: b.userId },
      data: { isBanned: false, deletedAt: new Date() },
    });
    expect(
      await ack(first, 'messenger.message.send', { ...input, text: 'deleted peer' }),
    ).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    for (const [token, requestOrigin] of [
      ['invalid', origin],
      [
        new JwtService({ secret: jwtSecret }).sign({
          userId: a.userId,
          deviceId: a.deviceId,
          tokenType: 'ACCESS',
          exp: Math.floor(Date.now() / 1000) - 1,
        }),
        origin,
      ],
      [a.token, 'http://not-allowed.test'],
    ]) {
      const rejected = io(address + '/messenger', {
        transports: ['websocket'],
        auth: { accessToken: token },
        extraHeaders: { Origin: requestOrigin },
        autoConnect: false,
        reconnection: false,
        forceNew: true,
      });
      clients.push(rejected);
      const rejectedEvent = nextEvent<{ data: { code: string } }>(rejected, 'connect_error');
      rejected.connect();
      expect(await rejectedEvent).toMatchObject({ data: { code: 'UNAUTHORIZED' } });
    }
    const grpc = gateway.get(MessengerGrpcClient);
    await expect(
      grpc.request(() =>
        grpc.service.listMessages({ actorId: outsider.userId, conversationId: id, pageSize: 20 }),
      ),
    ).rejects.toMatchObject({ code: 404 });
    await expect(
      grpc.request(() =>
        grpc.service.sendMessage({ actorId: outsider.userId, ...input, text: 'intrusion' }),
      ),
    ).rejects.toMatchObject({ code: 404 });
    expect(
      await grpc.request(() =>
        grpc.service.listMessages({ actorId: a.userId, conversationId: id, pageSize: 20 }),
      ),
    ).toMatchObject({ latestSeq: '0' });
    expect(await messages.message.count({ where: { conversationId: id } })).toBe(0);
    const thirdConversation = success(
      await ack<{ conversation: { id: string } }>(first, 'messenger.conversation.open', {
        peerUserId: outsider.userId,
      }),
    );
    const leaked = jest.fn();
    third.on('messenger.message.created', leaked);
    await prisma.session.deleteMany({ where: { deviceId: outsider.deviceId } });
    const outgoingRevoked = nextEvent(third, 'disconnect');
    success(
      await ack(first, 'messenger.message.send', {
        conversationId: thirdConversation.conversation.id,
        peerUserId: outsider.userId,
        clientMessageId: randomUUID(),
        text: 'saved for later',
      }),
    );
    await outgoingRevoked;
    expect(leaked).not.toHaveBeenCalled();
    await prisma.session.deleteMany({ where: { deviceId: a.deviceId } });
    const revoked = nextEvent(first, 'disconnect');
    first.emit('messenger.messages.list', { conversationId: id });
    await revoked;
  });
  it('deduplicates concurrent repeats and keeps equal client IDs from opposite senders distinct', async () => {
    const { a, b, first, second, id } = await pair();
    const reopened = await Promise.all([
      ack<{ conversation: { id: string } }>(first, 'messenger.conversation.open', {
        peerUserId: b.userId,
      }),
      ack<{ conversation: { id: string } }>(second, 'messenger.conversation.open', {
        peerUserId: a.userId,
      }),
    ]);
    expect(reopened.map((x) => success(x).conversation.id)).toEqual([id, id]);
    const input = {
      conversationId: id,
      peerUserId: b.userId,
      clientMessageId: randomUUID(),
      text: 'repeat',
    };
    const committed = nextEvent<{ message: MessengerMessage }>(second, 'messenger.message.created');
    first.emit('messenger.message.send', input);
    const sent = await Promise.all([
      ack<{ message: MessengerMessage }>(first, 'messenger.message.send', input),
      ack<{ message: MessengerMessage }>(first, 'messenger.message.send', input),
    ]);
    expect(success(sent[0]).message).toEqual(success(sent[1]).message);
    expect(await committed).toMatchObject({ message: success(sent[0]).message });
    expect(await ack(first, 'messenger.message.send', { ...input, text: 'changed' })).toMatchObject(
      { ok: false, error: { code: 'CONFLICT' } },
    );
    const opposite = success(
      await ack<{ message: MessengerMessage }>(second, 'messenger.message.send', {
        ...input,
        peerUserId: a.userId,
      }),
    );
    expect(opposite.message.id).not.toBe(success(sent[0]).message.id);
    expect(await messages.message.count({ where: { conversationId: id } })).toBe(2);
    expect(
      success(await ack(first, 'messenger.conversation.open', { peerUserId: b.userId })),
    ).toMatchObject({ conversation: { id, lastMessage: opposite.message, lastSeq: '2' } });
    const another = await author();
    const otherConversation = success(
      await ack<{ conversation: { id: string } }>(first, 'messenger.conversation.open', {
        peerUserId: another.userId,
      }),
    );
    const separate = success(
      await ack<{ message: MessengerMessage }>(first, 'messenger.message.send', {
        ...input,
        conversationId: otherConversation.conversation.id,
        peerUserId: another.userId,
      }),
    );
    expect(separate.message.id).not.toBe(success(sent[0]).message.id);
  });
  it('restores offline and silently missed last message from durable history', async () => {
    const { b, first, second, id } = await pair();
    second.disconnect();
    const send = () =>
      ack<{ message: MessengerMessage }>(first, 'messenger.message.send', {
        conversationId: id,
        peerUserId: b.userId,
        clientMessageId: randomUUID(),
        text: 'offline',
      }).then(success);
    const firstEvent = nextEvent<{ message: MessengerMessage }>(first, 'messenger.message.created');
    const missed = await send();
    expect(await firstEvent).toMatchObject({ message: missed.message });
    const restored = await socket(b);
    expect(
      success(
        await ack(restored, 'messenger.messages.list', { conversationId: id, afterSeq: '0' }),
      ),
    ).toMatchObject({ items: [missed.message], latestSeq: '1' });
    // Client has deliberately not registered a live listener for the next and final event.
    const lastEvent = nextEvent<{ message: MessengerMessage }>(first, 'messenger.message.created');
    const last = await send();
    expect(await lastEvent).toMatchObject({ message: last.message });
    expect(
      success(
        await ack(restored, 'messenger.messages.list', { conversationId: id, afterSeq: '1' }),
      ),
    ).toMatchObject({ items: [last.message], latestSeq: '2' });
    expect(restored.connected).toBe(true);
    const latest = success(
      await ack(restored, 'messenger.messages.list', { conversationId: id, pageSize: 1 }),
    );
    expect(latest).toMatchObject({ items: [last.message], nextBeforeSeq: '2', latestSeq: '2' });
    expect(
      success(
        await ack(restored, 'messenger.messages.list', {
          conversationId: id,
          pageSize: 1,
          beforeSeq: '2',
        }),
      ),
    ).toMatchObject({ items: [missed.message], nextBeforeSeq: null });
    expect(
      success(
        await ack(restored, 'messenger.messages.list', {
          conversationId: id,
          pageSize: 1,
          afterSeq: '0',
        }),
      ),
    ).toMatchObject({ items: [missed.message], nextAfterSeq: '1', throughSeq: '2' });
    expect(
      success(
        await ack(restored, 'messenger.messages.list', {
          conversationId: id,
          pageSize: 1,
          afterSeq: '1',
          throughSeq: '2',
        }),
      ),
    ).toMatchObject({ items: [last.message], nextAfterSeq: null });
  });
  it('recovers a cancelled RabbitMQ subscription and catches up after server disconnect', async () => {
    const { a, b, first, second, id } = await pair();
    const received = nextEvent<{ message: MessengerMessage }>(second, 'messenger.message.created');
    const send = (text: string) => ({
      conversationId: id,
      peerUserId: b.userId,
      clientMessageId: randomUUID(),
      text,
    });
    const initial = success(
      await ack<{ message: MessengerMessage }>(
        first,
        'messenger.message.send',
        send('before cancellation'),
      ),
    );
    expect(await received).toMatchObject(initial);
    const queues = messengerQueues();
    expect(queues).toHaveLength(1);
    const firstDisconnected = nextEvent<string>(first, 'disconnect');
    const secondDisconnected = nextEvent<string>(second, 'disconnect');
    rabbitControl(['delete_queue', queues[0]]);
    expect(await firstDisconnected).toBe('io server disconnect');
    expect(await secondDisconnected).toBe('io server disconnect');
    // Socket.IO will not reconnect automatically after a server namespace disconnect.
    const rejected = nextEvent<{ data: { code: string } }>(second, 'connect_error');
    second.connect();
    expect(await rejected).toMatchObject({ data: { code: 'SERVICE_UNAVAILABLE' } });
    const grpc = gateway.get(MessengerGrpcClient);
    const missed = await grpc.request(() =>
      grpc.service.sendMessage({ actorId: a.userId, ...send('missed while disconnected') }),
    );
    const state = jest.spyOn(gateway.get(MessengerGateway), 'setReady');
    for (let attempt = 0; attempt < 150 && state.mock.calls.at(-1)?.[0] !== true; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(state.mock.calls.at(-1)).toEqual([true]);
    const firstReady = nextEvent(first, 'messenger.ready');
    const secondReady = nextEvent(second, 'messenger.ready');
    first.connect();
    second.connect();
    await Promise.all([firstReady, secondReady]);
    expect(
      success(
        await ack(second, 'messenger.messages.list', {
          conversationId: id,
          afterSeq: initial.message.seq,
        }),
      ),
    ).toMatchObject({ items: [missed], latestSeq: '2' });
    const delivered = nextEvent<{ message: MessengerMessage }>(second, 'messenger.message.created');
    const next = success(
      await ack<{ message: MessengerMessage }>(
        first,
        'messenger.message.send',
        send('after recovery'),
      ),
    );
    expect(await delivered).toMatchObject(next);
  });
  it('lists committed conversations with stable ties, batched peers and incoming previews', async () => {
    type Item = {
      id: string;
      peer: { userId: string; username: string | null; avatarUrl: string | null; state: string };
      lastSeq: string;
      lastActivityAt: string;
      lastMessage: MessengerMessage | null;
    };
    type Page = { items: Item[]; nextCursor: string | null };
    const viewer = await author();
    const connection = await socket(viewer);
    const list = (input: { pageSize?: number; cursor?: string | null } = {}): Promise<Page> =>
      ack<Page>(connection, 'messenger.conversations.list', input).then(success);
    const open = (peerUserId: string): Promise<{ conversation: Item }> =>
      ack<{ conversation: Item }>(connection, 'messenger.conversation.open', { peerUserId }).then(
        success,
      );
    const send = async (input: {
      socket: Socket;
      conversationId: string;
      peerUserId: string;
      text: string;
    }): Promise<MessengerMessage> => {
      const { socket, ...request } = input;
      const delivered = nextEvent<{ message: MessengerMessage }>(
        connection,
        'messenger.message.created',
      );
      const result = success(
        await ack<{ message: MessengerMessage }>(socket, 'messenger.message.send', {
          ...request,
          clientMessageId: randomUUID(),
        }),
      );
      expect(await delivered).toMatchObject(result);
      return result.message;
    };
    expect(await list()).toEqual({ items: [], nextCursor: null });

    const peers = await Promise.all([author(), author(), author()]);
    const response = await fetch(`${address}/api/v1/profile/${peers[0].userId}`, {
      headers: { Authorization: `Bearer ${viewer.token}` },
    });
    expect(response.status).toBe(200);
    const profile = (await response.json()) as { id: string };
    const search = await fetch(
      `${address}/api/v1/users/search?username=${peers[1].userId.slice(0, 8)}`,
      {
        headers: { Authorization: `Bearer ${viewer.token}` },
      },
    );
    expect(search.status).toBe(200);
    const found = (await search.json()) as { items: { userId: string }[] };
    expect(found.items).toHaveLength(1);
    expect(found.items[0].userId).toBe(peers[1].userId);
    const opened = await Promise.all([
      open(profile.id),
      open(found.items[0].userId),
      open(peers[2].userId),
    ]);
    const ids = opened.map(({ conversation }) => conversation.id);
    expect(await list()).toEqual({ items: [], nextCursor: null });

    const previews: MessengerMessage[] = [];
    await send({
      socket: connection,
      conversationId: ids[0],
      peerUserId: peers[0].userId,
      text: 'old preview',
    });
    for (const [index, peer] of peers.entries()) {
      previews.push(
        await send({
          socket: connection,
          conversationId: ids[index],
          peerUserId: peer.userId,
          text: `latest ${index}`,
        }),
      );
    }
    const tie = new Date(Date.now() - 60_000);
    await messages.conversation.updateMany({
      where: { id: { in: ids } },
      data: { lastActivityAt: tie },
    });
    await messages.message.updateMany({
      where: { id: { in: previews.map((message) => message.id) } },
      data: { createdAt: tie },
    });
    await prisma.profile.update({
      where: { userId: peers[0].userId },
      data: { avatarUrl: 'https://fixture.test/avatar.jpg' },
    });
    await prisma.user.update({ where: { id: peers[1].userId }, data: { isBanned: true } });
    await prisma.user.update({ where: { id: peers[2].userId }, data: { deletedAt: new Date() } });
    for (let attempt = 0; attempt < 100; attempt++) {
      if (
        (await messages.messageOutbox.count({
          where: { message: { conversationId: { in: ids } } },
        })) === 0
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    // Measure database statements, including authorization, using the disposable server's statistics.
    const measuredPage = async (input: { pageSize: number; cursor?: string }): Promise<Page> => {
      await prisma.$queryRaw`SELECT pg_stat_statements_reset()::text`;
      const page = await list(input);
      const counts = await prisma.$queryRaw<{ database: string; calls: number }[]>`
        SELECT database.datname AS "database", sum(statement.calls)::int AS "calls"
        FROM pg_stat_statements statement JOIN pg_database database ON database.oid = statement.dbid
        WHERE database.datname IN ('postgres', 'messenger_fixture') AND statement.query NOT ILIKE '%pg_stat_statements%'
        GROUP BY database.datname ORDER BY database.datname
      `;
      expect(counts).toEqual([
        { database: 'messenger_fixture', calls: 1 },
        { database: 'postgres', calls: 2 },
      ]);
      return page;
    };
    const first = await measuredPage({ pageSize: 1 });
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await measuredPage({ pageSize: 2, cursor: first.nextCursor! });
    expect(second.nextCursor).toBeNull();
    const items = [...first.items, ...second.items];
    expect(items.map((item) => item.id)).toEqual([...ids].sort().reverse());
    expect(await list({ pageSize: 20, cursor: null })).toEqual(await list({ pageSize: 20 }));
    expect(await list({ pageSize: 1, cursor: null })).toEqual(first);
    for (const [index, peer] of peers.entries()) {
      expect(items.find((item) => item.id === ids[index])).toMatchObject({
        peer: {
          userId: peer.userId,
          username: index === 2 ? null : peer.userId.slice(0, 8),
          avatarUrl: index === 0 ? 'https://fixture.test/avatar.jpg' : null,
          state: ['ACTIVE', 'BLOCKED', 'DELETED'][index],
        },
        lastActivityAt: tie.toISOString(),
        lastSeq: previews[index].seq,
        lastMessage: { ...previews[index], createdAt: tie.toISOString() },
      });
    }
    const newcomer = await author();
    const incoming = await socket(newcomer);
    expect(
      await ack(incoming, 'messenger.conversations.list', { cursor: first.nextCursor }),
    ).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });
    expect(
      await ack(connection, 'messenger.conversations.list', { cursor: 'invalid' }),
    ).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });
    expect(await ack(connection, 'messenger.conversations.list', { pageSize: 51 })).toMatchObject({
      ok: false,
      error: { code: 'BAD_REQUEST' },
    });
    const newChat = success(
      await ack<{ conversation: Item }>(incoming, 'messenger.conversation.open', {
        peerUserId: viewer.userId,
      }),
    );
    expect((await list()).items).toHaveLength(3);
    const message = await send({
      socket: incoming,
      conversationId: newChat.conversation.id,
      peerUserId: viewer.userId,
      text: 'new incoming',
    });
    const updated = await list();
    expect(updated.items).toHaveLength(4);
    expect(updated.items[0]).toMatchObject({
      id: newChat.conversation.id,
      peer: { userId: newcomer.userId, state: 'ACTIVE' },
      lastMessage: message,
    });
    expect(updated.nextCursor).toBeNull();
  });
  it('delivers across two Gateway replicas and catches up after losing the recipient subscription', async () => {
    const originalQueues = messengerQueues();
    expect(originalQueues).toHaveLength(1);
    const replica = startReplica();
    try {
      const otherAddress = await replicaAddress(replica);
      expect(otherAddress).not.toBe(address);
      const queues = messengerQueues();
      expect(queues).toHaveLength(2);
      const recipientQueue = queues.find((queue) => !originalQueues.includes(queue));
      expect(recipientQueue).toBeDefined();
      const a = await author();
      const b = await author();
      const first = await socket(a);
      const second = await socket(b, '/messenger', otherAddress);
      const opened = success(
        await ack<{ conversation: { id: string } }>(first, 'messenger.conversation.open', {
          peerUserId: b.userId,
        }),
      );
      const id = opened.conversation.id;
      const send = (text: string): Promise<{ message: MessengerMessage }> =>
        ack<{ message: MessengerMessage }>(first, 'messenger.message.send', {
          conversationId: id,
          peerUserId: b.userId,
          clientMessageId: randomUUID(),
          text,
        }).then(success);
      const sender = nextEvent<{ message: MessengerMessage }>(first, 'messenger.message.created');
      const recipient = nextEvent<{ message: MessengerMessage }>(
        second,
        'messenger.message.created',
      );
      const initial = await send('across replicas');
      expect(await sender).toMatchObject(initial);
      expect(await recipient).toMatchObject(initial);

      const disconnected = nextEvent<string>(second, 'disconnect');
      rabbitControl(['delete_queue', recipientQueue!]);
      expect(await disconnected).toBe('io server disconnect');
      expect(first.connected).toBe(true);
      const senderDuringOutage = nextEvent<{ message: MessengerMessage }>(
        first,
        'messenger.message.created',
      );
      const missed = await send('missed on second replica');
      expect(await senderDuringOutage).toMatchObject(missed);
      expect(second.connected).toBe(false);

      const restored = await socket(b, '/messenger', address);
      expect(
        success(
          await ack(restored, 'messenger.messages.list', {
            conversationId: id,
            afterSeq: initial.message.seq,
          }),
        ),
      ).toMatchObject({ items: [missed.message], latestSeq: '2', nextAfterSeq: null });
      // Verify the damaged replica re-established its independent subscription too.
      let replacement: string | undefined;
      for (let attempt = 0; attempt < 25; attempt++) {
        replacement = messengerQueues().find(
          (queue) => !originalQueues.includes(queue) && queue !== recipientQueue,
        );
        if (
          replacement &&
          rabbit.queues().some((queue) => queue.name === replacement && queue.consumers === 1)
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      expect(replacement).toBeDefined();
      expect(messengerQueues()).toEqual(expect.arrayContaining(originalQueues));
      expect(messengerQueues()).toHaveLength(2);
      const recoveredReplica = await socket(b, '/messenger', otherAddress);
      const liveOnFirst = nextEvent<{ message: MessengerMessage }>(
        restored,
        'messenger.message.created',
      );
      const liveOnSecond = nextEvent<{ message: MessengerMessage }>(
        recoveredReplica,
        'messenger.message.created',
      );
      const next = await send('after recovery');
      expect(await liveOnFirst).toMatchObject(next);
      expect(await liveOnSecond).toMatchObject(next);
    } finally {
      await stopReplica(replica);
    }
  });
  it('fences late outbox confirms, preserves the event id and bounds failed retries', async () => {
    await eventually(async () => (await messages.messageOutbox.count()) === 0);
    await messenger.get(MessengerOutboxRelay).onModuleDestroy();
    const repository = messenger.get(MessengerRepository);
    const config = messenger.get(MessengerConfig);
    const a = await author();
    const b = await author();
    const conversation = await repository.open({ actorId: a.userId, peerUserId: b.userId });
    const seed = async (text: string): Promise<string> => {
      const committed = await repository.send({
        actorId: a.userId,
        peerUserId: b.userId,
        conversationId: conversation.id,
        clientMessageId: randomUUID(),
        text,
      });
      const row = await messages.messageOutbox.findUniqueOrThrow({
        where: { messageId: committed.message.id },
      });
      return row.id;
    };
    const workers: MessengerOutboxRelay[] = [];
    const worker = (): MessengerOutboxRelay => {
      const relay = new MessengerOutboxRelay(messages, config);
      workers.push(relay);
      return relay;
    };
    const publisher = (relay: MessengerOutboxRelay): PaymentProfileConfirmPublisher =>
      Reflect.get(relay, 'publisher') as PaymentProfileConfirmPublisher;
    let confirmOld!: () => void;
    let confirmNew!: () => void;
    const oldConfirm = new Promise<void>((resolve) => {
      confirmOld = resolve;
    });
    const newConfirm = new Promise<void>((resolve) => {
      confirmNew = resolve;
    });
    try {
      const eventId = await seed('late confirm');
      const oldWorker = worker();
      const newWorker = worker();
      const oldPublish = jest
        .spyOn(publisher(oldWorker), 'publish')
        .mockReturnValueOnce(oldConfirm);
      const newPublish = jest
        .spyOn(publisher(newWorker), 'publish')
        .mockReturnValueOnce(newConfirm);
      oldWorker.onModuleInit();
      await eventually(() => oldPublish.mock.calls.length === 1);
      const oldLease = await messages.messageOutbox.findUniqueOrThrow({ where: { id: eventId } });
      await messages.messageOutbox.update({
        where: { id: eventId },
        data: { leaseUntil: new Date(0) },
      });
      newWorker.onModuleInit();
      await eventually(() => newPublish.mock.calls.length === 1);
      const newLease = await messages.messageOutbox.findUniqueOrThrow({ where: { id: eventId } });
      expect(newLease.leaseOwner).not.toBe(oldLease.leaseOwner);
      expect(newPublish.mock.calls[0][0]).toMatchObject({ messageId: eventId });
      expect(oldPublish.mock.calls[0][0]).toMatchObject(newPublish.mock.calls[0][0]);
      confirmOld();
      await oldWorker.onModuleDestroy();
      expect(
        await messages.messageOutbox.findUniqueOrThrow({ where: { id: eventId } }),
      ).toMatchObject({ leaseOwner: newLease.leaseOwner });
      confirmNew();
      await eventually(
        async () => (await messages.messageOutbox.findUnique({ where: { id: eventId } })) === null,
      );
      await newWorker.onModuleDestroy();

      const failedId = await seed('bounded retry');
      // Reach the last two attempts directly in the disposable DB, avoiding a multi-minute wait.
      await messages.messageOutbox.update({ where: { id: failedId }, data: { attempts: 6 } });
      const retryWorker = worker();
      const retryPublish = jest
        .spyOn(publisher(retryWorker), 'publish')
        .mockRejectedValueOnce(new Error('fixture publish failure'));
      retryWorker.onModuleInit();
      await eventually(
        async () =>
          (await messages.messageOutbox.findUniqueOrThrow({ where: { id: failedId } }))
            .lastErrorCode === 'PUBLISH_FAILED',
      );
      const retry = await messages.messageOutbox.findUniqueOrThrow({ where: { id: failedId } });
      expect(retry).toMatchObject({ attempts: 7, failedAt: null, leaseOwner: null });
      expect(retry.availableAt.getTime()).toBeGreaterThan(Date.now());
      await retryWorker.onModuleDestroy();
      expect(retryPublish).toHaveBeenCalledTimes(1);
      await messages.messageOutbox.update({
        where: { id: failedId },
        data: { availableAt: new Date(0) },
      });
      const terminalWorker = worker();
      const terminalPublish = jest
        .spyOn(publisher(terminalWorker), 'publish')
        .mockRejectedValueOnce(new Error('fixture publish failure'));
      terminalWorker.onModuleInit();
      await eventually(
        async () =>
          (await messages.messageOutbox.findUniqueOrThrow({ where: { id: failedId } })).failedAt !==
          null,
      );
      expect(
        await messages.messageOutbox.findUniqueOrThrow({ where: { id: failedId } }),
      ).toMatchObject({ attempts: 8, failedAt: expect.any(Date), leaseOwner: null });
      expect(terminalPublish.mock.calls[0][0]).toMatchObject(retryPublish.mock.calls[0][0]);
      await terminalWorker.onModuleDestroy();
      const idleWorker = worker();
      const claims = jest.spyOn(messages, '$queryRaw');
      try {
        idleWorker.onModuleInit();
        await eventually(() => claims.mock.calls.length === 1);
        await new Promise((resolve) => setTimeout(resolve, 1200));
        expect(claims).toHaveBeenCalledTimes(1);
      } finally {
        await idleWorker.onModuleDestroy();
        claims.mockRestore();
      }
    } finally {
      confirmOld();
      confirmNew();
      await Promise.all(workers.map((relay) => relay.onModuleDestroy()));
    }
  });
  it('exposes protected Messenger gRPC health and returns 503 if Messenger is unavailable', async () => {
    const viewer = await author();
    const healthUrl = `${address}/api/v1/messenger/health`;
    const headers = { Authorization: `Bearer ${viewer.token}` };
    const document = SwaggerModule.createDocument(
      gateway,
      new DocumentBuilder().addBearerAuth().build(),
    );
    const operation = document.paths['/api/v1/messenger/health']?.get;
    expect(operation?.security).toEqual([{ bearer: [] }]);
    expect(operation?.responses).toHaveProperty('200');
    expect(operation?.responses).toHaveProperty('401');
    expect(operation?.responses).toHaveProperty('503');
    expect((await fetch(healthUrl)).status).toBe(401);
    const grpc = gateway.get(MessengerGrpcClient);
    const called = jest.spyOn(grpc.service, 'health');
    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        if ((await messages.messageOutbox.count({ where: { failedAt: null } })) === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      await prisma.$queryRaw`SELECT pg_stat_statements_reset()::text`;
      const healthy = await fetch(healthUrl, { headers });
      expect(healthy.status).toBe(200);
      expect(await healthy.json()).toEqual({ status: 'ok' });
      expect(called).toHaveBeenCalledTimes(1);
      const [stats] = await prisma.$queryRaw<{ calls: number }[]>`
        SELECT COALESCE(sum(statement.calls), 0)::int AS "calls"
        FROM pg_stat_statements statement JOIN pg_database database ON database.oid = statement.dbid
        WHERE database.datname = 'messenger_fixture'
      `;
      expect(stats.calls).toBe(0);

      delayHealth = true;
      try {
        const timedOut = await fetch(healthUrl, { headers, signal: AbortSignal.timeout(4000) });
        expect(timedOut.status).toBe(503);
        expect(delayedHealthCalls).toBe(1);
        expect(called).toHaveBeenCalledTimes(2);
      } finally {
        delayHealth = false;
      }
      await messenger.close();
      messengerClosed = true;
      const unavailable = await fetch(healthUrl, { headers });
      expect(unavailable.status).toBe(503);
      expect(called).toHaveBeenCalledTimes(3);
    } finally {
      called.mockRestore();
    }
  });
  it('starts the actual Gateway with Messenger disabled and serves notifications', async () => {
    // The RabbitMQ module maintains process-local registration state. Replace this Gateway
    // sequentially instead of creating two full application contexts in the same process.
    await gateway.close();
    gateway = await startGateway(gatewayConfig(false));
    expect(() => gateway.get(MessengerGateway)).toThrow();
    const viewer = await author();
    expect(
      (
        await fetch(`${await gateway.getUrl()}/api/v1/messenger/health`, {
          headers: { Authorization: `Bearer ${viewer.token}` },
        })
      ).status,
    ).toBe(404);
    const notification = await socket(viewer, '/notifications', await gateway.getUrl());
    const event = nextEvent(notification, 'notifications.unseen-count');
    await gateway
      .get(NotificationRealtimePublisher)
      .publishUnseenCount(viewer.userId, { unseenCount: 3 });
    expect(await event).toMatchObject({ unseenCount: 3 });
  });
});
