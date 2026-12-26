import type { AiFact, AiProvider } from './provider.js';
import { unprocessable } from '../../errors.js';

const SYSTEM_TEMPLATE = [
  'You write concise, professional business analysis.',
  'Use ONLY the facts provided in the user message. Never invent numbers, dates or sources.',
  'Cite every fact inline as [factId] exactly as given.',
  'If a needed fact is absent, say it is missing instead of guessing.',
].join(' ');

/**
 * Generates narrative from computed facts and verifies citation
 * fidelity: every fact ID must appear in the output text, otherwise
 * the result is rejected rather than returned to the client.
 */
export async function generateNarrative(
  provider: AiProvider,
  input: { facts: AiFact[]; instructions?: string[] },
) {
  const result = await provider.complete({
    system: SYSTEM_TEMPLATE,
    facts: input.facts,
    instructions: input.instructions ?? [],
  });
  const missing = input.facts.map((f) => f.id).filter((id) => !result.text.includes(`[${id}]`));
  if (missing.length > 0) {
    throw unprocessable('AI response omitted required fact citations', { missing });
  }
  return result;
}
