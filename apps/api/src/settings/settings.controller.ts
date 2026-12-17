import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { PERMISSIONS } from '@appzeto/shared';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { SettingsService } from './settings.service';

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  getAll() {
    return this.settings.getAll();
  }

  @Get('markets/overview')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  markets() {
    return this.settings.marketsOverview();
  }

  @Get('desks/overview')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  desks() {
    return this.settings.desksOverview();
  }

  /** Gives open leads without an owner to their desk's owners. Owned leads are not moved. */
  @Post('desks/assign')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  assign(@CurrentUser() user: AuthUser) {
    return this.settings.assignLeads(user.id);
  }

  @Get('backup/status')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  backup() {
    return this.settings.backupStatus();
  }

  /** The automatic first-email switch of the open panel. */
  @Get('auto-send')
  @RequirePermissions(PERMISSIONS.APPROVALS_DECIDE)
  autoSend(@CurrentUser() user: AuthUser) {
    return this.settings.autoSend(user.desk ?? 'india');
  }

  @Put('auto-send')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  setAutoSend(@Body() body: unknown, @CurrentUser() user: AuthUser) {
    return this.settings.setAutoSend(user.desk ?? 'india', body, user.id);
  }

  /** Body is the full new value for the key; it is validated against that key's schema. */
  @Put(':key')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  set(@Param('key') key: string, @Body() value: unknown, @CurrentUser() user: AuthUser) {
    return this.settings.set(key, value, user.id);
  }
}

/** Agent control centre: emergency stop / resume. Workers check this before every job. */
@Controller('agents/control')
export class AgentControlController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.AGENTS_READ)
  status() {
    return this.settings.get('agents.control');
  }

  @Post('emergency-stop')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.AGENTS_EMERGENCY_STOP)
  async emergencyStop(@CurrentUser() user: AuthUser) {
    const current = await this.settings.get('agents.control');
    return this.settings.set('agents.control', { ...current, emergencyStop: true }, user.id);
  }

  @Post('resume')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.AGENTS_CONTROL)
  async resume(@CurrentUser() user: AuthUser) {
    const current = await this.settings.get('agents.control');
    return this.settings.set('agents.control', { ...current, emergencyStop: false }, user.id);
  }
}
