import { type ArgumentsHost, Catch, HttpStatus } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Response } from 'express';

const PRISMA_STATUS: Record<string, [number, string]> = {
  P2025: [HttpStatus.NOT_FOUND, 'Not found'],
  P2002: [HttpStatus.CONFLICT, 'Already exists'],
  P2003: [HttpStatus.BAD_REQUEST, 'Related record not found'],
};

/**
 * Maps common Prisma errors to proper HTTP responses instead of 500s; everything
 * else goes to Nest's default handler. Matches on the error code, not the class.
 */
@Catch()
export class PrismaExceptionFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost) {
    const err = exception as { name?: unknown; code?: unknown };
    const mapped = err?.name === 'PrismaClientKnownRequestError' && typeof err.code === 'string' ? PRISMA_STATUS[err.code] : undefined;
    if (mapped) {
      const [statusCode, message] = mapped;
      host.switchToHttp().getResponse<Response>().status(statusCode).json({ statusCode, message });
      return;
    }
    super.catch(exception, host);
  }
}
