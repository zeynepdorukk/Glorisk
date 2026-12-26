import { z } from 'zod';

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(8787),
  DATABASE_URL: z.string().min(1).optional(),
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_JWT_SECRET: z.string().min(1).optional(),
  ALLOW_DEV_AUTH: z.literal('1').optional(),
  OPENAI_API_KEY: z.string().min(1).optional(),
  OPENAI_MODEL: z.string().min(1).default('gpt-4o-mini'),
  AI_PROVIDER: z.enum(['auto', 'openai', 'fake']).default('auto'),
  ENCRYPTION_KEY: z.string().min(1).optional(),
});

export interface ServerConfig {
  nodeEnv: string;
  port: number;
  /** Postgres connection string (Supabase pooler). Server-side only. */
  databaseUrl?: string;
  supabaseUrl?: string;
  supabaseJwtSecret?: string;
  /** Dev header auth. Forced off in production regardless of env. */
  allowDevAuth: boolean;
  openAiApiKey?: string;
  openAiModel: string;
  aiProvider: 'openai' | 'fake';
  /** Base64-encoded 32-byte key for WebCrypto credential encryption. */
  encryptionKey?: string;
}

export function loadConfig(
  env: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {},
): ServerConfig {
  const parsed = configSchema.parse(env);
  const aiProvider: ServerConfig['aiProvider'] =
    parsed.AI_PROVIDER === 'fake' || (parsed.AI_PROVIDER === 'auto' && !parsed.OPENAI_API_KEY) ? 'fake' : 'openai';
  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    databaseUrl: parsed.DATABASE_URL,
    supabaseUrl: parsed.SUPABASE_URL?.replace(/\/$/, ''),
    supabaseJwtSecret: parsed.SUPABASE_JWT_SECRET,
    allowDevAuth: parsed.ALLOW_DEV_AUTH === '1' && parsed.NODE_ENV !== 'production',
    openAiApiKey: parsed.OPENAI_API_KEY,
    openAiModel: parsed.OPENAI_MODEL,
    aiProvider,
    encryptionKey: parsed.ENCRYPTION_KEY,
  };
}
