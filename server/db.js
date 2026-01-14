'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = path.join(__dirname, 'data', 'app.db');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

class AppError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function makeId() {
  return crypto.randomUUID();
}

function toInt(value, fallback = null) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.trunc(n);
}

class CourierManagerDB {
  constructor() {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    this.db = new DatabaseSync(DB_PATH);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this._initSchema();
    this._migrate();
    this._seed();
  }

  _initSchema() {
    const schema = fs.readFileSync(SCHEMA_PATH, 'utf8');
    this.db.exec(schema);
  }

  _getLegacyGlobalCapacity() {
    // For migration from v2.0.0 where capacity was global in settings.capacityN
    try {
      const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get('capacityN');
      const n = toInt(row?.value, 10);
      return Number.isInteger(n) && n > 0 ? n : 10;
    } catch {
      return 10;
    }
  }

  _migrate() {
    // Ensure couriers.capacity exists (individual N per courier)
    try {
      const cols = this.db.prepare('PRAGMA table_info(couriers)').all();
      const hasCapacity = Array.isArray(cols) && cols.some((c) => c && c.name === 'capacity');
      if (!hasCapacity) {
        const legacy = this._getLegacyGlobalCapacity();
        this.db.exec(`ALTER TABLE couriers ADD COLUMN capacity INTEGER NOT NULL DEFAULT ${legacy};`);
      }
    } catch {
      // If couriers doesn't exist yet, schema will create it.
    }
  }

  _seed() {
    // Seed districts if empty
    const d = this.db.prepare('SELECT COUNT(*) AS c FROM districts').get();
    if (d && d.c === 0) {
      const seed = ['Центральный', 'Северный', 'Южный', 'Западный', 'Восточный'];
      const ins = this.db.prepare('INSERT INTO districts (id, name) VALUES (?, ?)');
      for (const name of seed) ins.run(makeId(), name);
    }

    // Seed a couple couriers and tasks for demo if empty
    const c = this.db.prepare('SELECT COUNT(*) AS c FROM couriers').get();
    if (c && c.c === 0) {
      const districts = this.listDistricts();
      if (districts.length >= 2) {
        const courier1 = this.createCourier({ fullName: 'Иванов Иван Иванович', districtId: districts[0].id, capacity: 5, _skipChecks: true });
        const courier2 = this.createCourier({ fullName: 'Петров Пётр Петрович', districtId: districts[1].id, capacity: 5, _skipChecks: true });

        this.createTask({
          courierId: courier1.id,
          description: 'Заказ #A-1024: телефон + чехол',
          cells: 2,
          districtId: districts[0].id,
          address: 'ул. Ленина, 10, кв. 12',
          _skipChecks: true
        });
        this.createTask({
          courierId: courier1.id,
          description: 'Заказ #A-1025: ноутбук',
          cells: 3,
          districtId: districts[0].id,
          address: 'пр. Мира, 7, офис 21',
          _skipChecks: true
        });
        this.createTask({
          courierId: courier2.id,
          description: 'Заказ #B-2001: наушники',
          cells: 1,
          districtId: districts[1].id,
          address: 'ул. Гагарина, 5',
          _skipChecks: true
        });
      }
    }
  }

  // ---------------- Districts ----------------

  listDistricts() {
    return this.db.prepare('SELECT id, name FROM districts ORDER BY name COLLATE NOCASE ASC').all();
  }

  getDistrict(id) {
    return this.db.prepare('SELECT id, name FROM districts WHERE id = ?').get(String(id));
  }

  createDistrict({ name }) {
    const nm = String(name || '').trim();
    if (!nm) throw new AppError(400, 'VALIDATION', 'Укажи название района');
    const id = makeId();
    try {
      this.db.prepare('INSERT INTO districts (id, name) VALUES (?, ?)').run(id, nm);
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) throw new AppError(409, 'DISTRICT_EXISTS', 'Такой район уже существует');
      throw e;
    }
    return this.getDistrict(id);
  }

  updateDistrict(id, { name }) {
    const nm = String(name || '').trim();
    if (!nm) throw new AppError(400, 'VALIDATION', 'Укажи название района');
    const existing = this.getDistrict(id);
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Район не найден');
    try {
      this.db.prepare('UPDATE districts SET name = ? WHERE id = ?').run(nm, String(id));
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) throw new AppError(409, 'DISTRICT_EXISTS', 'Такой район уже существует');
      throw e;
    }
    return this.getDistrict(id);
  }

  deleteDistrict(id) {
    const existing = this.getDistrict(id);
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Район не найден');

    // If district is used by couriers or tasks -> reject
    const usedCouriers = this.db.prepare('SELECT COUNT(*) AS c FROM couriers WHERE district_id = ?').get(String(id)).c;
    const usedTasks = this.db.prepare('SELECT COUNT(*) AS c FROM tasks WHERE district_id = ?').get(String(id)).c;
    if (usedCouriers > 0 || usedTasks > 0) {
      throw new AppError(
        409,
        'DISTRICT_IN_USE',
        'Нельзя удалить район: он используется курьерами или заданиями. Сначала переназначь/удали связанные записи.',
        { usedCouriers, usedTasks }
      );
    }
    const info = this.db.prepare('DELETE FROM districts WHERE id = ?').run(String(id));
    return { deleted: info.changes };
  }

  // ---------------- Couriers ----------------

  _courierUsedCells(courierId) {
    const row = this.db.prepare('SELECT COALESCE(SUM(cells), 0) AS used FROM tasks WHERE courier_id = ?').get(String(courierId));
    return toInt(row?.used, 0) || 0;
  }

  listCouriers({ includeTasks = false } = {}) {
    const rows = this.db.prepare(
      `SELECT c.id, c.full_name, c.district_id, d.name AS district_name,
              c.capacity, c.created_at, c.updated_at
       FROM couriers c
       JOIN districts d ON d.id = c.district_id
       ORDER BY c.full_name COLLATE NOCASE ASC`
    ).all();

    const couriers = rows.map((r) => {
      const usedCells = this._courierUsedCells(r.id);
      return {
        id: r.id,
        fullName: r.full_name,
        district: { id: r.district_id, name: r.district_name },
        capacityN: toInt(r.capacity, 10) || 10,
        usedCells,
        freeCells: Math.max(0, (toInt(r.capacity, 10) || 10) - usedCells),
        createdAt: r.created_at,
        updatedAt: r.updated_at
      };
    });

    if (!includeTasks) return couriers;

    return couriers.map((c) => ({ ...c, tasks: this.listTasksByCourier(c.id) }));
  }

  getCourier(id, { includeTasks = false } = {}) {
    const row = this.db.prepare(
      `SELECT c.id, c.full_name, c.district_id, d.name AS district_name,
              c.capacity, c.created_at, c.updated_at
       FROM couriers c
       JOIN districts d ON d.id = c.district_id
       WHERE c.id = ?`
    ).get(String(id));

    if (!row) return null;

    const capacityN = toInt(row.capacity, 10) || 10;
    const usedCells = this._courierUsedCells(row.id);

    const courier = {
      id: row.id,
      fullName: row.full_name,
      district: { id: row.district_id, name: row.district_name },
      capacityN,
      usedCells,
      freeCells: Math.max(0, capacityN - usedCells),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };

    if (includeTasks) courier.tasks = this.listTasksByCourier(row.id);

    return courier;
  }

  createCourier({ fullName, districtId, _skipChecks = false }) {
    const name = String(fullName || '').trim();
    const dId = String(districtId || '').trim();

    const cap = arguments[0] && Object.prototype.hasOwnProperty.call(arguments[0], 'capacity')
      ? toInt(arguments[0].capacity, null)
      : 10;

    if (!name) throw new AppError(400, 'VALIDATION', 'Укажи ФИО курьера');
    if (!dId) throw new AppError(400, 'VALIDATION', 'Выбери район работы курьера');
    if (!Number.isInteger(cap) || cap <= 0 || cap > 10_000) throw new AppError(400, 'VALIDATION', 'Вместимость должна быть целым числом (1..10000)');

    if (!_skipChecks) {
      const district = this.getDistrict(dId);
      if (!district) throw new AppError(400, 'VALIDATION', 'Выбранный район не найден');
    }

    const id = makeId();
    this.db.prepare(
      `INSERT INTO couriers (id, full_name, district_id, capacity)
       VALUES (?, ?, ?, ?)`
    ).run(id, name, dId, cap);

    return this.getCourier(id);
  }

  updateCourier(id, { fullName, districtId }) {
    const courier = this.getCourier(id, { includeTasks: true });
    if (!courier) throw new AppError(404, 'NOT_FOUND', 'Курьер не найден');

    const nextName = fullName !== undefined ? String(fullName || '').trim() : courier.fullName;
    const nextDistrictId = districtId !== undefined ? String(districtId || '').trim() : courier.district.id;
    const nextCapacity = arguments[1] && Object.prototype.hasOwnProperty.call(arguments[1], 'capacity')
      ? toInt(arguments[1].capacity, null)
      : courier.capacityN;

    if (!nextName) throw new AppError(400, 'VALIDATION', 'Укажи ФИО курьера');
    if (!nextDistrictId) throw new AppError(400, 'VALIDATION', 'Выбери район работы курьера');
    if (!Number.isInteger(nextCapacity) || nextCapacity <= 0 || nextCapacity > 10_000) throw new AppError(400, 'VALIDATION', 'Вместимость должна быть целым числом (1..10000)');

    const district = this.getDistrict(nextDistrictId);
    if (!district) throw new AppError(400, 'VALIDATION', 'Выбранный район не найден');

    // Prevent lowering capacity below already used cells
    const usedNow = this._courierUsedCells(courier.id);
    if (nextCapacity < usedNow) {
      throw new AppError(
        409,
        'CAPACITY_TOO_SMALL',
        `Нельзя уменьшить вместимость курьера ниже текущей занятости: занято ${usedNow}, новая вместимость ${nextCapacity}.`,
        { usedCells: usedNow, nextCapacity }
      );
    }

    // If courier already has tasks, you can't change district to a different one
    // if it would break district compatibility.
    if (nextDistrictId !== courier.district.id && courier.tasks && courier.tasks.length > 0) {
      const mismatches = courier.tasks.filter((t) => t.district.id !== nextDistrictId).map((t) => t.id);
      if (mismatches.length > 0) {
        throw new AppError(
          409,
          'COURIER_DISTRICT_BLOCKED',
          'Нельзя изменить район курьера, пока у него есть задания другого района. Перенеси или удали эти задания.',
          { mismatchingTaskIds: mismatches }
        );
      }
    }

    this.db.prepare(
      `UPDATE couriers
       SET full_name = ?, district_id = ?, capacity = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextName, nextDistrictId, nextCapacity, String(id));

    return this.getCourier(id);
  }

  deleteCourier(id) {
    const courier = this.getCourier(id, { includeTasks: true });
    if (!courier) throw new AppError(404, 'NOT_FOUND', 'Курьер не найден');

    if (courier.tasks && courier.tasks.length > 0) {
      throw new AppError(
        409,
        'COURIER_HAS_TASKS',
        'Нельзя удалить курьера: у него есть незавершённые задания. Сначала удали или перенеси задания.',
        { tasksCount: courier.tasks.length }
      );
    }

    const info = this.db.prepare('DELETE FROM couriers WHERE id = ?').run(String(id));
    return { deleted: info.changes };
  }

  // ---------------- Tasks ----------------

  listTasksByCourier(courierId) {
    const rows = this.db.prepare(
      `SELECT t.id, t.courier_id, t.description, t.cells, t.district_id, d.name AS district_name,
              t.address, t.created_at, t.updated_at
       FROM tasks t
       JOIN districts d ON d.id = t.district_id
       WHERE t.courier_id = ?
       ORDER BY t.created_at DESC`
    ).all(String(courierId));

    return rows.map((r) => ({
      id: r.id,
      courierId: r.courier_id,
      description: r.description,
      cells: r.cells,
      district: { id: r.district_id, name: r.district_name },
      address: r.address,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }));
  }

  getTask(id) {
    const row = this.db.prepare(
      `SELECT t.id, t.courier_id, t.description, t.cells, t.district_id, d.name AS district_name,
              t.address, t.created_at, t.updated_at
       FROM tasks t
       JOIN districts d ON d.id = t.district_id
       WHERE t.id = ?`
    ).get(String(id));

    if (!row) return null;

    return {
      id: row.id,
      courierId: row.courier_id,
      description: row.description,
      cells: row.cells,
      district: { id: row.district_id, name: row.district_name },
      address: row.address,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  _validateAssignment({ courierId, districtId, cells, exceptTaskId = null }) {
    const courier = this.getCourier(courierId);
    if (!courier) throw new AppError(400, 'VALIDATION', 'Курьер не найден');

    const district = this.getDistrict(districtId);
    if (!district) throw new AppError(400, 'VALIDATION', 'Район не найден');

    const capacityN = courier.capacityN;

    // district compatibility
    if (courier.district.id !== districtId) {
      throw new AppError(409, 'ASSIGNMENT_NOT_POSSIBLE', 'Нельзя назначить: район доставки не совпадает с районом работы курьера.', {
        reason: 'DISTRICT_MISMATCH',
        courierDistrictId: courier.district.id,
        taskDistrictId: districtId
      });
    }

    const cellsInt = toInt(cells, null);
    if (!Number.isInteger(cellsInt) || cellsInt <= 0) {
      throw new AppError(400, 'VALIDATION', 'Количество ячеек должно быть целым числом больше 0');
    }

    // capacity check
    const used = this._courierUsedCells(courierId);

    let usedWithout = used;
    if (exceptTaskId) {
      const t = this.getTask(exceptTaskId);
      if (t && t.courierId === courierId) usedWithout = used - toInt(t.cells, 0);
    }

    if (usedWithout + cellsInt > capacityN) {
      const free = Math.max(0, capacityN - usedWithout);
      throw new AppError(409, 'ASSIGNMENT_NOT_POSSIBLE', `Превышен лимит ячеек у курьера: свободно ${free}, требуется ${cellsInt}.`, {
        reason: 'CAPACITY',
        capacityN,
        usedCells: usedWithout,
        requiredCells: cellsInt
      });
    }

    return { courier, district, capacityN, cellsInt };
  }

  createTask({ courierId, description, cells, districtId, address, _skipChecks = false }) {
    const cId = String(courierId || '').trim();
    const desc = String(description || '').trim();
    const addr = String(address || '').trim();
    const dId = String(districtId || '').trim();

    if (!cId) throw new AppError(400, 'VALIDATION', 'Не указан курьер');
    if (!desc) throw new AppError(400, 'VALIDATION', 'Укажи описание заказа');
    if (!addr) throw new AppError(400, 'VALIDATION', 'Укажи адрес доставки');
    if (!dId) throw new AppError(400, 'VALIDATION', 'Выбери район доставки');

    let cellsInt = toInt(cells, null);
    if (!Number.isInteger(cellsInt) || cellsInt <= 0) throw new AppError(400, 'VALIDATION', 'Количество ячеек должно быть целым числом больше 0');

    if (!_skipChecks) {
      this._validateAssignment({ courierId: cId, districtId: dId, cells: cellsInt });
    }

    const id = makeId();
    this.db.prepare(
      `INSERT INTO tasks (id, courier_id, description, cells, district_id, address)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(id, cId, desc, cellsInt, dId, addr);

    return this.getTask(id);
  }

  updateTask(id, { description, cells, districtId, address }) {
    const existing = this.getTask(id);
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Задание не найдено');

    const next = {
      description: description !== undefined ? String(description || '').trim() : existing.description,
      cells: cells !== undefined ? toInt(cells, null) : existing.cells,
      districtId: districtId !== undefined ? String(districtId || '').trim() : existing.district.id,
      address: address !== undefined ? String(address || '').trim() : existing.address
    };

    if (!next.description) throw new AppError(400, 'VALIDATION', 'Укажи описание заказа');
    if (!next.address) throw new AppError(400, 'VALIDATION', 'Укажи адрес доставки');
    if (!next.districtId) throw new AppError(400, 'VALIDATION', 'Выбери район доставки');
    if (!Number.isInteger(next.cells) || next.cells <= 0) throw new AppError(400, 'VALIDATION', 'Количество ячеек должно быть целым числом больше 0');

    // Validate assignment against current courier
    this._validateAssignment({ courierId: existing.courierId, districtId: next.districtId, cells: next.cells, exceptTaskId: existing.id });

    this.db.prepare(
      `UPDATE tasks
       SET description = ?, cells = ?, district_id = ?, address = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(next.description, next.cells, next.districtId, next.address, String(id));

    return this.getTask(id);
  }

  deleteTask(id) {
    const existing = this.getTask(id);
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Задание не найдено');
    const info = this.db.prepare('DELETE FROM tasks WHERE id = ?').run(String(id));
    return { deleted: info.changes };
  }

  transferTask(taskId, toCourierId) {
    const task = this.getTask(taskId);
    if (!task) throw new AppError(404, 'NOT_FOUND', 'Задание не найдено');

    const toId = String(toCourierId || '').trim();
    if (!toId) throw new AppError(400, 'VALIDATION', 'Не выбран курьер для переноса');

    // Validate assignment on destination courier
    this._validateAssignment({ courierId: toId, districtId: task.district.id, cells: task.cells });

    this.db.prepare('UPDATE tasks SET courier_id = ?, updated_at = datetime(\'now\') WHERE id = ?').run(toId, String(taskId));
    return this.getTask(taskId);
  }
}

module.exports = {
  CourierManagerDB,
  AppError
};
