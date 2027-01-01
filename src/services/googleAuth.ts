import { google, calendar_v3 } from 'googleapis';
import fs from 'fs';
import path from 'path';
import { OAuth2Client } from 'google-auth-library';

const SCOPES = [
  'https://www.googleapis.com/auth/calendar.readonly',
  // Needed for reality calendar event creation; re-run `npm run setup:calendar` to grant it.
  'https://www.googleapis.com/auth/calendar.events',
];
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const TOKEN_PATH = process.env.GOOGLE_TOKEN_PATH || path.join(PROJECT_ROOT, 'token.json');
const CREDENTIALS_PATH = process.env.GOOGLE_CREDENTIALS_PATH || path.join(PROJECT_ROOT, 'credentials.json');

let oauth2Client: OAuth2Client | null = null;
let calendarClient: calendar_v3.Calendar | null = null;

function loadCredentials(): { client_id: string; client_secret: string; redirect_uris: string[] } {
  if (!fs.existsSync(CREDENTIALS_PATH)) {
    throw new Error(
      `❌ Google OAuth credentials not found at ${CREDENTIALS_PATH}. Download OAuth2 credentials from Google Cloud Console.`
    );
  }
  const credentials = JSON.parse(fs.readFileSync(CREDENTIALS_PATH, 'utf-8'));
  const config = credentials.installed || credentials.web;
  if (!config?.client_id || !config?.client_secret || !config?.redirect_uris?.length) {
    throw new Error('Invalid Google OAuth credentials file (expected installed or web client).');
  }
  return config;
}

function createOAuthClient(): OAuth2Client {
  const { client_id, client_secret, redirect_uris } = loadCredentials();
  return new google.auth.OAuth2(client_id, client_secret, redirect_uris[0]);
}

/**
 * Load or create OAuth2 client for Google Calendar API
 */
export async function getAuthClient(): Promise<OAuth2Client> {
  if (oauth2Client) return oauth2Client;

  const client = createOAuthClient();
  if (!fs.existsSync(TOKEN_PATH)) {
    throw new Error(
      `❌ Google token not found at ${TOKEN_PATH}. Run the authorization flow first (\`npm run setup:calendar\`).`
    );
  }

  client.setCredentials(JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf-8')));
  // Persist refreshed tokens so the bot keeps working across restarts
  client.on('tokens', (newTokens) => {
    try {
      const existing = fs.existsSync(TOKEN_PATH) ? JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf-8')) : {};
      fs.writeFileSync(TOKEN_PATH, JSON.stringify({ ...existing, ...newTokens }));
    } catch (error) {
      console.error('Failed to persist refreshed Google token:', error);
    }
  });

  oauth2Client = client;
  return oauth2Client;
}

/**
 * Generate authorization URL for OAuth flow
 */
export function getAuthUrl(): string {
  const tempClient = createOAuthClient();
  return tempClient.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: SCOPES,
  });
}

/**
 * True when the saved token grants the scope (or full calendar access).
 * Tokens without a recorded scope are assumed valid and checked by the API.
 */
export function tokenHasScope(required: string): boolean {
  try {
    const token = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf-8'));
    if (!token.scope) return true;
    const scopes = String(token.scope).split(/\s+/);
    return scopes.includes(required) || scopes.includes('https://www.googleapis.com/auth/calendar');
  } catch {
    return true;
  }
}

/**
 * Exchange authorization code for tokens
 */
export async function getTokenFromCode(code: string): Promise<void> {
  const tempClient = createOAuthClient();
  const { tokens } = await tempClient.getToken(code);
  let existing: any = {};
  try {
    if (fs.existsSync(TOKEN_PATH)) existing = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf-8'));
  } catch {
    existing = {};
  }
  const merged = { ...existing, ...tokens };
  if (!tokens.scope) merged.scope = SCOPES.join(' ');
  if (!merged.refresh_token && existing.refresh_token) merged.refresh_token = existing.refresh_token;
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(merged));
  oauth2Client = null;
  calendarClient = null;
  console.log('✅ Token stored to', TOKEN_PATH);
}

/**
 * Get cached calendar client
 */
export async function getCalendarClient(): Promise<calendar_v3.Calendar> {
  if (calendarClient) return calendarClient;
  const auth = await getAuthClient();
  calendarClient = google.calendar({ version: 'v3', auth });
  return calendarClient;
}
