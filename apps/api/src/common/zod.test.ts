import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ZodPatchPipe } from './zod';

describe('ZodPatchPipe', () => {
  const pipe = new ZodPatchPipe(z.object({ title: z.string(), slugs: z.array(z.string()).default([]), on: z.boolean().default(true) }).partial());
  it('never resets fields that were not sent', () => {
    expect(pipe.transform({ on: false })).toEqual({ on: false });
    expect(pipe.transform({ slugs: ['a'] })).toEqual({ slugs: ['a'] });
  });
  it('still validates', () => {
    expect(() => pipe.transform({ on: 'yes' })).toThrow();
  });
});
