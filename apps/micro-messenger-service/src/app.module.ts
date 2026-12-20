import { Module, Controller, Get } from '@nestjs/common';
import { MessengerConfigModule } from './core/messenger-config.module';
import { MessengerModule } from './modules/messenger/messenger.module';

@Controller('health')
class MessengerHealthController {
  @Get() health(): { status: string } {
    return { status: 'ok' };
  }
}
@Module({
  imports: [MessengerConfigModule, MessengerModule],
  controllers: [MessengerHealthController],
})
export class AppModule {}
