import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AgentTool } from '@/types/agent.types';

const streamMock = vi.hoisted(() => vi.fn());

vi.mock('@/config/anthropic', () => ({ default: { messages: { stream: streamMock } } }));

import { runAgenticLoop } from '@/services/agent-loop';

/** Faux flux Anthropic : ne se termine que si on l'annule (comme la vraie connexion HTTP) */
function fluxQuiNeRepondJamais(_body: unknown, options?: { signal?: AbortSignal }) {
  return {
    on: vi.fn(),
    finalMessage: () =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(options.signal?.reason));
      }),
  };
}

const baseOptions = {
  messages: [{ role: 'user' as const, content: 'Bonjour' }],
  systemPrompt: 'test',
  tools: [] as AgentTool[],
  maxIterations: 3,
  onText: vi.fn(),
  onToolCall: vi.fn(),
  userId: 'u1',
};

beforeEach(() => streamMock.mockReset());

describe('runAgenticLoop : annulation', () => {
  it("transmet le signal à l'appel Anthropic", async () => {
    streamMock.mockImplementation(fluxQuiNeRepondJamais);
    const controller = new AbortController();

    const run = runAgenticLoop({ ...baseOptions, signal: controller.signal });
    controller.abort(new Error('Client disconnected'));

    await expect(run).rejects.toThrow('Client disconnected');
    expect(streamMock.mock.calls[0]?.[1]).toEqual({ signal: controller.signal });
  });

  it("n'appelle pas Anthropic si la requête est déjà annulée", async () => {
    const controller = new AbortController();
    controller.abort(new Error('déjà annulé'));

    await expect(runAgenticLoop({ ...baseOptions, signal: controller.signal })).rejects.toThrow(
      'déjà annulé',
    );
    expect(streamMock).not.toHaveBeenCalled();
  });

  it("n'exécute pas les tools si l'annulation arrive pendant la génération", async () => {
    const execute = vi.fn();
    const controller = new AbortController();
    streamMock.mockImplementation(() => ({
      on: vi.fn(),
      finalMessage: async () => {
        controller.abort(new Error('annulé après la génération'));
        return {
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 't1', name: 'get_weather', input: {} }],
        };
      },
    }));
    const tool = { definition: { name: 'get_weather' }, execute } as unknown as AgentTool;

    await expect(
      runAgenticLoop({ ...baseOptions, tools: [tool], signal: controller.signal }),
    ).rejects.toThrow('annulé après la génération');
    expect(execute).not.toHaveBeenCalled();
  });

  it('fonctionne normalement sans signal', async () => {
    streamMock.mockImplementation(() => ({
      on: vi.fn(),
      finalMessage: async () => ({
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Salut' }],
      }),
    }));

    const result = await runAgenticLoop(baseOptions);

    expect(result).toHaveLength(2);
    expect(streamMock.mock.calls[0]?.[1]).toEqual({});
  });
});

describe('runAgenticLoop : prompt caching', () => {
  it('met en cache tools + système et la fin de conversation', async () => {
    streamMock.mockImplementation(() => ({
      on: vi.fn(),
      finalMessage: async () => ({
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Salut' }],
        usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 2000 },
      }),
    }));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await runAgenticLoop(baseOptions);

    const params = streamMock.mock.calls[0]?.[0];
    // Repère explicite sur le dernier bloc système (couvre aussi les tools, rendus avant)
    expect(params.system).toEqual([
      { type: 'text', text: 'test', cache_control: { type: 'ephemeral' } },
    ]);
    // Cache automatique pour l'historique
    expect(params.cache_control).toEqual({ type: 'ephemeral' });
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('cache_lu=2000'));
  });
});
