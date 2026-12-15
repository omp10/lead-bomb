import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Injectable, NotFoundException, Post, Put, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { companyProfileSchema, outreachPolicySchema, PERMISSIONS } from '@appzeto/shared';
import type { Response } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { type AuthUser, CurrentUser, Public, RequirePermissions } from '../common/auth.decorators';
import { ZodPipe } from '../common/zod';
import { PrismaService } from '../infra/prisma.service';
import { SettingsService } from './settings.service';

const LOGO_KEY = 'company.logo';
const MAX_LOGO_BYTES = 300 * 1024;
interface StoredLogo {
  type: string;
  data: string;
}

const companySchema = z.object({
  profile: companyProfileSchema.omit({ logoUrl: true }),
  sender: outreachPolicySchema.pick({ senderName: true, companyLegalName: true, companyAddress: true, aiDisclosure: true }),
});

/** The type is read from the bytes, never from what the browser claims. SVG is refused: it can carry scripts. */
export function imageType(b: Buffer): string | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

@Injectable()
export class CompanyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  async get() {
    const [profile, p] = await Promise.all([this.settings.get('company.profile'), this.settings.get('outreach.policy')]);
    return { profile, sender: { senderName: p.senderName, companyLegalName: p.companyLegalName, companyAddress: p.companyAddress, aiDisclosure: p.aiDisclosure } };
  }

  async save(input: z.infer<typeof companySchema>, userId: string) {
    const { logoUrl } = await this.settings.get('company.profile');
    await this.settings.set('company.profile', { ...input.profile, logoUrl }, userId);
    await this.settings.set('outreach.policy', { ...(await this.settings.get('outreach.policy')), ...input.sender }, userId);
    return this.get();
  }

  async logo(): Promise<StoredLogo> {
    const row = await this.prisma.db.systemSetting.findUnique({ where: { key: LOGO_KEY } });
    if (!row) throw new NotFoundException('No logo');
    return row.value as unknown as StoredLogo;
  }

  async setLogo(file: Express.Multer.File | undefined, userId: string) {
    if (!file?.buffer.length) throw new BadRequestException('Choose an image file');
    const type = imageType(file.buffer);
    if (!type) throw new BadRequestException('Use a PNG, JPEG or WebP image');
    const value = { type, data: file.buffer.toString('base64') };
    await this.prisma.db.systemSetting.upsert({ where: { key: LOGO_KEY }, update: { value, updatedById: userId }, create: { key: LOGO_KEY, value, updatedById: userId } });
    const hash = createHash('sha256').update(file.buffer).digest('hex').slice(0, 10);
    return this.settings.set('company.profile', { ...(await this.settings.get('company.profile')), logoUrl: `/brand/logo?v=${hash}` }, userId);
  }

  async removeLogo(userId: string) {
    const r = await this.settings.set('company.profile', { ...(await this.settings.get('company.profile')), logoUrl: null }, userId);
    await this.prisma.db.systemSetting.deleteMany({ where: { key: LOGO_KEY } });
    return r;
  }
}

/** Name and logo for the sign-in page and the panel header: public, nothing else is exposed. */
@Controller('branding')
export class BrandingController {
  constructor(
    private readonly company: CompanyService,
    private readonly settings: SettingsService,
  ) {}

  @Public()
  @Get()
  async branding() {
    const { name, logoUrl } = await this.settings.get('company.profile');
    return { name, logoUrl };
  }

  @Public()
  @Get('logo')
  @Header('x-content-type-options', 'nosniff')
  @Header('cache-control', 'public, max-age=86400')
  async logo(@Res() res: Response) {
    const l = await this.company.logo();
    res.type(l.type).send(Buffer.from(l.data, 'base64'));
  }
}

@Controller('company')
export class CompanyController {
  constructor(private readonly company: CompanyService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  get() {
    return this.company.get();
  }

  @Put()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  save(@Body(new ZodPipe(companySchema)) body: z.infer<typeof companySchema>, @CurrentUser() user: AuthUser) {
    return this.company.save(body, user.id);
  }

  @Post('logo')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_LOGO_BYTES, files: 1 } }))
  setLogo(@UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthUser) {
    return this.company.setLogo(file, user.id);
  }

  @Delete('logo')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  removeLogo(@CurrentUser() user: AuthUser) {
    return this.company.removeLogo(user.id);
  }
}
