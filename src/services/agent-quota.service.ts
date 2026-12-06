import prisma from '@/config/prisma';
import { env } from '@/config/env';

export type QuotaResult =
  | { allowed: true; used: number; limit: number }
  | { allowed: false; reason: 'user' | 'global'; limit: number };

/** Jour UTC au format YYYY-MM-DD : le quota repart à zéro à minuit UTC. */
export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Réserve une requête agent pour l'utilisateur, ou la refuse si un quota est atteint.
 * Appelé AVANT l'appel Anthropic : une requête refusée ne coûte rien.
 */
export async function consumeAgentQuota(userId: string, now = new Date()): Promise<QuotaResult> {
  const day = utcDay(now);

  // 1. Plafond global (tous utilisateurs) : protège le budget même avec beaucoup de comptes.
  // Lecture puis écriture séparées : sous forte concurrence il peut être dépassé de quelques requêtes.
  const global = await prisma.agentUsage.aggregate({
    where: { day: new Date(day) },
    _sum: { requests: true },
  });
  if ((global._sum.requests ?? 0) >= env.agentGlobalDailyQuota) {
    return { allowed: false, reason: 'global', limit: env.agentGlobalDailyQuota };
  }

  // 2. Quota de l'utilisateur (surcharge possible par utilisateur, ex : compte démo)
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { agentDailyQuota: true },
  });
  const limit = user.agentDailyQuota ?? env.agentDailyQuota;
  // 0 = agent désactivé pour cet utilisateur (l'INSERT ci-dessous accepterait sinon une requête)
  if (limit <= 0) return { allowed: false, reason: 'user', limit };

  // Vérifie et incrémente en une seule instruction SQL (atomique) :
  // - première requête du jour : INSERT d'une ligne à 1
  // - sinon : +1 seulement si on est encore sous la limite (clause WHERE du DO UPDATE)
  // Si la limite est atteinte, aucune ligne n'est renvoyée. Deux requêtes simultanées
  // ne peuvent donc pas passer toutes les deux sur la dernière place.
  const rows = await prisma.$queryRaw<{ requests: number }[]>`
    INSERT INTO "AgentUsage" ("userId", "day", "requests")
    VALUES (${userId}, ${day}::date, 1)
    ON CONFLICT ("userId", "day")
    DO UPDATE SET "requests" = "AgentUsage"."requests" + 1
    WHERE "AgentUsage"."requests" < ${limit}
    RETURNING "requests"
  `;

  const used = rows[0]?.requests;
  if (used === undefined) return { allowed: false, reason: 'user', limit };
  return { allowed: true, used, limit };
}
