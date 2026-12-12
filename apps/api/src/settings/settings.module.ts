import { Module } from '@nestjs/common';
import { AgentControlController, SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

@Module({
  controllers: [SettingsController, AgentControlController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
