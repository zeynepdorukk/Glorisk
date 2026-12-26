/**
 * Provider-agnostic AI abstraction (ADR-008). Domain code depends
 * only on AiProvider; the OpenAI adapter is the first implementation
 * and a deterministic fake serves local development and tests.
 * Contract: the model receives computed facts and must cite every
 * fact by ID as [factId] in its text — the service layer verifies.
 */

import { AppError } from '../../errors.js';

export interface AiFact {
  id: string;
  label: string;
  value: string | number | boolean;
  source?: string;
}

export interface AiUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface AiResult {
  text: string;
  citations: string[];
  usage: AiUsage;
  provider: string;
  model: string;
}

export interface AiProvider {
  readonly name: string;
  readonly model: string;
  complete(request: { system: string; facts: AiFact[]; instructions: string[] }): Promise<AiResult>;
}

/** Deterministic stand-in used when no provider key is configured. */
export class FakeAiProvider implements AiProvider {
  readonly name = 'fake';
  readonly model = 'fake-local';

  async complete(request: { facts: AiFact[] }): Promise<AiResult> {
    const lines = request.facts.map((f) => `${f.label} = ${f.value} [${f.id}]`);
    return {
      text: `Based on ${request.facts.length} verified fact(s): ${lines.join('; ')}.`,
      citations: request.facts.map((f) => f.id),
      usage: { promptTokens: 0, completionTokens: 0 },
      provider: this.name,
      model: this.model,
    };
  }
}

export class OpenAiProvider implements AiProvider {
  readonly name = 'openai';

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async complete(request: { system: string; facts: AiFact[]; instructions: string[] }): Promise<AiResult> {
    const response = await this.fetchFn('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: request.system },
          {
            role: 'user',
            content: JSON.stringify({ facts: request.facts, instructions: request.instructions }),
          },
        ],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      throw new AppError(502, 'ai_upstream_error', `AI provider responded with HTTP ${response.status}`);
    }
    const payload = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = payload.choices?.[0]?.message?.content ?? '';
    if (!text) throw new AppError(502, 'ai_upstream_error', 'AI provider returned an empty response');
    return {
      text,
      citations: request.facts.map((f) => f.id),
      usage: {
        promptTokens: payload.usage?.prompt_tokens ?? 0,
        completionTokens: payload.usage?.completion_tokens ?? 0,
      },
      provider: this.name,
      model: this.model,
    };
  }
}

export function createAiProvider(config: { aiProvider: 'openai' | 'fake'; openAiApiKey?: string; openAiModel: string }): AiProvider {
  if (config.aiProvider === 'openai' && config.openAiApiKey) {
    return new OpenAiProvider(config.openAiApiKey, config.openAiModel);
  }
  return new FakeAiProvider();
}
