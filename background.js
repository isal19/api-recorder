import {
    DEFAULT_SETTINGS,
    decodeWebRequestBody,
    formatNavLabel,
    getOriginPath,
    maskUrl,
    shouldCaptureRequest,
    splitUrlParts
} from './core.js';

const SESSION_KEY = 'wapiRecorderSession';
const SETTINGS_KEY = 'wapiRecorderSettings';

function createEmptyState() {
    return {
        isRecording: false,
        allTabs: false,
        recordedTabIds: [],
        tabUrls: {},
        currentPageUrl: '',
        steps: [],
        requests: []
    };
}

let state = createEmptyState();
let settings = { ...DEFAULT_SETTINGS };
let hydrated = false;
let hydratePromise = null;
let opQueue = Promise.resolve();
let persistTimer = null;

// Ephemeral in-memory map for fast requestId -> index lookup within a SW lifetime
const inFlightMap = new Map();

function enqueue(fn) {
    const next = opQueue.then(fn, fn);
    opQueue = next.catch(() => {});
    return next;
}

async function ensureHydrated() {
    if (hydrated) return;
    if (!hydratePromise) {
        hydratePromise = (async () => {
            const [sessData, localData] = await Promise.all([
                chrome.storage.session.get(SESSION_KEY),
                chrome.storage.local.get(SETTINGS_KEY)
            ]);
            if (sessData && sessData[SESSION_KEY]) {
                state = { ...createEmptyState(), ...sessData[SESSION_KEY] };
            }
            if (localData && localData[SETTINGS_KEY]) {
                settings = { ...DEFAULT_SETTINGS, ...localData[SETTINGS_KEY] };
            }
            hydrated = true;
            await updateBadge();
        })();
    }
    await hydratePromise;
}

function schedulePersist(immediate = false) {
    const writeNow = () => {
        persistTimer = null;
        chrome.storage.session.set({ [SESSION_KEY]: state }).catch(() => {});
    };
    if (immediate) {
        if (persistTimer) clearTimeout(persistTimer);
        writeNow();
        return;
    }
    if (!persistTimer) {
        persistTimer = setTimeout(writeNow, 150);
    }
}

async function updateBadge() {
    try {
        if (!state.isRecording) {
            await chrome.action.setBadgeText({ text: '' });
            return;
        }
        const count = state.requests.length;
        await chrome.action.setBadgeBackgroundColor({ color: '#D93025' });
        await chrome.action.setBadgeText({ text: count > 0 ? String(count) : 'REC' });
    } catch {
        // ignore badge API errors
    }
}

function isTabRecorded(tabId) {
    if (typeof tabId !== 'number' || tabId < 0) return false;
    if (state.allTabs) return true;
    return state.recordedTabIds.includes(tabId);
}

function startStep({ action, phase = 'On Click', pageUrl = '', source = 'auto' }) {
    const url = pageUrl || state.currentPageUrl || '';
    const stepNumber = state.steps.length + 1;
    const step = {
        stepNumber,
        action: String(action || 'Action').trim(),
        phase,
        pageUrl: url,
        source,
        startedAt: new Date().toISOString()
    };
    state.steps.push(step);
    return step;
}

function getCurrentStep(fallbackPageUrl) {
    if (state.steps.length === 0) {
        return startStep({
            action: `Open ${fallbackPageUrl || state.currentPageUrl || 'Page'}`,
            phase: 'Page Load',
            pageUrl: fallbackPageUrl || state.currentPageUrl,
            source: 'system'
        });
    }
    return state.steps[state.steps.length - 1];
}

function findRequestById(requestId) {
    const idx = inFlightMap.get(requestId);
    if (typeof idx === 'number' && state.requests[idx]?.requestId === requestId) {
        return state.requests[idx];
    }
    for (let i = state.requests.length - 1; i >= 0; i--) {
        if (state.requests[i].requestId === requestId) {
            return state.requests[i];
        }
    }
    return null;
}

// ---------------------------------------------------------------------------
// Track child tabs & top-level navigations
// ---------------------------------------------------------------------------

chrome.tabs.onCreated.addListener(tab => {
    void enqueue(async () => {
        await ensureHydrated();
        if (!state.isRecording) return;
        if (
            typeof tab.id === 'number' &&
            typeof tab.openerTabId === 'number' &&
            state.recordedTabIds.includes(tab.openerTabId) &&
            !state.recordedTabIds.includes(tab.id)
        ) {
            state.recordedTabIds.push(tab.id);
            schedulePersist();
        }
    });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (!changeInfo.url || !/^https?:\/\//i.test(changeInfo.url)) return;
    const newUrl = changeInfo.url;
    void enqueue(async () => {
        await ensureHydrated();
        if (!state.isRecording || !isTabRecorded(tabId)) return;

        const prevUrl = state.tabUrls[tabId] || state.currentPageUrl;
        state.tabUrls[tabId] = newUrl;
        state.currentPageUrl = newUrl;

        if (getOriginPath(newUrl) !== getOriginPath(prevUrl)) {
            startStep({
                action: formatNavLabel(newUrl),
                phase: 'Page Load',
                pageUrl: newUrl,
                source: 'navigation'
            });
            schedulePersist();
        }
    });
});

// ---------------------------------------------------------------------------
// Capture network requests via chrome.webRequest (no yellow debugger banner!)
// ---------------------------------------------------------------------------

chrome.webRequest.onBeforeRequest.addListener(
    details => {
        const snapshot = {
            requestId: details.requestId,
            tabId: details.tabId,
            url: details.url,
            method: details.method,
            type: details.type,
            timeStamp: details.timeStamp,
            bodyText: decodeWebRequestBody(details.requestBody)
        };

        void enqueue(async () => {
            await ensureHydrated();
            if (!state.isRecording || !isTabRecorded(snapshot.tabId)) return;
            if (
                !shouldCaptureRequest({
                    url: snapshot.url,
                    method: snapshot.method,
                    type: snapshot.type,
                    settings
                })
            ) {
                return;
            }

            const pageUrl = state.tabUrls[snapshot.tabId] || state.currentPageUrl || '';
            const step = getCurrentStep(pageUrl);
            const maskedUrl = maskUrl(snapshot.url, settings.maskSecrets);
            const { baseUrl, endpointPath } = splitUrlParts(maskedUrl);

            const record = {
                requestId: snapshot.requestId,
                stepNumber: step.stepNumber,
                action: step.action,
                phase: step.phase,
                pageUrl,
                baseUrl,
                method: String(snapshot.method || 'GET').toUpperCase(),
                endpointPath,
                fullUrl: maskedUrl,
                status: 'PENDING',
                resourceType: snapshot.type || 'other',
                durationMs: null,
                requestBody: settings.includeBody ? snapshot.bodyText : '',
                timestamp: new Date(snapshot.timeStamp).toISOString(),
                startedAtMs: snapshot.timeStamp
            };

            const idx = state.requests.length;
            state.requests.push(record);
            inFlightMap.set(snapshot.requestId, idx);
            schedulePersist();
            await updateBadge();
        });
    },
    { urls: ['<all_urls>'] },
    ['requestBody']
);

chrome.webRequest.onCompleted.addListener(
    details => {
        const { requestId, statusCode, timeStamp } = details;
        void enqueue(async () => {
            await ensureHydrated();
            const record = findRequestById(requestId);
            if (!record) return;
            record.status = String(statusCode);
            record.durationMs = Math.max(0, Math.round(timeStamp - record.startedAtMs));
            inFlightMap.delete(requestId);
            schedulePersist();
        });
    },
    { urls: ['<all_urls>'] }
);

chrome.webRequest.onErrorOccurred.addListener(
    details => {
        const { requestId, error, timeStamp } = details;
        void enqueue(async () => {
            await ensureHydrated();
            const record = findRequestById(requestId);
            if (!record) return;
            if (record.status === 'PENDING') {
                record.status = error || 'FAILED';
                record.durationMs = Math.max(0, Math.round(timeStamp - record.startedAtMs));
            }
            inFlightMap.delete(requestId);
            schedulePersist();
        });
    },
    { urls: ['<all_urls>'] }
);

// ---------------------------------------------------------------------------
// Messages from content.js & popup.js
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || !message.type) return false;

    void enqueue(async () => {
        await ensureHydrated();

        switch (message.type) {
            case 'USER_ACTION': {
                const tabId = sender.tab?.id;
                if (!state.isRecording || !isTabRecorded(tabId)) {
                    sendResponse({ ok: false, ignored: true });
                    return;
                }
                const pageUrl = message.pageUrl || state.tabUrls[tabId] || state.currentPageUrl;
                if (pageUrl) {
                    state.tabUrls[tabId] = pageUrl;
                    state.currentPageUrl = pageUrl;
                }
                const step = startStep({
                    action: message.action,
                    phase: message.phase || 'On Click',
                    pageUrl,
                    source: 'auto'
                });
                schedulePersist();
                sendResponse({ ok: true, step });
                return;
            }

            case 'GET_STATE': {
                sendResponse({ ok: true, state, settings });
                return;
            }

            case 'UPDATE_SETTINGS': {
                settings = { ...DEFAULT_SETTINGS, ...settings, ...(message.settings || {}) };
                await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
                sendResponse({ ok: true, settings });
                return;
            }

            case 'START_RECORDING': {
                if (message.settings) {
                    settings = { ...DEFAULT_SETTINGS, ...settings, ...message.settings };
                    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
                }

                const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
                const tabId = activeTab?.id;
                const tabUrl = activeTab?.url || '';

                if (message.reset !== false) {
                    state = createEmptyState();
                    inFlightMap.clear();
                }

                state.isRecording = true;
                state.allTabs = Boolean(message.allTabs);
                state.recordedTabIds = typeof tabId === 'number' ? [tabId] : [];
                if (typeof tabId === 'number' && tabUrl) {
                    state.tabUrls[tabId] = tabUrl;
                    state.currentPageUrl = tabUrl;
                }

                let label = 'Start Recording';
                if (tabUrl && /^https?:\/\//i.test(tabUrl)) {
                    try {
                        const u = new URL(tabUrl);
                        label = `Start on ${u.host}${u.pathname}`;
                    } catch {
                        label = `Start on ${tabUrl}`;
                    }
                }
                startStep({
                    action: label,
                    phase: 'Initial',
                    pageUrl: tabUrl,
                    source: 'initial'
                });

                schedulePersist(true);
                await updateBadge();
                sendResponse({ ok: true, state, settings });
                return;
            }

            case 'STOP_RECORDING': {
                state.isRecording = false;
                schedulePersist(true);
                await updateBadge();
                sendResponse({ ok: true, state, settings });
                return;
            }

            case 'ADD_MANUAL_STEP': {
                const label = String(message.label || '').trim();
                if (!label) {
                    sendResponse({ ok: false, error: 'Empty label' });
                    return;
                }
                const step = startStep({
                    action: label,
                    phase: 'Manual Marker',
                    pageUrl: state.currentPageUrl,
                    source: 'manual'
                });
                schedulePersist(true);
                sendResponse({ ok: true, step, state });
                return;
            }

            case 'CLEAR_RECORDING': {
                const wasRecording = state.isRecording;
                const recordedTabIds = [...state.recordedTabIds];
                const tabUrls = { ...state.tabUrls };
                const currentPageUrl = state.currentPageUrl;
                const allTabs = state.allTabs;

                state = createEmptyState();
                inFlightMap.clear();

                if (wasRecording) {
                    state.isRecording = true;
                    state.allTabs = allTabs;
                    state.recordedTabIds = recordedTabIds;
                    state.tabUrls = tabUrls;
                    state.currentPageUrl = currentPageUrl;
                }

                schedulePersist(true);
                await updateBadge();
                sendResponse({ ok: true, state });
                return;
            }

            default:
                sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
        }
    });

    return true; // keep sendResponse channel open for async handler
});

// Hydrate badge when browser starts or extension reloads
chrome.runtime.onStartup.addListener(() => {
    void enqueue(async () => {
        await ensureHydrated();
    });
});

chrome.runtime.onInstalled.addListener(() => {
    void enqueue(async () => {
        await ensureHydrated();
    });
});
