import { reasonOf } from './subscriptions-daily-attempt';
import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AppConfigService } from '@/config/app-config.service';
import { AppLogger } from '@/common/logging/app-logger.service';
import { BillingNoticesService } from './billing-notices.service';
import { SubscriptionReconciliationService } from './subscription-reconciliation.service';
import { SubscriptionsService } from './subscriptions.service';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;

@Injectable()
export class SubscriptionScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;

  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly config: AppConfigService,
    private readonly logger: AppLogger,
    private readonly reconciliation?: SubscriptionReconciliationService,
    private readonly notices?: BillingNoticesService,
  ) {}

  onApplicationBootstrap(): void {
    const enabled = this.config.env.SUBSCRIPTIONS_SCHEDULER_ENABLED ?? this.config.isProduction;
    if (!enabled || this.config.isTest || this.timer) return;
    this.timer = setInterval(() => this.tick(), CHECK_INTERVAL_MS);
    this.timer.unref();
    this.tick();
  }

  private tick(): void {
    if (this.running) return;
    this.running = this.run().finally(() => {
      this.running = undefined;
    });
  }

  private async run(): Promise<void> {
    if (this.reconciliation) {
      try {
        await this.reconciliation.run();
      } catch (error) {
        this.logger.error(reasonOf(error), 'SubscriptionReconciliation');
      }
    }
    try {
      const { charged, ...summary } = await this.subscriptions.runDailyBilling();
      this.logger.raw.info(
        {
          event: 'subscriptions_daily',
          ...summary,
          sessionsOpened: charged,
        },
        'subscriptions_daily',
      );
      await this.notices?.run();
    } catch (error) {
      this.logger.error(reasonOf(error), 'SubscriptionScheduler');
    }
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }
}
