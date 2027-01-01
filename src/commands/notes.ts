import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ButtonInteraction,
  ChatInputCommandInteraction,
  EmbedBuilder,
  ModalBuilder,
  ModalSubmitInteraction,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} from 'discord.js';
import { getDb } from '../database/db';
import { dbAll, dbGet, dbRun } from '../database/helpers';
import { getUserTimeZone } from '../utils/timezone';
import { buildTextInput } from '../utils/discordComponents';
import { formatNoteDateTime, parseUserDateTime } from '../utils/timeParsing';

const DATE_HELP = 'Use `in 2h`, `tomorrow 09:00`, `2026-01-02 18:30`, `18:30`, or `none`.';

function parseDateInput(value: string, timezone: string): { ok: true; iso: string | null } | { ok: false } {
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, iso: undefined as any };
  if (trimmed.toLowerCase() === 'none') return { ok: true, iso: null };
  const parsed = parseUserDateTime(trimmed, timezone);
  if (!parsed) return { ok: false };
  return { ok: true, iso: parsed.toISOString() };
}

export const data = new SlashCommandBuilder()
  .setName('notes')
  .setDescription('Fleeting notes interface: view, add, edit, complete, delete, or clear completed notes');

const textField = (id: string, label: string, required = false, style = TextInputStyle.Short) =>
  new ActionRowBuilder<TextInputBuilder>().addComponents(
    buildTextInput({ id, label, required, style })
  );

export async function buildNotesPanel(userId: string, guildId: string, includeCleared = false): Promise<{ embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }> {
  const timezone = await getUserTimeZone(userId, guildId);
  const rows = await dbAll<any>(
    getDb(),
    `SELECT * FROM fleeting_notes WHERE user_id = ? ${includeCleared ? '' : "AND status = 'active'"}
     ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, created_at DESC LIMIT 25`,
    [userId]
  );
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('📝 Fleeting Notes')
    .setDescription(
      rows.length
        ? rows
            .map(
              note =>
                `**#${note.id}** ${note.status === 'cleared' ? '(cleared) ' : ''}[${note.priority}] ${note.content}` +
                (note.reminder_at ? `\n⏰ ${formatNoteDateTime(note.reminder_at, timezone)}` : '')
            )
            .join('\n\n')
            .slice(0, 4096)
        : 'No notes yet. Use the Add Note button.'
    )
    .setFooter({ text: includeCleared ? 'Showing active + cleared notes' : 'Showing active notes' });
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId('notes_add').setLabel('Add Note').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('notes_edit').setLabel('Edit Note').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('notes_complete').setLabel('Complete').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('notes_delete').setLabel('Delete').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('notes_clear_completed').setLabel('Clear Completed').setStyle(ButtonStyle.Secondary)
  );
  return { embeds: [embed], components: [row] };
}

export async function handleNotesButton(interaction: ButtonInteraction): Promise<void> {
  const userId = interaction.user.id;
  const guildId = interaction.guildId!;
  if (interaction.customId === 'notes_clear_completed') {
    const result = await dbRun(getDb(), "DELETE FROM fleeting_notes WHERE user_id = ? AND status = 'cleared'", [userId]);
    await interaction.update(await buildNotesPanel(userId, guildId));
    return;
  }
  const modal = new ModalBuilder();
  if (interaction.customId === 'notes_add') {
    modal.setCustomId('notes_add_modal').setTitle('Add Note');
    modal.addComponents(
      textField('content', 'Note text', true, TextInputStyle.Paragraph),
      textField('reminder', `Optional reminder (${DATE_HELP})`),
      textField('priority', 'Priority: low, medium, high', false)
    );
  } else if (interaction.customId === 'notes_edit') {
    modal.setCustomId('notes_edit_modal').setTitle('Edit Note');
    modal.addComponents(
      textField('id', 'Note ID', true),
      textField('content', 'New note text (optional)', false, TextInputStyle.Paragraph),
      textField('reminder', `New reminder or none (optional)`),
      textField('priority', 'New priority (optional)')
    );
  } else if (interaction.customId === 'notes_complete') {
    modal.setCustomId('notes_complete_modal').setTitle('Complete Note');
    modal.addComponents(textField('id', 'Note ID', true));
  } else if (interaction.customId === 'notes_delete') {
    modal.setCustomId('notes_delete_modal').setTitle('Delete Note');
    modal.addComponents(textField('id', 'Note ID', true));
  } else {
    await interaction.reply({ content: 'Unknown notes action.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.showModal(modal);
}

export async function handleNotesModal(interaction: ModalSubmitInteraction): Promise<void> {
  const userId = interaction.user.id;
  const guildId = interaction.guildId!;
  const db = getDb();
  const timezone = await getUserTimeZone(userId, guildId);
  const field = (id: string) => interaction.fields.getTextInputValue(id).trim();

  if (interaction.customId === 'notes_add_modal') {
    const content = field('content');
    if (!content) {
      await interaction.reply({ content: 'Note content cannot be empty.', flags: MessageFlags.Ephemeral });
      return;
    }
    const reminderRaw = field('reminder');
    let reminderIso: string | null = null;
    if (reminderRaw) {
      const parsed = parseDateInput(reminderRaw, timezone);
      if (!parsed.ok) {
        await interaction.reply({ content: `Invalid reminder date/time. ${DATE_HELP}`, flags: MessageFlags.Ephemeral });
        return;
      }
      reminderIso = parsed.iso;
    }
    const priorityRaw = field('priority').toLowerCase();
    const priority = ['low', 'medium', 'high'].includes(priorityRaw) ? priorityRaw : 'medium';
    const now = new Date().toISOString();
    await dbRun(
      db,
      `INSERT INTO fleeting_notes (user_id, guild_id, content, priority, status, reminder_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
      [userId, guildId, content, priority, reminderIso, now, now]
    );
    await interaction.reply({ content: 'Added note.', flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.customId === 'notes_edit_modal') {
    const id = Number(field('id'));
    if (!Number.isFinite(id)) {
      await interaction.reply({ content: 'Invalid note ID.', flags: MessageFlags.Ephemeral });
      return;
    }
    const note = await dbGet<any>(db, 'SELECT * FROM fleeting_notes WHERE id = ? AND user_id = ?', [id, userId]);
    if (!note) {
      await interaction.reply({ content: `Note #${id} was not found.`, flags: MessageFlags.Ephemeral });
      return;
    }
    const content = field('content') || note.content;
    const priorityRaw = field('priority').toLowerCase();
    const priority = ['low', 'medium', 'high'].includes(priorityRaw) ? priorityRaw : note.priority;
    const reminderRaw = field('reminder');
    let reminderIso = note.reminder_at ?? null;
    if (reminderRaw) {
      const parsed = parseDateInput(reminderRaw, timezone);
      if (!parsed.ok) {
        await interaction.reply({ content: `Invalid reminder date/time. ${DATE_HELP}`, flags: MessageFlags.Ephemeral });
        return;
      }
      reminderIso = parsed.iso;
    }
    await dbRun(
      db,
      `UPDATE fleeting_notes SET content = ?, priority = ?, reminder_at = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
      [content, priority, reminderIso, new Date().toISOString(), id, userId]
    );
    await interaction.reply({ content: `Updated note #${id}.`, flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.customId === 'notes_complete_modal') {
    const id = Number(field('id'));
    const result = await dbRun(
      db,
      `UPDATE fleeting_notes SET status = 'cleared', reminder_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?`,
      [new Date().toISOString(), id, userId]
    );
    await interaction.reply({ content: result.changes > 0 ? `Cleared note #${id}.` : `Note #${id} was not found.`, flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.customId === 'notes_delete_modal') {
    const id = Number(field('id'));
    const result = await dbRun(db, 'DELETE FROM fleeting_notes WHERE id = ? AND user_id = ?', [id, userId]);
    await interaction.reply({ content: result.changes > 0 ? `Deleted note #${id}.` : `Note #${id} was not found.`, flags: MessageFlags.Ephemeral });
  }
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({ content: 'This command can only be used in a server.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await interaction.editReply(await buildNotesPanel(interaction.user.id, interaction.guildId));
  } catch (error) {
    console.error('Error in /notes command:', error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: 'An error occurred while handling notes.' }).catch(() => undefined);
    } else {
      await interaction.reply({ content: 'An error occurred while handling notes.', flags: MessageFlags.Ephemeral });
    }
  }
}
