import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ServerCredentials } from '@grpc/grpc-js';

@Injectable()
export class MessengerConfig {
  readonly port: number;
  readonly grpcHost: string;
  readonly grpcPort: number;
  readonly databaseUrl: string;
  readonly rabbitUrl: string;
  readonly credentials: ServerCredentials;

  constructor(config: ConfigService) {
    const required = (key: string): string => {
      const value = config.get<string>(key)?.trim();
      if (!value) throw new Error(`Missing ${key}`);
      return value;
    };
    const port = (key: string): number => {
      const value = Number(required(key));
      if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`Invalid ${key}`);
      return value;
    };
    this.port = port('PORT');
    this.grpcHost = required('GRPC_HOST');
    this.grpcPort = port('GRPC_PORT');
    this.databaseUrl = required('PRISMA_DB_URL');
    this.rabbitUrl = required('RABBITMQ_URL');
    for (const [value, protocols] of [
      [this.databaseUrl, ['postgres:', 'postgresql:']],
      [this.rabbitUrl, ['amqp:', 'amqps:']],
    ] as const) {
      try {
        if (!(protocols as readonly string[]).includes(new URL(value).protocol)) throw new Error();
      } catch {
        throw new Error('Invalid Messenger connection protocol');
      }
    }
    this.credentials = ServerCredentials.createInsecure();
  }
}
