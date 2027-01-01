#!/usr/bin/env ts-node

/**
 * Google Calendar Setup Script
 * Run this once to authorize the bot to access Google Calendar.
 * Pass the authorization code as an argument to skip the prompt:
 *   npm run setup:calendar -- <code>
 */

import { getAuthUrl, getTokenFromCode } from '../services/googleAuth';
import readline from 'readline';

async function finish(code: string): Promise<void> {
  await getTokenFromCode(code.trim());
  console.log('\n✅ Authorization successful!');
  console.log('📝 Token saved to token.json');
  console.log('\n⚠️  Restart the bot if it is already running so it reloads the new token.');
  console.log('\n🎉 You can now use Google Calendar features in your bot!');
}

async function setup() {
  console.log('🔐 Google Calendar Authorization Setup\n');

  try {
    const authUrl = getAuthUrl();
    console.log('1️⃣  Visit this URL to authorize the application:\n');
    console.log(`   ${authUrl}\n`);

    const argCode = process.argv[2];
    if (argCode) {
      await finish(argCode);
      return;
    }

    console.log("2️⃣  After authorization, you'll receive a code. Paste it below:\n");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question('Enter the authorization code: ', async (code) => {
      try {
        await finish(code);
        rl.close();
      } catch (error: any) {
        console.error('\n❌ Error saving token:', error.message);
        rl.close();
        process.exit(1);
      }
    });
  } catch (error: any) {
    console.error('❌ Error:', error.message);
    console.log('\nMake sure you have:');
    console.log('  1. Created a Google Cloud Project');
    console.log('  2. Enabled the Google Calendar API');
    console.log('  3. Created OAuth 2.0 credentials (Desktop app)');
    console.log('  4. Downloaded credentials.json to the project root');
    process.exit(1);
  }
}

setup();
