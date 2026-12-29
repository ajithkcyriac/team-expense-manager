import { SendEmailCommand } from "@aws-sdk/client-sesv2";
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env.js";
import { createMailer, sesMailer, type SesSender } from "../src/lib/mailer.js";

const message = { to: "ravi@example.in", subject: "Reset your Acme password", text: "Open https://x.in/r", html: "<p>Open</p>" };

function fakeSes(fail?: Error) {
  const sent: SendEmailCommand[] = [];
  const client: SesSender = {
    async send(command, options) {
      expect(options?.abortSignal).toBeInstanceOf(AbortSignal);
      if (fail) throw fail;
      sent.push(command);
      return {};
    },
  };
  return { client, sent };
}

describe("Amazon SES mailer", () => {
  it("sends one plain + HTML email to the one recipient, from the configured sender", async () => {
    const { client, sent } = fakeSes();
    await sesMailer(client, "Acme Expenses <no-reply@expenses.example.in>", "tem-mail").send(message);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.input).toEqual({
      FromEmailAddress: "Acme Expenses <no-reply@expenses.example.in>",
      Destination: { ToAddresses: ["ravi@example.in"] },
      Content: {
        Simple: {
          Subject: { Data: message.subject, Charset: "UTF-8" },
          Body: { Text: { Data: message.text, Charset: "UTF-8" }, Html: { Data: message.html, Charset: "UTF-8" } },
        },
      },
      ConfigurationSetName: "tem-mail",
    });
  });

  it("explains a refusal, so the API log says why the email didn't go", async () => {
    const err = Object.assign(new Error("Email address is not verified."), { name: "MessageRejected" });
    const { client } = fakeSes(err);
    await expect(sesMailer(client, "no-reply@expenses.example.in").send(message)).rejects.toThrow(
      "Amazon SES refused the email: MessageRejected: Email address is not verified.",
    );
  });

  it("is chosen when SES_REGION and MAIL_FROM are set", () => {
    const env = loadEnv({
      DATABASE_URL: "postgres://x",
      JWT_SECRET: "test-secret-test-secret-test-secret-123",
      SES_REGION: "ap-south-1",
      MAIL_FROM: "no-reply@expenses.example.in",
      APP_URL: "https://expenses.example.in",
    });
    expect(createMailer(env)).not.toBeNull();
    expect(createMailer({ ...env, SES_REGION: undefined })).toBeNull();
  });
});
