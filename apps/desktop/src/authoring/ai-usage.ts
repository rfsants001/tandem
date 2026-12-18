import { createHash } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';

const count = z.int().nonnegative();
const usage = z.object({
  input_tokens: count.optional(), output_tokens: count.optional(),
  input_tokens_details: z.object({ cached_tokens: count.optional() }).nullish(),
  cache_read_input_tokens: count.nullish(), cache_creation_input_tokens: count.nullish(),
  prompt_eval_count: count.optional(), eval_count: count.optional(),
});
const modelId = z.string().regex(/^[\w./:+-]{1,160}$/);
const providerId = z.enum(['ollama', 'codex-account', 'claude-api']);
export const limits = z.strictObject({
  daily: count.max(100_000_000),
  strict: z.boolean().optional(), history: z.boolean().optional(),
  preferred: z.union([z.literal(''), modelId]),
});
const entry = z.object({
  provider: providerId, model: modelId, operation: z.enum(['receita', 'compatibilidade', 'recomendação', 'variante', 'ajuste', 'guia', 'campanha', 'integração']),
  success: z.boolean(), ms: count, input: count.optional(), output: count.optional(), cached: count.optional(),
});
type Entry = z.infer<typeof entry>;
const ledger = z.object({
  day: z.string(), limits, input: count, output: count, calls: count, partial: count, hits: count,
  recent: z.array(entry).max(25),
  history: z.array(z.strictObject({ day: z.string().max(10), calls: count, input: count, output: count,
    partial: count, hits: count })).max(30).default([]),
  reserved: count.default(0),
});

export type ReportUsage = ((raw: unknown) => void) & {
  reserve?: (payload: string, ceiling?: number) => Promise<void>;
};

class BudgetError extends Error {}
export const dailyBalance = (state: z.infer<typeof ledger>) =>
  Math.max(0, state.limits.daily - state.input - state.output - state.reserved);

export function tokenCounts(raw: unknown) {
  const data = usage.safeParse(raw).data;
  if (!data) return {};
  const input = data.input_tokens ?? data.prompt_eval_count;
  return {
    input: input === undefined ? undefined : input + (data.cache_read_input_tokens ?? 0) + (data.cache_creation_input_tokens ?? 0),
    output: data.output_tokens ?? data.eval_count,
    cached: data.input_tokens_details?.cached_tokens ?? data.cache_read_input_tokens ?? undefined,
  };
}

export class AiUsage {
  private cache = new Map<string, { expires: number; value: unknown }>();

  constructor(private readonly file: string) {}

  clear() { this.cache.clear(); }

  private async read() {
    const day = new Date().toLocaleDateString('sv-SE');
    let saved;
    try { saved = ledger.parse(JSON.parse(await readFile(this.file, 'utf8'))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Não foi possível verificar o consumo local de IA.');
    }
    if (saved?.day === day) return saved;
    const history = saved?.limits.history ? [{ day: saved.day, calls: saved.calls, input: saved.input,
      output: saved.output, partial: saved.partial, hits: saved.hits }, ...saved.history].slice(0, 30) : [];
    return ledger.parse({ day, history, limits: saved?.limits ?? { daily: 0, preferred: '' },
      input: 0, output: 0, calls: 0, partial: 0, hits: 0, recent: [] });
  }

  private async save(state: z.infer<typeof ledger>) {
    await writeFile(this.file + '.tmp', JSON.stringify(state), { mode: 0o600 });
    await rename(this.file + '.tmp', this.file);
  }

  async archiveUnreadable() {
    const text = await readFile(this.file, 'utf8');
    let data: unknown;
    try { data = JSON.parse(text); } catch { data = null; }
    if (ledger.safeParse(data).success) throw new Error('O contador já está disponível.');
    await rename(this.file, this.file + '.' + Date.now() + '.invalid');
    this.clear();
    // A damaged local meter must never silently remove an existing limit.
    const state = await this.read();
    state.limits.daily = 1;
    state.partial = 1;
    await this.save(state);
    return state;
  }

  async settings(update?: z.infer<typeof limits>) {
    const state = await this.read();
    if (update) {
      state.limits = limits.parse(update);
      if (!state.limits.history) state.history = [];
      await this.save(state);
    }
    return { ...state, balance: state.limits.daily ? dailyBalance(state) : null };
  }

  async select(models: string[]) {
    const { preferred } = (await this.read()).limits;
    const available = models.filter(id => modelId.safeParse(id).success);
    return available.find(id => id === preferred)
      ?? available.find(id => /(?:^|[-.:/])(mini|nano|haiku|small|[1-4]b)(?:$|[-.:/])/i.test(id)) ?? available[0];
  }

  // The workflow serializes all provider calls. Only validated results live briefly in memory.
  async run<T>(provider: string, model: string, operation: Entry['operation'], evidence: unknown,
    generate: (report: ReportUsage) => Promise<T>): Promise<T> {
    const state = await this.read();
    const name = modelId.parse(model);
    const source = providerId.parse(provider);
    const key = createHash('sha256').update(JSON.stringify([source, name, operation, evidence])).digest('hex');
    const hit = this.cache.get(key);
    if (hit && hit.expires > Date.now()) {
      state.hits++;
      await this.save(state);
      return hit.value as T;
    }
    if (state.limits.daily && (state.partial || state.reserved)) {
      throw new Error('Contagem de tokens incompleta. Aguarde o próximo dia ou desative o limite em Configurações.');
    }
    if (state.limits.daily && state.input + state.output >= state.limits.daily) {
      throw new Error('Limite diário de tokens informados atingido. Ajuste em Configurações.');
    }
    const started = performance.now();
    let counts: ReturnType<typeof tokenCounts> = {};
    let success = false, blocked = false;
    try {
      const report: ReportUsage = raw => { counts = tokenCounts(raw); };
      report.reserve = async (payload, ceiling) => {
        if (!state.limits.daily) return;
        if (state.limits.strict && !ceiling) {
          throw new BudgetError('O provedor não confirma um teto de saída. Use outro provedor ou desative a reserva rígida.');
        }
        // Budget UTF-8 bytes for the full request including schema, plus template overhead.
        const estimate = Buffer.byteLength(payload) + 512 + (ceiling ?? 1024);
        if (estimate > dailyBalance(state)) throw new BudgetError('Saldo insuficiente. Disponível ' +
          dailyBalance(state) + ' · reserva necessária ' + estimate + ' tokens.');
        state.reserved = estimate;
        await this.save(state);
      };
      const result = await generate(report);
      success = true;
      for (const [id, item] of this.cache) if (item.expires <= Date.now()) this.cache.delete(id);
      if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, { value: result, expires: Date.now() + 600_000 });
      return result;
    } catch (error) {
      if (error instanceof BudgetError) blocked = true;
      throw error;
    } finally {
      if (!blocked) {
        state.reserved = 0;
        const record = entry.parse({ provider: source, model: name, operation, success, ...counts, ms: Math.round(performance.now() - started) });
        state.calls++;
        if (record.input === undefined || record.output === undefined) state.partial++;
        state.input += record.input ?? 0;
        state.output += record.output ?? 0;
        state.recent = [record, ...state.recent].slice(0, 25);
        await this.save(state);
      }
    }
  }
}
