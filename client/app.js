/* Courier Manager UI (vanilla JS)
   - Districts CRUD
   - Couriers CRUD
   - Tasks: add/delete/edit + transfer between couriers
   - Validations happen on server; UI shows warnings when assignment is impossible
*/

'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  districts: [],
  couriers: [],
  selectedCourierId: null,
};

function shortId(id) {
  const s = String(id || '');
  if (s.length <= 14) return s;
  return `${s.slice(0, 8)}…${s.slice(-4)}`;
}

async function api(method, path, body) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetch(path, opts);
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data && data.code;
    err.details = data && data.details;
    throw err;
  }
  return data;
}

function showToast(kind, title, message, details = null) {
  const toast = $('#toast');
  toast.classList.remove('hidden');
  const color = kind === 'ok' ? 'var(--ok)' : kind === 'warn' ? 'var(--warn)' : 'var(--bad)';

  toast.innerHTML = `
    <div class="toast__title" style="color:${color}">${escapeHtml(title)}</div>
    <div class="toast__msg">${escapeHtml(message)}</div>
    ${details ? `
      <details style="margin-top:8px">
        <summary class="small" style="cursor:pointer">Технические детали</summary>
        <pre class="small" style="white-space:pre-wrap;margin:8px 0 0">${escapeHtml(JSON.stringify(details, null, 2))}</pre>
      </details>
    ` : ''}
    <div class="toast__actions"><button id="toastClose" class="btn">Закрыть</button></div>
  `;
  $('#toastClose').onclick = () => toast.classList.add('hidden');
}

function describeError(e, context = '') {
  const code = e && e.code ? String(e.code) : '';
  const details = e && e.details ? e.details : null;

  // Most common business errors
  if (code === 'DISTRICT_EXISTS') {
    return { kind: 'warn', title: 'Такой район уже существует', message: 'Выберите другое название района.' };
  }
  if (code === 'DISTRICT_IN_USE') {
    return { kind: 'warn', title: 'Нельзя удалить район', message: 'Этот район используется курьерами или заданиями. Сначала переназначьте/удалите связанные записи.' };
  }
  if (code === 'COURIER_HAS_TASKS') {
    const n = details && Number(details.tasksCount) ? Number(details.tasksCount) : null;
    return { kind: 'warn', title: 'Нельзя удалить курьера', message: n ? `У курьера есть незавершённые задания: ${n} шт. Сначала удалите или перенесите их.` : 'У курьера есть незавершённые задания. Сначала удалите или перенесите их.' };
  }
  if (code === 'CAPACITY_TOO_SMALL') {
    return { kind: 'warn', title: 'Нельзя уменьшить вместимость', message: e.message || 'Новая вместимость меньше текущей занятости.' };
  }
  if (code === 'COURIER_DISTRICT_BLOCKED') {
    return { kind: 'warn', title: 'Нельзя изменить район курьера', message: 'У курьера есть задания другого района. Сначала перенесите или удалите эти задания.' };
  }
  if (code === 'ASSIGNMENT_NOT_POSSIBLE') {
    if (details && details.reason === 'CAPACITY') {
      const cap = Number(details.capacityN);
      const used = Number(details.usedCells);
      const req = Number(details.requiredCells);
      const free = Number.isFinite(cap) && Number.isFinite(used) ? Math.max(0, cap - used) : null;
      return {
        kind: 'warn',
        title: context || 'Нельзя назначить задание',
        message: free !== null && Number.isFinite(req)
          ? `Превышен лимит ячеек у курьера: свободно ${free}, требуется ${req}.`
          : (e.message || 'Превышен лимит ячеек у курьера.')
      };
    }
    if (details && details.reason === 'DISTRICT_MISMATCH') {
      return {
        kind: 'warn',
        title: context || 'Нельзя назначить задание',
        message: 'Район доставки не совпадает с районом работы курьера.'
      };
    }
    return { kind: 'warn', title: context || 'Нельзя назначить/перенести', message: e.message || 'Ограничения не позволяют выполнить действие.' };
  }

  // Generic
  if (code === 'VALIDATION') {
    return { kind: 'warn', title: 'Проверьте данные', message: e.message || 'Некорректные данные.' };
  }
  if (e && e.status === 404) {
    return { kind: 'warn', title: 'Не найдено', message: e.message || 'Запись не найдена.' };
  }

  return { kind: 'bad', title: 'Ошибка', message: (e && e.message) ? e.message : 'Неизвестная ошибка' };
}

function showError(contextTitle, e) {
  const d = describeError(e, contextTitle);
  showToast(d.kind, d.title, d.message, e && e.details ? e.details : null);
}

function escapeHtml(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function fmtCells(used, cap) {
  const u = Number(used) || 0;
  const c = Number(cap) || 0;
  return `${u} / ${c}`;
}

function districtOptions(selectedId = '') {
  const opts = state.districts
    .map((d) => `<option value="${escapeHtml(d.id)}" ${d.id === selectedId ? 'selected' : ''}>${escapeHtml(d.name)}</option>`)
    .join('');
  return opts || `<option value="" disabled selected>Нет районов</option>`;
}

function courierOptions(excludeCourierId = null, selectedId = '') {
  const list = state.couriers.filter((c) => c.id !== excludeCourierId);
  const opts = list
    .map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === selectedId ? 'selected' : ''}>${escapeHtml(c.fullName)} · ${escapeHtml(c.district.name)} · свободно ${escapeHtml(String(c.freeCells))}/${escapeHtml(String(c.capacityN))}</option>`)
    .join('');
  return opts || `<option value="" disabled selected>Нет доступных курьеров</option>`;
}

async function refreshAll() {
  const [districts, couriers] = await Promise.all([
    api('GET', '/api/districts'),
    api('GET', '/api/couriers')
  ]);
  state.districts = districts;
  state.couriers = couriers;

  $('#courierDistrict').innerHTML = districtOptions();

  renderDistricts();
  renderCouriers();
}

function renderDistricts() {
  const tbody = $('#districtsTable tbody');
  tbody.innerHTML = '';

  for (const d of state.districts) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${escapeHtml(d.name)}</td>
      <td class="col-id"><span class="idShort" title="${escapeHtml(d.id)}">${escapeHtml(shortId(d.id))}</span></td>
      <td class="col-actions">
        <div class="actions">
          <button class="btn" data-act="edit" data-id="${escapeHtml(d.id)}">Редактировать</button>
          <button class="btn danger" data-act="del" data-id="${escapeHtml(d.id)}">Удалить</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  }

  tbody.onclick = async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const id = btn.dataset.id;
    const act = btn.dataset.act;
    if (act === 'edit') return openDistrictEditor(id);
    if (act === 'del') return deleteDistrict(id);
  };
}

function renderCouriers() {
  const tbody = $('#couriersTable tbody');
  tbody.innerHTML = '';

  for (const c of state.couriers) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>
        <div><b>${escapeHtml(c.fullName)}</b></div>
        <div class="small">Создан: ${escapeHtml(c.createdAt || '')}</div>
      </td>
      <td>
        <span class="pill">${escapeHtml(c.district.name)}</span>
      </td>
      <td>
        <div>${escapeHtml(fmtCells(c.usedCells, c.capacityN))}</div>
        <div class="small">Свободно: ${escapeHtml(String(c.freeCells))}</div>
      </td>
      <td class="col-id"><span class="idShort" title="${escapeHtml(c.id)}">${escapeHtml(shortId(c.id))}</span></td>
      <td class="col-actions">
        <div class="actions">
          <button class="btn" data-act="tasks" data-id="${escapeHtml(c.id)}">Задания</button>
          <button class="btn" data-act="edit" data-id="${escapeHtml(c.id)}">Редактировать</button>
          <button class="btn danger" data-act="del" data-id="${escapeHtml(c.id)}">Удалить</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  }

  tbody.onclick = async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const id = btn.dataset.id;
    const act = btn.dataset.act;
    if (act === 'tasks') return openCourierTasks(id);
    if (act === 'edit') return openCourierEditor(id);
    if (act === 'del') return deleteCourier(id);
  };
}

// ---------------- Modal (fixed closable) ----------------

function openModal(title, html) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = html;
  const overlay = $('#modalOverlay');
  overlay.classList.remove('hidden');
  overlay.setAttribute('aria-hidden', 'false');

  // close on ESC
  const onKey = (e) => {
    if (e.key === 'Escape') closeModal();
  };
  document.addEventListener('keydown', onKey, { once: true });

  // store to remove if closed by click
  overlay._onKey = onKey;
}

function closeModal() {
  const overlay = $('#modalOverlay');
  overlay.classList.add('hidden');
  overlay.setAttribute('aria-hidden', 'true');
  $('#modalBody').innerHTML = '';
}

$('#modalCloseBtn').addEventListener('click', closeModal);
$('#modalOverlay').addEventListener('click', (e) => {
  if (e.target.id === 'modalOverlay') closeModal();
});

// ---------------- Districts CRUD ----------------

$('#addDistrictForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const name = $('#districtName').value;
    await api('POST', '/api/districts', { name });
    $('#districtName').value = '';
    await refreshAll();
    showToast('ok', 'Район добавлен', 'Запись создана в базе данных.');
  } catch (e2) {
    showError('Добавление района', e2);
  }
});

async function deleteDistrict(id) {
  // if (!confirm('Удалить район? Если район используется, сервер запретит удаление.')) return;
  try {
    await api('DELETE', `/api/districts/${encodeURIComponent(id)}`);
    await refreshAll();
    showToast('ok', 'Удалено', 'Район удалён.');
  } catch (e) {
    showError('Удаление района', e);
  }
}

function openDistrictEditor(id) {
  const d = state.districts.find((x) => x.id === id);
  if (!d) return;

  openModal('Редактировать район', `
    <form id="editDistrictForm" class="form" style="max-width:540px">
      <div class="pill">ID: <span class="col-id" style="border:none;padding:0;word-break:break-all">${escapeHtml(d.id)}</span></div>
      <label>
        <span class="muted">Название</span>
        <input id="editDistrictName" value="${escapeHtml(d.name)}" />
      </label>
      <div class="actions">
        <button class="btn primary" type="submit">Сохранить</button>
        <button class="btn" type="button" id="cancelEditDistrict">Отмена</button>
      </div>
    </form>
  `);

  $('#cancelEditDistrict').onclick = closeModal;
  $('#editDistrictForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const name = $('#editDistrictName').value;
      await api('PUT', `/api/districts/${encodeURIComponent(d.id)}`, { name });
      await refreshAll();
      closeModal();
      showToast('ok', 'Сохранено', 'Район обновлён.');
    } catch (err) {
      showError('Сохранение района', err);
    }
  };
}

// ---------------- Couriers CRUD ----------------

$('#addCourierForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const fullName = $('#courierFullName').value;
    const districtId = $('#courierDistrict').value;
    const capacity = Number($('#courierCapacity').value);
    await api('POST', '/api/couriers', { fullName, districtId, capacity });
    $('#courierFullName').value = '';
    await refreshAll();
    showToast('ok', 'Курьер добавлен', 'Запись создана в базе данных.');
  } catch (err) {
    showError('Добавление курьера', err);
  }
});

async function deleteCourier(id) {
  // if (!confirm('Удалить курьера? (Курьера с заданиями удалить нельзя)')) return;
  try {
    await api('DELETE', `/api/couriers/${encodeURIComponent(id)}`);
    await refreshAll();
    showToast('ok', 'Удалено', 'Курьер удалён.');
  } catch (e) {
    showError('Удаление курьера', e);
  }
}

function openCourierEditor(id) {
  const c = state.couriers.find((x) => x.id === id);
  if (!c) return;

  openModal('Редактировать курьера', `
    <form id="editCourierForm" class="form" style="max-width:620px">
      <div class="pill">ID: <span class="col-id" style="border:none;padding:0">${escapeHtml(c.id)}</span></div>
      <label>
        <span class="muted">ФИО</span>
        <input id="editCourierFullName" value="${escapeHtml(c.fullName)}" />
      </label>
      <label>
        <span class="muted">Район работы</span>
        <select id="editCourierDistrict">${districtOptions(c.district.id)}</select>
      </label>
      <label>
        <span class="muted">Вместимость (N ячеек)</span>
        <input id="editCourierCapacity" type="number" min="1" step="1" value="${escapeHtml(String(c.capacityN))}" />
      </label>
      <div class="actions">
        <button class="btn primary" type="submit">Сохранить</button>
        <button class="btn" type="button" id="cancelEditCourier">Отмена</button>
      </div>
      <div class="small">Подсказка: если у курьера есть задания другого района, сервер запретит смену района.</div>
    </form>
  `);

  $('#cancelEditCourier').onclick = closeModal;
  $('#editCourierForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const fullName = $('#editCourierFullName').value;
      const districtId = $('#editCourierDistrict').value;
      const capacity = Number($('#editCourierCapacity').value);
      await api('PUT', `/api/couriers/${encodeURIComponent(c.id)}`, { fullName, districtId, capacity });
      await refreshAll();
      closeModal();
      showToast('ok', 'Сохранено', 'Курьер обновлён.');
    } catch (err) {
      showError('Сохранение курьера', err);
    }
  };
}

// ---------------- Tasks ----------------

async function openCourierTasks(courierId) {
  try {
    state.selectedCourierId = courierId;
    const courier = await api('GET', `/api/couriers/${encodeURIComponent(courierId)}?include=tasks`);

    const tasksRows = (courier.tasks || []).map((t) => taskRowHtml(t, courier)).join('');
    const tasksTable = `
      <div class="tableWrap" style="margin-top:10px">
        <table class="table" style="min-width:720px">
          <thead>
            <tr>
              <th>Описание заказа</th>
              <th>Ячейки</th>
              <th>Район доставки</th>
              <th>Адрес</th>
              <th class="col-id col-id--task">ID</th>
              <th class="col-actions">Действия</th>
            </tr>
          </thead>
          <tbody>
            ${tasksRows || `<tr><td colspan="6" class="muted">Заданий нет</td></tr>`}
          </tbody>
        </table>
      </div>
    `;

    const html = `
      <div class="twoCol">
        <div>
          <div class="pill" style="margin-bottom:8px">Курьер: <b>${escapeHtml(courier.fullName)}</b></div>
          <div class="inline" style="gap:8px;margin-bottom:8px">
            <span class="pill">Район работы: <b>${escapeHtml(courier.district.name)}</b></span>
            <span class="pill">Вместимость: <b>${escapeHtml(fmtCells(courier.usedCells, courier.capacityN))}</b></span>
            <span class="pill">Свободно: <b>${escapeHtml(String(courier.freeCells))}</b></span>
          </div>
          ${tasksTable}
        </div>

        <div>
          <h3 class="h3">Добавить задание</h3>
          <form id="addTaskForm" class="form">
            <label>
              <span class="muted">Описание заказа</span>
              <textarea id="taskDescription" placeholder="Напр.: Заказ #123: ..."></textarea>
            </label>
            <div class="row">
              <label>
                <span class="muted">Ячейки (целое)</span>
                <input id="taskCells" type="number" min="1" step="1" value="1" />
              </label>
              <label>
                <span class="muted">Район доставки</span>
                <select id="taskDistrict">${districtOptions(courier.district.id)}</select>
              </label>
            </div>
            <label>
              <span class="muted">Адрес доставки</span>
              <input id="taskAddress" placeholder="Город, улица, дом, кв/офис" />
            </label>
            <button class="btn primary" type="submit">Назначить курьеру</button>
            <div class="small">Если район доставки не совпадает с районом работы или не хватает ячеек, сервер вернёт предупреждение.</div>
          </form>

          <div class="divider"></div>

          <h3 class="h3">Примечание</h3>
          <p class="muted" style="margin:0">
            Перенос задания выполняется кнопкой «Перенести» в строке задания.
            Сервер не даст перенести задание на курьера другого района или при нехватке свободных ячеек.
          </p>
        </div>
      </div>
    `;

    openModal(`Задания курьера`, html);

    // Wire events for add task
    $('#addTaskForm').onsubmit = async (e) => {
      e.preventDefault();
      await addTaskToCourier(courier.id);
    };

    // Wire row actions
    $('#modalBody').onclick = async (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const act = btn.dataset.act;
      const taskId = btn.dataset.task;
      if (!act || !taskId) return;

      if (act === 'deleteTask') return deleteTask(taskId);
      if (act === 'editTask') return openTaskEditor(taskId, courier);
      if (act === 'transferTask') {
        const select = document.querySelector(`select[data-task-to="${cssEscape(taskId)}"]`);
        const toCourierId = select ? select.value : '';
        return transferTask(taskId, toCourierId);
      }
    };

  } catch (e) {
    showError('Загрузка заданий', e);
  }
}

function cssEscape(v) {
  // basic escape for querySelector usage
  return String(v).replaceAll('"', '\\"');
}

function taskRowHtml(t, courier) {
  const otherCourierOpts = courierOptions(courier.id);
  const transferDisabled = state.couriers.filter((c) => c.id !== courier.id).length === 0;

  return `
    <tr>
      <td>${escapeHtml(t.description)}</td>
      <td><span class="pill"><b>${escapeHtml(String(t.cells))}</b></span></td>
      <td>${escapeHtml(t.district.name)}</td>
      <td>${escapeHtml(t.address)}</td>
      <td class="col-id col-id--task"><span class="idShort" title="${escapeHtml(t.id)}">${escapeHtml(shortId(t.id))}</span></td>
      <td class="col-actions">
        <div class="actions">
          <button class="btn" data-act="editTask" data-task="${escapeHtml(t.id)}">Редактировать</button>
          <button class="btn danger" data-act="deleteTask" data-task="${escapeHtml(t.id)}">Удалить</button>
        </div>
        <div style="height:8px"></div>
        <div class="row" style="grid-template-columns: 1fr auto; align-items:end">
          <label>
            <span class="muted">Перенести на курьера</span>
            <select data-task-to="${escapeHtml(t.id)}" ${transferDisabled ? 'disabled' : ''}>${otherCourierOpts}</select>
          </label>
          <button class="btn warn" data-act="transferTask" data-task="${escapeHtml(t.id)}" ${transferDisabled ? 'disabled' : ''}>Перенести</button>
        </div>
      </td>
    </tr>
  `;
}

async function addTaskToCourier(courierId) {
  try {
    const description = $('#taskDescription').value;
    const cells = Number($('#taskCells').value);
    const districtId = $('#taskDistrict').value;
    const address = $('#taskAddress').value;

    await api('POST', '/api/tasks', { courierId, description, cells, districtId, address });
    showToast('ok', 'Задание добавлено', 'Задание назначено курьеру.');

    // refresh couriers (capacity) and modal content
    await refreshAll();
    await openCourierTasks(courierId);
  } catch (e) {
    showError('Назначение задания', e);
  }
}

async function deleteTask(taskId) {
  // if (!confirm('Удалить задание?')) return;
  try {
    await api('DELETE', `/api/tasks/${encodeURIComponent(taskId)}`);
    showToast('ok', 'Удалено', 'Задание удалено.');
    const cid = state.selectedCourierId;
    await refreshAll();
    if (cid) await openCourierTasks(cid);
  } catch (e) {
    showError('Удаление задания', e);
  }
}

async function transferTask(taskId, toCourierId) {
  try {
    await api('PUT', `/api/tasks/${encodeURIComponent(taskId)}/transfer`, { toCourierId });
    showToast('ok', 'Перенос выполнен', 'Задание перенесено на другого курьера.');

    const cid = state.selectedCourierId;
    await refreshAll();
    if (cid) await openCourierTasks(cid);
  } catch (e) {
    showError('Перенос задания', e);
  }
}

function openTaskEditor(taskId, courier) {
  // fetch from server to be safe
  api('GET', `/api/tasks/${encodeURIComponent(taskId)}`)
    .then((t) => {
      openModal('Редактировать задание', `
        <form id="editTaskForm" class="form" style="max-width:780px">
          <div class="pill">ID: <span class="col-id" style="border:none;padding:0">${escapeHtml(t.id)}</span></div>
          <div class="pill">Курьер: <b>${escapeHtml(courier.fullName)}</b> · район работы <b>${escapeHtml(courier.district.name)}</b></div>

          <label>
            <span class="muted">Описание заказа</span>
            <textarea id="editTaskDescription">${escapeHtml(t.description)}</textarea>
          </label>

          <div class="row">
            <label>
              <span class="muted">Ячейки (целое)</span>
              <input id="editTaskCells" type="number" min="1" step="1" value="${escapeHtml(String(t.cells))}" />
            </label>
            <label>
              <span class="muted">Район доставки</span>
              <select id="editTaskDistrict">${districtOptions(t.district.id)}</select>
            </label>
          </div>

          <label>
            <span class="muted">Адрес доставки</span>
            <input id="editTaskAddress" value="${escapeHtml(t.address)}" />
          </label>

          <div class="actions">
            <button class="btn primary" type="submit">Сохранить</button>
            <button class="btn" type="button" id="cancelEditTask">Отмена</button>
          </div>

          <div class="small">Важно: район доставки должен совпадать с районом работы курьера. Вместимость тоже проверяется.</div>
        </form>
      `);

      $('#cancelEditTask').onclick = () => openCourierTasks(courier.id);
      $('#editTaskForm').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const description = $('#editTaskDescription').value;
          const cells = Number($('#editTaskCells').value);
          const districtId = $('#editTaskDistrict').value;
          const address = $('#editTaskAddress').value;
          await api('PUT', `/api/tasks/${encodeURIComponent(taskId)}`, { description, cells, districtId, address });
          showToast('ok', 'Сохранено', 'Задание обновлено.');
          await refreshAll();
          await openCourierTasks(courier.id);
        } catch (err) {
          showError('Сохранение задания', err);
        }
      };
    })
    .catch((e) => showError('Загрузка задания', e));
}

// ---------------- Boot ----------------

(async function boot() {
  try {
    await refreshAll();
  } catch (e) {
    showError('Загрузка данных', e);
  }
})();
