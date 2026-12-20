import { Global, Module } from '@nestjs/common';
import { CoreModule } from '../../../../libs/common/src/core.module';
import { MessengerConfig } from './messenger.config';

@Global()
@Module({ imports: [CoreModule], providers: [MessengerConfig], exports: [MessengerConfig] })
export class MessengerConfigModule {}
