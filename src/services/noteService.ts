import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  Client,
  EmbedBuilder,
} from 'discord.js';
import { getDb } from '../database/db';
import { dbAll, dbGet, dbRun } from '../database/helpers';
import { formatNoteDateTime } from '../utils/timeParsing';
import { getUserTimeZone } from '../utils/timezone';

let noteCheckRunning = false;

export interface FleetingNoteRow {
  id: number;
  user_id: string;
  guild_id?: string | null;
  content: string;
  priority: string;
  status: string;
  reminder_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export function startNoteScheduler(client: Client): void {
  const runCheck = () => {
    checkDueNotes(client).catch(error => {
      console.error('Error in fleeting note scheduler:', error);
    });
  };
  const initial = setTimeout(runCheck, 5_000);
  if (typeof initial.unref === 'function') initial.unref();
  const interval = setInterval(runCheck, 60 * 1000);
  if (typeof interval.unref === 'function') interval.unref();
  console.log('🗒️ Fleeting note scheduler started');
}

async function sendUserDM(
  client: Client,
  userId: string,
  payload: string | { content?: string; embeds?: EmbedBuilder[]; components?: ActionRowBuilder<any>[] }
): Promise<boolean> {
  try {
    const user = await client.users.fetch(userId);
    if (typeof payload === 'string') {
      await user.send({ content: payload });
    } else {
      await user.send(payload);
    }
    return true;
  } catch (error) {
    console.warn(`Failed to send DM to user ${userId}:`, error);
    return false;
  }
}

function buildReminderButtons(noteId: number): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`note:clear:${noteId}`)
      .setLabel('Clear')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`note:snooze:${noteId}:1h`)
      .setLabel('Delay 1h')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`note:snooze:${noteId}:1d`)
      .setLabel('Delay 1d')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`note:snooze:${noteId}:3d`)
      .setLabel('Delay 3d')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`note:snooze:${noteId}:1w`)
      .setLabel('Delay 1w')
      .setStyle(ButtonStyle.Secondary)
  );
}

async function checkDueNotes(client: Client): Promise<void> {
  if (noteCheckRunning) return;
  noteCheckRunning = true;

  try {
    const db = getDb();
    const nowIso = new Date().toISOString();
    const notes = await dbAll<FleetingNoteRow>(
      db,
      `SELECT * FROM fleeting_notes
       WHERE status = 'active'
         AND reminder_at IS NOT NULL
         AND datetime(reminder_at) <= datetime(?)`,
      [nowIso]
    );

    for (const note of notes) {
      try {
        if (!note.reminder_at || new Date(note.reminder_at).getTime() > Date.now()) continue;

        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle('Fleeting note reminder')
          .setDescription(note.content)
          .addFields({ name: 'Priority', value: note.priority || 'medium', inline: true })
          .setTimestamp();

        const sent = await sendUserDM(client, note.user_id, {
          content: `<@${note.user_id}> Reminder for note #${note.id}`,
          embeds: [embed],
          components: [buildReminderButtons(note.id)],
        });

        // Only clear reminder_at after a successful DM so failed DMs are retried
        // instead of silently swallowed.
        if (sent) {
          await dbRun(
            db,
            `UPDATE fleeting_notes SET reminder_at = NULL, updated_at = ? WHERE id = ?`,
            [new Date().toISOString(), note.id]
          );
        }
      } catch (error) {
        console.error(`Failed to process note ${note.id}:`, error);
      }
    }
  } catch (error) {
    console.error('Error checking due fleeting notes:', error);
  } finally {
    noteCheckRunning = false;
  }
}

export async function handleNoteButton(interaction: ButtonInteraction): Promise<void> {
  try {
    const parts = interaction.customId.split(':');
    const action = parts[1];
    const noteId = parseInt(parts[2], 10);
    if (!action || !Number.isFinite(noteId)) return;

    await interaction.deferUpdate();

    const db = getDb();
    const note = await dbGet<FleetingNoteRow>(
      db,
      'SELECT * FROM fleeting_notes WHERE id = ?',
      [noteId]
    );

    if (!note) {
      await interaction.editReply({ content: 'This note no longer exists.', embeds: [], components: [] });
      return;
    }
    if (note.user_id !== interaction.user.id) {
      await interaction.editReply({ content: 'This note belongs to someone else.', embeds: [], components: [] });
      return;
    }
    if (note.status !== 'active') {
      await interaction.editReply({ content: 'This note is already cleared.', embeds: [], components: [] });
      return;
    }

    if (action === 'clear') {
      await dbRun(
        db,
        `UPDATE fleeting_notes SET status = 'cleared', reminder_at = NULL, updated_at = ? WHERE id = ?`,
        [new Date().toISOString(), noteId]
      );
      await interaction.editReply({
        content: `Cleared note #${noteId}: ${note.content}`,
        embeds: [],
        components: [],
      });
      return;
    }

    if (action === 'snooze') {
      const delayCode = parts[3];
      const delayMinutes = delayCode === '1h' ? 60 : delayCode === '1d' ? 1440 : delayCode === '3d' ? 4320 : delayCode === '1w' ? 10080 : null;
      if (!delayMinutes) {
        await interaction.editReply({ content: 'Unknown delay option.', embeds: [], components: [] });
        return;
      }
      const next = new Date(Date.now() + delayMinutes * 60 * 1000).toISOString();
      await dbRun(
        db,
        'UPDATE fleeting_notes SET reminder_at = ?, updated_at = ? WHERE id = ?',
        [next, new Date().toISOString(), noteId]
      );
      const tz = await getUserTimeZone(note.user_id, note.guild_id ?? undefined).catch(() => 'UTC');
      await interaction.editReply({
        content: `Reminder delayed until ${formatNoteDateTime(next, tz)}.\nNote #${noteId}: ${note.content}`,
        embeds: [],
        components: [],
      });
      return;
    }
  } catch (error) {
    console.error('Error handling note button:', error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: 'Something went wrong handling this note.' }).catch(() => undefined);
    }
  }
}
