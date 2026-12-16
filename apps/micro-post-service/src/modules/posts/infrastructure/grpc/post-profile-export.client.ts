import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ClientProxyFactory, Transport, type ClientGrpc } from '@nestjs/microservices';
import { join } from 'node:path';
import { firstValueFrom, timeout } from 'rxjs';
import { PostConfig } from '../../../../core/post.config';
import {
  PostProfileExport,
  type PostProfileExportResult,
} from '../../application/ports/post-profile-bootstrap.port';
import {
  validatePaymentProfileExportRequest,
  normalizePaymentProfileExportPage,
  type PaymentProfileExportRequest,
} from '../../../../../../../libs/contracts/src/events/payment-user-profile-export';
import {
  INCTAGRAM_USER_V1_PACKAGE_NAME,
  USER_SERVICE_NAME,
  type UserServiceClient,
} from '../../../../../../../libs/contracts/src/generated/user';

@Injectable()
export class PostProfileExportClient extends PostProfileExport implements OnModuleDestroy {
  private readonly client: (ClientGrpc & { close(): void }) | null;
  private readonly service: UserServiceClient | null;

  constructor(config: PostConfig) {
    super();
    if (!config.userProjectionSyncEnabled) {
      this.client = null;
      this.service = null;
      return;
    }
    this.client = ClientProxyFactory.create({
      transport: Transport.GRPC,
      options: {
        package: INCTAGRAM_USER_V1_PACKAGE_NAME,
        protoPath: join(process.cwd(), 'libs/contracts/src/proto/user.proto'),
        url: config.gatewayUserServiceGrpcUrl!,
      },
    });
    this.service = this.client.getService<UserServiceClient>(USER_SERVICE_NAME);
  }

  async exportPage(request: PaymentProfileExportRequest): Promise<PostProfileExportResult> {
    if (!this.service) {
      return {
        outcome: 'UNAVAILABLE',
        unimplemented: false,
        grpcStatus: null,
        reason: 'CLIENT_DISABLED',
      };
    }
    let rpcStarted = false;
    let responseReceived = false;
    try {
      validatePaymentProfileExportRequest(request);
      rpcStarted = true;
      // RxJS timeout unsubscribes/cancels the unary call; it is not a propagated gRPC deadline.
      const response = await firstValueFrom(
        this.service
          .exportPaymentUserProfiles({ ...request, includeModeration: true })
          .pipe(timeout({ first: 5000 })),
      );
      responseReceived = true;
      const page = normalizePaymentProfileExportPage({
        request,
        value: {
          ...response,
          // Protobuf omits an empty repeated field with the project's current loader defaults.
          items: (response.items ?? []).map((snapshot) => ({
            ...snapshot,
            username: snapshot.username ?? null,
          })),
        },
      });
      return { outcome: 'SUCCESS', page };
    } catch (error: unknown) {
      let grpcStatus: number | null = responseReceived ? 0 : null;
      let reason: 'GRPC_ERROR' | 'CLIENT_TIMEOUT' | 'INVALID_EXPORT' = 'INVALID_EXPORT';
      if (rpcStarted && !responseReceived) {
        reason =
          error instanceof Error && error.name === 'TimeoutError' ? 'CLIENT_TIMEOUT' : 'GRPC_ERROR';
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          typeof error.code === 'number' &&
          Number.isInteger(error.code) &&
          error.code >= 0 &&
          error.code <= 16
        ) {
          grpcStatus = error.code;
        }
      }
      return { outcome: 'UNAVAILABLE', unimplemented: grpcStatus === 12, grpcStatus, reason };
    }
  }

  onModuleDestroy(): void {
    this.client?.close();
  }
}
