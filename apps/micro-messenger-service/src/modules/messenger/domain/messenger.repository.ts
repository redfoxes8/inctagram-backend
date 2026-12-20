import type {
  OpenConversationRequest,
  MessengerConversation,
  SendMessageRequest,
  MessengerMessage,
  ListMessagesResponse,
  ListMessagesRequest,
} from '../../../../../../libs/contracts/src/generated/inctagram/messenger/v1/messenger';

export type ConversationPosition = { lastActivityAt: Date; id: string };
export type ConversationPage = {
  actorId: string;
  pageSize: number;
  after?: ConversationPosition;
};

export abstract class MessengerRepository {
  abstract open(input: OpenConversationRequest): Promise<MessengerConversation>;
  abstract send(
    input: SendMessageRequest,
  ): Promise<{ message: MessengerMessage; created: boolean }>;
  abstract history(input: ListMessagesRequest): Promise<ListMessagesResponse>;
  abstract list(input: ConversationPage): Promise<MessengerConversation[]>;
}
