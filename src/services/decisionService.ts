import { Attachment } from 'discord.js';

export const OPENROUTER_DECISIONS_URL = 'https://openrouter.ai/api/alpha/decisions';
export const DEFAULT_DECISION_TIMEOUT_MS = 20_000;
export const DECISION_THRESHOLD = 0.5;

export interface DecisionRequestParams {
  apiKey: string;
  model: string;
  fallbackModel?: string;
  state: any;
  questions: Record<string, any>;
  timeoutMs?: number;
}

/**
 * Call OpenRouter's Decisions endpoint. Returns the typed answers map or null
 * on any error (callers should apply their own safe fallback).
 */
export async function askDecisions(params: DecisionRequestParams): Promise<Record<string, any> | null> {
  const models = [...new Set([params.model, params.fallbackModel].filter(Boolean))] as string[];
  for (const model of models) {
    const answers = await askDecisionsOnce({ ...params, model });
    if (answers) return answers;
  }
  return null;
}

async function askDecisionsOnce({
  apiKey,
  model,
  state,
  questions,
  timeoutMs = DEFAULT_DECISION_TIMEOUT_MS,
}: DecisionRequestParams): Promise<Record<string, any> | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(OPENROUTER_DECISIONS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'X-Title': 'Pact Discord Bot',
      },
      body: JSON.stringify({ model, state, questions }),
      signal: controller.signal,
    });

    const rawBody = await response.text();
    let parsed: any = null;
    try {
      parsed = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      const errorMessage =
        typeof parsed?.error?.message === 'string'
          ? parsed.error.message
          : rawBody.slice(0, 300) || `HTTP ${response.status}`;
      console.warn(`OpenRouter decision request failed (HTTP ${response.status}): ${errorMessage}`);
      return null;
    }

    if (!parsed?.answers || typeof parsed.answers !== 'object') {
      console.warn('OpenRouter decision response contained no answers');
      return null;
    }

    return parsed.answers as Record<string, any>;
  } catch (error: any) {
    if (error?.name === 'AbortError') {
      console.warn('OpenRouter decision request timed out');
    } else {
      console.warn('OpenRouter decision request failed:', error?.message || error);
    }
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export function getNoulProbability(
  answers: Record<string, any> | null,
  key: string
): number | null {
  const value = answers?.[key]?.noul;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function getNoulBoolean(
  answers: Record<string, any> | null,
  key: string,
  threshold = DECISION_THRESHOLD
): boolean | null {
  const probability = getNoulProbability(answers, key);
  return probability === null ? null : probability >= threshold;
}

export function getChoiceAnswer(
  answers: Record<string, any> | null,
  key: string
): string | null {
  const choice = answers?.[key]?.choice;
  return typeof choice === 'string' && choice ? choice : null;
}

export function getImageMimeType(attachment: Attachment): string | null {
  const contentType = attachment.contentType?.toLowerCase().split(';')[0].trim();
  if (contentType === 'image/jpg') return 'image/jpeg';
  if (
    contentType === 'image/png' ||
    contentType === 'image/jpeg' ||
    contentType === 'image/gif' ||
    contentType === 'image/webp' ||
    contentType === 'image/bmp'
  ) {
    return contentType;
  }

  const name = (attachment.name ?? attachment.url).toLowerCase();
  if (/\.png(\?|$)/.test(name)) return 'image/png';
  if (/\.jpe?g(\?|$)/.test(name)) return 'image/jpeg';
  if (/\.gif(\?|$)/.test(name)) return 'image/gif';
  if (/\.webp(\?|$)/.test(name)) return 'image/webp';
  if (/\.bmp(\?|$)/.test(name)) return 'image/bmp';
  return null;
}

/**
 * Download a Discord image attachment and return it as a base64 data URL.
 */
export async function downloadAttachmentImage(
  attachment: Attachment,
  maxBytes = 10 * 1024 * 1024
): Promise<string | null> {
  const mimeType = getImageMimeType(attachment);
  if (!mimeType) return null;
  if (attachment.size > maxBytes) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(attachment.url, { signal: controller.signal });
    if (!response.ok) return null;
    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > maxBytes) return null;
    return `data:${mimeType};base64,${Buffer.from(arrayBuffer).toString('base64')}`;
  } catch (error) {
    console.warn('Failed to download image attachment:', error);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
