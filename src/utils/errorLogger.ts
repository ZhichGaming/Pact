import { Client } from 'discord.js';
import fs from 'fs';
import path from 'path';

interface ErrorLog {
  timestamp: string;
  error: string;
  context: string;
  stack?: string;
}

let cachedClient: Client | null = null;
let adminUserId: string | null = null;
const errorLogPath = path.join(__dirname, '..', '..', 'logs', 'errors.json');
const sentErrors = new Set<string>(); // Track recently sent errors to prevent spam

/**
 * Initialize error logger with bot client and admin user ID
 */
export function initErrorLogger(client: Client, adminId?: string): void {
  cachedClient = client;
  adminUserId = adminId ?? null;
  
  // Ensure logs directory exists
  const logsDir = path.dirname(errorLogPath);
  if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
  }
}

/**
 * Update the admin user who receives error DMs without restarting the bot.
 */
export function setErrorLoggerAdmin(adminId?: string): void {
  adminUserId = adminId ?? null;
}

/**
 * Log an error and optionally DM the admin
 */
export async function logError(
  error: Error | string,
  context: string,
  dmAdmin: boolean = true
): Promise<void> {
  // Expired/acknowledged interactions are a Discord timing artifact, not a bug.
  const errorCode = (error as any)?.code ?? (error as any)?.rawError?.code;
  if (errorCode === 10062 || errorCode === 40060) {
    console.warn(`Ignored expired interaction error (${context}): ${error instanceof Error ? error.message : error}`);
    return;
  }
  const timestamp = new Date().toISOString();
  const errorMessage = error instanceof Error ? error.message : error;
  const stack = error instanceof Error ? error.stack : undefined;

  // Create error log entry
  const logEntry: ErrorLog = {
    timestamp,
    error: errorMessage,
    context,
    stack,
  };

  // Write to file
  try {
    let logs: ErrorLog[] = [];
    if (fs.existsSync(errorLogPath)) {
      const content = fs.readFileSync(errorLogPath, 'utf-8');
      logs = JSON.parse(content);
    }
    
    logs.push(logEntry);
    
    // Keep only last 1000 errors
    if (logs.length > 1000) {
      logs = logs.slice(-1000);
    }
    
    fs.writeFileSync(errorLogPath, JSON.stringify(logs, null, 2));
  } catch (fileError) {
    console.error('Failed to write error log:', fileError);
  }

  // Log to console
  console.error(`❌ [${context}] ${errorMessage}`);
  if (stack) {
    console.error(stack);
  }

  // DM admin if enabled and not recently sent
  if (dmAdmin && cachedClient && adminUserId) {
    const errorKey = `${context}:${errorMessage}`;
    
    // Check if we've sent this error in the last 5 minutes
    if (!sentErrors.has(errorKey)) {
      sentErrors.add(errorKey);
      
      // Remove from set after 5 minutes
      setTimeout(() => {
        sentErrors.delete(errorKey);
      }, 5 * 60 * 1000);
      
      try {
        const user = await cachedClient.users.fetch(adminUserId);
        const stackPreview = stack ? `\n\`\`\`\n${stack.substring(0, 500)}${stack.length > 500 ? '...' : ''}\n\`\`\`` : '';
        await user.send(
          `🚨 **Pact Bot Error**\n**Context:** ${context}\n**Error:** ${errorMessage}${stackPreview}\n**Time:** <t:${Math.floor(Date.now() / 1000)}:F>`
        );
      } catch (dmError) {
        console.error('Failed to DM admin about error:', dmError);
      }
    }
  }
}

/**
 * Get recent error logs
 */
export function getRecentErrors(count: number = 10): ErrorLog[] {
  try {
    if (!fs.existsSync(errorLogPath)) {
      return [];
    }
    
    const content = fs.readFileSync(errorLogPath, 'utf-8');
    const logs: ErrorLog[] = JSON.parse(content);
    return logs.slice(-count).reverse();
  } catch (error) {
    console.error('Failed to read error logs:', error);
    return [];
  }
}

/**
 * Wrap an async function with error logging
 */
export function withErrorLogging<T extends (...args: any[]) => Promise<any>>(
  fn: T,
  context: string
): T {
  return (async (...args: any[]) => {
    try {
      return await fn(...args);
    } catch (error) {
      await logError(error as Error, context);
      throw error;
    }
  }) as T;
}
