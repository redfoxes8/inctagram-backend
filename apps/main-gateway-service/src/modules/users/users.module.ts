import {
  ExportPaymentUserProfilesHandler,
  IPaymentProfileExportQueryRepository,
} from './application/queries/export-payment-user-profiles.query';
import { PaymentProfileExportQueryRepository } from './infrastructure/payment-profile-export.query-repository';
import { Module } from '@nestjs/common';
import { IUsersRepository } from './domain/interfaces/users.repository.interface';
import { PrismaUsersRepository } from './infrastructure/users.repository';
import { IPasswordService } from './application/interfaces/password.service.interface';
import { BcryptService } from './infrastructure/password.service';
import { IUsersQueryRepository } from './domain/interfaces/users.query-repository.interface';
import { PrismaUsersQueryRepository } from './infrastructure/users.query-repository';
import { CheckUsernameHandler } from './application/queries/check-username.query';
import { GetMeHandler } from './application/queries/get-me.query';
import { SearchProfilesHandler } from './application/queries/search-profiles.query';
import { CqrsModule } from '@nestjs/cqrs';
import { UsersController } from './api/rest/users.controller';
import { ProfileController } from './api/rest/profile.controller';
import { CountUsersHandler } from './application/queries/count-users.query';
import { GetProfileHandler } from './application/queries/get-profile.query';
import { IProfileRepository } from './domain/interfaces/user-profile.repository.interface';
import { ProfileRepository } from './infrastructure/profile.repository';
import { IProfileQueryRepository } from './domain/interfaces/user-profile.query-repository.interface';
import { ProfileQueryRepository } from './infrastructure/profile.query-repository';
import { PostGrpcClientModule } from '../posts/infrastructure/post-grpc-client.module';
import { FileGrpcClientModule } from '../files/infrastructure/file-grpc-client.module';
import { ScheduleModule } from '@nestjs/schedule';
import { GetAvatarUploadUrlHandler } from './application/commands/get-avatar-upload-url.command';
import { ConfirmAvatarHandler } from './application/commands/confirm-avatar.command';
import { DeleteAvatarHandler } from './application/commands/delete-avatar.command';
import { AvatarOutboxRelayCron } from './infrastructure/outbox/avatar-outbox-relay.cron';
import { IPostGrpcAdapter } from '../posts/infrastructure/interfaces/post-grpc-adapter.interface';
import { PostGrpcAdapter } from '../posts/infrastructure/post-grpc.adapter';
import { UpdateProfileUseCase } from './application/use-cases/update-profile.use-case';
import { UpdateAccountTypeHandler } from './application/commands/update-account-type.command';
import { GetUserByIdGrpcHandler } from './application/queries/get-user-by-id-grpc.query';
import { GetNotificationRecipientContextHandler } from './application/queries/get-notification-recipient-context.query';
import { UserGrpcController } from './api/grpc/user.grpc.controller';
import { UserStateAuditModule } from './user-state-audit.module';
import { FollowController } from './api/rest/follow.controller';
import { SetFollowHandler } from './application/commands/set-follow.command';
import { GetFollowPageHandler } from './application/queries/get-follow-page.query';
import { FollowRepository } from './domain/interfaces/follow.repository';
import { PrismaFollowRepository } from './infrastructure/follow.repository';

const adapters = [
  {
    provide: IPostGrpcAdapter,
    useClass: PostGrpcAdapter,
  },
];

const handlers = [
  ExportPaymentUserProfilesHandler,
  GetAvatarUploadUrlHandler,
  ConfirmAvatarHandler,
  DeleteAvatarHandler,
  CheckUsernameHandler,
  SearchProfilesHandler,
  SetFollowHandler,
  GetFollowPageHandler,
  GetMeHandler,
  CountUsersHandler,
  GetProfileHandler,
  UpdateAccountTypeHandler,
  GetUserByIdGrpcHandler,
  GetNotificationRecipientContextHandler,
];

const repositories = [
  { provide: IPaymentProfileExportQueryRepository, useClass: PaymentProfileExportQueryRepository },
  { provide: IUsersRepository, useClass: PrismaUsersRepository },
  { provide: IUsersQueryRepository, useClass: PrismaUsersQueryRepository },
  { provide: IProfileRepository, useClass: ProfileRepository },
  { provide: IProfileQueryRepository, useClass: ProfileQueryRepository },
  { provide: FollowRepository, useClass: PrismaFollowRepository },
];

@Module({
  imports: [
    CqrsModule,
    PostGrpcClientModule,
    FileGrpcClientModule,
    ScheduleModule,
    UserStateAuditModule,
  ],
  controllers: [UsersController, ProfileController, FollowController, UserGrpcController],
  providers: [
    UpdateProfileUseCase,
    AvatarOutboxRelayCron,
    { provide: IPasswordService, useClass: BcryptService },
    ...adapters,
    ...handlers,
    ...repositories,
  ],
  exports: [
    UserStateAuditModule,
    IUsersRepository,
    IUsersQueryRepository,
    IProfileRepository,
    IProfileQueryRepository,
    FollowRepository,
    IPasswordService,
  ],
})
export class UsersModule {}
