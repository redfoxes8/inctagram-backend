import { Module } from '@nestjs/common';
import { MessengerPrismaService } from '../../core/prisma/prisma.service';
import { MessengerRepository } from './domain/messenger.repository';
import { PrismaMessengerRepository } from './infrastructure/messenger.repository';
import { MessengerService } from './application/messenger.service';
import { MessengerOutboxWake } from './application/messenger-outbox-wake';
import { MessengerOutboxRelay } from './infrastructure/messenger-outbox.relay';
import { MessengerController } from './api/messenger.controller';
@Module({
  controllers: [MessengerController],
  providers: [
    MessengerPrismaService,
    MessengerService,
    MessengerOutboxRelay,
    { provide: MessengerRepository, useClass: PrismaMessengerRepository },
    { provide: MessengerOutboxWake, useExisting: MessengerOutboxRelay },
  ],
})
export class MessengerModule {}
