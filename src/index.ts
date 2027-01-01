import { Client, GatewayIntentBits, Collection, Partials } from 'discord.js';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { initDatabase } from './database/db';
import { startCalendarMonitoring } from './services/calendarService';
import { initErrorLogger, logError } from './utils/errorLogger';
import { loadConfig } from './utils/config';
import { registerShutdownClient, shutdownGracefully } from './utils/lifecycle';

dotenv.config();

interface Command {
  data: {
    name: string;
    toJSON: () => any;
  };
  execute: (...args: any[]) => Promise<void>;
}

interface ExtendedClient extends Client {
  commands: Collection<string, Command>;
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers, // Required for member.voice.channelId and server member info
    GatewayIntentBits.DirectMessages, // Required for DM notifications and DM interactions
  ],
  partials: [Partials.Channel, Partials.Message],
}) as ExtendedClient;

client.commands = new Collection();
registerShutdownClient(client);

// Load commands
const commandsPath = path.join(__dirname, 'commands');
const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.ts') || file.endsWith('.js'));

for (const file of commandFiles) {
  const filePath = path.join(commandsPath, file);
  const command = require(filePath);
  if ('data' in command && 'execute' in command) {
    client.commands.set(command.data.name, command);
    console.log(`✅ Loaded command: ${command.data.name}`);
  }
}

// Load events
const eventsPath = path.join(__dirname, 'events');
const eventFiles = fs.readdirSync(eventsPath).filter(file => file.endsWith('.ts') || file.endsWith('.js'));

for (const file of eventFiles) {
  const filePath = path.join(eventsPath, file);
  const event = require(filePath);
  if (event.once) {
    client.once(event.name, (...args: any[]) => event.execute(...args));
  } else {
    client.on(event.name, (...args: any[]) => event.execute(...args));
  }
  console.log(`✅ Loaded event: ${event.name}`);
}

// Initialize database
initDatabase();

// Load config for admin user ID
const adminUserId = loadConfig().adminUserId;

// Start calendar monitoring and daily summaries when ready
client.once('ready', () => {
  console.log('✅ Bot is ready!');
  
  // Initialize error logger (admin user is optional and can be changed later)
  initErrorLogger(client, adminUserId);
  console.log(adminUserId ? '✅ Error logger initialized' : 'ℹ️ Error logger initialized (no admin user set)');
  
  // Set cached client for session service
  const { setCachedClient, startSessionMaintenance } = require('./services/sessionService');
  setCachedClient(client);

  // Purge invalid (too short / too long) sessions now and every 15 minutes
  startSessionMaintenance();

  const { restoreSessionTimers } = require('./services/sessionService');
  restoreSessionTimers(client).catch((err: unknown) => console.error('Error restoring session timers:', err));

  startCalendarMonitoring(client);
  
  const { startDailySummaryScheduler } = require('./services/summaryService');
  startDailySummaryScheduler(client);

  const { startNoteScheduler } = require('./services/noteService');
  startNoteScheduler(client);

  const { startAccountabilityScheduler } = require('./services/accountabilityService');
  startAccountabilityScheduler(client);

  const { startHabitScheduler } = require('./services/customHabitService');
  startHabitScheduler(client);

  const { startPrebuiltHabitScheduler } = require('./services/prebuiltHabitService');
  startPrebuiltHabitScheduler(client);

  const { startProductivityReviewScheduler } = require('./services/productivityReviewService');
  startProductivityReviewScheduler(client);

  const { startSelfRegulationScheduler } = require('./services/selfRegulationService');
  startSelfRegulationScheduler(client);
});

// Handle process signals with cleanup
process.on('SIGINT', () => void shutdownGracefully('SIGINT'));
process.on('SIGTERM', () => void shutdownGracefully('SIGTERM'));

// Handle network errors gracefully
client.on('error', async (error) => {
  await logError(error, 'Discord Client Error', true);
});

process.on('unhandledRejection', async (error: Error) => {
  await logError(error, 'Unhandled Promise Rejection', true);
});

process.on('uncaughtException', async (error: Error) => {
  await logError(error, 'Uncaught Exception', true);
  // Give time for error to be logged and sent
  setTimeout(() => void shutdownGracefully('uncaught exception', 1), 2000);
});

// Login with error handling
const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error('❌ DISCORD_TOKEN is not set in environment variables');
  process.exit(1);
}

client.login(token).catch(async (error) => {
  console.error('❌ Failed to login:', error);
  if (error.code === 'ETIMEDOUT' || error.code === 'ENOTFOUND') {
    console.error('❌ Network connection error. Please check your internet connection.');
  }
  await logError(error, 'Bot Login Failed', true);
  process.exit(1);
});
