import { DynamicModule, Global, Module } from '@nestjs/common';
import type { ApiEnv } from '@appzeto/shared';

export const ENV = Symbol('ENV');

@Global()
@Module({})
export class EnvModule {
  static forRoot(env: ApiEnv): DynamicModule {
    return { module: EnvModule, providers: [{ provide: ENV, useValue: env }], exports: [ENV] };
  }
}
