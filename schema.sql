-- Flat 6B — Cloudflare D1 schema. Run once:  npx wrangler d1 execute flat6b --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS members (
  email      TEXT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  role       TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('manager','member')),
  fixed_cost REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meals (
  month  TEXT NOT NULL,
  date   TEXT NOT NULL,
  member TEXT NOT NULL,
  count  REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (date, member)
);
CREATE INDEX IF NOT EXISTS idx_meals_month ON meals(month);
CREATE TABLE IF NOT EXISTS deposits (
  id         TEXT PRIMARY KEY,
  month      TEXT NOT NULL,
  date       TEXT NOT NULL,
  member     TEXT NOT NULL,
  amount     REAL NOT NULL CHECK (amount > 0),
  method     TEXT NOT NULL DEFAULT 'Cash',
  notes      TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_deposits_month ON deposits(month);
CREATE TABLE IF NOT EXISTS bazar_trips (
  id         TEXT PRIMARY KEY,
  month      TEXT NOT NULL,
  date       TEXT NOT NULL,
  shopper    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'Not Deposited',
  memo       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_trips_month ON bazar_trips(month);
CREATE TABLE IF NOT EXISTS bazar_items (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_id TEXT NOT NULL REFERENCES bazar_trips(id) ON DELETE CASCADE,
  name    TEXT NOT NULL,
  price   REAL NOT NULL CHECK (price > 0)
);
CREATE INDEX IF NOT EXISTS idx_items_trip ON bazar_items(trip_id);
CREATE TABLE IF NOT EXISTS archives (
  month       TEXT PRIMARY KEY,
  data        TEXT NOT NULL,
  archived_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- every write carries a unique id; replays are ignored (no duplicates)
CREATE TABLE IF NOT EXISTS ops (op_id TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);

-- starting roster (change here, or use Add Member in the app)
INSERT OR IGNORE INTO members (email, name, role) VALUES
  ('rajib.das4445@gmail.com', 'Rajib Das', 'manager'),
  ('banikapon7@gmail.com', 'Apon Banik', 'member'),
  ('bishal.paul2016@gmail.com', 'Bishal Paul', 'member'),
  ('swapnoswpn@gmail.com', 'Subrata', 'member');
