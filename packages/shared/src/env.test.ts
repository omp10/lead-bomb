import { describe, expect, it } from 'vitest';
import { apiEnvSchema, loadEnv, productionProblems } from './env';

const key = Buffer.alloc(32, 7).toString('base64');
const good = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://appzeto:s3cret@postgres:5432/appzeto',
  REDIS_URL: 'redis://:pw@redis:6379',
  ENCRYPTION_KEY: key,
  JWT_ACCESS_SECRET: 'a'.repeat(40),
  JWT_REFRESH_SECRET: 'b'.repeat(40),
  API_PUBLIC_URL: 'https://ai.example.com',
  DASHBOARD_URL: 'https://ai.example.com',
};

describe('production configuration check', () => {
  it('accepts a properly configured server', () => {
    expect(productionProblems(good)).toEqual([]);
    expect(() => loadEnv(apiEnvSchema, good)).not.toThrow();
  });

  it('rejects example secrets, the dev database password and localhost URLs', () => {
    const bad = {
      ...good,
      JWT_ACCESS_SECRET: 'change-me-access-secret-at-least-32-chars',
      DATABASE_URL: 'postgresql://appzeto:appzeto_dev_password@postgres:5432/appzeto',
      API_PUBLIC_URL: 'http://localhost:4000',
    };
    const problems = productionProblems(bad);
    expect(problems).toHaveLength(3);
    expect(() => loadEnv(apiEnvSchema, bad)).toThrow(/Unsafe production configuration/);
  });

  it('never prints secret values', () => {
    const secret = 'change-me-but-also-very-private-value-123';
    expect(productionProblems({ ...good, JWT_REFRESH_SECRET: secret }).join(' ')).not.toContain(secret);
  });

  it('requires different access and refresh secrets', () => {
    expect(productionProblems({ ...good, JWT_REFRESH_SECRET: good.JWT_ACCESS_SECRET })).toEqual(['JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different']);
  });

  it('does not apply in development', () => {
    expect(() => loadEnv(apiEnvSchema, { ...good, NODE_ENV: 'development', API_PUBLIC_URL: 'http://localhost:4000' })).not.toThrow();
  });
});

describe("AI provider keys", () => {
  const dev = { DATABASE_URL: "postgresql://a:b@localhost:5432/c", REDIS_URL: "redis://localhost:6379", ENCRYPTION_KEY: key, JWT_ACCESS_SECRET: "a".repeat(40), JWT_REFRESH_SECRET: "b".repeat(40) };
  it("live mode accepts any one provider key", () => {
    expect(() => loadEnv(apiEnvSchema, { ...dev, AI_MODE: "live", ANTHROPIC_API_KEY: "k" })).not.toThrow();
    expect(() => loadEnv(apiEnvSchema, { ...dev, AI_MODE: "live", GEMINI_API_KEY: "k" })).not.toThrow();
  });
  it("live mode without any key is refused", () => {
    expect(() => loadEnv(apiEnvSchema, { ...dev, AI_MODE: "live" })).toThrow(/at least one of/);
  });
});
