import { Injectable, Logger, type OnModuleInit, type OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  BACKGROUND_IDLE_MS,
  BACKGROUND_RETRY_MS,
  OUTBOX_DRAIN_LIMIT,
  OUTBOX_CONTINUE_MS,
} from '../../../../../../libs/common/src/constants/background-polling';
import { PaymentProfileConfirmPublisher } from '../../../../../../libs/common/src/messaging/payment-profile-confirm-publisher';
import {
  MESSENGER_MESSAGE_CREATED,
  parseMessengerMessageCreated,
} from '../../../../../../libs/contracts/src/events/messenger-message-created.event';
import { MessengerPrismaService } from '../../../core/prisma/prisma.service';
import { MessengerConfig } from '../../../core/messenger.config';
import { MessengerOutboxWake } from '../application/messenger-outbox-wake';

type Claimed = { id: string; payload: unknown; attempts: number; failedAt: Date | null };
@Injectable()
export class MessengerOutboxRelay
  extends MessengerOutboxWake
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(MessengerOutboxRelay.name);
  private readonly publisher: PaymentProfileConfirmPublisher;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private requested = false;
  private stopped = false;
  private failures = 0;
  private retryAt = 0;
  private scheduledAt = 0;
  constructor(
    private readonly prisma: MessengerPrismaService,
    config: MessengerConfig,
  ) {
    super();
    this.publisher = new PaymentProfileConfirmPublisher(config.rabbitUrl);
  }
  onModuleInit(): void {
    this.wake();
  }
  wake(): void {
    if (this.stopped) return;
    this.requested = true;
    if (!this.running) this.schedule(Math.max(Date.now(), this.retryAt));
  }
  private schedule(at: number): void {
    if (this.stopped || (this.timer && this.scheduledAt <= at)) return;
    if (this.timer) clearTimeout(this.timer);
    this.scheduledAt = at;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.running = this.drain().finally(() => {
          this.running = null;
          this.schedule(
            this.retryAt > Date.now()
              ? this.retryAt
              : Date.now() + (this.requested ? OUTBOX_CONTINUE_MS : BACKGROUND_IDLE_MS),
          );
        });
      },
      Math.max(0, at - Date.now()),
    );
    this.timer.unref();
  }
  private pause(): void {
    this.failures = Math.min(7, this.failures + 1);
    this.retryAt =
      Date.now() + Math.min(BACKGROUND_IDLE_MS, BACKGROUND_RETRY_MS * 2 ** (this.failures - 1));
  }
  private async drain(): Promise<void> {
    try {
      for (let count = 0; count < OUTBOX_DRAIN_LIMIT && !this.stopped; count++) {
        this.requested = false;
        if (!(await this.deliver())) return;
      }
      if (!this.stopped) this.requested = true;
    } catch {
      this.pause();
      this.logger.warn({ event: 'messenger.outbox.storage', code: 'STORAGE_UNAVAILABLE' });
    }
  }
  private async deliver(): Promise<boolean> {
    const lease = randomUUID();
    const [row] = await this.prisma.$queryRaw<Claimed[]>`
      UPDATE "MessageOutbox" SET
        "failedAt"=CASE WHEN "attempts">=8 THEN clock_timestamp() ELSE NULL END,
        "lastErrorCode"=CASE WHEN "attempts">=8 THEN 'RETRY_EXHAUSTED' ELSE "lastErrorCode" END,
        "attempts"=LEAST("attempts"+1,8),
        "leaseOwner"=CASE WHEN "attempts">=8 THEN NULL ELSE ${lease}::uuid END,
        "leaseUntil"=CASE WHEN "attempts">=8 THEN NULL ELSE clock_timestamp()+interval '30 seconds' END
      WHERE "id" IN (SELECT "id" FROM "MessageOutbox" WHERE "failedAt" IS NULL AND "availableAt"<=clock_timestamp()
        AND ("leaseUntil" IS NULL OR "leaseUntil"<=clock_timestamp()) ORDER BY "availableAt","id" FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING "id","payload","attempts","failedAt"
    `;
    if (!row) return this.requested;
    if (row.failedAt) {
      this.logger.warn({ event: 'messenger.outbox.failed', eventId: row.id });
      return true;
    }
    if (this.stopped) return false;
    const event = parseMessengerMessageCreated(row.payload);
    if (!event || event.eventId !== row.id) {
      await this.fail({ row, lease, code: 'INVALID_EVENT', terminal: true });
      return true;
    }
    try {
      await this.publisher.publish({
        routingKey: MESSENGER_MESSAGE_CREATED,
        messageId: row.id,
        content: Buffer.from(JSON.stringify(event)),
        mandatory: false,
      });
    } catch {
      this.pause();
      await this.fail({ row, lease, code: 'PUBLISH_FAILED', terminal: row.attempts >= 8 });
      return false;
    }
    await this.prisma
      .$executeRaw`DELETE FROM "MessageOutbox" WHERE "id"=${row.id}::uuid AND "leaseOwner"=${lease}::uuid AND "leaseUntil">clock_timestamp()`;
    this.failures = 0;
    this.retryAt = 0;
    return true;
  }
  private async fail(input: {
    row: Claimed;
    lease: string;
    code: string;
    terminal: boolean;
  }): Promise<void> {
    const delay = Math.min(BACKGROUND_IDLE_MS, BACKGROUND_RETRY_MS * 2 ** (input.row.attempts - 1));
    await this.prisma.$executeRaw`UPDATE "MessageOutbox" SET "leaseOwner"=NULL,"leaseUntil"=NULL,
      "failedAt"=CASE WHEN ${input.terminal} THEN clock_timestamp() ELSE NULL END,
      "availableAt"=clock_timestamp()+${delay}*interval '1 millisecond',"lastErrorCode"=${input.code}
      WHERE "id"=${input.row.id}::uuid AND "leaseOwner"=${input.lease}::uuid AND "leaseUntil">clock_timestamp()`;
    this.logger.warn({
      event: input.terminal ? 'messenger.outbox.failed' : 'messenger.outbox.retry',
      eventId: input.row.id,
      code: input.code,
    });
  }
  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
    await this.publisher.close();
  }
}
