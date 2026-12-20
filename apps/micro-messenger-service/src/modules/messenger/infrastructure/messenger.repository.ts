import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DomainException, DomainExceptionCode } from '../../../../../../libs/common/src';
import type {
  OpenConversationRequest,
  MessengerConversation,
  SendMessageRequest,
  MessengerMessage,
  ListMessagesRequest,
  ListMessagesResponse,
} from '../../../../../../libs/contracts/src/generated/inctagram/messenger/v1/messenger';
import type { MessengerMessageCreated } from '../../../../../../libs/contracts/src/events/messenger-message-created.event';
import { MessengerPrismaService } from '../../../core/prisma/prisma.service';
import { Prisma, type Conversation, type Message } from '../../../core/prisma/client';
import { MessengerRepository, type ConversationPage } from '../domain/messenger.repository';

type ConversationRow = Conversation & { lastMessage: MessengerMessage | null };
const LAST_MESSAGE = Prisma.sql`CASE WHEN message."id" IS NULL THEN NULL ELSE jsonb_build_object(
  'id', message."id", 'conversationId', message."conversationId", 'senderId', message."senderId",
  'clientMessageId', message."clientMessageId", 'seq', message."seq"::text,
  'text', message."text", 'createdAt', message."createdAt"
) END AS "lastMessage"`;

function conversationView(input: {
  row: ConversationRow;
  peerUserId: string;
}): MessengerConversation {
  const { row, peerUserId } = input;
  return {
    id: row.id,
    peerUserId,
    lastSeq: row.lastSeq.toString(),
    lastActivityAt: row.lastActivityAt.toISOString(),
    lastMessage: row.lastMessage
      ? { ...row.lastMessage, createdAt: new Date(row.lastMessage.createdAt).toISOString() }
      : undefined,
  };
}

function messageView(row: Message): MessengerMessage {
  return {
    id: row.id,
    conversationId: row.conversationId,
    senderId: row.senderId,
    clientMessageId: row.clientMessageId,
    seq: row.seq.toString(),
    text: row.text,
    createdAt: row.createdAt.toISOString(),
  };
}
function notFound(): never {
  throw new DomainException({
    code: DomainExceptionCode.NotFound,
    message: 'Conversation not found',
  });
}
@Injectable()
export class PrismaMessengerRepository extends MessengerRepository {
  constructor(private readonly prisma: MessengerPrismaService) {
    super();
  }
  async open(input: OpenConversationRequest): Promise<MessengerConversation> {
    const [participantAId, participantBId] = [input.actorId, input.peerUserId].sort(
      (first, second) => Buffer.compare(Buffer.from(first), Buffer.from(second)),
    );
    const inserted = await this.prisma.$queryRaw<Conversation[]>`
      INSERT INTO "Conversation" ("id","participantAId","participantBId") VALUES (${randomUUID()}::uuid,${participantAId},${participantBId})
      ON CONFLICT ("participantAId","participantBId") DO NOTHING RETURNING *
    `;
    const row = inserted[0];
    if (row) {
      return {
        id: row.id,
        peerUserId: input.peerUserId,
        lastSeq: '0',
        lastActivityAt: row.lastActivityAt.toISOString(),
      };
    }
    const [existing] = await this.prisma.$queryRaw<ConversationRow[]>`
      SELECT conversation.*, ${LAST_MESSAGE}
      FROM "Conversation" conversation LEFT JOIN "Message" message
      ON message."conversationId" = conversation."id" AND message."seq" = conversation."lastSeq"
      WHERE conversation."participantAId"=${participantAId} AND conversation."participantBId"=${participantBId}
    `;
    if (!existing) notFound();
    return conversationView({ row: existing, peerUserId: input.peerUserId });
  }

  async list(input: ConversationPage): Promise<MessengerConversation[]> {
    const after = input.after
      ? Prisma.sql`AND ("lastActivityAt", "id") < (${input.after.lastActivityAt}::timestamptz, ${input.after.id}::uuid)`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<ConversationRow[]>`
      SELECT conversation.*, ${LAST_MESSAGE}
      FROM (
        SELECT * FROM "Conversation"
        WHERE ("participantAId" = ${input.actorId} OR "participantBId" = ${input.actorId}) AND "lastSeq" > 0
        ${after}
        ORDER BY "lastActivityAt" DESC, "id" DESC
        LIMIT ${input.pageSize + 1}
      ) conversation
      LEFT JOIN "Message" message ON message."conversationId" = conversation."id"
        AND message."seq" = conversation."lastSeq"
      ORDER BY conversation."lastActivityAt" DESC, conversation."id" DESC
    `;
    return rows.map((row) =>
      conversationView({
        row,
        peerUserId: row.participantAId === input.actorId ? row.participantBId : row.participantAId,
      }),
    );
  }
  async send(input: SendMessageRequest): Promise<{ message: MessengerMessage; created: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<
        Conversation[]
      >`SELECT * FROM "Conversation" WHERE "id"=${input.conversationId}::uuid AND
        (("participantAId"=${input.actorId} AND "participantBId"=${input.peerUserId}) OR ("participantBId"=${input.actorId} AND "participantAId"=${input.peerUserId})) FOR UPDATE`;
      if (!row) notFound();
      const existing = await tx.message.findUnique({
        where: {
          conversationId_senderId_clientMessageId: {
            conversationId: row.id,
            senderId: input.actorId,
            clientMessageId: input.clientMessageId,
          },
        },
      });
      if (existing) {
        if (existing.text !== input.text)
          throw new DomainException({
            code: DomainExceptionCode.Conflict,
            message: 'Message key already used',
          });
        return { message: messageView(existing), created: false };
      }
      const [created] = await tx.$queryRaw<Message[]>`
        INSERT INTO "Message" ("id","conversationId","senderId","clientMessageId","seq","text","createdAt")
        VALUES (${randomUUID()}::uuid,${row.id}::uuid,${input.actorId},${input.clientMessageId}::uuid,${row.lastSeq + 1n},${input.text},clock_timestamp())
        RETURNING *
      `;
      await tx.conversation.update({
        where: { id: row.id },
        data: { lastSeq: created.seq, lastActivityAt: created.createdAt },
      });
      const message = messageView(created);
      const event: MessengerMessageCreated = {
        version: 1,
        eventId: randomUUID(),
        conversationId: row.id,
        senderId: input.actorId,
        recipientId: input.peerUserId,
        message,
      };
      await tx.messageOutbox.create({
        data: {
          id: event.eventId,
          messageId: message.id,
          payload: { ...event, message: { ...message } },
        },
      });
      return { message, created: true };
    });
  }
  async history(input: ListMessagesRequest): Promise<ListMessagesResponse> {
    const row = await this.prisma.conversation.findFirst({
      where: {
        id: input.conversationId,
        OR: [{ participantAId: input.actorId }, { participantBId: input.actorId }],
      },
    });
    if (!row) notFound();
    const forward = input.afterSeq !== undefined;
    const through = input.throughSeq === undefined ? row.lastSeq : BigInt(input.throughSeq);
    if (
      through > row.lastSeq ||
      (forward && BigInt(input.afterSeq!) > through) ||
      (input.beforeSeq !== undefined && BigInt(input.beforeSeq) > row.lastSeq + 1n)
    )
      throw new DomainException({
        code: DomainExceptionCode.BadRequest,
        message: 'Invalid history cursor',
      });
    const rows = await this.prisma.message.findMany({
      where: {
        conversationId: row.id,
        seq: {
          lte: through,
          ...(forward
            ? { gt: BigInt(input.afterSeq!) }
            : input.beforeSeq !== undefined
              ? { lt: BigInt(input.beforeSeq) }
              : {}),
        },
      },
      orderBy: { seq: forward ? 'asc' : 'desc' },
      take: input.pageSize + 1,
    });
    const more = rows.length > input.pageSize;
    const selected = rows.slice(0, input.pageSize);
    if (!forward) selected.reverse();
    return {
      items: selected.map(messageView),
      latestSeq: row.lastSeq.toString(),
      throughSeq: through.toString(),
      nextBeforeSeq: !forward && more ? selected[0]?.seq.toString() : undefined,
      nextAfterSeq: forward && more ? selected.at(-1)?.seq.toString() : undefined,
    };
  }
}
