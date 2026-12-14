-- Usage logs can now come from Anthropic and Google Gemini as well as OpenAI.
ALTER TYPE "UsageProvider" ADD VALUE IF NOT EXISTS 'ANTHROPIC';
ALTER TYPE "UsageProvider" ADD VALUE IF NOT EXISTS 'GEMINI';
