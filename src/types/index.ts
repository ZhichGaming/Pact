export interface VoiceSession {
  id?: number;
  user_id: string;
  user_name: string;
  join_time: string;
  leave_time?: string;
  duration_minutes?: number;
  task_description?: string;
  task_id?: string;
  task_name?: string;
  task_start_time?: string;
  completed: boolean;
  completion_type?: 'finished' | 'stopped' | 'break' | 'timeout';
  completion_image_url?: string;
  completion_note?: string;
  log_message_id?: string;
  created_at?: string;
}

export interface Break {
  id?: number;
  user_id: string;
  user_name: string;
  focus_duration_minutes: number;
  break_duration_minutes: number;
  break_type: string;
  start_time: string;
  end_time?: string;
  returned_on_time: boolean;
  created_at?: string;
}

export interface Reminder {
  id?: number;
  user_id: string;
  reminder_type: string;
  scheduled_time: string;
  sent_time?: string;
  responded: boolean;
  created_at?: string;
}

export interface UserStats {
  user_id: string;
  total_focus_minutes: number;
  total_sessions: number;
  total_breaks: number;
  strikes: number;
  last_updated: string;
}

export interface UserStatsQuery {
  total_sessions: number;
  total_minutes: number;
  avg_session_minutes: number;
  completed_sessions: number;
}

export interface CalendarConfig {
  calendarId: string;
  userId: string;
}

export interface NotionCalendarConfig {
  databaseId: string;
  userId: string;
  dateProperty?: string;
  titleProperty?: string;
}

export interface GuildConfig {
  voiceChannelId?: string;
  logChannelId?: string;
  googleCalendar?: {
    [key: string]: CalendarConfig;
  };
  notionCalendar?: {
    [key: string]: NotionCalendarConfig;
  };
}

export type AiReasoningEffort = 'off' | 'low' | 'medium' | 'high';

export interface ResolvedAiConfig {
  enabled: boolean;
  model: string;
  decisionModel: string;
  fallbackModel: string;
  decisionFallbackModel: string;
  historyLimit: number;
  followUpMessages: number;
  reasoning: AiReasoningEffort;
  maxTokens: number;
  systemPrompt?: string;
}

/**
 * Sessions shorter than minMinutes (accidental joins) or longer than
 * maxMinutes (AFK / forgotten sessions) are deleted and not counted in stats.
 */
export interface SessionPolicyConfig {
  minMinutes?: number;
  maxMinutes?: number;
}

export interface Config {
  reminderDelayMinutes: number;
  adminUserId?: string;
  sessionPolicy?: SessionPolicyConfig;
  ai?: ResolvedAiConfig;
  guilds: {
    [guildId: string]: GuildConfig;
  };
}
