import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { COMMON_RABBITMQ_EXCHANGE } from '../../../core/gateway-rabbitmq.constants';
import {
  MESSENGER_MESSAGE_CREATED,
  parseMessengerMessageCreated,
} from '../../../../../../libs/contracts/src/events/messenger-message-created.event';
import {
  USER_ACCESS_REVOKED_ROUTING_KEY,
  USER_ACCESS_REVOKED_EVENT_TYPE,
} from '../../../../../../libs/contracts/src/user-access-revoked';
import { MessengerGateway } from '../api/messenger.gateway';

const SUBSCRIPTION_RETRY_MS = 5000;

type LiveMessage = { fields: { routingKey: string }; content: Buffer };

@Injectable()
export class MessengerLiveConsumer implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(MessengerLiveConsumer.name);
  private channel: ReturnType<AmqpConnection['managedConnection']['createChannel']> | undefined;
  private generation = 0;
  private stopped = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private closing: Promise<void> = Promise.resolve();

  private readonly onBrokerDisconnect = (): void => {
    if (this.channel && !this.stopped) this.recover();
  };

  constructor(
    private readonly amqp: AmqpConnection,
    private readonly gateway: MessengerGateway,
  ) {}
  onApplicationBootstrap(): void {
    if (this.channel || this.retryTimer || this.stopped) return;
    this.amqp.managedConnection.on('disconnect', this.onBrokerDisconnect);
    this.subscribe();
  }

  private subscribe(): void {
    const generation = ++this.generation;
    const isCurrent = (): boolean => !this.stopped && generation === this.generation;
    const recover = (): void => {
      if (isCurrent()) this.recover();
    };
    this.channel = this.amqp.managedConnection.createChannel({
      setup: async (channel) => {
        channel.once('close', recover);
        channel.once('error', recover);
        try {
          if (!isCurrent()) {
            await channel.close();
            return;
          }
          await channel.assertExchange(COMMON_RABBITMQ_EXCHANGE, 'topic', { durable: true });
          const queue = await channel.assertQueue('', {
            exclusive: true,
            autoDelete: true,
            durable: false,
          });
          await channel.bindQueue(queue.queue, COMMON_RABBITMQ_EXCHANGE, MESSENGER_MESSAGE_CREATED);
          await channel.bindQueue(
            queue.queue,
            COMMON_RABBITMQ_EXCHANGE,
            USER_ACCESS_REVOKED_ROUTING_KEY,
          );
          await channel.prefetch(4);
          await channel.consume(queue.queue, (message: LiveMessage | null) => {
            if (!message) {
              recover();
              return;
            }
            if (!isCurrent()) return;
            void this.consume(message.fields.routingKey, message.content)
              .then(() => {
                if (isCurrent()) channel.ack(message);
              })
              .catch(() => {
                if (!isCurrent()) return;
                this.logger.warn({ event: 'messenger.live.failed' });
                try {
                  channel.nack(message, false, false);
                } catch {
                  /* disconnected */
                }
                recover();
              });
          });
          if (isCurrent()) this.gateway.setReady(true);
        } catch {
          recover();
        }
      },
    });
    this.channel.on('error', recover);
    this.channel.on('close', recover);
  }

  private recover(): void {
    // A broker cancellation or channel close can happen without a connection reconnect.
    // Invalidate callbacks from the old subscription before closing its wrapper.
    ++this.generation;
    this.gateway.setReady(false);
    const previous = this.channel;
    this.channel = undefined;
    this.closing = (previous?.close() ?? Promise.resolve()).catch(() => {
      this.logger.warn({ event: 'messenger.live.close.failed' });
    });
    this.retryTimer = setTimeout(() => {
      void this.closing.then(() => {
        this.retryTimer = undefined;
        if (!this.stopped) this.subscribe();
      });
    }, SUBSCRIPTION_RETRY_MS);
    this.retryTimer.unref();
  }

  private async consume(key: string, content: Buffer): Promise<void> {
    let input: unknown;
    try {
      input = JSON.parse(content.toString('utf8'));
    } catch {
      return;
    }
    if (key === MESSENGER_MESSAGE_CREATED) {
      const event = parseMessengerMessageCreated(input);
      if (event) await this.gateway.deliver(event);
      return;
    }
    if (!input || typeof input !== 'object') return;
    const event = input as Record<string, unknown>;
    if (
      key === USER_ACCESS_REVOKED_ROUTING_KEY &&
      event.version === 1 &&
      event.eventType === USER_ACCESS_REVOKED_EVENT_TYPE &&
      typeof event.userId === 'string' &&
      Array.isArray(event.sessionIds) &&
      event.sessionIds.every((id) => typeof id === 'string')
    ) {
      await this.gateway.revoke({ userId: event.userId, sessionIds: event.sessionIds });
    }
  }
  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    ++this.generation;
    clearTimeout(this.retryTimer);
    this.amqp.managedConnection.removeListener('disconnect', this.onBrokerDisconnect);
    this.gateway.setReady(false);
    await this.closing;
    await this.channel?.close();
  }
}
