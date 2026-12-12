import 'reflect-metadata';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { loadEnv, apiEnvSchema } from '@appzeto/shared';
import { AppModule } from './app.module';
import { loadRootDotenv } from './config/dotenv';

async function bootstrap() {
  loadRootDotenv(path.resolve(__dirname, '../../../.env'));
  const env = loadEnv(apiEnvSchema);

  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(env), { bufferLogs: true, rawBody: true /* WhatsApp signature check needs the exact bytes */ });
  app.useLogger(app.get(Logger));
  app.set('trust proxy', 1); // behind Nginx
  app.use(helmet());
  app.enableCors({
    origin: env.DASHBOARD_URL.split(',').map((o) => o.trim()),
    credentials: true,
  });
  app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
  app.enableShutdownHooks();

  await app.listen(env.API_PORT);
  app.get(Logger).log(`API listening on :${env.API_PORT}`);
}

bootstrap().catch((err) => {
  // Logger may not exist yet (e.g. invalid env): print plainly and exit.
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
