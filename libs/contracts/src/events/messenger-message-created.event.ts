import type { MessengerMessage } from '../generated/inctagram/messenger/v1/messenger';

export const MESSENGER_MESSAGE_CREATED = 'messenger.message.created.v1';
export type MessengerMessageCreated = {
  version: 1;
  eventId: string;
  conversationId: string;
  senderId: string;
  recipientId: string;
  message: MessengerMessage;
};

export function parseMessengerMessageCreated(input: unknown): MessengerMessageCreated | null {
  if (!input || typeof input !== 'object') return null;
  const event = input as Partial<MessengerMessageCreated>;
  const message = event.message;
  if (
    event.version !== 1 ||
    typeof event.eventId !== 'string' ||
    typeof event.senderId !== 'string' ||
    typeof event.recipientId !== 'string' ||
    event.senderId === event.recipientId ||
    typeof event.conversationId !== 'string' ||
    !message ||
    message.conversationId !== event.conversationId ||
    message.senderId !== event.senderId ||
    typeof message.id !== 'string' ||
    typeof message.clientMessageId !== 'string' ||
    typeof message.seq !== 'string' ||
    !/^[1-9][0-9]*$/.test(message.seq) ||
    typeof message.text !== 'string' ||
    typeof message.createdAt !== 'string'
  )
    return null;
  return {
    version: 1,
    eventId: event.eventId,
    conversationId: event.conversationId,
    senderId: event.senderId,
    recipientId: event.recipientId,
    message: {
      id: message.id,
      conversationId: message.conversationId,
      senderId: message.senderId,
      clientMessageId: message.clientMessageId,
      seq: message.seq,
      text: message.text,
      createdAt: message.createdAt,
    },
  };
}
