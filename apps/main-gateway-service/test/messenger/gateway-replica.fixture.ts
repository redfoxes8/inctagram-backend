import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from '../../src/app.module';
import { GatewayConfig } from '../../src/core/gateway.config';
import { NotificationSocketIoAdapter } from '../../src/core/notification-socket-io.adapter';
import { MessengerGateway } from '../../src/modules/messenger/api/messenger.gateway';
import { GlobalDomainExceptionFilter } from '../../../../libs/common/src/exceptions/global-domain-exception.filter';

// Separate process: RabbitMQ module registration and shutdown state are process-local.
async function start(): Promise<void> {
  const config = new GatewayConfig(new ConfigService<Record<string, string>, true>());
  const app = await NestFactory.create(AppModule.forRoot(config), { logger: false });
  try {
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new GlobalDomainExceptionFilter());
    app.useWebSocketAdapter(new NotificationSocketIoAdapter(app, config));
    const live = app.get(MessengerGateway);
    const original = live.setReady.bind(live);
    const ready = new Promise<void>((resolve) => {
      live.setReady = (value: boolean): void => {
        original(value);
        if (value) resolve();
      };
    });
    await app.listen(0, '127.0.0.1');
    await ready;
    process.send?.({ address: await app.getUrl() });
    const close = async (): Promise<void> => {
      await app.close();
      process.exit(0);
    };
    process.once('message', () => void close());
    process.once('disconnect', () => void close());
  } catch (error: unknown) {
    await app.close();
    throw error;
  }
}

void start().catch((error: unknown) => {
  process.send?.({ error: error instanceof Error ? error.message : 'Replica startup failed' });
  process.exitCode = 1;
  process.disconnect?.();
});
