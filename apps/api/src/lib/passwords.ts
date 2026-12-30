import bcrypt from "bcryptjs";
import { createHash, randomInt } from "node:crypto";
import { HttpError } from "./errors.js";

/** bcrypt cost 12: about 250 ms per guess on a server CPU, the OWASP-recommended range. */
const ROUNDS = 12;

/** Key for the per-email sign-in lock (login_throttle); hashed so the table holds no addresses. */
export const loginThrottleKey = (email: string) => createHash("sha256").update(`login:${email.trim().toLowerCase()}`).digest("hex");

export const hashPassword = (plain: string) => bcrypt.hash(plain, ROUNDS);
export const verifyPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);

/** Used to keep login timing the same whether or not the email exists. */
export const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", ROUNDS);

const WORDS = [
  "anchor", "basil", "beacon", "birch", "canal", "cedar", "cobalt", "comet", "coral", "delta", "dune", "ember",
  "fern", "fjord", "gale", "garnet", "harbor", "hazel", "heron", "indigo", "island", "jade", "kite", "lagoon",
  "lantern", "maple", "meadow", "mesa", "moss", "nectar", "nova", "oasis", "onyx", "orchid", "palm", "pebble",
  "pine", "quartz", "quill", "raven", "reef", "ridge", "saffron", "sand", "spruce", "summit", "tidal", "willow",
];

/**
 * Temporary password, e.g. "cedar-raven-4821-moss": three words from 48 and a 4-digit number,
 * about 31 bits. Good for a one-time hand-over: it must be replaced at first sign-in, and failed
 * sign-ins lock the address after five tries.
 */
export function temporaryPassword(): string {
  const pick = () => WORDS[randomInt(WORDS.length)];
  return `${pick()}-${pick()}-${randomInt(1000, 10000)}-${pick()}`;
}

/**
 * The most-used passwords, refused even when the breach service can't be reached. Exact matches
 * only (case ignored): anything else of 8+ characters is the person's choice.
 */
const COMMON_PASSWORDS = new Set([
  "password", "password1", "password12", "password123", "password@123", "passw0rd", "12345678", "123456789",
  "1234567890", "0123456789", "87654321", "11111111", "00000000", "12341234", "11223344", "qwerty12",
  "qwerty123", "qwertyuiop", "1q2w3e4r", "qwer1234", "asdf1234", "asdfghjk", "abc12345", "abcd1234",
  "abcdefgh", "admin123", "admin@123", "welcome1", "welcome123", "welcome@123", "letmein1", "iloveyou",
  "sunshine", "princess", "football", "baseball", "superman", "trustno1", "changeme", "test1234",
  "india123", "india@123", "teamexpenses",
]);

export type BreachChecker = (password: string) => Promise<number | null>;

/**
 * Have I Been Pwned "range" API: only the first 5 characters of the SHA-1 hash leave the server, and
 * padding hides which suffix we were looking for. Returns how often the password appears in known
 * breaches, or null when the service can't be reached (the built-in list still applies then).
 */
export const pwnedPasswordsChecker: BreachChecker = async (password) => {
  const hash = createHash("sha1").update(password).digest("hex").toUpperCase();
  const prefix = hash.slice(0, 5);
  const suffix = hash.slice(5);
  try {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { "Add-Padding": "true", "User-Agent": "team-expense-manager" },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    for (const line of (await res.text()).split("\n")) {
      const [s, n] = line.trim().split(":");
      if (s === suffix) return Number(n) || 0;
    }
    return 0;
  } catch {
    return null;
  }
};

const fail = (message: string) => new HttpError(400, "weak_password", message, "newPassword");

/**
 * The one rule on top of the length (8+ characters, in the shared schema): not a password that
 * attackers try first, because it is on the common list or has turned up in a data breach.
 */
export async function assertAcceptablePassword(password: string, breachChecker: BreachChecker | null): Promise<void> {
  if (COMMON_PASSWORDS.has(password.toLowerCase())) throw fail(TOO_COMMON);
  if (breachChecker) {
    const seen = await breachChecker(password);
    if (seen && seen > 0) throw fail(TOO_COMMON);
  }
}

const TOO_COMMON = "That password is too common: it is on lists of leaked passwords that attackers try first. Choose a different one";
