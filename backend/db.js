// SQLite storage using Node's built-in driver (no install). One file: data/ecotwin.db.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const TELEMETRY_COLS = ['ts', 'seq', 't', 'rh', 'lux', 'gas', 'lvl', 'pir', 'p_mw', 'fan', 'pump', 'light1', 'light2', 'buzzer', 'why', 'replay', 'rx_ms'];
const TWIN_COLS = [
  'ts', 't_meas', 't_est', 't_best', 't_out', 'rh', 'ah', 'residual', 'cusum', 't_health',
  'pred5', 'pred10', 'pred15', 'occ', 'occ_light', 'lux', 'fan', 'light1', 'light2', 'pump',
  'lvl', 'lvl_health', 'energy_wh', 'fan_policy', 'light_policy', 'replay',
];
export const TABLES = ['telemetry', 'twin', 'events', 'commands', 'truth'];

export class Store {
  constructor(path = 'data/ecotwin.db') {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS telemetry (
        ts INTEGER, seq INTEGER, t REAL, rh REAL, lux REAL, gas INTEGER, lvl REAL, pir INTEGER, p_mw INTEGER,
        fan REAL, pump INTEGER, light1 REAL, light2 REAL, buzzer INTEGER, why TEXT, replay INTEGER, rx_ms INTEGER);
      CREATE INDEX IF NOT EXISTS telemetry_ts ON telemetry(ts);
      CREATE TABLE IF NOT EXISTS twin (
        ts INTEGER PRIMARY KEY, t_meas REAL, t_est REAL, t_best REAL, t_out REAL, rh REAL, ah REAL,
        residual REAL, cusum REAL, t_health TEXT, pred5 REAL, pred10 REAL, pred15 REAL, occ INTEGER,
        occ_light INTEGER, lux REAL, fan REAL, light1 REAL, light2 REAL, pump INTEGER, lvl REAL,
        lvl_health TEXT, energy_wh REAL, fan_policy TEXT, light_policy TEXT, replay INTEGER);
      CREATE TABLE IF NOT EXISTS events (ts INTEGER, type TEXT, source TEXT, data TEXT, rx_ms INTEGER);
      CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
      CREATE TABLE IF NOT EXISTS commands (
        id TEXT PRIMARY KEY, dev TEXT, val REAL, source TEXT, sent_ms INTEGER, node_ts INTEGER,
        ack_ms INTEGER, ok INTEGER, reason TEXT);
      CREATE TABLE IF NOT EXISTS truth (ts INTEGER PRIMARY KEY, data TEXT);
    `);
    const ph = (n) => new Array(n).fill('?').join(',');
    this.q = {
      tel: this.db.prepare(`INSERT INTO telemetry (${TELEMETRY_COLS}) VALUES (${ph(TELEMETRY_COLS.length)})`),
      twin: this.db.prepare(`INSERT OR REPLACE INTO twin (${TWIN_COLS}) VALUES (${ph(TWIN_COLS.length)})`),
      ev: this.db.prepare('INSERT INTO events (ts, type, source, data, rx_ms) VALUES (?,?,?,?,?)'),
      cmd: this.db.prepare('INSERT OR REPLACE INTO commands (id, dev, val, source, sent_ms, node_ts) VALUES (?,?,?,?,?,?)'),
      ack: this.db.prepare('UPDATE commands SET ack_ms = ?, ok = ?, reason = ? WHERE id = ?'),
      truth: this.db.prepare('INSERT OR REPLACE INTO truth (ts, data) VALUES (?, ?)'),
    };
    // Batch writes into transactions: at high simulation speeds there are thousands per second.
    this.inTx = false;
    this.flushTimer = setInterval(() => this.flush(), 250);
    this.flushTimer.unref?.();
  }

  begin() {
    if (!this.inTx) { this.db.exec('BEGIN'); this.inTx = true; }
  }

  flush() {
    if (this.inTx) { this.db.exec('COMMIT'); this.inTx = false; }
  }

  insertTelemetry(m, rxMs) {
    this.begin();
    this.q.tel.run(m.ts, m.seq, m.t, m.rh, m.lux, m.gas, m.lvl, m.pir, m.p_mw,
      m.act.fan, m.act.pump, m.act.light1, m.act.light2, m.act.buzzer, m.why ?? null, m.replay ? 1 : 0, rxMs);
  }

  insertTwin(row) {
    this.begin();
    this.q.twin.run(...TWIN_COLS.map((c) => (row[c] === undefined ? null : row[c])));
  }

  insertEvent(ev, rxMs, source) {
    this.begin();
    const { ts, type, ...rest } = ev;
    this.q.ev.run(ts ?? null, type, source, JSON.stringify(rest), rxMs);
  }

  insertCommand(cmd, source, nodeTs) {
    this.begin();
    this.q.cmd.run(cmd.id, cmd.dev, cmd.val, source, cmd.ts, nodeTs);
  }

  ackCommand(id, ackMs, ok, reason) {
    this.begin();
    this.q.ack.run(ackMs, ok ? 1 : 0, reason, id);
  }

  insertTruth(t) {
    this.begin();
    this.q.truth.run(t.ts, JSON.stringify(t));
  }

  // Twin rows between two times, thinned to about maxPoints rows.
  twinHistory(from, to, maxPoints = 600) {
    this.flush();
    const n = this.db.prepare('SELECT COUNT(*) AS n FROM twin WHERE ts BETWEEN ? AND ?').get(from, to).n;
    const every = Math.max(1, Math.ceil(n / maxPoints));
    return this.db.prepare(
      `SELECT * FROM (SELECT *, ROW_NUMBER() OVER (ORDER BY ts) AS rn FROM twin WHERE ts BETWEEN ? AND ?)
       WHERE (rn - 1) % ? = 0 ORDER BY ts`,
    ).all(from, to, every);
  }

  twinRange(from, to) {
    this.flush();
    return this.db.prepare('SELECT * FROM twin WHERE ts BETWEEN ? AND ? ORDER BY ts').all(from, to);
  }

  recentEvents(limit = 50) {
    this.flush();
    return this.db.prepare('SELECT * FROM events ORDER BY ts DESC LIMIT ?').all(limit)
      .map((e) => ({ ...e, data: JSON.parse(e.data) }));
  }

  lastTs() {
    this.flush();
    return this.db.prepare('SELECT MAX(ts) AS ts FROM twin').get().ts;
  }

  // Stream a whole table as CSV lines (for the paper's figures and tables).
  *csv(table) {
    if (!TABLES.includes(table)) throw new Error(`unknown table ${table}`);
    this.flush();
    const rows = this.db.prepare(`SELECT * FROM ${table} ORDER BY ts`).iterate();
    let header = null;
    for (const r of rows) {
      if (!header) { header = Object.keys(r); yield header.join(',') + '\n'; }
      yield header.map((k) => csvCell(r[k])).join(',') + '\n';
    }
  }

  close() {
    this.flush();
    clearInterval(this.flushTimer);
    this.db.close();
  }
}

function csvCell(v) {
  if (v == null) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
