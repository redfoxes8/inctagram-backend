import { Injectable, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { JwtGuard } from './jwt-auth.guard';

@Injectable()
export class OptionalJwtGuard extends JwtGuard {
  canActivate(context: ExecutionContext): ReturnType<JwtGuard['canActivate']> {
    const request = context.switchToHttp().getRequest<Request>();
    if (request.headers.authorization === undefined) return true;
    return super.canActivate(context);
  }
}
