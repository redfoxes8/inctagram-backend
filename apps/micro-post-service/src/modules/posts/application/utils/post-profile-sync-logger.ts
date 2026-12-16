import { Logger } from '@nestjs/common';
import { hostname } from 'node:os';

const REPLICA = hostname();

export class PostProfileSyncLogger {
  private readonly logger: Logger;
  private readonly lastLoggedAt = new Map<string, number>();

  constructor(context: string) {
    this.logger = new Logger(context);
  }

  log(event: string, fields: Record<string, unknown> = {}): void {
    this.logger.log({ event, replica: REPLICA, ...fields });
  }

  wait(reason: string, fields: Record<string, unknown> = {}): void {
    if (this.shouldLog(`wait:${reason}`, 60 * 60 * 1000)) {
      this.log('post.profile.bootstrap.wait', { reason, ...fields });
    }
  }

  warn(event: string, reason: string, fields: Record<string, unknown> = {}): void {
    if (this.shouldLog(`${event}:${reason}`, 5 * 60 * 1000)) {
      this.logger.warn({ event, replica: REPLICA, reason, ...fields });
    }
  }

  private shouldLog(key: string, intervalMs: number): boolean {
    const now = Date.now();
    const previous = this.lastLoggedAt.get(key);
    if (previous !== undefined && now >= previous && now - previous < intervalMs) return false;
    this.lastLoggedAt.set(key, now);
    return true;
  }
}
