PRAGMA foreign_keys = ON;

-- Clean up previous schema (from earlier versions of the project)
DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS products;
DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS users;

-- =========================
-- Courier Manager schema
-- =========================

-- Global settings (key-value)
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Delivery/work districts
CREATE TABLE IF NOT EXISTS districts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

-- Couriers (each courier works in exactly one district)
CREATE TABLE IF NOT EXISTS couriers (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  district_id TEXT NOT NULL,
  -- Individual capacity (N cells) for each courier
  capacity INTEGER NOT NULL DEFAULT 10 CHECK (capacity > 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (district_id) REFERENCES districts(id) ON UPDATE CASCADE ON DELETE RESTRICT
);

-- Delivery tasks assigned to a courier
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  courier_id TEXT NOT NULL,
  description TEXT NOT NULL,
  cells INTEGER NOT NULL CHECK (cells > 0),
  district_id TEXT NOT NULL,
  address TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (courier_id) REFERENCES couriers(id) ON UPDATE CASCADE ON DELETE CASCADE,
  FOREIGN KEY (district_id) REFERENCES districts(id) ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_couriers_district ON couriers(district_id);
CREATE INDEX IF NOT EXISTS idx_tasks_courier ON tasks(courier_id);
CREATE INDEX IF NOT EXISTS idx_tasks_district ON tasks(district_id);
