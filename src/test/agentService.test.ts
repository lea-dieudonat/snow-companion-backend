import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import prisma from '@/config/prisma';

const loopMock = vi.hoisted(() => vi.fn());
vi.mock('@/services/agent-loop', () => ({ runAgenticLoop: loopMock }));

import { chatAgent } from '@/services/agent.service';

/** Fausse réponse HTTP : on y enregistre ce qui est écrit et on peut simuler la déconnexion */
function fauxRes() {
  const res = new EventEmitter() as EventEmitter & {
    write: unknown;
    end: unknown;
    chunks: string[];
  };
  res.chunks = [];
  res.write = vi.fn((chunk: string) => res.chunks.push(chunk));
  res.end = vi.fn();
  return res;
}

/** Faux appel Anthropic : capture le signal et ne se termine que s'il est annulé */
function boucleBloquee() {
  let signal: AbortSignal | undefined;
  loopMock.mockImplementation(
    (opts: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        signal = opts.signal;
        opts.signal.addEventListener('abort', () => reject(opts.signal.reason));
      }),
  );
  return () => signal;
}

let userId: string;

beforeEach(async () => {
  loopMock.mockReset();
  const user = await prisma.user.create({
    data: { email: `agent-${Date.now()}@test.local`, password: 'x', name: 'Agent' },
  });
  userId = user.id;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const messages = [{ role: 'user' as const, content: 'Bonjour' }];

describe('chatAgent : annulation', () => {
  it('annule le signal quand le client ferme la connexion', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const getSignal = boucleBloquee();
    const res = fauxRes();

    const run = chatAgent(userId, res as unknown as Response, messages);
    await vi.waitFor(() => expect(getSignal()).toBeDefined());
    expect(getSignal()?.aborted).toBe(false);

    res.emit('close');
    await run;

    expect(getSignal()?.aborted).toBe(true);
    expect(res.chunks).toHaveLength(0); // personne à qui répondre
  });

  it("ne coupe rien quand la réponse se termine normalement ('close' après end)", async () => {
    loopMock.mockResolvedValue([{ role: 'assistant', content: 'Salut' }]);
    const res = fauxRes();

    await chatAgent(userId, res as unknown as Response, messages);
    res.emit('close');

    expect(res.chunks.join('')).toContain('event: done');
  });

  it('annule le signal et envoie une erreur au timeout', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const getSignal = boucleBloquee();
    const res = fauxRes();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const run = chatAgent(userId, res as unknown as Response, messages);
    await vi.waitFor(() => expect(getSignal()).toBeDefined());
    await vi.advanceTimersByTimeAsync(60_000);
    await run;

    expect(getSignal()?.aborted).toBe(true);
    expect(res.chunks.join('')).toContain('pas pu répondre dans les temps');
  });

  it("ne renvoie pas le message brut d'une erreur interne", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    loopMock.mockRejectedValue(new Error('401 invalid x-api-key sk-ant-secret'));
    const res = fauxRes();

    await chatAgent(userId, res as unknown as Response, messages);

    const sortie = res.chunks.join('');
    expect(sortie).toContain('event: error');
    expect(sortie).not.toContain('sk-ant');
  });
});

/** Lit l'id renvoyé dans l'événement 'done' (undefined si absent) */
function idDansDone(chunks: string[]): string | undefined {
  const done = chunks.find((c) => c.startsWith('event: done'));
  if (!done) throw new Error("pas d'événement done");
  return JSON.parse(done.split('data: ')[1] ?? '{}').conversationId;
}

const reponseFinale = [
  { role: 'user', content: 'Bonjour' },
  { role: 'assistant', content: [{ type: 'text', text: 'Salut !' }] },
];

describe('chatAgent : sauvegarde de la conversation', () => {
  it("crée une nouvelle conversation quand l'id est inconnu", async () => {
    loopMock.mockResolvedValue(reponseFinale);
    const res = fauxRes();

    await chatAgent(userId, res as unknown as Response, messages, 'id-inexistant');

    const id = idDansDone(res.chunks);
    if (!id) throw new Error('conversationId absent du done');
    expect(id).not.toBe('id-inexistant');
    expect(await prisma.agentConversation.count({ where: { id, userId } })).toBe(1);
  });

  it("ne touche pas à la conversation d'un autre compte (id resté dans le navigateur)", async () => {
    const autre = await prisma.user.create({
      data: { email: `autre-${Date.now()}@test.local`, password: 'x' },
    });
    const convAutre = await prisma.agentConversation.create({
      data: { userId: autre.id, messages: [] },
    });
    loopMock.mockResolvedValue(reponseFinale);
    const res = fauxRes();

    await chatAgent(userId, res as unknown as Response, messages, convAutre.id);

    expect(idDansDone(res.chunks)).not.toBe(convAutre.id);
    const intacte = await prisma.agentConversation.findUniqueOrThrow({
      where: { id: convAutre.id },
    });
    expect(intacte.messages).toEqual([]);
  });

  it('met à jour la conversation existante', async () => {
    const conv = await prisma.agentConversation.create({ data: { userId, messages: [] } });
    loopMock.mockResolvedValue(reponseFinale);
    const res = fauxRes();

    await chatAgent(userId, res as unknown as Response, messages, conv.id);

    expect(idDansDone(res.chunks)).toBe(conv.id);
    const maj = await prisma.agentConversation.findUniqueOrThrow({ where: { id: conv.id } });
    expect(maj.messages).toEqual(reponseFinale);
  });

  it("termine par 'done' même si la sauvegarde échoue après la réponse", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const conv = await prisma.agentConversation.create({ data: { userId, messages: [] } });
    // La conversation disparaît pendant que l'agent répond : l'update échouera
    loopMock.mockImplementation(async () => {
      await prisma.agentConversation.delete({ where: { id: conv.id } });
      return reponseFinale;
    });
    const res = fauxRes();

    await chatAgent(userId, res as unknown as Response, messages, conv.id);

    const sortie = res.chunks.join('');
    expect(sortie).toContain('event: done');
    expect(sortie).not.toContain('event: error');
    expect(idDansDone(res.chunks)).toBeUndefined();
  });
});
