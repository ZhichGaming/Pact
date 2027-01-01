import { Client } from 'discord.js';
import { closeDatabase } from '../database/db';

let activeClient: Client | null = null;
let shuttingDown = false;

export function registerShutdownClient(client: Client): void {
  activeClient = client;
}

export async function shutdownGracefully(reason: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`🛑 Shutting down (${reason})...`);

  const forceExit = setTimeout(() => process.exit(exitCode), 5000);
  if (typeof forceExit.unref === 'function') forceExit.unref();

  try {
    if (activeClient) await activeClient.destroy();
  } catch (error) {
    console.error('Error destroying Discord client during shutdown:', error);
  }

  try {
    await closeDatabase();
  } catch (error) {
    console.error('Error closing database during shutdown:', error);
  }

  clearTimeout(forceExit);
  process.exit(exitCode);
}
