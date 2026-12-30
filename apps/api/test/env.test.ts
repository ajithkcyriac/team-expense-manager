import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env.js";

const base = { DATABASE_URL: "postgres://x", JWT_SECRET: "test-secret-test-secret-test-secret-123" };

describe("environment", () => {
  it("treats empty KEY= lines as unset", () => {
    const env = loadEnv({ ...base, S3_ENDPOINT: "", APP_URL: "", RESEND_API_KEY: "" });
    expect(env.S3_ENDPOINT).toBeUndefined();
    expect(env.RESEND_API_KEY).toBeUndefined();
  });

  it("needs the bucket settings for the s3 driver", () => {
    expect(() => loadEnv({ ...base, STORAGE_DRIVER: "s3", S3_REGION: "ap-southeast-2" })).toThrow(/S3_BUCKET/);
    // Amazon S3 needs a real region; "auto" is R2's.
    expect(() => loadEnv({ ...base, STORAGE_DRIVER: "s3", S3_BUCKET: "b" })).toThrow(/S3_REGION/);
    expect(() => loadEnv({ ...base, STORAGE_DRIVER: "s3", S3_BUCKET: "my.receipts", S3_REGION: "ap-southeast-2" })).toThrow(/without dots/);
  });

  it("lets Amazon S3 use the server's IAM role, but R2 needs keys", () => {
    const aws = loadEnv({ ...base, STORAGE_DRIVER: "s3", S3_BUCKET: "huettun-expenses-receipts", S3_REGION: "ap-southeast-2" });
    expect(aws.S3_ACCESS_KEY_ID).toBeUndefined();
    const r2 = { ...base, STORAGE_DRIVER: "s3", S3_BUCKET: "b", S3_ENDPOINT: "https://acct.r2.cloudflarestorage.com" };
    expect(() => loadEnv(r2)).toThrow(/required with S3_ENDPOINT/);
    expect(() => loadEnv({ ...r2, S3_ACCESS_KEY_ID: "k" })).toThrow(/set both, or neither/);
    expect(loadEnv({ ...r2, S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s" }).S3_REGION).toBe("auto");
  });

  it("needs a sender and the app address for Resend", () => {
    expect(() => loadEnv({ ...base, RESEND_API_KEY: "re_x" })).toThrow(/MAIL_FROM[\s\S]*APP_URL/);
  });

  it("needs a sender and the app address for Amazon SES", () => {
    expect(() => loadEnv({ ...base, SES_REGION: "ap-south-1" })).toThrow(/MAIL_FROM[\s\S]*APP_URL/);
    const env = loadEnv({ ...base, SES_REGION: "ap-south-1", MAIL_FROM: "Expenses <no-reply@expenses.example.in>", APP_URL: "https://expenses.example.in" });
    expect(env.SES_REGION).toBe("ap-south-1");
  });

  it("refuses two email services, half a key pair, a made-up region and SES settings without a region", () => {
    const mail = { MAIL_FROM: "a@b.in", APP_URL: "https://x.in" };
    expect(() => loadEnv({ ...base, ...mail, SES_REGION: "ap-south-1", RESEND_API_KEY: "re_x" })).toThrow(/choose one email service/);
    expect(() => loadEnv({ ...base, ...mail, SES_REGION: "ap-south-1", SES_ACCESS_KEY_ID: "AKIAEXAMPLEKEY" })).toThrow(/set both, or neither/);
    expect(() => loadEnv({ ...base, ...mail, SES_REGION: "mumbai" })).toThrow(/AWS region/);
    expect(() => loadEnv({ ...base, ...mail, SES_CONFIGURATION_SET: "tem" })).toThrow(/SES_REGION: required/);
  });

  it("never prints emails to the log in production", () => {
    expect(() => loadEnv({ ...base, NODE_ENV: "production", MAIL_LOG: "true", APP_URL: "https://x.in" })).toThrow(/MAIL_LOG/);
  });
});
