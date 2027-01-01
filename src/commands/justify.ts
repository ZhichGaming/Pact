import { SlashCommandBuilder, ChatInputCommandInteraction, EmbedBuilder, MessageFlags } from 'discord.js';
import { getDb } from '../database/db';
import { formatTimeInTimeZone, getUserTimeZone } from '../utils/timezone';

export const data = new SlashCommandBuilder()
  .setName('justify')
  .setDescription('Provide justification for recent calendar changes')
  .addStringOption(option =>
    option
      .setName('reason')
      .setDescription('Explain why you made changes to your calendar')
      .setRequired(true)
      .setMaxLength(500)
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({ content: '❌ This command can only be used in a server.', flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const userId = interaction.user.id;
    const guildId = interaction.guildId;
    const reason = interaction.options.getString('reason', true);
    const timezone = await getUserTimeZone(userId, guildId);

    const db = getDb();

    // Get the most recent unjustified change group for this user
    const recentChanges: any[] = await new Promise((resolve, reject) => {
      db.all(
        `SELECT DISTINCT change_group_id, detected_at, COUNT(*) as change_count
         FROM calendar_changes
         WHERE user_id = ? AND guild_id = ? AND justification IS NULL
         GROUP BY change_group_id
         ORDER BY detected_at DESC
         LIMIT 1`,
        [userId, guildId],
        (err, rows) => {
          if (err) reject(err);
          else resolve(rows || []);
        }
      );
    });

    if (recentChanges.length === 0) {
      await interaction.editReply({
        content: '✅ No recent calendar changes need justification!',
      });
      return;
    }

    const changeGroup = recentChanges[0];
    const changeGroupId = changeGroup.change_group_id;
    const changeCount = changeGroup.change_count;

    // Get message ID before updating
    const messageInfo: any = await new Promise((resolve, reject) => {
      db.get(
        'SELECT justification_message_id FROM calendar_changes WHERE change_group_id = ? LIMIT 1',
        [changeGroupId],
        (err, row) => {
          if (err) reject(err);
          else resolve(row);
        }
      );
    });

    // Update all changes in this group with the justification
    await new Promise<void>((resolve, reject) => {
      db.run(
        'UPDATE calendar_changes SET justification = ? WHERE change_group_id = ? AND user_id = ? AND guild_id = ?',
        [reason, changeGroupId, userId, guildId],
        (err) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });

    // Edit the original justification request message if it exists
    if (messageInfo?.justification_message_id) {
      try {
        // Get user's personal channel
        const userSettings: any = await new Promise((resolve, reject) => {
          db.get(
            'SELECT personal_channel_id FROM user_settings WHERE user_id = ?',
            [userId],
            (err, row) => {
              if (err) reject(err);
              else resolve(row);
            }
          );
        });

        if (userSettings?.personal_channel_id) {
          const guild = interaction.guild;
          if (guild) {
            const channel = guild.channels.cache.get(userSettings.personal_channel_id);
            if (channel?.isTextBased() && 'messages' in channel) {
              const message = await channel.messages.fetch(messageInfo.justification_message_id);
              
              // Get change details for the edit
              const changeDetails: any[] = await new Promise((resolve, reject) => {
                db.all(
                  `SELECT event_title, change_type, old_value, new_value
                   FROM calendar_changes
                   WHERE change_group_id = ?
                   LIMIT 3`,
                  [changeGroupId],
                  (err, rows) => {
                    if (err) reject(err);
                    else resolve(rows || []);
                  }
                );
              });

              const changeDesc = changeDetails.map(c => {
                switch (c.change_type) {
                  case 'created': return `➕ Created: ${c.event_title}`;
                  case 'deleted': return `➖ Deleted: ${c.event_title}`;
                  case 'title_changed': return `✏️ Renamed: ${c.old_value} → ${c.new_value}`;
                  case 'time_changed':
                    const oldT = formatTimeInTimeZone(c.old_value, timezone);
                    const newT = formatTimeInTimeZone(c.new_value, timezone);
                    return `🕐 ${c.event_title}: ${oldT} → ${newT}`;
                  default: return `• ${c.event_title}`;
                }
              }).join('\n');

              await message.edit(
                `✅ <@${userId}> Calendar changes justified:\n\n${changeDesc}${changeCount > 3 ? `\n_...and ${changeCount - 3} more_` : ''}\n\n📝 **Reason:** ${reason}`
              );
            }
          }
        }
      } catch (error) {
        console.error('Error editing justification message:', error);
      }
    }

    // Get the details of the changes
    const changeDetails: any[] = await new Promise((resolve, reject) => {
      db.all(
        `SELECT event_title, change_type, old_value, new_value
         FROM calendar_changes
         WHERE change_group_id = ?
         LIMIT 5`,
        [changeGroupId],
        (err, rows) => {
          if (err) reject(err);
          else resolve(rows || []);
        }
      );
    });

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('✅ Justification Recorded')
      .setDescription(`Your explanation for ${changeCount} calendar change(s) has been saved.`)
      .addFields({
        name: '📝 Reason',
        value: reason,
        inline: false,
      })
      .setTimestamp();

    if (changeDetails.length > 0) {
      const changesList = changeDetails.map(c => {
        let desc = '';
        switch (c.change_type) {
          case 'created':
            desc = `➕ Created: ${c.event_title}`;
            break;
          case 'deleted':
            desc = `➖ Deleted: ${c.event_title}`;
            break;
          case 'title_changed':
            desc = `✏️ Renamed: ${c.old_value} → ${c.new_value}`;
            break;
          case 'time_changed':
            const oldTime = formatTimeInTimeZone(c.old_value, timezone);
            const newTime = formatTimeInTimeZone(c.new_value, timezone);
            desc = `🕐 ${c.event_title}: ${oldTime} → ${newTime}`;
            break;
        }
        return desc;
      }).join('\n');

      embed.addFields({
        name: '📋 Changes',
        value: changesList + (changeCount > 5 ? `\n_...and ${changeCount - 5} more_` : ''),
        inline: false,
      });
    }

    await interaction.editReply({ embeds: [embed] });

    console.log(`📝 User ${userId} justified ${changeCount} calendar change(s)`);
  } catch (error) {
    console.error('Error executing justify command:', error);
    
    if (interaction.deferred) {
      await interaction.editReply({
        content: '❌ An error occurred while recording your justification.',
      });
    } else {
      await interaction.reply({
        content: '❌ An error occurred while recording your justification.',
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}
