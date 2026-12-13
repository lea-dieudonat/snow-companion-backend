import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRateLimiter, userOrIpKey } from '@/middlewares/rateLimit';
import type { AuthRequest } from '@/middlewares/auth';

describe('createRateLimiter', () => {
  it('répond 429 { error } au-delà de la limite', async () => {
    const app = express();
    app.use(createRateLimiter({ windowMs: 60_000, limit: 2, message: 'Trop de requêtes' }));
    app.get('/ping', (_req, res) => {
      res.json({ ok: true });
    });

    expect((await request(app).get('/ping')).status).toBe(200);
    expect((await request(app).get('/ping')).status).toBe(200);
    const res = await request(app).get('/ping');
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: 'Trop de requêtes' });
    expect(res.headers['retry-after']).toBeDefined();
  });
});

describe('userOrIpKey', () => {
  /** Simule `authenticate` : l'utilisateur vient de l'en-tête x-user (vide = non connecté) */
  function appAvecUtilisateur() {
    const app = express();
    app.use((req, _res, next) => {
      const user = req.header('x-user');
      if (user) (req as AuthRequest).userId = user;
      next();
    });
    app.use(
      createRateLimiter({
        windowMs: 60_000,
        limit: 1,
        message: 'Trop de requêtes',
        keyGenerator: userOrIpKey,
      }),
    );
    app.get('/ping', (_req, res) => {
      res.json({ ok: true });
    });
    return app;
  }

  it('donne une limite propre à chaque utilisateur derrière la même IP', async () => {
    const app = appAvecUtilisateur();

    expect((await request(app).get('/ping').set('x-user', 'alice')).status).toBe(200);
    expect((await request(app).get('/ping').set('x-user', 'alice')).status).toBe(429);
    // Même IP (localhost), autre utilisateur : pas bloqué par la consommation d'alice
    expect((await request(app).get('/ping').set('x-user', 'bob')).status).toBe(200);
  });

  it("revient à l'IP quand aucun utilisateur n'est connu", async () => {
    const app = appAvecUtilisateur();

    expect((await request(app).get('/ping')).status).toBe(200);
    expect((await request(app).get('/ping')).status).toBe(429);
  });
});
