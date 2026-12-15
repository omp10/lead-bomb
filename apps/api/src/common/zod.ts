import { BadRequestException, type PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';

/**
 * Validates a request body/query against a Zod schema.
 * Usage: `@Body(new ZodPipe(schema)) body: z.infer<typeof schema>`
 */
export class ZodPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new BadRequestException({
        message: 'Validation failed',
        issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    return result.data;
  }
}

/**
 * For partial updates: only the fields that were sent come out. Plain `.partial()` is not
 * enough, because Zod fills in `.default()` values for missing fields, which would silently
 * reset everything the caller did not mention.
 */
export class ZodPatchPipe<T extends object> implements PipeTransform<unknown, T> {
  private readonly full: ZodPipe<T>;
  constructor(schema: ZodType<T>) {
    this.full = new ZodPipe(schema);
  }

  transform(value: unknown): T {
    const parsed = this.full.transform(value);
    const sent = new Set(Object.keys(value as object));
    return Object.fromEntries(Object.entries(parsed).filter(([k]) => sent.has(k))) as T;
  }
}
