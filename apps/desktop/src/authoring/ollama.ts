import type { ReportUsage } from './ai-usage.js';
import { z } from 'zod';

const endpoint = 'http://127.0.0.1:11434';
const modelsSchema = z.object({ models: z.array(z.object({ name: z.string().min(1) })) });
const answerSchema = z.object({ message: z.object({ content: z.string().max(16_384) }) });
const draftSchema = z.strictObject({
  title: z.string().min(1).max(80),
  hostInstructions: z.string().min(1).max(500),
  clientInstructions: z.string().min(1).max(500),
  acceptanceChecks: z.array(z.string().min(1).max(200)).min(1).max(6),
});

export async function localModels(fetcher = fetch) {
  const response = await fetcher(endpoint + '/api/tags', {
    redirect: 'error', signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error('Ollama indisponivel.');
  return modelsSchema.parse(await response.json()).models.map(({ name }) => name).sort();
}

export async function draftPilot(model: string, details: { game: string; slug: string; port: number }, fetcher = fetch, report?: ReportUsage) {
  const body = JSON.stringify({
      model, stream: false, options: { num_predict: 1024 }, format: z.toJSONSchema(draftSchema),
      messages: [{
        role: 'user',
        content: 'Write a short Portuguese-Brazil playtest guide as JSON for an existing pinned multiplayer mod. '
          + 'Use the existing port, require disposable saves, and do not include shell commands, firewall changes, or installation paths. '
          + 'Include a shared-state check. Test environment: ' + JSON.stringify(details),
      }],
    });
  await report?.reserve?.(body, 1024);
  const response = await fetcher(endpoint + '/api/chat', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90_000),
    headers: { 'content-type': 'application/json' },
    body,
  });
  if (!response.ok) throw new Error('O Ollama recusou o pedido.');
  const data = await response.json();
  report?.(data);
  const answer = answerSchema.parse(data);
  return draftSchema.parse(JSON.parse(answer.message.content));
}

export async function generateOptions(model: string, prompt: string, output: z.ZodType, fetcher = fetch, report?: ReportUsage) {
  const body = JSON.stringify({
      model, stream: false, options: { num_predict: 1024 }, format: z.toJSONSchema(output),
      messages: [
        { role: 'system', content: 'Choose game configuration values using the supplied schema. Return only JSON. Never produce commands or code.' },
        { role: 'user', content: prompt },
      ],
    });
  await report?.reserve?.(body, 1024);
  const response = await fetcher(endpoint + '/api/chat', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90_000),
    headers: { 'content-type': 'application/json' },
    body,
  });
  if (!response.ok) throw new Error('O Ollama recusou o pedido de criação.');
  const data = await response.json();
  report?.(data);
  const answer = answerSchema.parse(data);
  return output.parse(JSON.parse(answer.message.content));
}
