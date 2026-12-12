import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { DomainException, DomainExceptionCode } from '../../../../../../../libs/common/src';
import { ITransactionManager } from '../../../../common/interfaces/transaction-manager.interface';
import {
  FollowRepository,
  type FollowCounts,
  type FollowPair,
} from '../../domain/interfaces/follow.repository';

type SetFollowResult = {
  isFollowing: boolean;
  actor: FollowCounts;
  target: FollowCounts;
};

export class SetFollowCommand {
  constructor(public readonly input: FollowPair & { isFollowing: boolean }) {}
}

@CommandHandler(SetFollowCommand)
export class SetFollowHandler implements ICommandHandler<SetFollowCommand, SetFollowResult> {
  constructor(
    private readonly transactions: ITransactionManager,
    private readonly follows: FollowRepository,
  ) {}

  async execute({ input }: SetFollowCommand): Promise<SetFollowResult> {
    const { isFollowing, ...pair } = input;
    if (pair.followerId === pair.followingId) {
      throw new DomainException({
        code: DomainExceptionCode.BadRequest,
        message: 'You cannot follow or unfollow yourself',
      });
    }

    return this.transactions.execute(async (transaction): Promise<SetFollowResult> => {
      const relation = { ...pair, transaction };
      const accounts = await this.follows.lockAccounts(relation);
      if (!accounts.actor || accounts.actor.isBanned || accounts.actor.deletedAt !== null) {
        throw new DomainException({
          code: DomainExceptionCode.Unauthorized,
          message: 'Unauthorized',
        });
      }
      if (!accounts.target || accounts.target.deletedAt !== null) {
        throw new DomainException({
          code: DomainExceptionCode.NotFound,
          message: 'User not found',
        });
      }

      if (isFollowing) {
        if (!accounts.target.isBanned) {
          await this.follows.add(relation);
        } else if (!(await this.follows.exists(relation))) {
          throw new DomainException({
            code: DomainExceptionCode.Forbidden,
            message: 'Cannot follow a blocked user',
          });
        }
      } else {
        await this.follows.remove(relation);
      }

      const [actor, target] = await this.follows.readStats({
        userIds: [pair.followerId, pair.followingId],
        viewerId: pair.followerId,
        transaction,
      });
      return {
        isFollowing: target.isFollowing,
        actor: {
          userId: actor.userId,
          followersCount: actor.followersCount,
          followingCount: actor.followingCount,
        },
        target: {
          userId: target.userId,
          followersCount: target.followersCount,
          followingCount: target.followingCount,
        },
      };
    });
  }
}
