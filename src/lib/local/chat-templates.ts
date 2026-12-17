/**
 * ─── AWE System — Per-model chat templates (Arm L) ──────────────────────────
 *
 * Audit finding V4 / spec §10.2-4: the local path sent a RAW prompt string
 * with no chat-template markers. Instruction-tuned models (Gemma, Qwen)
 * were trained with specific turn delimiters; a missing or wrong template is
 * a silent accuracy failure — the model often still answers, just worse.
 *
 * Templates are selected per model in `src/lib/config.ts` (`chatTemplate`),
 * applied in the local pipeline before generation, and recorded by template
 * id in every result (L1 contract).
 */

export type ChatTemplateId = 'gemma' | 'qwen' | 'chatml' | 'none';

export interface ChatTurn {
  role: 'user' | 'model' | 'system';
  content: string;
}

/**
 * Apply the model's chat template. A system instruction, when present, is
 * folded into the first user turn for gemma (Gemma 2/3 web conversions have
 * no separate system role) and emitted as a system turn for qwen/chatml.
 */
export function applyChatTemplate(templateId: ChatTemplateId, turns: ChatTurn[]): string {
  if (templateId === 'none') {
    return turns.map((t) => t.content).join('\n\n');
  }
  if (templateId === 'gemma') {
    // Gemma 2/3 format: <start_of_turn>user … <end_of_turn> <start_of_turn>model
    // (the model turn is opened but left for the model to complete).
    const userText = turns
      .map((t) => (t.role === 'system' ? `${t.content}\n\n` : t.role === 'user' ? `${t.content}\n\n` : ''))
      .join('')
      .trim();
    return `<start_of_turn>user\n${userText}<end_of_turn>\n<start_of_turn>model\n`;
  }
  const imStart = '<|im_start|>';
  const imEnd = '<|im_end|>';
  if (templateId === 'qwen') {
    // Qwen2.5 instruct: ChatML without a forced default system prompt.
    const parts: string[] = [];
    const system = turns.filter((t) => t.role === 'system').map((t) => t.content).join('\n\n');
    if (system) parts.push(`${imStart}system\n${system}${imEnd}\n`);
    for (const t of turns) {
      if (t.role === 'user') parts.push(`${imStart}user\n${t.content}${imEnd}\n`);
    }
    parts.push(`${imStart}assistant\n`);
    return parts.join('');
  }
  // chatml: generic ChatML with a default system turn when none supplied.
  const parts: string[] = [];
  const system = turns.filter((t) => t.role === 'system').map((t) => t.content).join('\n\n');
  parts.push(`${imStart}system\n${system || 'You are a helpful assistant.'}${imEnd}\n`);
  for (const t of turns) {
    if (t.role === 'user') parts.push(`${imStart}user\n${t.content}${imEnd}\n`);
  }
  parts.push(`${imStart}assistant\n`);
  return parts.join('');
}

/** Map a catalogue chat-template id to its canonical turn format. */
export function templateForModel(chatTemplate: ChatTemplateId | undefined): ChatTemplateId {
  return chatTemplate ?? 'none';
}
