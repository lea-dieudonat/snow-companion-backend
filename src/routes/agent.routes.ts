import { Router } from 'express';
import { chat } from '@/controllers/agent.controller';
import { authenticate } from '@/middlewares/auth';
import { createRateLimiter } from '@/middlewares/rateLimit';
import { agentQuota } from '@/middlewares/agentQuota';
import { env } from '@/config/env';

const router = Router();

const agentRateLimit = createRateLimiter({
  windowMs: env.agentRateLimitWindowMs,
  limit: env.agentRateLimitMax,
  message: 'Trop de requêtes. Réessaie dans une minute.',
});

router.use(authenticate);

// Ordre : débit (par minute) puis quota journalier (compté en base) puis appel à l'agent
router.post('/chat', agentRateLimit, agentQuota, chat);

export default router;
