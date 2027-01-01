import sqlite3 from 'sqlite3';

export interface RunResult {
  changes: number;
  lastID: number;
}

export function dbGet<T = any>(
  db: sqlite3.Database,
  sql: string,
  params: any[] = []
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row: T) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

export function dbAll<T = any>(
  db: sqlite3.Database,
  sql: string,
  params: any[] = []
): Promise<T[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows: T[]) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
}

export function dbRun(
  db: sqlite3.Database,
  sql: string,
  params: any[] = []
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (this: sqlite3.RunResult, err: Error | null) {
      if (err) reject(err);
      else resolve({ changes: this.changes, lastID: this.lastID });
    });
  });
}
