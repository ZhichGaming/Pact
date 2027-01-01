import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ButtonInteraction,
  ChatInputCommandInteraction,
  AutocompleteInteraction,
  EmbedBuilder,
  ModalBuilder,
  ModalSubmitInteraction,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} from 'discord.js';
import {
  addHabit,
  completeHabit,
  findActiveHabit,
  formatMinutesAsHHMM,
  getActiveHabits,
  getTodayCompletion,
  isHabitSystemEnabled,
  parseHHMMToMinutes,
  removeHabit,
  updateHabit,
} from '../services/customHabitService';
import { getDateKeyInTimeZone, getUserTimeZone } from '../utils/timezone';
import { buildTextInput } from '../utils/discordComponents';
import { Attachment } from 'discord.js';

export const data = new SlashCommandBuilder()
  .setName('habits')
  .setDescription('Custom habit tracker interface: view, add, edit, complete, or remove habits')
  .addStringOption(opt => opt.setName('complete').setDescription('Optional: complete a habit by ID or name').setRequired(false).setAutocomplete(true))
  .addAttachmentOption(opt => opt.setName('proof').setDescription('Optional proof image when using complete').setRequired(false));

const textField = (id: string, label: string, required = false) =>
  new ActionRowBuilder<TextInputBuilder>().addComponents(
    buildTextInput({ id, label, required, style: TextInputStyle.Short })
  );

export async function buildHabitsPanel(userId: string, guildId: string): Promise<{ embeds: EmbedBuilder[]; components: Array<ActionRowBuilder<ButtonBuilder>> }> {
  const enabled = await isHabitSystemEnabled(userId, guildId);
  const timezone = await getUserTimeZone(userId, guildId);
  const todayKey = getDateKeyInTimeZone(new Date(), timezone);
  const habits = await getActiveHabits(userId, guildId);
  const embed = new EmbedBuilder()
    .setColor(enabled ? 0x5865f2 : 0x747f8d)
    .setTitle('🎯 Custom Habits')
    .setDescription(
      habits.length === 0
        ? `No habits yet. Use the Add Habit button. (${enabled ? 'enabled' : 'disabled'})`
        : `Tracker: ${enabled ? 'enabled' : 'disabled'} • Timezone: ${timezone}`
    )
    .setTimestamp();

  for (const habit of habits) {
    const completion = await getTodayCompletion(habit.id, todayKey);
    let today = 'not done';
    if (completion) {
      if (completion.on_time === null || completion.on_time === undefined) today = 'completed';
      else today = Number(completion.on_time) === 1 ? 'completed on time' : 'completed late';
    }
    const deadline =
      habit.completion_time_minutes !== null && habit.completion_time_minutes !== undefined
        ? ` • due ${formatMinutesAsHHMM(Number(habit.completion_time_minutes))} (+5m grace)`
        : '';
    const lines = [
      `Streak: ${habit.current_streak} • consecutive misses: ${habit.consecutive_misses}${deadline}`,
      `Today: ${today}`,
    ];
    if (habit.kind && habit.kind !== 'custom') lines.unshift('Prebuilt habit');
    if (habit.description) lines.unshift(habit.description);
    embed.addFields({ name: `#${habit.id} • ${habit.name}`, value: lines.join('\n').slice(0, 1024) });
  }

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId('habits_add').setLabel('Add Habit').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('habits_edit').setLabel('Edit Habit').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('habits_complete').setLabel('Complete Habit').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('habits_remove').setLabel('Remove Habit').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('habits_refresh').setLabel('Refresh').setStyle(ButtonStyle.Secondary)
  );
  return { embeds: [embed], components: [row] };
}

export async function handleHabitsButton(interaction: ButtonInteraction): Promise<void> {
  const userId = interaction.user.id;
  const guildId = interaction.guildId;
  if (!guildId || !(await isHabitSystemEnabled(userId, guildId))) {
    await interaction.reply({
      content: 'Habit tracker is disabled. Enable the **Habit tracker** flag in `/settings`.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (interaction.customId === 'habits_refresh') {
    await interaction.update(await buildHabitsPanel(userId, guildId));
    return;
  }
  const modal = new ModalBuilder();
  if (interaction.customId === 'habits_add') {
    modal.setCustomId('habits_add_modal').setTitle('Add Habit');
    modal.addComponents(
      textField('name', 'Habit name', true),
      textField('completion_time', 'Deadline HH:MM (optional)'),
      textField('description', 'Description (optional)')
    );
  } else if (interaction.customId === 'habits_edit') {
    modal.setCustomId('habits_edit_modal').setTitle('Edit Habit');
    modal.addComponents(
      textField('id', 'Habit ID', true),
      textField('name', 'New name (optional)'),
      textField('completion_time', 'New deadline HH:MM or none'),
      textField('description', 'New description (optional)')
    );
  } else if (interaction.customId === 'habits_complete') {
    modal.setCustomId('habits_complete_modal').setTitle('Complete Habit');
    modal.addComponents(textField('target', 'Habit ID or name', true));
  } else if (interaction.customId === 'habits_remove') {
    modal.setCustomId('habits_remove_modal').setTitle('Remove Habit');
    modal.addComponents(textField('target', 'Habit ID or name', true));
  } else {
    await interaction.reply({ content: 'Unknown habits action.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.showModal(modal);
}

export async function handleHabitsModal(interaction: ModalSubmitInteraction): Promise<void> {
  const userId = interaction.user.id;
  const guildId = interaction.guildId!;
  const field = (id: string) => interaction.fields.getTextInputValue(id).trim();

  if (!(await isHabitSystemEnabled(userId, guildId))) {
    await interaction.reply({
      content: 'Custom habit tracker is disabled. Enable the **Habit tracker** flag in `/settings`.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.customId === 'habits_add_modal') {
    const name = field('name');
    if (!name) {
      await interaction.reply({ content: 'Habit name is required.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (await findActiveHabit(userId, guildId, { name })) {
      await interaction.reply({ content: `You already have a habit named "${name}".`, flags: MessageFlags.Ephemeral });
      return;
    }
    const timeRaw = field('completion_time');
    const minutes = timeRaw ? parseHHMMToMinutes(timeRaw) : null;
    if (timeRaw && minutes === null) {
      await interaction.reply({ content: 'Invalid completion time. Use HH:MM.', flags: MessageFlags.Ephemeral });
      return;
    }
    const id = await addHabit({
      userId,
      guildId,
      name,
      description: field('description') || null,
      completionTimeMinutes: minutes,
    });
    const panel = await buildHabitsPanel(userId, guildId);
    await interaction.reply({ content: `Added habit #${id}: ${name}.`, flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.customId === 'habits_edit_modal') {
    const id = Number(field('id'));
    if (!Number.isFinite(id)) {
      await interaction.reply({ content: 'Invalid habit ID.', flags: MessageFlags.Ephemeral });
      return;
    }
    const habit = await findActiveHabit(userId, guildId, { id });
    if (!habit) {
      await interaction.reply({ content: 'Habit not found.', flags: MessageFlags.Ephemeral });
      return;
    }
    const name = field('name');
    const timeRaw = field('completion_time');
    const desc = field('description');
    let completionTimeMinutes: number | null | undefined;
    if (timeRaw) {
      if (timeRaw.toLowerCase() === 'none') completionTimeMinutes = null;
      else {
        const parsed = parseHHMMToMinutes(timeRaw);
        if (parsed === null) {
          await interaction.reply({ content: 'Invalid completion time. Use HH:MM or none.', flags: MessageFlags.Ephemeral });
          return;
        }
        completionTimeMinutes = parsed;
      }
    }
    await updateHabit(habit, {
      name: name || undefined,
      description: desc ? desc : undefined,
      completionTimeMinutes,
    });
    await interaction.reply({ content: `Updated habit #${habit.id}.`, flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.customId === 'habits_complete_modal') {
    const target = field('target');
    const numeric = Number(target);
    const habit = await findActiveHabit(userId, guildId, Number.isFinite(numeric) ? { id: numeric } : { name: target });
    if (!habit) {
      await interaction.reply({ content: 'Habit not found.', flags: MessageFlags.Ephemeral });
      return;
    }
    const result = await completeHabit({ userId, guildId, habitId: habit.id });
    await interaction.reply({ content: result.message, flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.customId === 'habits_remove_modal') {
    const target = field('target');
    const numeric = Number(target);
    const habit = await findActiveHabit(userId, guildId, Number.isFinite(numeric) ? { id: numeric } : { name: target });
    if (!habit) {
      await interaction.reply({ content: 'Habit not found.', flags: MessageFlags.Ephemeral });
      return;
    }
    await removeHabit(userId, guildId, habit.id);
    await interaction.reply({ content: `Removed habit #${habit.id}: ${habit.name}.`, flags: MessageFlags.Ephemeral });
  }
}

export async function autocomplete(interaction: AutocompleteInteraction): Promise<void> {
  if (!interaction.guildId || !(await isHabitSystemEnabled(interaction.user.id, interaction.guildId))) {
    await interaction.respond([]).catch(() => undefined);
    return;
  }
  const query = interaction.options.getFocused().toLowerCase();
  const habits = await getActiveHabits(interaction.user.id, interaction.guildId);
  const choices = habits
    .filter(habit => habit.name.toLowerCase().includes(query) || String(habit.id).includes(query))
    .slice(0, 25)
    .map(habit => ({ name: `${habit.name} (#${habit.id})`.slice(0, 100), value: String(habit.id) }));
  await interaction.respond(choices).catch(() => undefined);
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({ content: 'This command can only be used in a server.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (!(await isHabitSystemEnabled(interaction.user.id, interaction.guildId))) {
      await interaction.reply({
        content: 'Habit tracker is disabled. Enable the **Habit tracker** flag in `/settings`.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const completeTarget = interaction.options.getString('complete');
    if (completeTarget) {
      const proof = interaction.options.getAttachment('proof') as Attachment | null;
      const numeric = Number(completeTarget);
      const habit = await findActiveHabit(interaction.user.id, interaction.guildId, Number.isFinite(numeric) ? { id: numeric } : { name: completeTarget });
      if (!habit) {
        await interaction.editReply({ content: 'Habit not found.' });
        return;
      }
      const result = await completeHabit({ userId: interaction.user.id, guildId: interaction.guildId, habitId: habit.id, attachment: proof ?? null });
      await interaction.editReply({ content: result.message });
      return;
    }
    await interaction.editReply(await buildHabitsPanel(interaction.user.id, interaction.guildId));
  } catch (error) {
    console.error('Error in /habits command:', error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: 'An error occurred while handling habits.' }).catch(() => undefined);
    } else {
      await interaction.reply({ content: 'An error occurred while handling habits.', flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  }
}
