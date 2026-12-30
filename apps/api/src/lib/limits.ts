import type { FastifyRequest } from "fastify";

/**
 * Rate-limit keys that keep one person's attempts from using up anyone else's. Many people on a
 * site or in an office share one internet address, so an address alone is too coarse.
 */

/** Sign-in forms: the address plus the email typed. Pair with a looser per-address cap. */
export function addressAndEmail(req: FastifyRequest): string {
  const email = (req.body as { email?: unknown } | undefined)?.email;
  return `${req.ip}|${typeof email === "string" ? email.trim().toLowerCase().slice(0, 200) : ""}`;
}

/** Signed-in routes: the person, whatever connection they share. Needs hook: "preHandler". */
export function signedInUser(req: FastifyRequest): string {
  return req.authUser ? `user:${req.authUser.id}` : `ip:${req.ip}`;
}
