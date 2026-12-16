import { buildGroupedRows, buildRawRows } from './core.js';
import { buildCsvString, buildXlsxBytes } from './xlsx-browser.js';

const PRESETS = {
    stg: 'https://beta.wapi.ruparupastg.my.id/, https://beta.payment.ruparupastg.my.id/',
    prod: 'https://wapi.ruparupa.com/, https://payment.ruparupa.com/',
    all: 'all'
};

const el = {
    statusDot: document.getElementById('statusDot'),
    statusPill: document.getElementById('statusPill'),
    stepCount: document.getElementById('stepCount'),
    reqCount: document.getElementById('reqCount'),
    btnToggle: document.getElementById('btnToggle'),
    btnClear: document.getElementById('btnClear'),
    filterInput: document.getElementById('filterInput'),
    excludeInput: document.getElementById('excludeInput'),
    chipNoFlags: document.getElementById('chipNoFlags'),
    chkMask: document.getElementById('chkMask'),
    chkBody: document.getElementById('chkBody'),
    chkOptions: document.getElementById('chkOptions'),
    chkAllTabs: document.getElementById('chkAllTabs'),
    manualStepInput: document.getElementById('manualStepInput'),
    btnAddStep: document.getElementById('btnAddStep'),
    previewHint: document.getElementById('previewHint'),
    previewList: document.getElementById('previewList'),
    btnExportCsv: document.getElementById('btnExportCsv'),
    btnExportXlsx: document.getElementById('btnExportXlsx'),
    toast: document.getElementById('toast')
};

let currentState = null;
let currentSettings = null;
let toastTimer = null;

function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        el.toast.classList.add('hidden');
    }, 2400);
}

function sendMsg(payload) {
    return chrome.runtime.sendMessage(payload);
}

function readSettingsFromUI() {
    return {
        filter: el.filterInput.value.trim(),
        exclude: el.excludeInput.value.trim(),
        maskSecrets: el.chkMask.checked,
        includeBody: el.chkBody.checked,
        includeOptions: el.chkOptions.checked
    };
}

function applySettingsToUI(settings) {
    if (!settings) return;
    el.filterInput.value = settings.filter ?? '';
    el.excludeInput.value = settings.exclude ?? '';
    el.chkMask.checked = settings.maskSecrets !== false;
    el.chkBody.checked = Boolean(settings.includeBody);
    el.chkOptions.checked = Boolean(settings.includeOptions);
}

function getStatusClass(status) {
    const num = Number(status);
    if (!Number.isFinite(num)) return 'status-err';
    if (num >= 500) return 'status-err';
    if (num >= 400) return 'status-warn';
    return 'status-ok';
}

function renderState(state) {
    currentState = state;
    const isRec = Boolean(state?.isRecording);
    const steps = state?.steps || [];
    const requests = state?.requests || [];

    el.statusDot.classList.toggle('recording', isRec);
    el.statusPill.textContent = isRec ? 'RECORDING' : 'IDLE';
    el.statusPill.className = `status-pill ${isRec ? 'recording' : 'idle'}`;

    el.btnToggle.textContent = isRec ? 'Stop Recording' : 'Start Recording';
    el.btnToggle.className = `btn ${isRec ? 'btn-danger' : 'btn-primary'}`;

    el.chkAllTabs.checked = Boolean(state?.allTabs);
    el.stepCount.textContent = String(steps.length);
    el.reqCount.textContent = String(requests.length);

    const hasData = steps.length > 0 || requests.length > 0;
    el.btnExportCsv.disabled = !hasData;
    el.btnExportXlsx.disabled = !hasData;

    if (!hasData) {
        el.previewHint.textContent = 'Belum ada data';
        el.previewList.innerHTML =
            '<div class="empty">Klik <strong>Start Recording</strong> lalu klik tombol-tombol di halaman web.</div>';
        return;
    }

    const grouped = buildGroupedRows(steps, requests, Boolean(currentSettings?.includeBody));
    el.previewHint.textContent = `${grouped.length} baris`;

    const byStep = new Map();
    for (const row of grouped) {
        if (!byStep.has(row.Step)) {
            byStep.set(row.Step, { action: row.Action, rows: [] });
        }
        byStep.get(row.Step).rows.push(row);
    }

    const frag = document.createDocumentFragment();
    for (const [stepNum, info] of byStep.entries()) {
        const block = document.createElement('div');
        block.className = 'step-block';

        const title = document.createElement('div');
        title.className = 'step-title';
        title.textContent = `Step ${stepNum}: ${info.action}`;
        block.appendChild(title);

        for (const r of info.rows) {
            if (r.Status === 'NONE') {
                const noneEl = document.createElement('div');
                noneEl.className = 'req-none';
                noneEl.textContent = '0 endpoint (tidak ada API hit)';
                block.appendChild(noneEl);
                continue;
            }

            const rowEl = document.createElement('div');
            rowEl.className = 'req-row';

            const m = document.createElement('span');
            m.className = 'badge-method';
            m.textContent = r.Method;

            const s = document.createElement('span');
            s.className = `badge-status ${getStatusClass(r.Status)}`;
            s.textContent = r.Status;

            const p = document.createElement('span');
            p.className = 'req-path';
            p.textContent = r['Endpoint Path'];
            p.title = r['Full URL'];

            const c = document.createElement('span');
            c.className = 'req-calls';
            c.textContent = r.Calls;

            rowEl.append(m, s, p, c);
            block.appendChild(rowEl);
        }

        frag.appendChild(block);
    }

    el.previewList.innerHTML = '';
    el.previewList.appendChild(frag);
    el.previewList.scrollTop = el.previewList.scrollHeight;
}

function buildFilename(ext) {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    return `endpoints-${stamp}.${ext}`;
}

function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function saveSettingsNow() {
    currentSettings = readSettingsFromUI();
    await sendMsg({ type: 'UPDATE_SETTINGS', settings: currentSettings });
}

async function init() {
    const res = await sendMsg({ type: 'GET_STATE' });
    if (res?.ok) {
        currentSettings = res.settings;
        applySettingsToUI(res.settings);
        renderState(res.state);
    }
}

el.btnToggle.addEventListener('click', async () => {
    if (currentState?.isRecording) {
        const res = await sendMsg({ type: 'STOP_RECORDING' });
        if (res?.ok) {
            renderState(res.state);
            showToast('Recording dihentikan. Siap export!');
        }
    } else {
        const settings = readSettingsFromUI();
        currentSettings = settings;
        const res = await sendMsg({
            type: 'START_RECORDING',
            settings,
            allTabs: el.chkAllTabs.checked,
            reset: true
        });
        if (res?.ok) {
            renderState(res.state);
            showToast('Recording dimulai pada tab aktif.');
        }
    }
});

el.btnClear.addEventListener('click', async () => {
    const res = await sendMsg({ type: 'CLEAR_RECORDING' });
    if (res?.ok) {
        renderState(res.state);
        showToast('Data rekaman dibersihkan.');
    }
});

document.querySelectorAll('.chip[data-preset]').forEach(chip => {
    chip.addEventListener('click', async () => {
        const key = chip.getAttribute('data-preset');
        el.filterInput.value = PRESETS[key] || '';
        await saveSettingsNow();
        showToast(`Preset filter: ${key.toUpperCase()}`);
    });
});

el.chipNoFlags.addEventListener('click', async () => {
    const items = el.excludeInput.value
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
    const exists = items.some(s => s.toLowerCase() === '/feature-flags/');
    const updated = exists
        ? items.filter(s => s.toLowerCase() !== '/feature-flags/')
        : [...items, '/feature-flags/'];
    el.excludeInput.value = updated.join(', ');
    await saveSettingsNow();
});

[el.filterInput, el.excludeInput, el.chkMask, el.chkBody, el.chkOptions].forEach(input => {
    input.addEventListener('change', () => {
        void saveSettingsNow();
    });
});

async function handleAddManualStep() {
    const label = el.manualStepInput.value.trim();
    if (!label) return;
    const res = await sendMsg({ type: 'ADD_MANUAL_STEP', label });
    if (res?.ok) {
        el.manualStepInput.value = '';
        renderState(res.state);
        showToast(`Marker ditambahkan: ${label}`);
    }
}

el.btnAddStep.addEventListener('click', () => {
    void handleAddManualStep();
});

el.manualStepInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
        e.preventDefault();
        void handleAddManualStep();
    }
});

el.btnExportCsv.addEventListener('click', () => {
    if (!currentState) return;
    const grouped = buildGroupedRows(
        currentState.steps,
        currentState.requests,
        Boolean(currentSettings?.includeBody)
    );
    const csv = buildCsvString(grouped);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    triggerDownload(blob, buildFilename('csv'));
    showToast('CSV berhasil di-download!');
});

el.btnExportXlsx.addEventListener('click', async () => {
    if (!currentState) return;
    const includeBody = Boolean(currentSettings?.includeBody);
    const grouped = buildGroupedRows(currentState.steps, currentState.requests, includeBody);
    const raw = buildRawRows(currentState.requests, includeBody);
    const bytes = await buildXlsxBytes([
        { name: 'Grouped by Action', rows: grouped },
        { name: 'Raw Timeline', rows: raw }
    ]);
    const blob = new Blob([bytes], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    triggerDownload(blob, buildFilename('xlsx'));
    showToast('Excel (.xlsx) berhasil di-download!');
});

// Auto-refresh preview while popup is open
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.wapiRecorderSession?.newValue) {
        renderState(changes.wapiRecorderSession.newValue);
    }
});

void init();
