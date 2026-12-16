(() => {
    if (window.__wapiEndpointRecorderHooked) return;
    window.__wapiEndpointRecorderHooked = true;

    const INTERACTIVE_SELECTOR = [
        'button',
        'a',
        '[role="button"]',
        '[role="link"]',
        '[role="tab"]',
        '[role="menuitem"]',
        'input[type="submit"]',
        'input[type="button"]',
        'input[type="checkbox"]',
        'input[type="radio"]',
        'label',
        '[data-testid]',
        '[onclick]'
    ].join(',');

    let lastSig = '';
    let lastTime = 0;

    function emit(action, phase) {
        const now = Date.now();
        const sig = `${phase}|${action}`;
        if (sig === lastSig && now - lastTime < 250) return;
        lastSig = sig;
        lastTime = now;

        try {
            if (!chrome?.runtime?.sendMessage) return;
            chrome.runtime
                .sendMessage({
                    type: 'USER_ACTION',
                    action,
                    phase,
                    pageUrl: window.location.href,
                    timestamp: now
                })
                .catch(() => {});
        } catch {
            // ignore if extension context was invalidated on reload
        }
    }

    function cleanText(value, maxLen = 70) {
        if (!value) return '';
        const text = String(value).replace(/\s+/g, ' ').trim();
        return text.length > maxLen ? `${text.slice(0, maxLen)}...` : text;
    }

    function describeElement(el) {
        if (!el || el.nodeType !== 1) return '';
        const tag = el.tagName.toLowerCase();

        const aria = cleanText(el.getAttribute && el.getAttribute('aria-label'));
        if (aria) return aria;

        const title = cleanText(el.getAttribute && el.getAttribute('title'));
        if (title) return title;

        if (tag === 'input' || tag === 'textarea') {
            const type = (el.getAttribute('type') || 'text').toLowerCase();
            if (type === 'submit' || type === 'button') {
                return cleanText(el.value) || 'Submit';
            }
            const placeholder = cleanText(el.getAttribute('placeholder'));
            const name = cleanText(el.getAttribute('name') || el.id);
            return placeholder || name || `${tag}[${type}]`;
        }

        const inner = cleanText(el.innerText || el.textContent);
        if (inner) return inner;

        const img = el.querySelector && el.querySelector('img[alt]');
        if (img) {
            const alt = cleanText(img.getAttribute('alt'));
            if (alt) return alt;
        }

        const testId = cleanText(el.getAttribute && (el.getAttribute('data-testid') || el.id));
        if (testId) return testId;

        return tag;
    }

    function findClickable(target) {
        if (!target || target.nodeType !== 1) return null;
        const matched = target.closest ? target.closest(INTERACTIVE_SELECTOR) : null;
        if (matched) return matched;

        let cur = target;
        for (let depth = 0; depth < 4 && cur && cur !== document.body; depth++) {
            try {
                const style = window.getComputedStyle(cur);
                if (style && style.cursor === 'pointer') {
                    return cur;
                }
            } catch {
                break;
            }
            cur = cur.parentElement;
        }
        return null;
    }

    document.addEventListener(
        'click',
        event => {
            if (!event.isTrusted) return;
            const target = event.target;
            if (!target || target.nodeType !== 1) return;

            const tag = target.tagName.toLowerCase();
            if (tag === 'input' || tag === 'textarea') {
                const type = (target.getAttribute('type') || 'text').toLowerCase();
                const label = describeElement(target);
                if (type === 'search' || /cari|search/i.test(label)) {
                    emit(`Click Search "${label}"`, 'On Click');
                    return;
                }
                if (
                    type !== 'submit' &&
                    type !== 'button' &&
                    type !== 'checkbox' &&
                    type !== 'radio'
                ) {
                    return;
                }
            }

            const el = findClickable(target);
            if (!el) return;
            const label = describeElement(el);
            if (!label) return;
            emit(`Click "${label}"`, 'On Click');
        },
        true
    );

    document.addEventListener(
        'keydown',
        event => {
            if (!event.isTrusted || event.key !== 'Enter') return;
            const target = event.target;
            if (!target || target.nodeType !== 1) return;
            const tag = target.tagName.toLowerCase();
            if (tag !== 'input' && tag !== 'textarea') return;

            const type = (target.getAttribute('type') || 'text').toLowerCase();
            const label = describeElement(target);
            const val = type === 'password' ? '***' : cleanText(target.value, 50);
            const suffix = val ? `: ${val}` : '';
            emit(`Press Enter on "${label}"${suffix}`, 'On Submit');
        },
        true
    );

    document.addEventListener(
        'submit',
        event => {
            const form = event.target;
            if (!form || form.nodeType !== 1) return;
            const submitBtn = form.querySelector(
                'button[type="submit"], input[type="submit"], button'
            );
            const label = submitBtn ? describeElement(submitBtn) : form.id || 'Form';
            emit(`Submit "${label}"`, 'On Submit');
        },
        true
    );

    document.addEventListener(
        'change',
        event => {
            if (!event.isTrusted) return;
            const target = event.target;
            if (!target || target.nodeType !== 1) return;
            if (target.tagName.toLowerCase() === 'select') {
                const selected = target.options && target.options[target.selectedIndex];
                const text = selected ? cleanText(selected.text) : cleanText(target.value);
                const label = describeElement(target);
                emit(`Select "${label}" -> "${text}"`, 'On Change');
            }
        },
        true
    );
})();
