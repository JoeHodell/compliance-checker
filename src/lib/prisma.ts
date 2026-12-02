import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/** Prisma sizes its pool from the machine's CPU count, which on a shared container host can be
 * large enough to use up all of Postgres's connections ("too many clients already"). Cap it,
 * and let bursts (e.g. persisting hundreds of extracted rules) queue for longer instead.
 * Either setting can still be overridden in DATABASE_URL itself. */
function pooledDatabaseUrl() {
  if (!process.env.DATABASE_URL) return undefined; // e.g. during `next build`
  const url = new URL(process.env.DATABASE_URL);
  if (!url.searchParams.has("connection_limit")) url.searchParams.set("connection_limit", "10");
  if (!url.searchParams.has("pool_timeout")) url.searchParams.set("pool_timeout", "30");
  return url.toString();
}

export const prisma = globalForPrisma.prisma ?? new PrismaClient({ datasourceUrl: pooledDatabaseUrl() });

// Cached in production too: Next can evaluate this module once per server bundle, and each
// extra client would open its own pool.
globalForPrisma.prisma = prisma;
