import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import type { Response } from 'express';
import prisma from '@/config/prisma';
import { env } from '@/config/env';
import { consumeAgentQuota, utcDay } from '@/services/agent-quota.service';
import { createTestUser } from './helpers';

// L'agent est remplacé : on teste le quota, pas Anthropic
const chatAgentMock = vi.hoisted(() => vi.fn());
vi.mock('@/services/agent.service', () => ({ chatAgent: chatAgentMock }));

import app from '@/app';

const MIDI = new Date('2026-12-06T12:00:00Z');

async function nouvelUtilisateur(agentDailyQuota: number | null = null) {
  return prisma.user.create({
    data: { email: `quota-${Math.random()}@test.local`, password: 'x', agentDailyQuota },
  });
}

beforeEach(() => {
  chatAgentMock.mockReset();
  chatAgentMock.mockImplementation(async (_userId: string, res: Response) => {
    res.write('event: done\ndata: {}\n\n');
    res.end();
  });
});

describe('consumeAgentQuota', () => {
  it('accepte les requêtes sous la limite puis refuse', async () => {
    const user = await nouvelUtilisateur(2);

    expect(await consumeAgentQuota(user.id, MIDI)).toEqual({ allowed: true, used: 1, limit: 2 });
    expect(await consumeAgentQuota(user.id, MIDI)).toEqual({ allowed: true, used: 2, limit: 2 });
    expect(await consumeAgentQuota(user.id, MIDI)).toEqual({
      allowed: false,
      reason: 'user',
      limit: 2,
    });

    // Le refus n'incrémente pas le compteur
    const usage = await prisma.agentUsage.findFirstOrThrow({ where: { userId: user.id } });
    expect(usage.requests).toBe(2);
  });

  it('utilise AGENT_DAILY_QUOTA quand aucune surcharge n’est définie', async () => {
    const user = await nouvelUtilisateur();

    const result = await consumeAgentQuota(user.id, MIDI);

    expect(result).toMatchObject({ allowed: true, limit: env.agentDailyQuota });
  });

  it('refuse tout quand la surcharge vaut 0 (agent désactivé)', async () => {
    const user = await nouvelUtilisateur(0);

    expect(await consumeAgentQuota(user.id, MIDI)).toMatchObject({ allowed: false });
    expect(await prisma.agentUsage.count({ where: { userId: user.id } })).toBe(0);
  });

  it('repart à zéro le jour suivant (UTC)', async () => {
    const user = await nouvelUtilisateur(1);
    await consumeAgentQuota(user.id, MIDI);

    expect(await consumeAgentQuota(user.id, MIDI)).toMatchObject({ allowed: false });
    expect(await consumeAgentQuota(user.id, new Date('2026-12-07T00:00:01Z'))).toMatchObject({
      allowed: true,
      used: 1,
    });
  });

  it('ne laisse pas passer plus que la limite en cas de requêtes simultanées', async () => {
    const user = await nouvelUtilisateur(3);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => consumeAgentQuota(user.id, MIDI)),
    );

    expect(results.filter((r) => r.allowed)).toHaveLength(3);
  });

  it('refuse quand le plafond global du jour est atteint', async () => {
    const autre = await nouvelUtilisateur(1000);
    await prisma.agentUsage.create({
      data: { userId: autre.id, day: new Date(utcDay(MIDI)), requests: env.agentGlobalDailyQuota },
    });
    const user = await nouvelUtilisateur(10);

    expect(await consumeAgentQuota(user.id, MIDI)).toEqual({
      allowed: false,
      reason: 'global',
      limit: env.agentGlobalDailyQuota,
    });
  });
});

describe('POST /api/agent/chat : quota', () => {
  const body = { messages: [{ role: 'user', content: 'Bonjour' }] };

  it("répond 429 en JSON sans appeler l'agent quand le quota est atteint", async () => {
    const { token, user } = await createTestUser();
    await prisma.user.update({ where: { id: user.id }, data: { agentDailyQuota: 1 } });

    const premiere = await request(app)
      .post('/api/agent/chat')
      .set('Authorization', `Bearer ${token}`)
      .send(body);
    expect(premiere.status).toBe(200);
    expect(premiere.headers['x-agent-quota-remaining']).toBe('0');

    const seconde = await request(app)
      .post('/api/agent/chat')
      .set('Authorization', `Bearer ${token}`)
      .send(body);
    expect(seconde.status).toBe(429);
    expect(seconde.body.error).toMatch(/quota/);
    expect(chatAgentMock).toHaveBeenCalledTimes(1);
  });
});
