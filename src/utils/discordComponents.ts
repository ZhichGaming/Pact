import { TextInputBuilder, TextInputStyle } from 'discord.js';

export const DISCORD_LIMITS = {
  modalTitle: 45,
  textInputLabel: 45,
  textInputValue: 4000,
  textInputPlaceholder: 100,
  buttonLabel: 80,
  embedFieldValue: 1024,
} as const;

export function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

export interface TextInputOptions {
  id: string;
  label: string;
  style?: TextInputStyle;
  required?: boolean;
  value?: string;
  placeholder?: string;
  minLength?: number;
  maxLength?: number;
}

export function buildTextInput(options: TextInputOptions): TextInputBuilder {
  const input = new TextInputBuilder()
    .setCustomId(clip(options.id, 100))
    .setLabel(clip(options.label, DISCORD_LIMITS.textInputLabel))
    .setStyle(options.style ?? TextInputStyle.Short)
    .setRequired(options.required ?? false);

  if (options.value !== undefined && options.value !== '') {
    input.setValue(clip(options.value, DISCORD_LIMITS.textInputValue));
  }
  if (options.placeholder) {
    input.setPlaceholder(clip(options.placeholder, DISCORD_LIMITS.textInputPlaceholder));
  }
  if (options.minLength !== undefined) input.setMinLength(options.minLength);
  if (options.maxLength !== undefined) input.setMaxLength(options.maxLength);
  return input;
}
