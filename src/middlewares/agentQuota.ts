import { Request, Response, NextFunction } from 'express';
import { AuthRequest } from '@/middlewares/auth';
import { consumeAgentQuota } from '@/services/agent-quota.service';

const MESSAGES = {
  user: "Tu as atteint ton quota de messages à l'assistant pour aujourd'hui. Reviens demain !",
  global: "L'assistant a atteint sa limite d'utilisation pour aujourd'hui. Réessaie demain.",
};

/**
 * Refuse la requête (429) si le quota journalier est atteint.
 * Placé avant le contrôleur : la réponse est encore du JSON classique, pas un flux SSE.
 */
export const agentQuota = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { userId } = req as AuthRequest;
    const quota = await consumeAgentQuota(userId);

    if (!quota.allowed) {
      res.status(429).json({ error: MESSAGES[quota.reason], quota: { limit: quota.limit } });
      return;
    }

    res.setHeader('X-Agent-Quota-Limit', String(quota.limit));
    res.setHeader('X-Agent-Quota-Remaining', String(Math.max(quota.limit - quota.used, 0)));
    next();
  } catch (error) {
    next(error);
  }
};
