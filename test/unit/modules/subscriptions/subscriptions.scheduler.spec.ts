import { AppConfigService } from '@/config/app-config.service';
import { AppLogger } from '@/common/logging/app-logger.service';
import {
  SubscriptionsService,
} from '@/modules/subscriptions/subscriptions.service';
import {
  SubscriptionScheduler,
} from '@/modules/subscriptions/subscriptions.scheduler';

function fixture(enabled?: boolean, test = false) {
  const run = jest.fn().mockResolvedValue({ evaluated: 1, charged: 1 });
  const logger = { raw: { info: jest.fn() }, error: jest.fn() };
  const scheduler = new SubscriptionScheduler(
    { runDailyBilling: run } as unknown as SubscriptionsService,
    {
      env: { SUBSCRIPTIONS_SCHEDULER_ENABLED: enabled },
      isProduction: true,
      isTest: test,
    } as AppConfigService,
    logger as unknown as AppLogger,
  );
  return { scheduler, run, logger };
}

describe('SubscriptionScheduler', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('recupera vencimientos al arrancar, evita solapamientos y detiene el reloj', async () => {
    const { scheduler, run, logger } = fixture();
    let finish!: () => void;
    run.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }).then(() => ({ evaluated: 1, charged: 1 })),
    );
    scheduler.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(3600000);
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await jest.advanceTimersByTimeAsync(3600000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(logger.raw.info).toHaveBeenCalledWith(
      {
        event: 'subscriptions_daily',
        evaluated: 1,
        sessionsOpened: 1,
      },
      'subscriptions_daily',
    );
    await scheduler.onModuleDestroy();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('vuelve a intentar tras una caída sin bloquear el siguiente lote', async () => {
    const { scheduler, run, logger } = fixture(true);
    run.mockRejectedValueOnce(new Error('db unavailable'));
    scheduler.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(3600000);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(2);
    await scheduler.onModuleDestroy();
  });

  it.each([
    [false, false],
    [true, true],
  ])('respeta la configuración y el modo test', (enabled, test) => {
    const { scheduler, run } = fixture(enabled, test);
    scheduler.onApplicationBootstrap();
    expect(run).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });
});
