import { Injectable, Inject } from '@nestjs/common';
import {
  WebSocketGateway,
  SubscribeMessage,
  ConnectedSocket,
  MessageBody,
  type OnGatewayInit,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
} from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { isUUID } from 'class-validator';
import { GatewayConfig } from '../../../core/gateway.config';
import { IJwtService } from '../../auth/application/interfaces/jwt.service.interface';
import {
  UserAccessCheck,
  type UserAccessCredential,
} from '../../sessions/application/user-access-check';
import { DomainException, DomainExceptionCode } from '../../../../../../libs/common/src';
import type { MessengerMessageCreated } from '../../../../../../libs/contracts/src/events/messenger-message-created.event';
import type { MessengerConversation } from '../../../../../../libs/contracts/src/generated/inctagram/messenger/v1/messenger';
import { MessengerGrpcClient } from '../infrastructure/messenger-grpc.client';
import { MessengerPeerQuery, type MessengerPeer } from '../infrastructure/messenger-peer.query';

type Access = UserAccessCredential & { sessionId: string };
type Ack = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } };
const ERROR_CODES: Partial<Record<DomainExceptionCode, string>> = {
  [DomainExceptionCode.BadRequest]: 'BAD_REQUEST',
  [DomainExceptionCode.Unauthorized]: 'UNAUTHORIZED',
  [DomainExceptionCode.Forbidden]: 'FORBIDDEN',
  [DomainExceptionCode.NotFound]: 'NOT_FOUND',
  [DomainExceptionCode.Conflict]: 'CONFLICT',
  [DomainExceptionCode.ServiceUnavailable]: 'SERVICE_UNAVAILABLE',
};
function invalid(): never {
  throw new DomainException({
    code: DomainExceptionCode.BadRequest,
    message: 'Invalid Messenger request',
  });
}
function body(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  return input as Record<string, unknown>;
}
function string(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) invalid();
  return value;
}
function optionalString(value: unknown): string | undefined {
  return value === undefined ? undefined : string(value);
}
function room(userId: string): string {
  return `messenger:user:${userId}`;
}
function conversationView(input: { conversation: MessengerConversation; peer: MessengerPeer }): {
  id: string;
  peer: MessengerPeer;
  lastSeq: string;
  lastActivityAt: string;
  lastMessage: MessengerConversation['lastMessage'] | null;
} {
  const { conversation, peer } = input;
  return {
    id: conversation.id,
    peer,
    lastSeq: conversation.lastSeq,
    lastActivityAt: conversation.lastActivityAt,
    lastMessage: conversation.lastMessage ?? null,
  };
}

@Injectable()
@WebSocketGateway({ namespace: '/messenger', path: '/socket.io', transports: ['websocket'] })
export class MessengerGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  private namespace: Namespace | undefined;
  private ready = false;
  private readonly principals = new WeakMap<Socket, Access>();
  private readonly timers = new WeakMap<Socket, ReturnType<typeof setTimeout>>();
  constructor(
    private readonly config: GatewayConfig,
    @Inject(IJwtService) private readonly jwt: IJwtService,
    private readonly access: UserAccessCheck,
    private readonly grpc: MessengerGrpcClient,
    private readonly peers: MessengerPeerQuery,
  ) {}
  afterInit(server: Namespace): void {
    this.namespace = server;
    server.use((socket, next) => {
      void this.authenticate(socket).then(
        () => next(),
        () =>
          next(
            Object.assign(new Error('Unauthorized'), {
              data: { code: this.ready ? 'UNAUTHORIZED' : 'SERVICE_UNAVAILABLE' },
            }),
          ),
      );
    });
  }
  private async authenticate(socket: Socket): Promise<void> {
    if (
      !this.ready ||
      !this.config.notificationWsAllowedOrigins.includes(socket.handshake.headers.origin ?? '')
    )
      throw new Error('Messenger unavailable');
    const token: unknown = socket.handshake.auth.accessToken;
    if (typeof token !== 'string') throw new Error('Unauthorized');
    const payload = this.jwt.verifyAccessToken(token);
    const session = await this.access.verify(payload);
    this.principals.set(socket, {
      userId: payload.userId,
      deviceId: payload.deviceId,
      exp: payload.exp,
      sessionId: session.sessionId,
    });
  }
  async handleConnection(socket: Socket): Promise<void> {
    const principal = this.principals.get(socket);
    if (!principal || !this.ready) {
      socket.disconnect(false);
      return;
    }
    await socket.join(room(principal.userId));
    if (!this.ready || !socket.connected) {
      socket.disconnect(false);
      return;
    }
    const timer = setTimeout(
      () => socket.disconnect(false),
      Math.min(2147483647, Math.max(0, principal.exp * 1000 - Date.now())),
    );
    timer.unref();
    this.timers.set(socket, timer);
    socket.emit('messenger.ready', {});
  }
  handleDisconnect(socket: Socket): void {
    const timer = this.timers.get(socket);
    if (timer) clearTimeout(timer);
    this.timers.delete(socket);
    this.principals.delete(socket);
  }
  setReady(ready: boolean): void {
    this.ready = ready;
    if (!ready)
      for (const socket of this.namespace?.sockets.values() ?? []) socket.disconnect(false);
  }
  private async verify(socket: Socket): Promise<Access> {
    const principal = this.principals.get(socket);
    try {
      if (!principal || !this.ready || !socket.connected)
        throw new DomainException({
          code: DomainExceptionCode.Unauthorized,
          message: 'Unauthorized',
        });
      const session = await this.access.verify(principal);
      if (session.sessionId !== principal.sessionId || !socket.connected)
        throw new DomainException({
          code: DomainExceptionCode.Unauthorized,
          message: 'Unauthorized',
        });
      return principal;
    } catch (error: unknown) {
      socket.disconnect(false);
      throw error;
    }
  }
  private async respond(
    socket: Socket,
    action: (actorId: string) => Promise<unknown>,
  ): Promise<Ack> {
    try {
      const principal = await this.verify(socket);
      return { ok: true, data: await action(principal.userId) };
    } catch (error: unknown) {
      if (error instanceof DomainException)
        return {
          ok: false,
          error: {
            code: ERROR_CODES[error.code] ?? 'SERVICE_UNAVAILABLE',
            message: ERROR_CODES[error.code] ? error.message : 'Messenger unavailable',
          },
        };
      return {
        ok: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Messenger unavailable' },
      };
    }
  }
  private async activePeer(peerUserId: string): Promise<MessengerPeer> {
    const peer = await this.peers.findActive(peerUserId);
    if (!peer)
      throw new DomainException({
        code: DomainExceptionCode.Forbidden,
        message: 'Peer unavailable',
      });
    return peer;
  }
  @SubscribeMessage('messenger.conversation.open')
  open(@ConnectedSocket() socket: Socket, @MessageBody() input: unknown): Promise<Ack> {
    return this.respond(socket, async (actorId) => {
      const peerUserId = string(body(input).peerUserId);
      if (peerUserId === actorId) invalid();
      const peer = await this.activePeer(peerUserId);
      const result = await this.grpc.request(() =>
        this.grpc.service.openConversation({ actorId, peerUserId }),
      );
      return { conversation: conversationView({ conversation: result, peer }) };
    });
  }
  @SubscribeMessage('messenger.conversations.list')
  list(@ConnectedSocket() socket: Socket, @MessageBody() input: unknown): Promise<Ack> {
    return this.respond(socket, async (actorId) => {
      const data = body(input);
      const pageSize = data.pageSize === undefined ? 20 : data.pageSize;
      if (
        typeof pageSize !== 'number' ||
        !Number.isInteger(pageSize) ||
        pageSize < 1 ||
        pageSize > 50
      )
        invalid();
      const cursor = optionalString(data.cursor ?? undefined);
      const result = await this.grpc.request(() =>
        this.grpc.service.listConversations({ actorId, pageSize, cursor }),
      );
      const items = result.items ?? [];
      const peers = await this.peers.findByUserIds(
        items.map((conversation) => conversation.peerUserId),
      );
      return {
        items: items.map((conversation) =>
          conversationView({ conversation, peer: peers.get(conversation.peerUserId)! }),
        ),
        nextCursor: result.nextCursor ?? null,
      };
    });
  }
  @SubscribeMessage('messenger.message.send')
  send(@ConnectedSocket() socket: Socket, @MessageBody() input: unknown): Promise<Ack> {
    return this.respond(socket, async (actorId) => {
      const data = body(input);
      const peerUserId = string(data.peerUserId),
        conversationId = string(data.conversationId),
        clientMessageId = string(data.clientMessageId),
        text = string(data.text);
      if (!isUUID(conversationId) || !isUUID(clientMessageId) || Array.from(text).length > 2000)
        invalid();
      await this.activePeer(peerUserId);
      const message = await this.grpc.request(() =>
        this.grpc.service.sendMessage({
          actorId,
          peerUserId,
          conversationId,
          clientMessageId,
          text,
        }),
      );
      return { message };
    });
  }
  @SubscribeMessage('messenger.messages.list')
  history(@ConnectedSocket() socket: Socket, @MessageBody() input: unknown): Promise<Ack> {
    return this.respond(socket, async (actorId) => {
      const data = body(input);
      const conversationId = string(data.conversationId);
      const pageSize = data.pageSize === undefined ? 20 : data.pageSize;
      if (
        !isUUID(conversationId) ||
        typeof pageSize !== 'number' ||
        !Number.isInteger(pageSize) ||
        pageSize < 1 ||
        pageSize > 50
      )
        invalid();
      const result = await this.grpc.request(() =>
        this.grpc.service.listMessages({
          actorId,
          conversationId,
          pageSize,
          beforeSeq: optionalString(data.beforeSeq),
          afterSeq: optionalString(data.afterSeq),
          throughSeq: optionalString(data.throughSeq),
        }),
      );
      return {
        ...result,
        items: result.items ?? [],
        nextBeforeSeq: result.nextBeforeSeq ?? null,
        nextAfterSeq: result.nextAfterSeq ?? null,
      };
    });
  }
  async deliver(event: MessengerMessageCreated): Promise<void> {
    const checks = new Map<string, Promise<boolean>>();
    for (const userId of [event.senderId, event.recipientId]) {
      const sockets = this.namespace?.adapter.rooms.get(room(userId));
      for (const id of [...(sockets ?? [])]) {
        const socket = this.namespace?.sockets.get(id);
        const principal = socket && this.principals.get(socket);
        if (!socket || !principal || principal.userId !== userId) continue;
        const key = JSON.stringify(principal);
        let check = checks.get(key);
        if (!check) {
          check = this.verify(socket).then(
            () => true,
            () => false,
          );
          checks.set(key, check);
        }
        if ((await check) && socket.connected && this.ready)
          socket.emit('messenger.message.created', {
            eventId: event.eventId,
            conversationId: event.conversationId,
            message: event.message,
          });
        else socket.disconnect(false);
      }
    }
  }
  async revoke(input: { userId: string; sessionIds: string[] }): Promise<void> {
    for (const socket of this.namespace?.sockets.values() ?? []) {
      const principal = this.principals.get(socket);
      if (principal?.userId !== input.userId) continue;
      if (input.sessionIds.includes(principal.sessionId)) socket.disconnect(false);
      else await this.verify(socket).catch(() => undefined);
    }
  }
}
