'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { CourierManagerDB, AppError } = require('./db');

const db = new CourierManagerDB();

const CLIENT_DIR = path.join(__dirname, '..', 'client');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    ...headers
  });
  res.end(body);
}

function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });
}

function sendText(res, status, text) {
  send(res, status, String(text), { 'Content-Type': 'text/plain; charset=utf-8' });
}

function notFound(res) {
  sendJson(res, 404, { error: 'Не найдено', code: 'NOT_FOUND' });
}

function badRequest(res, message, code = 'BAD_REQUEST', details = undefined) {
  sendJson(res, 400, { error: message || 'Некорректный запрос', code, details });
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) {
        req.destroy();
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function parsePath(urlObj) {
  return urlObj.pathname.replace(/\/+$/g, '') || '/';
}

function match(pathname, pattern) {
  const a = pathname.split('/').filter(Boolean);
  const b = pattern.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (b[i].startsWith(':')) params[b[i].slice(1)] = a[i];
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

function contentTypeByExt(ext) {
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.js':
      return 'application/javascript; charset=utf-8';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    case '.json':
      return 'application/json; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  rel = rel.replace(/\0/g, '');
  const abs = path.join(CLIENT_DIR, rel);
  if (!abs.startsWith(CLIENT_DIR)) return notFound(res);

  let filePath = abs;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(CLIENT_DIR, 'index.html');
  }

  try {
    const data = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    send(res, 200, data, { 'Content-Type': contentTypeByExt(ext) });
  } catch {
    sendText(res, 500, 'Static file error');
  }
}

function handleError(res, e) {
  if (e instanceof AppError) {
    return sendJson(res, e.status, { error: e.message, code: e.code, details: e.details });
  }
  if (e && String(e.message).includes('Invalid JSON')) return badRequest(res, 'Невалидный JSON в теле запроса', 'INVALID_JSON');
  console.error(e);
  return sendJson(res, 500, { error: 'Внутренняя ошибка сервера', code: 'INTERNAL' });
}

async function handleApi(req, res, urlObj) {
  const pathname = parsePath(urlObj);

  if (req.method === 'OPTIONS') {
    return send(res, 204, '');
  }

  // Health
  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, time: new Date().toISOString() });
  }

  try {
    // ---------------- Districts ----------------
    if (req.method === 'GET' && pathname === '/api/districts') {
      return sendJson(res, 200, db.listDistricts());
    }

    if (req.method === 'POST' && pathname === '/api/districts') {
      const body = await readJsonBody(req);
      const district = db.createDistrict({ name: body.name });
      return sendJson(res, 201, district);
    }

    const dPut = match(pathname, '/api/districts/:id');
    if (dPut && req.method === 'PUT') {
      const body = await readJsonBody(req);
      const district = db.updateDistrict(dPut.id, { name: body.name });
      return sendJson(res, 200, district);
    }

    const dDel = match(pathname, '/api/districts/:id');
    if (dDel && req.method === 'DELETE') {
      const out = db.deleteDistrict(dDel.id);
      return sendJson(res, 200, out);
    }

    // ---------------- Couriers ----------------
    if (req.method === 'GET' && pathname === '/api/couriers') {
      const include = urlObj.searchParams.get('include') || '';
      const includeTasks = include.split(',').map((s) => s.trim()).includes('tasks');
      return sendJson(res, 200, db.listCouriers({ includeTasks }));
    }

    const cGet = match(pathname, '/api/couriers/:id');
    if (cGet && req.method === 'GET') {
      const include = urlObj.searchParams.get('include') || '';
      const includeTasks = include.split(',').map((s) => s.trim()).includes('tasks');
      const courier = db.getCourier(cGet.id, { includeTasks });
      if (!courier) return notFound(res);
      return sendJson(res, 200, courier);
    }

    if (req.method === 'POST' && pathname === '/api/couriers') {
      const body = await readJsonBody(req);
      const courier = db.createCourier({ fullName: body.fullName, districtId: body.districtId, capacity: body.capacity });
      return sendJson(res, 201, courier);
    }

    const cPut = match(pathname, '/api/couriers/:id');
    if (cPut && req.method === 'PUT') {
      const body = await readJsonBody(req);
      const courier = db.updateCourier(cPut.id, { fullName: body.fullName, districtId: body.districtId, capacity: body.capacity });
      return sendJson(res, 200, courier);
    }

    const cDel = match(pathname, '/api/couriers/:id');
    if (cDel && req.method === 'DELETE') {
      const out = db.deleteCourier(cDel.id);
      return sendJson(res, 200, out);
    }

    const cTasks = match(pathname, '/api/couriers/:id/tasks');
    if (cTasks && req.method === 'GET') {
      const courier = db.getCourier(cTasks.id);
      if (!courier) return notFound(res);
      return sendJson(res, 200, db.listTasksByCourier(cTasks.id));
    }

    // ---------------- Tasks ----------------
    if (req.method === 'POST' && pathname === '/api/tasks') {
      const body = await readJsonBody(req);
      const task = db.createTask({
        courierId: body.courierId,
        description: body.description,
        cells: body.cells,
        districtId: body.districtId,
        address: body.address
      });
      return sendJson(res, 201, task);
    }

    const tGet = match(pathname, '/api/tasks/:id');
    if (tGet && req.method === 'GET') {
      const task = db.getTask(tGet.id);
      if (!task) return notFound(res);
      return sendJson(res, 200, task);
    }

    const tPut = match(pathname, '/api/tasks/:id');
    if (tPut && req.method === 'PUT') {
      const body = await readJsonBody(req);
      const task = db.updateTask(tPut.id, {
        description: body.description,
        cells: body.cells,
        districtId: body.districtId,
        address: body.address
      });
      return sendJson(res, 200, task);
    }

    const tDel = match(pathname, '/api/tasks/:id');
    if (tDel && req.method === 'DELETE') {
      const out = db.deleteTask(tDel.id);
      return sendJson(res, 200, out);
    }

    const tTransfer = match(pathname, '/api/tasks/:id/transfer');
    if (tTransfer && req.method === 'PUT') {
      const body = await readJsonBody(req);
      const task = db.transferTask(tTransfer.id, body.toCourierId);
      return sendJson(res, 200, task);
    }

    return notFound(res);
  } catch (e) {
    return handleError(res, e);
  }
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || HOST}`);
  const pathname = parsePath(urlObj);

  if (pathname.startsWith('/api/')) {
    return handleApi(req, res, urlObj);
  }

  return serveStatic(req, res, pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`Courier Manager running: http://${HOST}:${PORT}`);
});
