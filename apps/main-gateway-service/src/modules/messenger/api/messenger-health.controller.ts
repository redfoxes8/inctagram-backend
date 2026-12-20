import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiDomainError } from '../../../../../../libs/common/src';
import { JwtGuard } from '../../../common/guards/jwt-auth.guard';
import { MessengerGrpcClient } from '../infrastructure/messenger-grpc.client';

@ApiTags('Messenger')
@ApiBearerAuth()
@UseGuards(JwtGuard)
@Controller('messenger')
export class MessengerHealthController {
  constructor(private readonly messenger: MessengerGrpcClient) {}

  @Get('health')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Check the internal Messenger gRPC connection' })
  @ApiOkResponse({
    schema: {
      type: 'object',
      required: ['status'],
      properties: { status: { type: 'string', enum: ['ok'] } },
    },
  })
  @ApiDomainError(401, 'Unauthorized', 'Unauthorized')
  @ApiDomainError(503, 'Messenger unavailable', 'Messenger unavailable')
  async health(): Promise<{ status: 'ok' }> {
    await this.messenger.checkHealth();
    return { status: 'ok' };
  }
}
