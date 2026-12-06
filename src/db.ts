// The database layer.
//
// Everything else in the app talks to the database through the small `Db`
// interface below, so the same code works with:
//   - Neon (real Postgres in the cloud, used on Vercel), and
//   - PGlite (Postgres running in memory, used for local testing).

export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

export async function neonDb(connectionString: string): Promise<Db> {
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(connectionString);
  return {
    async query<T>(text: string, params: unknown[] = []) {
      return (await sql.query(text, params)) as T[];
    },
  };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS daily_metrics (
  date        date        NOT NULL,
  metric      text        NOT NULL,
  value       float8      NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (date, metric)
);

CREATE TABLE IF NOT EXISTS workouts (
  id             text        PRIMARY KEY,
  activity_type  text        NOT NULL,
  start_at       timestamptz NOT NULL,
  end_at         timestamptz NOT NULL,
  duration_s     float8      NOT NULL,
  distance_m     float8,
  energy_kcal    float8,
  avg_heart_rate float8,
  max_heart_rate float8,
  source         text,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workouts_start_idx ON workouts (start_at);

-- Apple Health Sleep Analysis samples, as the phone has them (see sleep.ts).
CREATE TABLE IF NOT EXISTS sleep_samples (
  id          text        PRIMARY KEY,
  stage       text        NOT NULL,
  start_at    timestamptz NOT NULL,
  end_at      timestamptz NOT NULL,
  source      text,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sleep_samples_end_idx ON sleep_samples (end_at);

CREATE TABLE IF NOT EXISTS goals (
  id           serial      PRIMARY KEY,
  name         text        NOT NULL,
  metric       text        NOT NULL,
  aggregation  text        NOT NULL,
  period       text        NOT NULL,
  direction    text        NOT NULL,
  target       float8      NOT NULL,
  category     text,
  start_date   date        NOT NULL,
  deadline     date,
  baseline     float8,
  notes        text,
  active       boolean     NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sync_log (
  id             serial      PRIMARY KEY,
  received_at    timestamptz NOT NULL DEFAULT now(),
  daily_count    int         NOT NULL,
  workout_count  int         NOT NULL,
  deleted_count  int         NOT NULL
);

-- Wrong dashboard passcodes, to slow down guessing (see dashboard-auth.ts).
CREATE TABLE IF NOT EXISTS dashboard_login_failures (
  ip         text        NOT NULL,
  failed_at  timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS dashboard_login_failures_at_idx ON dashboard_login_failures (failed_at);
`;

// Creates the tables if they don't exist yet. Safe to run many times.
export async function migrate(db: Db): Promise<void> {
  for (const statement of SCHEMA.split(";").map((s) => s.trim()).filter(Boolean)) {
    await db.query(statement);
  }
}
