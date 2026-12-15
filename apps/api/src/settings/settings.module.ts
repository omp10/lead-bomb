import { Module } from '@nestjs/common';
import { AgentControlController, SettingsController } from './settings.controller';
import { BrandingController, CompanyController, CompanyService } from './company.controller';
import { SettingsService } from './settings.service';

@Module({
  controllers: [SettingsController, AgentControlController, CompanyController, BrandingController],
  providers: [SettingsService, CompanyService],
  exports: [SettingsService],
})
export class SettingsModule {}
