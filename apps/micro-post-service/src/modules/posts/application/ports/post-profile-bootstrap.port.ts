import type {
  PaymentProfileExportPage,
  PaymentProfileExportRequest,
} from '../../../../../../../libs/contracts/src/events/payment-user-profile-export';

export type PostProfileExportResult =
  | Readonly<{ outcome: 'SUCCESS'; page: PaymentProfileExportPage }>
  | Readonly<{
      outcome: 'UNAVAILABLE';
      unimplemented: boolean;
      grpcStatus: number | null;
      reason: 'GRPC_ERROR' | 'CLIENT_TIMEOUT' | 'INVALID_EXPORT' | 'CLIENT_DISABLED';
    }>;

export abstract class PostProfileExport {
  abstract exportPage(request: PaymentProfileExportRequest): Promise<PostProfileExportResult>;
  probeUnconfirmedGatewayRevision?(): void;
}

export abstract class PostProfileConsumerState {
  onConnected?: (listener: () => void) => () => void;
  abstract isConnected(): boolean;
}

export type PostProjectionLease = Readonly<{
  owner: string;
  generation: bigint;
  passId: string | null;
  sourceRevision: string | null;
  phase: 'LOADING' | 'READY';
  request: PaymentProfileExportRequest;
}>;

export function postProfilePassFields(lease: PostProjectionLease): {
  passId: string | null;
  leaseGeneration: string;
  sourceRevision: string | null;
  phase: 'LOADING' | 'READY';
} {
  return {
    passId: lease.passId,
    leaseGeneration: lease.generation.toString(),
    sourceRevision: lease.sourceRevision,
    phase: lease.phase,
  };
}

export abstract class PostProjectionProgress {
  // Scheduling hint from the last claim; never substitutes API readiness checks.
  nextCheckAt = new Date(0);
  waitReason: string | null = null;
  abstract claim(): Promise<PostProjectionLease | null>;
  abstract complete(input: {
    lease: PostProjectionLease;
    page: PaymentProfileExportPage;
    consumerConnected: () => boolean;
  }): Promise<void>;
  abstract retry(input: { lease: PostProjectionLease; delaySeconds: number }): Promise<Date | null>;
}
