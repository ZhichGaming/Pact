// Utility functions for break time calculations
import { Config } from '../types';
import { loadConfig as loadCachedConfig } from './config';

/**
 * Load configuration from config.json (cached by file mtime).
 */
export function loadConfig(): Config {
  return loadCachedConfig();
}

/**
 * Calculate short break duration (20% of focus time)
 */
export function calculateShortBreak(focusMinutes: number): number {
  return Math.floor(focusMinutes * 0.2);
}

/**
 * Calculate long break duration (60% of focus time)
 */
export function calculateLongBreak(focusMinutes: number): number {
  return Math.floor(focusMinutes * 0.6);
}

/**
 * Format duration in minutes to readable string
 */
export function formatDuration(minutes: number): string {
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

/**
 * Check if a timestamp is within grace period
 */
export function isWithinGracePeriod(
  targetTime: Date,
  currentTime: Date,
  graceMinutes: number = 4
): boolean {
  const gracePeriodMs = graceMinutes * 60 * 1000;
  return currentTime.getTime() <= targetTime.getTime() + gracePeriodMs;
}
