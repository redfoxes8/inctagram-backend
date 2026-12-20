import { Controller, UseInterceptors } from '@nestjs/common';
import {
  MessengerServiceControllerMethods,
  type MessengerServiceController,
  type OpenConversationRequest,
  type MessengerConversation,
  type SendMessageRequest,
  type MessengerMessage,
  type ListMessagesRequest,
  type ListMessagesResponse,
  type ListConversationsRequest,
  type ListConversationsResponse,
  type MessengerHealthResponse,
} from '../../../../../../libs/contracts/src/generated/inctagram/messenger/v1/messenger';
import { GrpcExceptionInterceptor } from '../../../../../../libs/common/src/exceptions/grpc-exception.interceptor';
import { MessengerService } from '../application/messenger.service';

@Controller()
@MessengerServiceControllerMethods()
@UseInterceptors(GrpcExceptionInterceptor)
export class MessengerController implements MessengerServiceController {
  constructor(private readonly messenger: MessengerService) {}
  openConversation(input: OpenConversationRequest): Promise<MessengerConversation> {
    return this.messenger.open(input);
  }
  sendMessage(input: SendMessageRequest): Promise<MessengerMessage> {
    return this.messenger.send(input);
  }
  listMessages(input: ListMessagesRequest): Promise<ListMessagesResponse> {
    return this.messenger.history(input);
  }
  listConversations(input: ListConversationsRequest): Promise<ListConversationsResponse> {
    return this.messenger.list(input);
  }
  health(): MessengerHealthResponse {
    return { status: 'ok' };
  }
}
