import { z } from "zod";

const bool = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().default(4000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  /** Set to false only for local http development. */
  COOKIE_SECURE: bool.default(true),
  /** A sign-in lasts at most this long, even when used every day. */
  SESSION_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  /** A sign-in that isn't used for this many days ends early. */
  SESSION_IDLE_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  /** Standard package: 1 admin + 4 members. */
  SEAT_LIMIT: z.coerce.number().int().min(1).default(5),
  RUN_MIGRATIONS: bool.default(true),
  /**
   * Addresses of the proxies in front of this API, whose X-Forwarded-For is believed: IPs, CIDR
   * ranges or the names loopback, linklocal and uniquelocal (private ranges such as Docker's
   * networks), comma-separated; "none" to believe no one. The client IP drives rate limits, so
   * trusting too little makes everyone share one address, and trusting a public address would let
   * anyone pick their own IP. The default covers the web app on this machine or a Docker network.
   */
  TRUST_PROXY: z.string().trim().default("loopback, uniquelocal"),
  /** No longer used: Fastify 5.12 ignores hop counts (it trusts nothing for them). See TRUST_PROXY. */
  TRUST_PROXY_HOPS: z.string().optional(),
  /** Check new passwords against known data breaches (Have I Been Pwned, k-anonymity: only 5 hash characters leave the server). */
  PASSWORD_BREACH_CHECK: bool.default(true),
  /** Public URL of the app, used in emailed links, e.g. https://expenses.example.com */
  APP_URL: z.string().url().optional(),
  /** Shown on reports. */
  COMPANY_NAME: z.string().default("Team Expenses"),

  /** Where receipt photos live: "s3" (an Amazon S3 bucket, Cloudflare R2 or another S3-compatible service) or "local" (server disk). */
  STORAGE_DRIVER: z.enum(["s3", "local"]).default("local"),
  STORAGE_DIR: z.string().default("./data/uploads"),
  /** Path the browser uses to reach this API (the web app proxies /api to it). */
  PUBLIC_API_PREFIX: z.string().default("/api"),
  /** Leave empty for Amazon S3. Set it for Cloudflare R2 or another S3-compatible service. */
  S3_ENDPOINT: z.string().url().optional(),
  /** Amazon S3: the bucket's region, such as ap-southeast-2. R2: auto. */
  S3_REGION: z.string().default("auto"),
  S3_BUCKET: z.string().optional(),
  /** Amazon S3: leave both empty to use the server's IAM role. Required with S3_ENDPOINT. */
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool.default(false),

  /**
   * Emails (password resets, lockout alerts): set either RESEND_API_KEY, or SES_REGION for Amazon
   * SES. Leave both empty to keep resets admin-only.
   */
  RESEND_API_KEY: z.string().optional(),
  /** Amazon SES region holding the verified sending domain, e.g. ap-south-1. */
  SES_REGION: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/, "SES_REGION must be an AWS region such as ap-south-1").optional(),
  /** Optional: keys of an IAM user allowed only ses:SendEmail. Leave empty to use the server's IAM role. */
  SES_ACCESS_KEY_ID: z.string().optional(),
  SES_SECRET_ACCESS_KEY: z.string().optional(),
  /** Optional SES configuration set (bounce/complaint tracking). */
  SES_CONFIGURATION_SET: z.string().optional(),
  /** Sender, e.g. "Team Expenses <no-reply@expenses.example.com>"; its domain must be verified with the provider. */
  MAIL_FROM: z.string().optional(),
  /** Development only: print emails to the API log instead of sending them. */
  MAIL_LOG: bool.default(false),

  /** First-run admin, created by the seed only when no admin exists. */
  ADMIN_NAME: z.string().default("Admin"),
  ADMIN_EMAIL: z.string().optional(),
  ADMIN_PASSWORD: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

/** Values from .env.example and the docs; they are public, so they can never protect a real install. */
const EXAMPLE_SECRETS = ["dev-only-secret-at-least-32-characters-long", "test-secret-test-secret-test-secret-123"];
const looksLikePlaceholder = (v: string) => EXAMPLE_SECRETS.includes(v) || /change[-_ ]?me|example|placeholder|^(.)\1+$/i.test(v);

const AWS_REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;

function checkCombinations(env: Env): string[] {
  const problems: string[] = [];
  if (env.NODE_ENV === "production") {
    if (looksLikePlaceholder(env.JWT_SECRET) || new Set(env.JWT_SECRET).size < 12) {
      problems.push("  JWT_SECRET: use a random value (openssl rand -hex 32), not an example or a pattern");
    }
    if (!env.COOKIE_SECURE && env.APP_URL?.startsWith("https://")) {
      problems.push("  COOKIE_SECURE: must be true when APP_URL is https; false is only for plain-http testing on localhost");
    }
    if (env.LOG_LEVEL === "debug" || env.LOG_LEVEL === "trace") {
      problems.push("  LOG_LEVEL: debug and trace are for development; use info in production");
    }
    const dbPassword = (() => {
      try {
        return decodeURIComponent(new URL(env.DATABASE_URL).password);
      } catch {
        return "";
      }
    })();
    if (dbPassword && (dbPassword.length < 12 || looksLikePlaceholder(dbPassword))) {
      problems.push("  DATABASE_URL / POSTGRES_PASSWORD: use a random database password of 12+ characters");
    }
  }
  if (env.STORAGE_DRIVER === "s3") {
    if (!env.S3_BUCKET) problems.push("  S3_BUCKET: required when STORAGE_DRIVER=s3");
    if (Boolean(env.S3_ACCESS_KEY_ID) !== Boolean(env.S3_SECRET_ACCESS_KEY)) {
      problems.push("  S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY: set both, or neither to use the server's IAM role (Amazon S3 only)");
    } else if (env.S3_ENDPOINT && !env.S3_ACCESS_KEY_ID) {
      problems.push("  S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY: required with S3_ENDPOINT (only Amazon S3 can use the server's IAM role)");
    }
    if (!env.S3_ENDPOINT) {
      if (!AWS_REGION.test(env.S3_REGION)) {
        problems.push("  S3_REGION: set the bucket's AWS region, such as ap-southeast-2 (or set S3_ENDPOINT for R2 or another S3-compatible service)");
      }
      // Dots break the bucket's https certificate (bucket.name.s3.<region>.amazonaws.com).
      if (env.S3_BUCKET?.includes(".")) problems.push("  S3_BUCKET: use an Amazon S3 bucket name without dots");
    }
  }
  if (env.MAIL_LOG && env.NODE_ENV === "production") problems.push("  MAIL_LOG: development only; set SES_REGION or RESEND_API_KEY to send real emails");
  if (env.MAIL_LOG && !env.APP_URL) problems.push("  APP_URL: required when MAIL_LOG is set (used in reset links)");
  if (env.RESEND_API_KEY && env.SES_REGION) problems.push("  RESEND_API_KEY / SES_REGION: choose one email service, not both");
  if (Boolean(env.SES_ACCESS_KEY_ID) !== Boolean(env.SES_SECRET_ACCESS_KEY)) {
    problems.push("  SES_ACCESS_KEY_ID / SES_SECRET_ACCESS_KEY: set both, or neither to use the server's IAM role");
  }
  if ((env.SES_ACCESS_KEY_ID || env.SES_CONFIGURATION_SET) && !env.SES_REGION) {
    problems.push("  SES_REGION: required when other SES_ settings are set");
  }
  for (const [key, set] of [["RESEND_API_KEY", env.RESEND_API_KEY], ["SES_REGION", env.SES_REGION]] as const) {
    if (!set) continue;
    if (!env.MAIL_FROM) problems.push(`  MAIL_FROM: required when ${key} is set`);
    if (!env.APP_URL) problems.push(`  APP_URL: required when ${key} is set (used in reset links)`);
  }
  return problems;
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  // An empty line in .env (KEY=) means "not set", not an empty value.
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v.trim() !== ""));
  const parsed = envSchema.safeParse(cleaned);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid environment:\n${lines.join("\n")}`);
  }
  const problems = checkCombinations(parsed.data);
  if (problems.length) throw new Error(`Invalid environment:\n${problems.join("\n")}`);
  return parsed.data;
}
