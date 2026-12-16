import { BACKGROUND_IDLE_MS } from '../../../../../../../libs/common/src/constants/background-polling';
import { Injectable } from '@nestjs/common';
import { DomainException } from '../../../../../../../libs/common/src/exceptions/domain-exception';
import { DomainExceptionCode } from '../../../../../../../libs/common/src/exceptions/domain-exception-codes';
import {
  PostProfileExport,
  PostProfileConsumerState,
  PostProjectionProgress,
  postProfilePassFields,
  type PostProjectionLease,
} from '../ports/post-profile-bootstrap.port';
import { PostProfileSyncLogger } from '../utils/post-profile-sync-logger';

@Injectable()
export class PostProfileBootstrapService {
  private readonly logger = new PostProfileSyncLogger(PostProfileBootstrapService.name);
  private failures = 0;
  private waitingForConsumer = false;

  onConsumerConnected(wake: () => void): () => void {
    return (
      this.consumer.onConnected?.(() => {
        if (this.waitingForConsumer) wake();
      }) ?? (() => {})
    );
  }
  private stopped = false;

  constructor(
    private readonly progress: PostProjectionProgress,
    private readonly exporter: PostProfileExport,
    private readonly consumer: PostProfileConsumerState,
  ) {}

  stop(): void {
    this.stopped = true;
  }

  async runOnce(): Promise<Date> {
    if (this.stopped || !this.consumer.isConnected()) {
      this.waitingForConsumer = true;
      const nextCheckAt = new Date(Date.now() + BACKGROUND_IDLE_MS);
      this.logger.wait(this.stopped ? 'WORKER_STOPPED' : 'RABBITMQ_NOT_CONNECTED', { nextCheckAt });
      return nextCheckAt;
    }
    this.waitingForConsumer = false;
    let lease: PostProjectionLease | null = null;
    try {
      lease = await this.progress.claim();
      if (!lease) {
        if (this.progress.waitReason === 'GATEWAY_REVISION_UNCONFIRMED') {
          this.exporter.probeUnconfirmedGatewayRevision?.();
        }
        return this.progress.nextCheckAt;
      }
      const fields = postProfilePassFields(lease);
      const exportStartedAt = performance.now();
      const result = await this.exporter.exportPage(lease.request);
      const durationMs = Math.round(performance.now() - exportStartedAt);
      if (result.outcome === 'SUCCESS') {
        this.logger.log('post.profile.export', {
          ...fields,
          code: 'EXPORT_SUCCEEDED',
          grpcStatus: 0,
          durationMs,
          rows: result.page.items.length,
          lastPage: result.page.complete,
        });
      } else {
        this.logger.warn('post.profile.export', `${result.reason}:${result.grpcStatus}`, {
          ...fields,
          code: result.unimplemented ? 'EXPORT_UNIMPLEMENTED' : 'EXPORT_UNAVAILABLE',
          grpcStatus: result.grpcStatus,
          durationMs,
        });
      }
      if (result.outcome === 'UNAVAILABLE' || this.stopped) {
        this.failures += 1;
        const minimum = result.outcome === 'UNAVAILABLE' && result.unimplemented ? 60 : 30;
        const delaySeconds = Math.min(300, minimum * 2 ** Math.min(this.failures - 1, 4));
        if (result.outcome === 'SUCCESS' && result.page.complete) {
          this.logger.warn('post.profile.bootstrap.ready_blocked', 'WORKER_STOPPED', fields);
        }
        await this.scheduleRetry({
          lease,
          delaySeconds,
          cause: result.outcome === 'UNAVAILABLE' ? 'EXPORT_FAILED' : 'WORKER_STOPPED',
        });
        return new Date(Date.now() + delaySeconds * 1000);
      }
      await this.progress.complete({
        lease,
        page: result.page,
        consumerConnected: () => !this.stopped && this.consumer.isConnected(),
      });
      this.failures = 0;
      return new Date(Date.now() + (result.page.complete ? 24 * 60 * 60 * 1000 : 1000));
    } catch {
      if (lease) {
        await this.scheduleRetry({ lease, delaySeconds: 60, cause: 'PASS_FAILED' }).catch(
          () => undefined,
        );
      } else {
        this.logger.warn('post.profile.bootstrap.claim', 'CLAIM_FAILED');
      }
      throw new DomainException({
        code: DomainExceptionCode.ServiceUnavailable,
        message: 'Post profile synchronization unavailable',
      });
    }
  }

  private async scheduleRetry(input: {
    lease: PostProjectionLease;
    delaySeconds: number;
    cause: string;
  }): Promise<void> {
    const fields = {
      ...postProfilePassFields(input.lease),
      cause: input.cause,
      delaySeconds: input.delaySeconds,
    };
    try {
      const nextRunAt = await this.progress.retry(input);
      if (nextRunAt) {
        this.logger.warn('post.profile.bootstrap.retry', 'RETRY_SCHEDULED', {
          ...fields,
          nextRunAt,
        });
      } else {
        this.logger.warn('post.profile.bootstrap.retry', 'RETRY_NOT_PERSISTED_LEASE_LOST', fields);
      }
    } catch (error: unknown) {
      this.logger.warn('post.profile.bootstrap.retry', 'RETRY_WRITE_FAILED', fields);
      throw error;
    }
  }
}
