import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ClientProxyFactory, Transport, type ClientGrpc } from '@nestjs/microservices';
import { credentials } from '@grpc/grpc-js';
import { join } from 'node:path';
import { firstValueFrom, timeout, type Observable } from 'rxjs';
import { GatewayConfig } from '../../../core/gateway.config';
import { GrpcErrorMapper } from '../../../../../../libs/common/src/grpc/grpc-error.mapper';
import { DomainException, DomainExceptionCode } from '../../../../../../libs/common/src';
import {
  INCTAGRAM_MESSENGER_V1_PACKAGE_NAME,
  MESSENGER_SERVICE_NAME,
  type MessengerServiceClient,
} from '../../../../../../libs/contracts/src/generated/inctagram/messenger/v1/messenger';

@Injectable()
export class MessengerGrpcClient implements OnModuleDestroy {
  private readonly client: ClientGrpc & { close(): void };
  readonly service: MessengerServiceClient;
  constructor(config: GatewayConfig) {
    const settings = config.messenger;
    if (!settings) throw new Error('Messenger configuration is missing');
    this.client = ClientProxyFactory.create({
      transport: Transport.GRPC,
      options: {
        package: INCTAGRAM_MESSENGER_V1_PACKAGE_NAME,
        protoPath: join(
          process.cwd(),
          'libs/contracts/src/proto/inctagram/messenger/v1/messenger.proto',
        ),
        url: settings.url,
        credentials: credentials.createInsecure(),
      },
    });
    this.service = this.client.getService<MessengerServiceClient>(MESSENGER_SERVICE_NAME);
  }
  async request<T>(call: () => Observable<T>): Promise<T> {
    try {
      return await firstValueFrom(call().pipe(timeout(5000)));
    } catch (error: unknown) {
      if (error instanceof Error && error.name === 'TimeoutError')
        throw new DomainException({
          code: DomainExceptionCode.ServiceUnavailable,
          message: 'Messenger unavailable',
        });
      throw GrpcErrorMapper.toDomainException(error);
    }
  }
  async checkHealth(): Promise<void> {
    try {
      const response = await firstValueFrom(this.service.health({}).pipe(timeout(1000)));
      if (response.status !== 'ok') throw new Error('Unexpected Messenger health response');
    } catch {
      throw new DomainException({
        code: DomainExceptionCode.ServiceUnavailable,
        message: 'Messenger unavailable',
      });
    }
  }
  onModuleDestroy(): void {
    this.client.close();
  }
}
