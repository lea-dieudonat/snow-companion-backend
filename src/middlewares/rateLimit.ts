import type { Request } from 'express';
import rateLimit, { ipKeyGenerator, RateLimitRequestHandler } from 'express-rate-limit';
import type { AuthRequest } from '@/middlewares/auth';

interface RateLimiterOptions {
  windowMs: number;
  limit: number;
  message: string;
  /** Clé de comptage ; par défaut l'adresse IP. */
  keyGenerator?: (req: Request) => string;
}

/**
 * Compte par utilisateur authentifié (à placer après `authenticate`), sinon par IP.
 * Par IP, des utilisateurs derrière la même box se partageraient la limite,
 * et un même utilisateur la contournerait en changeant de réseau.
 */
export const userOrIpKey = (req: Request): string => {
  const { userId } = req as AuthRequest;
  // ipKeyGenerator regroupe les IPv6 par sous-réseau (sinon une seule machine a des milliards d'adresses)
  return userId ? `user:${userId}` : ipKeyGenerator(req.ip ?? '');
};

/** Fabrique un limiteur de débit ; les refus répondent 429 `{ error }`. */
export const createRateLimiter = ({
  windowMs,
  limit,
  message,
  keyGenerator,
}: RateLimiterOptions): RateLimitRequestHandler =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: message },
    ...(keyGenerator ? { keyGenerator } : {}),
  });
