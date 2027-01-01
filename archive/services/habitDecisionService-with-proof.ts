import { Attachment } from 'discord.js';
import { getAiConfig } from '../utils/config';
import {
  askDecisions,
  downloadAttachmentImage,
  getNoulBoolean,
} from './decisionService';

function formatMinutesAsTime(totalMinutes: number): string {
  const normalized = ((Math.floor(totalMinutes) % 1440) + 1440) % 1440;
  const hour = Math.floor(normalized / 60);
  const minute = normalized % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function getDecisionConfig(): { apiKey: string; model: string } | null {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) return null;
  const aiConfig = getAiConfig();
  return { apiKey, model: aiConfig.decisionModel };
}

export interface HabitProofResult {
  valid: boolean | null; // null = decision model unavailable / not checked
  decisionUsed: boolean;
}

export interface CustomHabitDecisionResult {
  proofValid: boolean | null;
  onTime: boolean | null;
  decisionUsed: boolean;
  imageError?: boolean;
}

export async function verifyHabitTrackerProof(attachment: Attachment): Promise<HabitProofResult> {
  const config = getDecisionConfig();
  if (!config) return { valid: null, decisionUsed: false };

  const imageDataUrl = await downloadAttachmentImage(attachment);
  if (!imageDataUrl) return { valid: null, decisionUsed: false };

  const answers = await askDecisions({
    apiKey: config.apiKey,
    model: config.model,
    state: [
      {
        type: 'text',
        text: 'This image was submitted as proof of completing the user\'s daily habit tracker or habit checklist.',
      },
      { type: 'image_url', image_url: { url: imageDataUrl } },
    ],
    questions: {
      proof_valid: {
        type: 'noul',
        instructions: 'The image is valid proof that the user completed a daily habit tracker or habit checklist.',
        criteria: {
          true: 'The image shows a habit tracker, checklist, or clear evidence of completed habits.',
          false: 'The image is unrelated, blank, or does not show evidence of completed habits.',
        },
      },
    },
  });

  if (!answers) return { valid: null, decisionUsed: false };
  const valid = getNoulBoolean(answers, 'proof_valid');
  return { valid, decisionUsed: valid !== null };
}

export interface EvaluateCustomHabitParams {
  habitName: string;
  description?: string | null;
  scheduledMinutes?: number | null;
  actualMinutes?: number | null;
  attachment?: Attachment | null;
}

export async function evaluateCustomHabitCompletion({
  habitName,
  description,
  scheduledMinutes,
  actualMinutes,
  attachment,
}: EvaluateCustomHabitParams): Promise<CustomHabitDecisionResult> {
  const config = getDecisionConfig();
  const checkOnTime =
    scheduledMinutes !== null &&
    scheduledMinutes !== undefined &&
    actualMinutes !== null &&
    actualMinutes !== undefined;
  const checkProof = Boolean(attachment);

  // Even without the decision model, callers can use deterministic time checks.
  if (!config) {
    return {
      proofValid: null,
      onTime: null,
      decisionUsed: false,
    };
  }

  let imageDataUrl: string | null = null;
  if (attachment) {
    imageDataUrl = await downloadAttachmentImage(attachment);
    if (!imageDataUrl) {
      return {
        proofValid: null,
        onTime: null,
        decisionUsed: false,
        imageError: true,
      };
    }
  }

  const scheduledText = checkOnTime ? formatMinutesAsTime(scheduledMinutes!) : null;
  const actualText = checkOnTime ? formatMinutesAsTime(actualMinutes!) : null;
  const graceText = checkOnTime ? formatMinutesAsTime(scheduledMinutes! + 5) : null;

  const lines = [
    `Habit: ${habitName}`,
    description ? `Description: ${description}` : null,
    checkOnTime
      ? `Scheduled completion time: ${scheduledText}. 5-minute grace deadline: ${graceText}. Actual completion time: ${actualText}.`
      : null,
    checkProof ? 'An image attachment is provided as proof of completion.' : null,
  ].filter(Boolean);
  const stateText = lines.join('\n');

  const questions: Record<string, any> = {};
  if (checkProof) {
    questions.proof_valid = {
      type: 'noul',
      instructions: `The attached image is valid proof that the user completed the habit "${habitName}".`,
      criteria: {
        true: 'The image shows relevant evidence that the habit was completed.',
        false: 'The image is unrelated, blank, or does not show evidence of completing the habit.',
      },
    };
  }
  if (checkOnTime) {
    questions.completed_on_time = {
      type: 'noul',
      instructions: `The habit "${habitName}" was completed on time. Scheduled time: ${scheduledText}. Grace period: 5 minutes. Actual completion time: ${actualText}.`,
      criteria: {
        true: 'The actual completion time is at or before the scheduled time plus 5 minutes of grace.',
        false: 'The actual completion time is after the scheduled time plus 5 minutes of grace.',
      },
    };
  }

  if (Object.keys(questions).length === 0) {
    return { proofValid: null, onTime: null, decisionUsed: false };
  }

  const state = imageDataUrl
    ? [
        { type: 'text', text: stateText },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ]
    : stateText;

  const answers = await askDecisions({
    apiKey: config.apiKey,
    model: config.model,
    state,
    questions,
  });

  if (!answers) {
    return { proofValid: null, onTime: null, decisionUsed: false };
  }

  const proofValid = checkProof ? getNoulBoolean(answers, 'proof_valid') : null;
  const onTime = checkOnTime ? getNoulBoolean(answers, 'completed_on_time') : null;
  return {
    proofValid,
    onTime,
    decisionUsed: proofValid !== null || onTime !== null,
  };
}
