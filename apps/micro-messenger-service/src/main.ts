import { NestFactory } from '@nestjs/core';
import { Transport, type MicroserviceOptions } from '@nestjs/microservices';
import { join } from 'node:path';
import { AppModule } from './app.module';
import { MessengerConfig } from './core/messenger.config';
import { INCTAGRAM_MESSENGER_V1_PACKAGE_NAME } from '../../../libs/contracts/src/generated/inctagram/messenger/v1/messenger';
import { appSetup } from '../../../libs/common/src/setup/app-setup';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const config = app.get(MessengerConfig);
  const options: MicroserviceOptions = {
    transport: Transport.GRPC,
    options: {
      package: INCTAGRAM_MESSENGER_V1_PACKAGE_NAME,
      protoPath: join(
        process.cwd(),
        'libs/contracts/src/proto/inctagram/messenger/v1/messenger.proto',
      ),
      url: `${config.grpcHost}:${config.grpcPort}`,
      credentials: config.credentials,
    },
  };
  appSetup(app, AppModule, {
    httpConfig: { enabled: true },
    rpcConfig: { enabled: true, grpcPipes: true, options },
  });
  app.enableShutdownHooks();
  await app.startAllMicroservices();
  await app.listen(config.port, config.grpcHost);
}
void bootstrap();
