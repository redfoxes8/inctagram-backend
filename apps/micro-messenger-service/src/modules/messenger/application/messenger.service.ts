import { Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DomainException, DomainExceptionCode } from '../../../../../../libs/common/src';
import type {
  OpenConversationRequest,
  MessengerConversation,
  SendMessageRequest,
  MessengerMessage,
  ListMessagesResponse,
  ListMessagesRequest,
  ListConversationsRequest,
  ListConversationsResponse,
} from '../../../../../../libs/contracts/src/generated/inctagram/messenger/v1/messenger';
import { MessengerRepository, type ConversationPosition } from '../domain/messenger.repository';
import { MessengerOutboxWake } from './messenger-outbox-wake';

function validUserId(value: string): boolean {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 256 &&
    !value.includes('\0')
  );
}
function validSeq(value: string | undefined): boolean {
  return (
    value === undefined ||
    (/^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n)
  );
}
function invalid(): never {
  throw new DomainException({
    code: DomainExceptionCode.BadRequest,
    message: 'Invalid Messenger request',
  });
}

function decodeCursor(input: { cursor: string; actorId: string }): ConversationPosition {
  try {
    if (input.cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(input.cursor)) invalid();
    const decoded = Buffer.from(input.cursor, 'base64url');
    if (decoded.toString('base64url') !== input.cursor) invalid();
    const value: unknown = JSON.parse(decoded.toString('utf8'));
    if (!value || typeof value !== 'object') invalid();
    const position = value as Record<string, unknown>;
    if (
      position.version !== 1 ||
      position.actorId !== input.actorId ||
      typeof position.id !== 'string' ||
      !isUUID(position.id) ||
      typeof position.lastActivityAt !== 'string' ||
      !/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(position.lastActivityAt)
    )
      invalid();
    const lastActivityAt = new Date(position.lastActivityAt);
    if (lastActivityAt.toISOString() !== position.lastActivityAt) invalid();
    return { id: position.id, lastActivityAt };
  } catch {
    invalid();
  }
}
@Injectable()
export class MessengerService {
  constructor(
    private readonly repository: MessengerRepository,
    private readonly relay: MessengerOutboxWake,
  ) {}
  open(input: OpenConversationRequest): Promise<MessengerConversation> {
    if (
      !validUserId(input.actorId) ||
      !validUserId(input.peerUserId) ||
      input.actorId === input.peerUserId
    )
      invalid();
    return this.repository.open(input);
  }
  async send(input: SendMessageRequest): Promise<MessengerMessage> {
    if (
      !validUserId(input.actorId) ||
      !validUserId(input.peerUserId) ||
      !isUUID(input.conversationId) ||
      !isUUID(input.clientMessageId) ||
      typeof input.text !== 'string' ||
      !input.text.trim() ||
      Array.from(input.text).length > 2000 ||
      input.text.includes('\0') ||
      /[\uD800-\uDFFF]/u.test(input.text)
    )
      invalid();
    const result = await this.repository.send(input);
    if (result.created) this.relay.wake();
    return result.message;
  }
  history(input: ListMessagesRequest): Promise<ListMessagesResponse> {
    const pageSize = input.pageSize || 20;
    if (
      !validUserId(input.actorId) ||
      !isUUID(input.conversationId) ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 50 ||
      !validSeq(input.beforeSeq) ||
      !validSeq(input.afterSeq) ||
      !validSeq(input.throughSeq) ||
      (input.beforeSeq !== undefined && input.afterSeq !== undefined) ||
      (input.throughSeq !== undefined && input.afterSeq === undefined) ||
      input.beforeSeq === '0'
    )
      invalid();
    return this.repository.history({ ...input, pageSize });
  }

  async list(input: ListConversationsRequest): Promise<ListConversationsResponse> {
    const pageSize = input.pageSize || 20;
    if (!validUserId(input.actorId) || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50)
      invalid();
    const after =
      input.cursor === undefined
        ? undefined
        : decodeCursor({ cursor: input.cursor, actorId: input.actorId });
    const rows = await this.repository.list({ actorId: input.actorId, pageSize, after });
    const items = rows.slice(0, pageSize);
    const last = items.at(-1);
    const nextCursor =
      rows.length > pageSize && last
        ? Buffer.from(
            JSON.stringify({
              version: 1,
              actorId: input.actorId,
              lastActivityAt: last.lastActivityAt,
              id: last.id,
            }),
          ).toString('base64url')
        : undefined;
    return { items, nextCursor };
  }
}
