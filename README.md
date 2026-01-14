# Courier Manager (Личный кабинет менеджера бригады курьеров)

Проект реализует клиент-серверное приложение по ТЗ:
- **Клиент**: HTML/CSS/JavaScript (fetch)
- **Сервер**: Node.js (HTTP server)
- **БД**: SQLite (встроенный модуль `node:sqlite`)
- **Взаимодействие**: REST-like API
- **Функционал**: CRUD по курьерам, районам и заданиям + перенос заданий + проверки ограничений

## 1) Запуск (Windows)

1. Установите **Node.js 22.x** (желательно 22.13+).
2. Откройте PowerShell и перейдите в папку `node_app`:

```powershell
cd "...\node_app"
```

3. Запуск:

```powershell
npm run start
```

Откройте в браузере:
- http://127.0.0.1:3000

> База данных создаётся автоматически при первом запуске: `server\data\app.db`.

### Если у вас более ранний Node 22.x
Иногда для встроенного SQLite требуется флаг:

```powershell
node --experimental-sqlite server\server.js
```

## 2) Бизнес-правила (ограничения)

- У каждого курьера есть **район работы**.
- У задания есть **район доставки**.
- **Назначить/перенести** задание можно только если:
  1) район доставки совпадает с районом работы курьера;
  2) у курьера хватает свободных **ячеек**: сумма `cells` его заданий не превышает `N`.
- `N` — **индивидуальная вместимость** каждого курьера (задаётся при создании/редактировании курьера).

При нарушении ограничений сервер возвращает `409` с кодом `ASSIGNMENT_NOT_POSSIBLE`, а клиент показывает уведомление.

## 3) REST-like API

### Districts
- `GET /api/districts`
- `POST /api/districts` `{ name }`
- `PUT /api/districts/:id` `{ name }`
- `DELETE /api/districts/:id`

### Couriers
- `GET /api/couriers`
- `GET /api/couriers?include=tasks` (включить задания)
- `GET /api/couriers/:id` / `GET /api/couriers/:id?include=tasks`
- `POST /api/couriers` `{ fullName, districtId, capacity }`
- `PUT /api/couriers/:id` `{ fullName, districtId, capacity }`
- `DELETE /api/couriers/:id` (если нет заданий)
- `GET /api/couriers/:id/tasks`

### Tasks
- `POST /api/tasks` `{ courierId, description, cells, districtId, address }`
- `GET /api/tasks/:id`
- `PUT /api/tasks/:id` `{ description, cells, districtId, address }`
- `DELETE /api/tasks/:id`
- `PUT /api/tasks/:id/transfer` `{ toCourierId }`

## 4) Сидирование

При первом запуске сервер добавляет:
- стартовый список районов (можно редактировать в UI)
- несколько демо-курьеров и заданий (если таблица курьеров пустая). У каждого демо-курьера есть индивидуальная вместимость.

## 5) Сброс БД

Остановите сервер и удалите файл:
- `server/data/app.db`

После следующего запуска база создастся заново.
