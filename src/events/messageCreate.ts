import { Events, Message } from 'discord.js';
import { getAiConfig } from '../utils/config';
import {
  AiTimeoutError,
  buildChatMessages,
  decideShouldReply,
  generateAiReply,
  messagesContainImages,
  OpenRouterError,
} from '../services/aiService';
import { ResolvedAiConfig } from '../types';
import { logError } from '../utils/errorLogger';
import { recordBreakReasonFromMessage } from '../services/breakReasonService';
import { handleEnvExampleMessage, handleEnvPhotoMessage } from '../services/prebuiltHabitService';

export const name = Events.MessageCreate;

const DISCORD_MESSAGE_LIMIT = 2000;
const TYPING_REFRESH_MS = 8_000;
const ACTIVE_WINDOW_TIMEOUT_MS = 10 * 60 * 1000;

interface ActiveConversation {
  remaining: number;
  lastActivityAt: number;
}

const activeChannels = new Map<string, ActiveConversation>();
const channelQueues = new Map<string, Promise<void>>();
let warnedMissingApiKey = false;

function splitIntoChunks(text: string): string[] {
  const chunks: string[] = [];
  let remaining = text.trim();

  while (remaining.length > DISCORD_MESSAGE_LIMIT) {
    let splitAt = remaining.lastIndexOf('\n', DISCORD_MESSAGE_LIMIT);
    if (splitAt < DISCORD_MESSAGE_LIMIT * 0.5) {
      const spaceAt = remaining.lastIndexOf(' ', DISCORD_MESSAGE_LIMIT);
      splitAt = spaceAt > 0 ? spaceAt : DISCORD_MESSAGE_LIMIT;
    }
    chunks.push(remaining.slice(0, splitAt).trimEnd());
    remaining = remaining.slice(splitAt).trimStart();
  }

  if (remaining) chunks.push(remaining);
  return chunks.length > 0 ? chunks : ['I do not have a reply for that.'];
}

async function safeReply(message: Message, content: string): Promise<void> {
  if (!message.channel.isSendable()) return;

  try {
    await message.reply({
      content: content.slice(0, DISCORD_MESSAGE_LIMIT),
      allowedMentions: { parse: [], repliedUser: true },
    });
  } catch (error) {
    console.error('Failed to send AI chatbot reply:', error);
  }
}

async function sendChunkedReply(message: Message, content: string): Promise<void> {
  if (!message.channel.isSendable()) return;

  const chunks = splitIntoChunks(content);
  await message.reply({
    content: chunks[0],
    allowedMentions: { parse: [], repliedUser: true },
  });

  for (const chunk of chunks.slice(1)) {
    await message.channel.send({
      content: chunk,
      allowedMentions: { parse: [] },
    });
  }
}

function startTyping(message: Message): { stop: () => void } {
  const channel = message.channel;
  const sendTyping = async () => {
    if (!channel.isTextBased() || !('sendTyping' in channel)) return;
    try {
      await channel.sendTyping();
    } catch {
      // Typing indicator failures are harmless.
    }
  };

  void sendTyping();
  const interval = setInterval(() => {
    void sendTyping();
  }, TYPING_REFRESH_MS);

  return { stop: () => clearInterval(interval) };
}

function getFriendlyErrorMessage(error: unknown, hadImages: boolean): string {
  if (error instanceof OpenRouterError) {
    if (error.status === 200) {
      return 'The AI returned an empty response. Try again.';
    }
    if (error.status === 429) {
      return 'The AI is out of free requests right now. Try again later.';
    }
    if (error.status === 402) {
      return 'AI credits are unavailable right now. Try again later.';
    }
    if (error.status === 401 || error.status === 403) {
      return 'The AI key is not working. An admin should check OPENROUTER_API_KEY.';
    }
    if (error.status === 413) {
      return 'That image is too large for the AI. Try a smaller image.';
    }
    if (hadImages && (error.status >= 500 || error.status === 400 || error.status === 422)) {
      return 'The AI could not process that image right now. Try again later or send text only.';
    }
    if (error.status === 400 || error.status === 422) {
      return 'The AI could not process that request. Try a different message.';
    }
    if (error.status === 404) {
      return 'The AI model is not available for this request right now. Try again later.';
    }
    if (error.status >= 500) {
      return 'The AI service is having problems. Try again later.';
    }
  }

  if (error instanceof AiTimeoutError) {
    return 'The AI took too long to answer. Try again.';
  }

  return 'Something went wrong while generating a reply. Try again.';
}

function enqueueChannel(channelKey: string, task: () => Promise<void>): Promise<void> {
  const previous = channelQueues.get(channelKey) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(task)
    .catch(error => {
      console.error('AI chatbot task failed:', error);
    });

  channelQueues.set(channelKey, next);
  void next.finally(() => {
    if (channelQueues.get(channelKey) === next) {
      channelQueues.delete(channelKey);
    }
  });

  return next;
}

function isNoResponseReply(text: string): boolean {
  const normalized = text
    .trim()
    .replace(/^[([*_`"']+/, '')
    .replace(/[)\]*_`"'.!\s]+$/, '')
    .trim()
    .toLowerCase();
  return normalized === '' || normalized === 'no response' || normalized === 'no reply';
}

async function processMessage(
  message: Message,
  config: ResolvedAiConfig,
  apiKey: string,
  needsDecision: boolean
): Promise<void> {
  if (!message.channel.isTextBased() || !message.channel.isSendable()) return;

  let typing: { stop: () => void } | null = null;
  let hasImages = false;

  try {
    // Make sure the bot is actually a member of the thread it was pinged in.
    if (message.channel.isThread()) {
      await message.channel.join().catch(() => undefined);
    }

    const fetched = await message.channel.messages.fetch({
      limit: config.historyLimit,
      before: message.id,
    });
    const history = Array.from(fetched.values()).sort(
      (a, b) => a.createdTimestamp - b.createdTimestamp
    );

    // Follow-up messages in the active window must pass the decision model
    // boolean check before the main chatbot model is called.
    if (needsDecision) {
      const shouldReply = await decideShouldReply({
        apiKey,
        config,
        trigger: message,
        history,
      });
      if (!shouldReply) {
        console.log(`🤐 AI decider skipped replying to message ${message.id}`);
        return;
      }
    }

    typing = startTyping(message);
    const chatMessages = await buildChatMessages({ trigger: message, history, config });
    hasImages = messagesContainImages(chatMessages);
    const reply = await generateAiReply({
      apiKey,
      config,
      messages: chatMessages,
      toolContext: { userId: message.author.id, guildId: message.guildId ?? '', client: message.client },
    });

    // Never send the model's "(no response)" placeholder to the channel.
    if (isNoResponseReply(reply)) {
      console.log(`🤐 AI model returned no-response sentinel for message ${message.id}; staying silent`);
      return;
    }

    await sendChunkedReply(message, reply);
  } catch (error) {
    if (error instanceof OpenRouterError) {
      console.error(`AI chatbot API error (HTTP ${error.status}): ${error.message}`);
    } else {
      await logError(
        error instanceof Error ? error : new Error(String(error)),
        'AI Chatbot Error',
        false
      );
    }
    await safeReply(message, getFriendlyErrorMessage(error, hasImages));
  } finally {
    typing?.stop();
  }
}

export async function execute(message: Message): Promise<void> {
  try {
    const clientUser = message.client.user;
    if (!clientUser) return;
    if (message.author.bot) return;
    if (!message.channel.isTextBased() || !message.channel.isSendable()) return;

    // Message-driven flows (break reasons, environment photos) consume the reply first.
    if (await recordBreakReasonFromMessage(message)) return;
    if (await handleEnvExampleMessage(message)) return;
    if (await handleEnvPhotoMessage(message)) return;

    const config = getAiConfig();
    if (!config.enabled) return;

    const directPing = message.mentions.users.has(clientUser.id);
    const apiKey = process.env.OPENROUTER_API_KEY?.trim();

    if (!apiKey) {
      if (!warnedMissingApiKey) {
        warnedMissingApiKey = true;
        console.warn('AI chatbot is enabled but OPENROUTER_API_KEY is not set in .env');
      }
      if (directPing) {
        await safeReply(
          message,
          'AI chat is not configured. An admin needs to add OPENROUTER_API_KEY to .env.'
        );
      }
      return;
    }

    const channelKey = message.channelId;
    const now = Date.now();

    if (directPing) {
      if (config.followUpMessages > 0) {
        activeChannels.set(channelKey, {
          remaining: config.followUpMessages,
          lastActivityAt: now,
        });
      } else {
        activeChannels.delete(channelKey);
      }
    } else {
      const active = activeChannels.get(channelKey);
      if (!active) return;
      if (now - active.lastActivityAt > ACTIVE_WINDOW_TIMEOUT_MS || active.remaining <= 0) {
        activeChannels.delete(channelKey);
        return;
      }

      active.remaining -= 1;
      active.lastActivityAt = now;
      if (active.remaining <= 0) {
        activeChannels.delete(channelKey);
      }
    }

    await enqueueChannel(channelKey, () => processMessage(message, config, apiKey, !directPing));
  } catch (error) {
    console.error('Unexpected error in AI chatbot messageCreate handler:', error);
  }
}
