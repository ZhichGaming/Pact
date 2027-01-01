import fs from 'fs';
import path from 'path';
import { AiReasoningEffort, Config, GuildConfig, ResolvedAiConfig } from '../types';

export const CONFIG_PATH = path.join(__dirname, '..', '..', 'config.json');

export const DEFAULT_MIN_SESSION_MINUTES = 10;
export const DEFAULT_MAX_SESSION_MINUTES = 5 * 60; // 5 hours
export const DEFAULT_REMINDER_DELAY_MINUTES = 3;

export const DEFAULT_AI_MODEL = 'nvidia/nemotron-3.5-super-vl:free';
export const DEFAULT_AI_DECISION_MODEL = 'perplexity/pplx-decider-v1.3:free';
export const DEFAULT_AI_FALLBACK_MODEL = 'google/gemma-4-31b-it:free';
export const DEFAULT_AI_DECISION_FALLBACK_MODEL = 'langchain/raven-1:free';
export const DEFAULT_AI_HISTORY_LIMIT = 10;
export const DEFAULT_AI_FOLLOW_UP_MESSAGES = 10;
export const DEFAULT_AI_REASONING: AiReasoningEffort = 'medium';
export const DEFAULT_AI_MAX_TOKENS = 2048;
const MAX_AI_HISTORY_LIMIT = 100;
const MAX_AI_FOLLOW_UP_MESSAGES = 100;
const MAX_AI_TOKENS = 8192;
const AI_REASONING_VALUES: AiReasoningEffort[] = ['off', 'low', 'medium', 'high'];

let cachedConfig: Config | null = null;
let cachedMtimeMs = -1;

function defaultConfig(): Config {
  return {
    reminderDelayMinutes: DEFAULT_REMINDER_DELAY_MINUTES,
    sessionPolicy: {
      minMinutes: DEFAULT_MIN_SESSION_MINUTES,
      maxMinutes: DEFAULT_MAX_SESSION_MINUTES,
    },
    ai: {
      enabled: true,
      model: DEFAULT_AI_MODEL,
      decisionModel: DEFAULT_AI_DECISION_MODEL,
      fallbackModel: DEFAULT_AI_FALLBACK_MODEL,
      decisionFallbackModel: DEFAULT_AI_DECISION_FALLBACK_MODEL,
      historyLimit: DEFAULT_AI_HISTORY_LIMIT,
      followUpMessages: DEFAULT_AI_FOLLOW_UP_MESSAGES,
      reasoning: DEFAULT_AI_REASONING,
      maxTokens: DEFAULT_AI_MAX_TOKENS,
    },
    guilds: {},
  };
}

function normalizeAiConfig(raw: any): ResolvedAiConfig {
  const ai = raw && typeof raw === 'object' ? raw : {};
  const historyRaw = Number(ai.historyLimit);
  const followUpRaw = Number(ai.followUpMessages);
  const maxTokensRaw = Number(ai.maxTokens);
  const reasoningRaw = typeof ai.reasoning === 'string' ? ai.reasoning.toLowerCase() : '';

  return {
    enabled: typeof ai.enabled === 'boolean' ? ai.enabled : true,
    model:
      typeof ai.model === 'string' && ai.model.trim()
        ? ai.model.trim()
        : DEFAULT_AI_MODEL,
    decisionModel:
      typeof ai.decisionModel === 'string' && ai.decisionModel.trim()
        ? ai.decisionModel.trim()
        : DEFAULT_AI_DECISION_MODEL,
    fallbackModel:
      typeof ai.fallbackModel === 'string' && ai.fallbackModel.trim()
        ? ai.fallbackModel.trim()
        : DEFAULT_AI_FALLBACK_MODEL,
    decisionFallbackModel:
      typeof ai.decisionFallbackModel === 'string' && ai.decisionFallbackModel.trim()
        ? ai.decisionFallbackModel.trim()
        : DEFAULT_AI_DECISION_FALLBACK_MODEL,
    historyLimit:
      Number.isFinite(historyRaw) && historyRaw >= 1
        ? Math.min(MAX_AI_HISTORY_LIMIT, Math.floor(historyRaw))
        : DEFAULT_AI_HISTORY_LIMIT,
    followUpMessages:
      Number.isFinite(followUpRaw) && followUpRaw >= 0
        ? Math.min(MAX_AI_FOLLOW_UP_MESSAGES, Math.floor(followUpRaw))
        : DEFAULT_AI_FOLLOW_UP_MESSAGES,
    reasoning: AI_REASONING_VALUES.includes(reasoningRaw as AiReasoningEffort)
      ? (reasoningRaw as AiReasoningEffort)
      : DEFAULT_AI_REASONING,
    maxTokens:
      Number.isFinite(maxTokensRaw) && maxTokensRaw > 0
        ? Math.min(MAX_AI_TOKENS, Math.floor(maxTokensRaw))
        : DEFAULT_AI_MAX_TOKENS,
    systemPrompt:
      typeof ai.systemPrompt === 'string' && ai.systemPrompt.trim()
        ? ai.systemPrompt.trim()
        : undefined,
  };
}

function normalizeConfig(raw: any): Config {
  const base = defaultConfig();
  if (!raw || typeof raw !== 'object') {
    return base;
  }

  const minRaw = Number(raw.sessionPolicy?.minMinutes);
  const maxRaw = Number(raw.sessionPolicy?.maxMinutes);

  return {
    ...base,
    ...raw,
    reminderDelayMinutes:
      typeof raw.reminderDelayMinutes === 'number'
        ? raw.reminderDelayMinutes
        : DEFAULT_REMINDER_DELAY_MINUTES,
    sessionPolicy: {
      minMinutes:
        Number.isFinite(minRaw) && minRaw >= 0
          ? minRaw
          : DEFAULT_MIN_SESSION_MINUTES,
      maxMinutes:
        Number.isFinite(maxRaw) && maxRaw > 0
          ? maxRaw
          : DEFAULT_MAX_SESSION_MINUTES,
    },
    ai: normalizeAiConfig(raw.ai),
    guilds: raw.guilds && typeof raw.guilds === 'object' ? raw.guilds : {},
  };
}

/**
 * Load config.json, using an mtime check so edits made directly on disk
 * (e.g. by /setup or /calendar) are picked up without re-parsing every call.
 */
export function loadConfig(): Config {
  try {
    const stat = fs.statSync(CONFIG_PATH);
    if (cachedConfig && stat.mtimeMs === cachedMtimeMs) {
      return cachedConfig;
    }

    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    cachedConfig = normalizeConfig(parsed);
    cachedMtimeMs = stat.mtimeMs;
    return cachedConfig;
  } catch (error: any) {
    if (error?.code !== 'ENOENT') {
      console.error('Error loading config.json:', error);
    }
    cachedConfig = null;
    cachedMtimeMs = -1;
    return defaultConfig();
  }
}

export function saveConfig(config: Config): void {
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
    cachedConfig = config;
    try {
      cachedMtimeMs = fs.statSync(CONFIG_PATH).mtimeMs;
    } catch {
      cachedMtimeMs = -1;
    }
  } catch (error) {
    console.error('Error saving config.json:', error);
    throw error;
  }
}

export function getGuildConfig(guildId: string): GuildConfig | undefined {
  return loadConfig().guilds[guildId];
}

export function getAiConfig(): ResolvedAiConfig {
  return loadConfig().ai ?? normalizeAiConfig({});
}

export interface SessionPolicy {
  minMinutes: number;
  maxMinutes: number;
}

export function getSessionPolicy(): SessionPolicy {
  const config = loadConfig();
  const min = config.sessionPolicy?.minMinutes ?? DEFAULT_MIN_SESSION_MINUTES;
  const max = config.sessionPolicy?.maxMinutes ?? DEFAULT_MAX_SESSION_MINUTES;

  if (!Number.isFinite(min) || min < 0) {
    return {
      minMinutes: DEFAULT_MIN_SESSION_MINUTES,
      maxMinutes: DEFAULT_MAX_SESSION_MINUTES,
    };
  }
  // Guard against an inverted/equal policy.
  if (!Number.isFinite(max) || max <= min) {
    return {
      minMinutes: DEFAULT_MIN_SESSION_MINUTES,
      maxMinutes: DEFAULT_MAX_SESSION_MINUTES,
    };
  }

  return { minMinutes: min, maxMinutes: max };
}
