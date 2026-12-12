import type { PrismaClient } from '@appzeto/database';
import { parseSetting, SETTINGS } from '@appzeto/shared';
import type { Logger } from 'pino';

export class AgentStoppedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'AgentStoppedError';
  }
}

/**
 * Reads the emergency stop / paused-agent setting. Every agent job calls `assertMayRun`
 * before doing work. The value is cached for a few seconds so a burst of jobs does not
 * hammer the database, while a stop still takes effect almost immediately.
 */
export class AgentControl {
  private cache?: { value: ReturnType<typeof parseSetting<'agents.control'>>; at: number };
  private static readonly TTL_MS = 5_000;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly log: Logger,
  ) {}

  async current() {
    if (this.cache && Date.now() - this.cache.at < AgentControl.TTL_MS) return this.cache.value;
    const row = await this.prisma.systemSetting.findUnique({ where: { key: 'agents.control' } });
    const value = row ? parseSetting('agents.control', row.value) : SETTINGS['agents.control'].default;
    this.cache = { value: { ...value, pausedAgents: [...value.pausedAgents] }, at: Date.now() };
    return this.cache.value;
  }

  async assertMayRun(agent: string): Promise<void> {
    const control = await this.current();
    if (control.emergencyStop) {
      this.log.warn({ agent }, 'emergency stop active: job not run');
      throw new AgentStoppedError('Emergency stop is active');
    }
    if (control.pausedAgents.includes(agent)) throw new AgentStoppedError(`Agent ${agent} is paused`);
  }
}
