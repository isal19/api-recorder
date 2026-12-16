export const DEFAULT_SETTINGS = {
    filter: 'https://beta.wapi.ruparupastg.my.id/, https://beta.payment.ruparupastg.my.id/',
    exclude: '',
    includeOptions: false,
    includeBody: false,
    maskSecrets: true
};

const SENSITIVE_QUERY_KEYS = new Set([
    'token',
    'access_token',
    'refresh_token',
    'session_token',
    'id_token',
    'auth',
    'authorization',
    'apikey',
    'api_key',
    'password',
    'pass',
    'secret'
]);

const SENSITIVE_BODY_KEYS = /password|passwd|passkey|pin|otp|secret|token|authorization/i;

const STATIC_RESOURCE_TYPES = new Set([
    'image',
    'stylesheet',
    'font',
    'media',
    'script',
    'csp_report',
    'object',
    'ping'
]);

export function parseFilters(filterInput) {
    if (!filterInput || filterInput.trim().toLowerCase() === 'all') {
        return [];
    }
    return filterInput
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .map(raw => {
            const lower = raw.toLowerCase();
            if (lower.startsWith('http://') || lower.startsWith('https://')) {
                return { type: 'prefix', value: lower };
            }
            return { type: 'host', value: lower.replace(/\/+$/, '') };
        });
}

export function parseExcludes(excludeInput) {
    if (!excludeInput) return [];
    return excludeInput
        .split(',')
        .map(s => s.trim().toLowerCase())
        .filter(Boolean);
}

export function matchesFilters(url, filters) {
    if (!filters || filters.length === 0) return true;
    const lowerUrl = url.toLowerCase();
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }
    const host = parsed.host.toLowerCase();

    return filters.some(rule => {
        if (rule.type === 'prefix') {
            return lowerUrl.startsWith(rule.value);
        }
        return host === rule.value || host.endsWith(`.${rule.value}`);
    });
}

export function matchesExcludes(url, excludes) {
    if (!excludes || excludes.length === 0) return false;
    const lowerUrl = url.toLowerCase();
    return excludes.some(pattern => lowerUrl.includes(pattern));
}

export function shouldCaptureRequest({ url, method, type, settings }) {
    if (!url || !/^https?:\/\//i.test(url)) return false;
    const upperMethod = String(method || 'GET').toUpperCase();
    if (!settings.includeOptions && upperMethod === 'OPTIONS') return false;

    const filters = parseFilters(settings.filter);
    const excludes = parseExcludes(settings.exclude);

    if (filters.length === 0 && type && STATIC_RESOURCE_TYPES.has(String(type).toLowerCase())) {
        return false;
    }
    if (!matchesFilters(url, filters)) return false;
    if (matchesExcludes(url, excludes)) return false;
    return true;
}

export function maskUrl(rawUrl, shouldMask = true) {
    if (!shouldMask) return rawUrl;
    try {
        const parsed = new URL(rawUrl);
        let changed = false;
        for (const [key, value] of parsed.searchParams.entries()) {
            const lowerKey = key.toLowerCase();
            const looksLikeJwt = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
            if (SENSITIVE_QUERY_KEYS.has(lowerKey) || looksLikeJwt) {
                parsed.searchParams.set(key, `<${lowerKey}_masked>`);
                changed = true;
            }
        }
        if (!changed) return rawUrl;
        return parsed.toString().replace(/%3C([a-z0-9_]+_masked)%3E/gi, '<$1>');
    } catch {
        return rawUrl;
    }
}

export function splitUrlParts(rawUrl) {
    try {
        const parsed = new URL(rawUrl);
        return {
            baseUrl: `${parsed.origin}/`,
            endpointPath: `${parsed.pathname}${parsed.search}`
        };
    } catch {
        return { baseUrl: '', endpointPath: rawUrl };
    }
}

export function sanitizeRequestBody(rawBody, maxLength = 300) {
    if (!rawBody) return '';
    const trimmed = String(rawBody).trim();
    if (!trimmed) return '';

    const redactObject = val => {
        if (Array.isArray(val)) return val.map(redactObject);
        if (val && typeof val === 'object') {
            const out = {};
            for (const [k, v] of Object.entries(val)) {
                out[k] = SENSITIVE_BODY_KEYS.test(k) ? '***' : redactObject(v);
            }
            return out;
        }
        return val;
    };

    let output = trimmed;
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
            const parsed = JSON.parse(trimmed);
            output = JSON.stringify(redactObject(parsed));
        } catch {
            output = trimmed.replace(
                /("(?:password|passwd|passkey|pin|otp|secret|token)"\s*:\s*)"[^"]*"/gi,
                '$1"***"'
            );
        }
    }
    return output.length > maxLength ? `${output.slice(0, maxLength)}...` : output;
}

export function decodeWebRequestBody(requestBody) {
    if (!requestBody) return '';
    if (requestBody.formData) {
        const safeForm = {};
        for (const [k, values] of Object.entries(requestBody.formData)) {
            safeForm[k] = SENSITIVE_BODY_KEYS.test(k) ? ['***'] : values;
        }
        return sanitizeRequestBody(JSON.stringify(safeForm));
    }
    if (Array.isArray(requestBody.raw) && requestBody.raw.length > 0) {
        try {
            const decoder = new TextDecoder('utf-8');
            const text = requestBody.raw
                .map(chunk => (chunk.bytes ? decoder.decode(new Uint8Array(chunk.bytes)) : ''))
                .join('');
            return sanitizeRequestBody(text);
        } catch {
            return '';
        }
    }
    return '';
}

export function getOriginPath(rawUrl) {
    try {
        const u = new URL(rawUrl);
        return `${u.origin}${u.pathname}`;
    } catch {
        return rawUrl || '';
    }
}

export function formatNavLabel(rawUrl) {
    try {
        const u = new URL(rawUrl);
        return `Navigate -> ${u.host}${u.pathname}`;
    } catch {
        return `Navigate -> ${rawUrl}`;
    }
}

export function buildGroupedRows(steps, requests, includeBody = false) {
    const rows = [];
    let rowNo = 1;

    for (const step of steps) {
        const stepRequests = requests.filter(r => r.stepNumber === step.stepNumber);

        if (stepRequests.length === 0) {
            rows.push({
                No: rowNo++,
                Step: step.stepNumber,
                Action: step.action,
                Phase: step.phase,
                'Page URL': step.pageUrl,
                'Base URL': '-',
                Method: '-',
                'Endpoint Path': '-',
                'Full URL': '-',
                Status: 'NONE',
                Calls: '0x',
                'Avg Duration (ms)': '',
                ...(includeBody ? { 'Request Body': '' } : {}),
                Notes: 'Tidak ada API endpoint yang sesuai filter pada aksi ini'
            });
            continue;
        }

        const grouped = new Map();
        for (const req of stepRequests) {
            const key = `${req.method}||${req.fullUrl}||${req.status}`;
            if (!grouped.has(key)) {
                grouped.set(key, {
                    req,
                    count: 1,
                    durations: typeof req.durationMs === 'number' ? [req.durationMs] : []
                });
            } else {
                const entry = grouped.get(key);
                entry.count += 1;
                if (typeof req.durationMs === 'number') {
                    entry.durations.push(req.durationMs);
                }
            }
        }

        for (const { req, count, durations } of grouped.values()) {
            const avgMs =
                durations.length > 0
                    ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
                    : '';
            rows.push({
                No: rowNo++,
                Step: step.stepNumber,
                Action: step.action,
                Phase: step.phase,
                'Page URL': req.pageUrl,
                'Base URL': req.baseUrl,
                Method: req.method,
                'Endpoint Path': req.endpointPath,
                'Full URL': req.fullUrl,
                Status: req.status,
                Calls: `${count}x`,
                'Avg Duration (ms)': avgMs,
                ...(includeBody ? { 'Request Body': req.requestBody || '' } : {}),
                Notes: req.resourceType || ''
            });
        }
    }

    return rows;
}

export function buildRawRows(requests, includeBody = false) {
    return requests.map((req, idx) => ({
        No: idx + 1,
        Step: req.stepNumber,
        Action: req.action,
        Phase: req.phase,
        'Page URL': req.pageUrl,
        'Base URL': req.baseUrl,
        Method: req.method,
        'Endpoint Path': req.endpointPath,
        'Full URL': req.fullUrl,
        Status: req.status,
        'Resource Type': req.resourceType || '',
        'Duration (ms)': typeof req.durationMs === 'number' ? req.durationMs : '',
        ...(includeBody ? { 'Request Body': req.requestBody || '' } : {}),
        Timestamp: req.timestamp
    }));
}
