/**
 * Environment configuration loader and validator using zod.
 * Fails fast on startup with a clear error message if required variables are missing or invalid.
 */
import crypto from 'crypto';
import path from 'path';
import dotenv from 'dotenv';
import { z } from 'zod';

// Load server/.env if present without overwriting variables already set in the environment.
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const boolString = z.preprocess((val) => {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0') return false;
  }
  return val;
}, z.boolean());

const envSchema = z
  .object({
    DATABASE_URL: z.string().trim().min(1, 'DATABASE_URL is required'),
    TEST_DATABASE_URL: z.string().trim().optional(),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    ADMIN_EMAIL: z
      .string()
      .trim()
      .email('ADMIN_EMAIL must be a valid email')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    ADMIN_PASSWORD: z
      .string()
      .optional()
      .transform((v) => (v === '' ? undefined : v)),
    JUDGE_ADMIN_EMAIL: z
      .string()
      .trim()
      .email('JUDGE_ADMIN_EMAIL must be a valid email')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    JUDGE_ADMIN_PASSWORD: z
      .string()
      .optional()
      .transform((v) => (v === '' ? undefined : v)),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    SIM_INTERVAL_MS: z.coerce.number().int().min(100).default(2500),
    SIM_OVERS: z.coerce.number().int().min(1).max(50).default(10),
    SIM_AUTOSTART: boolString.default(true),
    SIM_STOP_MAX_SECONDS: z.coerce.number().int().min(1).default(90),
    RETAIN_GAMES: z.coerce.number().int().min(1).default(5),
    RENDER_GIT_COMMIT: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v === '' ? undefined : v)),
    WS_MAX_CONNECTIONS: z.coerce.number().int().min(1).default(5000),
    WS_RING_SIZE: z.coerce.number().int().min(1).default(500),
    REDIS_URL: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v === '' ? undefined : v))
      .refine((v) => v === undefined || /^rediss?:\/\//i.test(v), {
        message: 'REDIS_URL must start with redis:// or rediss://'
      }),
    INSTANCE_ID: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : process.env.RENDER_INSTANCE_ID?.trim() || crypto.randomUUID())),
    INSTANCE_COUNT: z.coerce.number().int().min(1).default(1),
    CLUSTER_RECONCILE_MS: z.coerce.number().int().min(50).default(5000),
    LLM_ENABLED: boolString.default(true),
    GROQ_API_KEY: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v === '' ? undefined : v)),
    GEMINI_API_KEY: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v === '' ? undefined : v)),
    // Real free-tier limits with ~12% safety margin:
    // - Gemini 3.5 Flash Lite: 15 RPM, 500 RPD -> 12 RPM, 440 RPD
    // - Groq gpt-oss-20b / gpt-oss-120b (each): 10 RPM, 100 RPD -> 8 RPM, 85 RPD
    GROQ_MODEL: z.string().trim().min(1).default('openai/gpt-oss-20b'),
    GROQ_120B_MODEL: z.string().trim().min(1).default('openai/gpt-oss-120b'),
    GEMINI_MODEL: z.string().trim().min(1).default('gemini-3.5-flash-lite'),
    GROQ_RPM: z.coerce.number().int().min(1).default(8),
    GROQ_20B_RPD: z.coerce.number().int().min(0).default(85),
    GROQ_120B_RPM: z.coerce.number().int().min(1).default(8),
    GROQ_120B_RPD: z.coerce.number().int().min(0).default(85),
    GEMINI_RPM: z.coerce.number().int().min(1).default(12),
    GEMINI_RPD: z.coerce.number().int().min(0).default(440),
    LLM_ORDER_MODERATION: z.string().trim().default('groq-20b,gemini-lite,groq-120b'),
    LLM_ORDER_COMMENTARY: z.string().trim().default('gemini-lite,groq-20b'),
    LLM_ORDER_ASK: z.string().trim().default('groq-120b,gemini-lite,groq-20b'),
    LLM_ORDER_SUMMARY: z.string().trim().default('groq-20b,gemini-lite'),
    MODERATION_LLM_DAILY_MAX: z.coerce.number().int().min(0).default(250),
    COMMENTARY_LLM_DAILY_MAX: z.coerce.number().int().min(0).default(150),
    COMMENTARY_LLM_HOURLY_MAX: z.coerce.number().int().min(0).default(40),
    COMMENTARY_MODE: z.enum(['moments', 'all', 'bank']).default('moments'),
    ASK_LLM_DAILY_MAX: z.coerce.number().int().min(0).default(150),
    SUMMARY_LLM_DAILY_MAX: z.coerce.number().int().min(0).default(40),
    COMMENTARY_WARM_SECONDS: z.coerce.number().int().min(1).default(120),
    COMMENTARY_QUEUE_MAX: z.coerce.number().int().min(1).default(8),
    COMMENTARY_CONCURRENCY: z.coerce.number().int().min(1).default(2),
    VAPID_PUBLIC_KEY: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v === '' ? undefined : v)),
    VAPID_PRIVATE_KEY: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v === '' ? undefined : v)),
    VAPID_SUBJECT: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v === '' ? undefined : v))
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      if (!data.ADMIN_PASSWORD || data.ADMIN_PASSWORD.length < 12) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ADMIN_PASSWORD'],
          message: 'ADMIN_PASSWORD must be at least 12 characters in production'
        });
      }
      if (!data.ADMIN_EMAIL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ADMIN_EMAIL'],
          message: 'ADMIN_EMAIL is required in production'
        });
      }
      if (data.JUDGE_ADMIN_PASSWORD && data.JUDGE_ADMIN_PASSWORD.length < 12) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JUDGE_ADMIN_PASSWORD'],
          message: 'JUDGE_ADMIN_PASSWORD must be at least 12 characters in production'
        });
      }
    }

    const hasJudgeEmail = Boolean(data.JUDGE_ADMIN_EMAIL);
    const hasJudgePass = Boolean(data.JUDGE_ADMIN_PASSWORD);
    if (hasJudgeEmail !== hasJudgePass) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasJudgeEmail ? 'JUDGE_ADMIN_PASSWORD' : 'JUDGE_ADMIN_EMAIL'],
        message: 'JUDGE_ADMIN_EMAIL and JUDGE_ADMIN_PASSWORD must both be set together'
      });
    }
    if (
      data.ADMIN_EMAIL &&
      data.JUDGE_ADMIN_EMAIL &&
      data.ADMIN_EMAIL.toLowerCase() === data.JUDGE_ADMIN_EMAIL.toLowerCase()
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JUDGE_ADMIN_EMAIL'],
        message: 'JUDGE_ADMIN_EMAIL must differ from ADMIN_EMAIL'
      });
    }
  });

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'env'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}
