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
      scope TEXT NOT NULL,
      challonge_match_id INTEGER NOT NULL,
      thread_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(scope, challonge_match_id)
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

export function ensureStateKey(db, k, defaultV) {
  db.prepare("INSERT INTO state(k,v) VALUES(?,?) ON CONFLICT(k) DO NOTHING").run(k, defaultV);
}

function hasAnnouncedMatchScope(db) {
  const cols = db.prepare("PRAGMA table_info(announced_matches)").all();
  return cols.some(col => col.name === "scope");
}

export function migrate(db, { defaultScope = "doubles" } = {}) {
  const currentVersion = parseInt(getState(db, "schema_version", "0"), 10);
  if (Number.isNaN(currentVersion) || currentVersion < 2) {
    ensureStateKey(db, "rotation_anchor_sunday", "2026-01-04");
    ensureStateKey(db, "rotation_order", "doubles,singles");
    ensureStateKey(db, "active_event_sunday", "");
    ensureStateKey(db, "active_format", "");
    ensureStateKey(db, "rotation_paused", "0");
    ensureStateKey(db, "rotation_paused_reason", "");
    ensureStateKey(db, "doubles_challonge_tournament_id", "");
    ensureStateKey(db, "singles_challonge_tournament_id", "");

    if (!hasAnnouncedMatchScope(db)) {
      db.exec(`
        ALTER TABLE announced_matches RENAME TO announced_matches_old;
        CREATE TABLE announced_matches (
          scope TEXT NOT NULL,
          challonge_match_id INTEGER NOT NULL,
          thread_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY(scope, challonge_match_id)
        );
      `);
      db.prepare(`
        INSERT INTO announced_matches(scope, challonge_match_id, thread_id, created_at)
        SELECT ?, challonge_match_id, thread_id, created_at FROM announced_matches_old
      `).run(defaultScope);
      db.exec("DROP TABLE announced_matches_old;");
    }

    setState(db, "schema_version", "2");
  }
}
