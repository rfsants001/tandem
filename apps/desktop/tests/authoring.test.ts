import { describe, expect, it, vi } from 'vitest';
import { draftPilot, localModels } from '../src/authoring/ollama.js';

describe('local pilot authoring', () => {
  it('discovers a model and requests a structured playtest guide without sending game files', async () => {
    const guide = {
      title: 'Teste da fábrica',
      hostInstructions: 'Inicie uma sessão usando progresso descartável.',
      clientInstructions: 'Entre pelo IP privado do anfitrião.',
      acceptanceChecks: ['Venda uma lata e compare os saldos.'],
    };
    const service = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ models: [{ name: 'fixture-model' }] }))
      .mockResolvedValueOnce(Response.json({ message: { content: JSON.stringify(guide) } }));
    const [model] = await localModels(service);
    expect(await draftPilot(model!, { slug: 'can-em-all', game: 'Can Em All', port: 27555 }, service)).toEqual(guide);
    expect(service.mock.calls[0]?.[0]).toBe('http://127.0.0.1:11434/api/tags');
    const [url, request] = service.mock.calls[1]!;
    expect(url).toBe('http://127.0.0.1:11434/api/chat');
    expect(request?.redirect).toBe('error');
    const body = JSON.parse(String(request?.body));
    expect(body.model).toBe('fixture-model');
    expect(body.stream).toBe(false);
    expect(body.messages[0].content).toContain('27555');
    expect(body.messages[0].content).not.toContain('manifest.json');
  });

  it('rejects response fields that could modify the package', async () => {
    const service = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      message: { content: JSON.stringify({
        title: 'Fixture', hostInstructions: 'Host', clientInstructions: 'Join',
        acceptanceChecks: ['Compare'], executable: 'untrusted.exe',
      }) },
    }));
    await expect(draftPilot('fixture-model', { slug: 'can-em-all', game: 'Can Em All', port: 27555 }, service)).rejects.toThrow();
  });
});
