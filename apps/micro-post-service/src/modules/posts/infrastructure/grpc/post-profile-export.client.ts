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
  type ExportPaymentUserProfilesResponse,
  type UserServiceClient,
} from '../../../../../../../libs/contracts/src/generated/user';
import { PostProfileSyncLogger } from '../../application/utils/post-profile-sync-logger';

@Injectable()
export class PostProfileExportClient extends PostProfileExport implements OnModuleDestroy {
  private static unconfirmedRevisionProbeStarted = false;
  private readonly logger = new PostProfileSyncLogger(PostProfileExportClient.name);
  private readonly client: (ClientGrpc & { close(): void }) | null;
  private readonly service: UserServiceClient | null;
  private readonly gatewayAddress: string | null;

  constructor(config: PostConfig) {
    super();
    this.gatewayAddress = config.gatewayUserServiceGrpcUrl;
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

  probeUnconfirmedGatewayRevision(): void {
    if (!this.service || PostProfileExportClient.unconfirmedRevisionProbeStarted) return;
    // Multiple Nest application contexts in this process share this guard.
    PostProfileExportClient.unconfirmedRevisionProbeStarted = true;
    void this.runUnconfirmedRevisionProbe(this.service);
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
      const response = await this.requestPage({ service: this.service, request });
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
        grpcStatus = this.grpcStatus(error);
      }
      return { outcome: 'UNAVAILABLE', unimplemented: grpcStatus === 12, grpcStatus, reason };
    }
  }

  private async runUnconfirmedRevisionProbe(service: UserServiceClient): Promise<void> {
    const event = 'post.profile.bootstrap.gateway_probe';
    try {
      const response = await this.requestPage({ service, request: { limit: 1 } });
      const sample = response.items?.[0];
      this.logger.log(event, {
        gatewayAddress: this.gatewayAddress,
        grpcStatus: 0,
        isBannedPresent: sample ? typeof sample.isBanned === 'boolean' : null,
      });
    } catch (error: unknown) {
      this.logger.warn(
        event,
        error instanceof Error && error.name === 'TimeoutError' ? 'CLIENT_TIMEOUT' : 'GRPC_ERROR',
        {
          gatewayAddress: this.gatewayAddress,
          grpcStatus: this.grpcStatus(error),
          isBannedPresent: null,
        },
      );
    }
  }

  private requestPage(input: {
    service: UserServiceClient;
    request: PaymentProfileExportRequest;
  }): Promise<ExportPaymentUserProfilesResponse> {
    // RxJS timeout unsubscribes/cancels the unary call; it is not a propagated gRPC deadline.
    return firstValueFrom(
      input.service
        .exportPaymentUserProfiles({ ...input.request, includeModeration: true })
        .pipe(timeout({ first: 5000 })),
    );
  }

  private grpcStatus(error: unknown): number | null {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      typeof error.code === 'number' &&
      Number.isInteger(error.code) &&
      error.code >= 0 &&
      error.code <= 16
    ) {
      return error.code;
    }
    return null;
  }

  onModuleDestroy(): void {
    this.client?.close();
  }
}
