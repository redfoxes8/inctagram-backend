import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../../../core/prisma/client';
import { PrismaService } from '../../../../core/prisma/prisma.service';
import {
  PostProjectionProgress,
  postProfilePassFields,
  type PostProjectionLease,
} from '../../application/ports/post-profile-bootstrap.port';
import {
  normalizePaymentProfileExportPage,
  type PaymentProfileExportPage,
} from '../../../../../../../libs/contracts/src/events/payment-user-profile-export';
import { PostAdminUserProfileRepository } from './post-admin-user-profile.repository';
import { PostProfileSyncLogger } from '../../application/utils/post-profile-sync-logger';

const SYNC_ID = 'post-user-profile-v1';
type ClaimResult = {
  leaseOwner: string | null;
  leaseGeneration: bigint;
  passId: string | null;
  sourceRevision: string | null;
  upperUserId: string | null;
  cursor: string | null;
  nextCheckAt: Date;
  waitReason: string | null;
  phase: 'NOT_READY' | 'LOADING' | 'READY';
};

@Injectable()
export class PostProjectionBootstrapRepository extends PostProjectionProgress {
  private readonly logger = new PostProfileSyncLogger(PostProjectionBootstrapRepository.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async claim(): Promise<PostProjectionLease | null> {
    // One persisted conditional update coordinates instances, resume and the 1s batch throttle.
    const rows = await this.prisma.$queryRaw<ClaimResult[]>`
      WITH claimed AS (UPDATE "post_admin_user_projection_sync"
      SET "lease_owner" = ${randomUUID()}::uuid, "lease_generation" = "lease_generation" + 1,
          "lease_until" = clock_timestamp() + interval '30 seconds', "last_batch_at" = clock_timestamp(),
          "phase" = CASE WHEN "phase" = 'NOT_READY' THEN 'LOADING'::"PostAdminUserProjectionPhase" ELSE "phase" END,
          "mode" = CASE WHEN "mode" <> 'IDLE' THEN "mode"
                        WHEN "phase" = 'READY' THEN 'RECONCILE'::"PostAdminUserProjectionMode"
                        ELSE 'BOOTSTRAP'::"PostAdminUserProjectionMode" END,
          "pass_id" = CASE WHEN "mode" = 'IDLE' THEN ${randomUUID()}::uuid ELSE "pass_id" END,
          "upper_user_id" = CASE WHEN "mode" = 'IDLE' THEN NULL ELSE "upper_user_id" END,
          "cursor" = CASE WHEN "mode" = 'IDLE' THEN NULL ELSE "cursor" END,
          "source_empty" = CASE WHEN "mode" = 'IDLE' THEN false ELSE "source_empty" END
      WHERE "id" = ${SYNC_ID}
        AND ("lease_until" IS NULL OR "lease_until" <= clock_timestamp())
        AND "next_run_at" <= clock_timestamp()
        AND ("last_batch_at" IS NULL OR "last_batch_at" <= clock_timestamp() - interval '1 second')
        AND "source_writers_confirmed_at" IS NOT NULL AND length(btrim("source_deployment_revision")) > 0
      RETURNING "lease_owner" AS "leaseOwner", "lease_generation" AS "leaseGeneration",
                "upper_user_id" AS "upperUserId", "cursor", "pass_id", "phase",
                "source_deployment_revision"
      )
      SELECT claimed."leaseOwner", claimed."upperUserId", claimed."cursor",
        COALESCE(claimed."leaseGeneration", state."lease_generation") AS "leaseGeneration",
        COALESCE(claimed."pass_id", state."pass_id") AS "passId",
        COALESCE(claimed."phase", state."phase") AS "phase",
        COALESCE(claimed."source_deployment_revision", state."source_deployment_revision") AS "sourceRevision",
        CASE
          WHEN claimed."leaseOwner" IS NOT NULL THEN NULL
          WHEN state."source_writers_confirmed_at" IS NULL OR NOT COALESCE(length(btrim(state."source_deployment_revision")) > 0, false)
            THEN 'GATEWAY_REVISION_UNCONFIRMED'
          WHEN state."lease_until" > clock_timestamp() THEN 'LEASE_HELD'
          WHEN state."next_run_at" > clock_timestamp() THEN 'NOT_DUE'
          WHEN state."last_batch_at" > clock_timestamp() - interval '1 second' THEN 'BATCH_THROTTLED'
          ELSE 'CLAIM_NOT_ACQUIRED'
        END AS "waitReason", CASE
        WHEN state."source_writers_confirmed_at" IS NULL OR length(btrim(state."source_deployment_revision")) = 0
          THEN clock_timestamp() + interval '20 minutes'
        ELSE GREATEST(state."next_run_at", COALESCE(state."lease_until", clock_timestamp()),
          COALESCE(state."last_batch_at" + interval '1 second', clock_timestamp()))
      END AS "nextCheckAt"
      FROM "post_admin_user_projection_sync" state LEFT JOIN claimed ON true WHERE state."id" = ${SYNC_ID}
    `;
    const row = rows[0];
    if (!row) {
      this.logger.warn('post.profile.bootstrap.claim', 'SYNC_STATE_MISSING');
      throw new Error('PROFILE_SYNC_STATE_MISSING');
    }
    this.nextCheckAt = row.nextCheckAt;
    this.waitReason = row.waitReason;
    if (!row.leaseOwner) {
      this.logger.wait(row.waitReason ?? 'CLAIM_NOT_ACQUIRED', {
        passId: row.passId,
        leaseGeneration: row.leaseGeneration.toString(),
        sourceRevision: row.sourceRevision,
        phase: row.phase,
        eligibleAt: row.nextCheckAt,
      });
      return null;
    }
    const lease: PostProjectionLease = {
      owner: row.leaseOwner,
      generation: row.leaseGeneration,
      passId: row.passId,
      sourceRevision: row.sourceRevision,
      // A successful claim always moves NOT_READY to LOADING in the same UPDATE.
      phase: row.phase === 'READY' ? 'READY' : 'LOADING',
      request: {
        limit: 500,
        upperUserId: row.upperUserId ?? undefined,
        afterUserId: row.cursor ?? undefined,
      },
    };
    this.logger.log('post.profile.bootstrap.claim', postProfilePassFields(lease));
    return lease;
  }

  async complete(input: {
    lease: PostProjectionLease;
    page: PaymentProfileExportPage;
    consumerConnected: () => boolean;
  }): Promise<void> {
    const batch = {
      ...postProfilePassFields(input.lease),
      rows: input.page.items.length,
      lastPage: input.page.complete,
    };
    let reason = 'INVALID_EXPORT_PAGE';
    let progressRows: number | null = null;
    let transactionStarted = false;
    let page: PaymentProfileExportPage;
    let diagnostics: { repaired: number; stale: number };
    try {
      page = normalizePaymentProfileExportPage({
        value: input.page,
        request: input.lease.request,
      });
      reason = 'TRANSACTION_START_FAILED';
      this.logger.log('post.profile.bootstrap.batch_write', batch);
      diagnostics = await this.prisma.$transaction(
        async (transaction) => {
          transactionStarted = true;
          reason = 'LEASE_CHECK_FAILED';
          await this.lockLease({ transaction, lease: input.lease });
          reason = 'PROFILE_WRITE_FAILED';
          const profiles = PostAdminUserProfileRepository.forTransaction({
            transaction,
            rootClient: this.prisma,
          });
          let repaired = 0;
          let stale = 0;
          for (const snapshot of page.items) {
            const result = await profiles.apply(snapshot);
            if (result.outcome === 'STALE') stale++;
            if (result.outcome === 'PROTOCOL_CONFLICT') {
              // This capability is restricted to trusted export, not ordinary incoming events.
              const repair = await profiles.repairEqualVersionFromTrustedExport(snapshot);
              if (repair.outcome !== 'REPAIRED' && repair.outcome !== 'UNCHANGED') {
                reason = 'PROFILE_PROTOCOL_CONFLICT';
                throw new Error('POST_PROFILE_EXPORT_CONFLICT');
              }
              if (repair.outcome === 'REPAIRED') repaired++;
            }
          }
          if (!input.consumerConnected()) {
            reason = 'WORKER_STOPPED_OR_RABBITMQ_DISCONNECTED';
            throw new Error('POST_PROFILE_CONSUMER_NOT_CONNECTED');
          }
          // clock_timestamp(), unlike now(), observes time spent applying this page under the lock.
          reason = 'PROGRESS_WRITE_FAILED';
          const changed = await transaction.$executeRaw`
        UPDATE "post_admin_user_projection_sync"
        SET "upper_user_id" = ${page.upperUserId ?? null}, "cursor" = ${page.nextAfterUserId ?? null},
            "source_empty" = ${page.sourceEmpty},
            "phase" = CASE WHEN ${page.complete} THEN 'READY'::"PostAdminUserProjectionPhase" ELSE "phase" END,
            "mode" = CASE WHEN ${page.complete} THEN 'IDLE'::"PostAdminUserProjectionMode" ELSE "mode" END,
            "last_completed_at" = CASE WHEN ${page.complete} THEN clock_timestamp() ELSE "last_completed_at" END,
            "next_run_at" = clock_timestamp() + CASE WHEN ${page.complete} THEN interval '24 hours' ELSE interval '0 seconds' END,
            "lease_owner" = NULL, "lease_until" = NULL
        WHERE "id" = ${SYNC_ID} AND "lease_owner" = ${input.lease.owner}::uuid
          AND "lease_generation" = ${input.lease.generation} AND "lease_until" > clock_timestamp()
          AND "source_writers_confirmed_at" IS NOT NULL AND length(btrim("source_deployment_revision")) > 0
      `;
          progressRows = changed;
          if (changed !== 1) {
            reason = 'PROGRESS_UPDATE_REJECTED';
            throw new Error('POST_PROFILE_SYNC_LEASE_LOST');
          }
          reason = 'COMMIT_UNCONFIRMED';
          return { repaired, stale };
        },
        { timeout: 30000 },
      );
    } catch (error: unknown) {
      if (
        reason === 'LEASE_CHECK_FAILED' &&
        error instanceof Error &&
        error.message === 'POST_PROFILE_SYNC_LEASE_LOST'
      ) {
        reason = 'LEASE_LOST_BEFORE_WRITE';
      }
      const fields = { ...batch, progressRows };
      this.logger.warn(
        transactionStarted && reason !== 'COMMIT_UNCONFIRMED'
          ? 'post.profile.bootstrap.batch_rolled_back'
          : 'post.profile.bootstrap.batch_unconfirmed',
        reason,
        fields,
      );
      if (batch.lastPage) {
        this.logger.warn('post.profile.bootstrap.ready_blocked', reason, fields);
      }
      throw error;
    }
    const committed = {
      ...batch,
      progressRows,
      cursorAdvanced:
        page.nextAfterUserId !== undefined &&
        page.nextAfterUserId !== input.lease.request.afterUserId,
    };
    this.logger.log('post.profile.bootstrap.batch_committed', committed);
    if (page.complete) {
      this.logger.log('post.profile.bootstrap.ready', { ...committed, phaseAfter: 'READY' });
    }
    if (diagnostics.repaired > 0 || diagnostics.stale > 0) {
      this.logger.warn('post.profile.reconcile', 'SOURCE_RECONCILED', {
        ...batch,
        code: 'SOURCE_RECONCILED',
        ...diagnostics,
      });
    }
  }

  async retry(input: { lease: PostProjectionLease; delaySeconds: number }): Promise<Date | null> {
    const delay = Math.max(1, Math.min(300, input.delaySeconds));
    const [row] = await this.prisma.$queryRaw<{ nextRunAt: Date }[]>`
      UPDATE "post_admin_user_projection_sync"
      SET "next_run_at" = clock_timestamp() + ${delay} * interval '1 second',
          "lease_owner" = NULL, "lease_until" = NULL
      WHERE "id" = ${SYNC_ID} AND "lease_owner" = ${input.lease.owner}::uuid
        AND "lease_generation" = ${input.lease.generation} AND "lease_until" > clock_timestamp()
      RETURNING "next_run_at" AS "nextRunAt"
    `;
    return row?.nextRunAt ?? null;
  }

  private async lockLease(input: {
    transaction: Prisma.TransactionClient;
    lease: PostProjectionLease;
  }): Promise<void> {
    const rows = await input.transaction.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "post_admin_user_projection_sync"
      WHERE "id" = ${SYNC_ID} AND "lease_owner" = ${input.lease.owner}::uuid
        AND "lease_generation" = ${input.lease.generation} AND "lease_until" > clock_timestamp()
      FOR UPDATE
    `;
    if (rows.length !== 1) throw new Error('POST_PROFILE_SYNC_LEASE_LOST');
  }
}
