import { Attachment } from 'discord.js';
import fs from 'fs';
import path from 'path';
import { getAiConfig } from '../utils/config';
import { askDecisions, downloadAttachmentImage, getNoulBoolean } from './decisionService';

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function mimeFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.bmp') return 'image/bmp';
  return 'image/jpeg';
}

/** Load a stored example photo (disk path under the project root) as a data URL. */
function readLocalImageDataUrl(relativePath: string): string | null {
  try {
    const absolute = path.resolve(PROJECT_ROOT, relativePath);
    if (!absolute.startsWith(PROJECT_ROOT + path.sep)) return null;
    if (!fs.existsSync(absolute)) return null;
    const stat = fs.statSync(absolute);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_IMAGE_BYTES) return null;
    const base64 = fs.readFileSync(absolute).toString('base64');
    return `data:${mimeFromPath(relativePath)};base64,${base64}`;
  } catch {
    return null;
  }
}

function getDecisionConfig(): { apiKey: string; model: string; fallbackModel: string } | null {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) return null;
  const aiConfig = getAiConfig();
  return { apiKey, model: aiConfig.decisionModel, fallbackModel: aiConfig.decisionFallbackModel };
}

export interface CustomHabitDecisionResult {
  proofValid: boolean | null;
  decisionUsed: boolean;
  imageError?: boolean;
}

/**
 * Verify an optional proof image for a custom habit completion.
 * On-time status is computed deterministically in customHabitService.
 */
export async function evaluateCustomHabitCompletion({
  habitName,
  description,
  attachment,
}: {
  habitName: string;
  description?: string | null;
  attachment?: Attachment | null;
}): Promise<CustomHabitDecisionResult> {
  if (!attachment) return { proofValid: null, decisionUsed: false };

  const config = getDecisionConfig();
  if (!config) return { proofValid: null, decisionUsed: false };

  const imageDataUrl = await downloadAttachmentImage(attachment);
  if (!imageDataUrl) {
    return { proofValid: null, decisionUsed: false, imageError: true };
  }

  const state = [
    {
      type: 'text',
      text: `Habit: ${habitName}${description ? `\nDescription: ${description}` : ''}\nAn image attachment is provided as proof of completion.`,
    },
    { type: 'image_url', image_url: { url: imageDataUrl } },
  ];

  const answers = await askDecisions({
    apiKey: config.apiKey,
    model: config.model,
    fallbackModel: config.fallbackModel,
    state,
    questions: {
      proof_valid: {
        type: 'noul',
        instructions: `The attached image is valid proof that the user completed the habit "${habitName}".`,
        criteria: {
          true: 'The image shows relevant evidence that the habit was completed.',
          false: 'The image is unrelated, blank, or does not show evidence of completing the habit.',
        },
      },
    },
  });

  if (!answers) return { proofValid: null, decisionUsed: false };
  const proofValid = getNoulBoolean(answers, 'proof_valid');
  return { proofValid, decisionUsed: proofValid !== null };
}

export interface EnvironmentDecisionResult {
  optimized: boolean | null;
  decisionUsed: boolean;
  imageError?: boolean;
}

/**
 * Compare a submitted workspace photo against the user's example photo(s)
 * and their free-text instructions for what an optimized environment looks like.
 */
export async function evaluateEnvironmentPhoto({
  examples,
  submittedAttachment,
}: {
  examples: Array<{ url?: string; path?: string; instructions?: string }>;
  submittedAttachment: Attachment;
}): Promise<EnvironmentDecisionResult> {
  const config = getDecisionConfig();
  if (!config) return { optimized: null, decisionUsed: false };

  const submittedUrl = await downloadAttachmentImage(submittedAttachment);
  if (!submittedUrl) return { optimized: null, decisionUsed: false, imageError: true };

  const exampleImages: string[] = [];
  for (const example of examples.slice(0, 4)) {
    const dataUrl = example.path
      ? readLocalImageDataUrl(example.path)
      : example.url
        ? await downloadAttachmentImage({ url: example.url, contentType: null, name: example.url } as any)
        : null;
    if (dataUrl) exampleImages.push(dataUrl);
  }

  const instructions = examples
    .map((ex, i) => ex.instructions ? `Example ${i + 1}: ${ex.instructions}` : null)
    .filter(Boolean)
    .join('\n');

  const state: any[] = [
    {
      type: 'text',
      text:
        'The following example images show the user\'s cleaned and optimized working environment.' +
        (instructions ? `\nUser instructions for what to look for:\n${instructions}` : ''),
    },
    ...exampleImages.map(url => ({ type: 'image_url', image_url: { url } })),
    { type: 'text', text: 'The next image is the environment the user submitted before their focus session.' },
    { type: 'image_url', image_url: { url: submittedUrl } },
  ];

  const answers = await askDecisions({
    apiKey: config.apiKey,
    model: config.model,
    fallbackModel: config.fallbackModel,
    state,
    questions: {
      environment_optimized: {
        type: 'noul',
        instructions:
          'The submitted image shows an optimized working environment consistent with the example image(s) and the user instructions.',
        criteria: {
          true: 'The environment matches the examples and instructions (e.g. clean, items in place, requested items present, distractions absent).',
          false: 'The environment does not match the examples or violates the user instructions (e.g. clutter, phone visible, missing requested items).',
        },
      },
    },
  });

  if (!answers) return { optimized: null, decisionUsed: false };
  const optimized = getNoulBoolean(answers, 'environment_optimized');
  return { optimized, decisionUsed: optimized !== null };
}
