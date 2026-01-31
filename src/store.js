import Database from "better-sqlite3";

export function openDb(path) {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");

  db.exec(`
    CREATE TABLE IF NOT EXISTS registrations (
      discord_user_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      mp_name TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS teams (
      team_id INTEGER PRIMARY KEY AUTOINCREMENT,
      p1_discord_id TEXT NOT NULL,
      p2_discord_id TEXT NOT NULL,
      team_name TEXT NOT NULL,
      challonge_participant_id INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS state (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS announced_matches (
      challonge_match_id INTEGER PRIMARY KEY,
      thread_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  return db;
}

export function getState(db, k, fallback = null) {
  const row = db.prepare("SELECT v FROM state WHERE k=?").get(k);
  return row ? row.v : fallback;
}

export function setState(db, k, v) {
  db.prepare("INSERT INTO state(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(k, v);
}
