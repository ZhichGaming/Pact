import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  SlashCommandBuilder,
  MessageFlags,
} from 'discord.js';
import {
  FEATURE_FLAGS,
  getUserFeatureFlags,
  setFeatureEnabled,
  type FeatureFlagName,
} from '../utils/featureFlags';

export const data = new SlashCommandBuilder()
  .setName('feature-flags')
  .setDescription('List or toggle your personal Pact features (all are off by default)')
  .addStringOption(option =>
    option
      .setName('feature')
      .setDescription('Feature to toggle (omit to list all feature flags)')
      .setRequired(false)
      .addChoices(...FEATURE_FLAGS.map(flag => ({ name: flag.label, value: flag.name })))
  )
  .addBooleanOption(option =>
    option
      .setName('enabled')
      .setDescription('Enable or disable the selected feature for yourself')
      .setRequired(false)
  );

function statusLines(flags: Awaited<ReturnType<typeof getUserFeatureFlags>>): string {
  return FEATURE_FLAGS.map(
    flag => `${flags[flag.name] ? '✅' : '⛔'} **${flag.label}** — ${flag.description}`
  ).join('\n');
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const userId = interaction.user.id;
    const feature = interaction.options.getString('feature') as FeatureFlagName | null;
    const enabled = interaction.options.getBoolean('enabled');

    if (!feature) {
      const flags = await getUserFeatureFlags(userId);
      await interaction.editReply({
        embeds: [
          new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle('Your Feature Flags')
            .setDescription(statusLines(flags))
            .setFooter({ text: 'All features are off by default. Toggle the ones you want with /feature-flags.' }),
        ],
      });
      return;
    }

    const flag = FEATURE_FLAGS.find(item => item.name === feature);
    if (!flag) {
      await interaction.editReply({ content: 'Unknown feature.' });
      return;
    }

    if (enabled === null) {
      const flags = await getUserFeatureFlags(userId);
      await interaction.editReply({
        content: `**${flag.label}**: ${flags[feature] ? '✅ enabled' : '⛔ disabled'}\n${flag.description}`,
      });
      return;
    }

    const state = await setFeatureEnabled(userId, feature, enabled);
    await interaction.editReply({
      content: `✅ **${flag.label}** is now ${state[feature] ? 'enabled' : 'disabled'} for you.`,
    });
    console.log(`🔧 ${userId} toggled ${feature} to ${enabled}`);
  } catch (error) {
    console.error('Error executing feature-flags command:', error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: '❌ Failed to update the feature flag.' }).catch(() => undefined);
    } else {
      await interaction.reply({ content: '❌ Failed to update the feature flag.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  }
}
