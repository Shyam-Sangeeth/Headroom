// @ts-check
const vscode = acquireVsCodeApi();
/** @type {any} */
let state = null;
// VS Code unloads a hidden panel and loads it again when it's shown: the choices made in it are kept in its saved
// state (remember()), so they survive switching the sidebar to another view and back.
/** @type {any} */
const saved = vscode.getState() || {};
let historyOpen = saved.historyOpen !== false;

// New figures come every few seconds while Claude Code works. Redrawing then would close a menu you're choosing from
// or move the cursor in a text box, so the redraw waits until you leave it (or the panel loses focus).
let redrawPending = false;
function editing() {
    const a = document.activeElement;
    return document.hasFocus() && !!a && (a.tagName === 'SELECT' || (a.tagName === 'INPUT' && /** @type {HTMLInputElement} */ (a).type === 'text'));
}
function redraw() {
    if (editing()) redrawPending = true;
    else render();
}
document.addEventListener('focusout', () => {
    if (!redrawPending) return;
    redrawPending = false;
    setTimeout(redraw, 0);
});

window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'state') {
        state = e.data.state;
        redraw();
    } else if (e.data && e.data.type === 'showTab' && ['usage', 'cache', 'tips', 'limits', 'accounts', 'rc', 'settings'].includes(e.data.tab)) {
        // From a status bar item: the cache countdown opens the Cache tab, the reset countdown the Limits tab.
        selectTab(e.data.tab);
    }
});
vscode.postMessage({ type: 'ready' });
setInterval(tick, 1000);

/**
 * @param {string} tag
 * @param {Record<string, any>} [attrs]
 * @param {...(Node|string|null|undefined|false)} children
 */
function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
        if (v === undefined || v === null || v === false) continue;
        if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k === 'class') el.className = v;
        else if (k in el && typeof v !== 'string') /** @type {any} */ (el)[k] = v;
        else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
    return el;
}

// An estimated moment: "at about 3:05", "tomorrow at about 9:12", "on 9 Dec at about 9:12".
/** @param {number} t */
function aboutAt(t) {
    return at(t).replace(/(^|\s)at /, '$1at about ');
}

// A moment as it reads after "Resets": "at 3:47", "tomorrow at 3:47", "on 9 Dec at 6:40".
/** @param {number} t */
function at(t) {
    const d = new Date(t);
    const now = new Date();
    const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const day = (/** @type {number} */ offset) => {
        const x = new Date(now);
        x.setDate(now.getDate() + offset);
        return x.toDateString();
    };
    if (d.toDateString() === day(0)) return `at ${time}`;
    if (d.toDateString() === day(1)) return `tomorrow at ${time}`;
    if (d.toDateString() === day(-1)) return `yesterday at ${time}`;
    return `on ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} at ${time}`;
}

/** @param {number} t */
function when(t) {
    const d = new Date(t);
    const now = new Date();
    const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return time;
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`;
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return `yesterday ${time}`;
    return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

/** @param {number} ms */
function countdown(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const d = Math.floor(s / 86400);
    const hh = Math.floor((s % 86400) / 3600);
    const mm = Math.floor((s % 3600) / 60);
    const ss = s % 60;
    const p = (/** @type {number} */ n) => String(n).padStart(2, '0');
    if (d > 0) return `${d}d ${hh}h ${p(mm)}m`;
    if (hh > 0) return `${hh}h ${p(mm)}m ${p(ss)}s`;
    return `${mm}m ${p(ss)}s`;
}

// API billing (charged per token, no usage limits): the plan-limit sections, the Limits tab and the plan settings are
// hidden, and the cost section speaks of a bill.
function apiBilling() {
    return state && state.billing === 'api';
}

// Reset and expiry times that have already redrawn the view when they passed: each redraws it once, not every second
// until the extension sends new figures.
const passed = new Set();

function tick() {
    if (!state) return;
    const now = Date.now();
    let crossed = false;
    document.querySelectorAll('[data-resets]').forEach((el) => {
        const r = Number(el.getAttribute('data-resets'));
        if (r > now) el.textContent = countdown(r - now);
        else if (el.getAttribute('data-done') !== '1' && !passed.has(r)) {
            passed.add(r);
            crossed = true;
        }
    });
    // The footer's countdown to the next full check of the session files.
    document.querySelectorAll('[data-next]').forEach((el) => {
        const left = Math.ceil((Number(el.getAttribute('data-next')) - now) / 1000);
        el.textContent = left > 0 ? `in ${left}s` : 'now';
    });
    // The countdowns beside "Updated at" to the next background /usage run.
    document.querySelectorAll('[data-due]').forEach((el) => {
        const text = nextIn(Number(el.getAttribute('data-due')) - now);
        el.textContent = text;
        // The pill's spoken label follows the timer too.
        el.parentElement?.setAttribute('aria-label', nextLabel(Number(el.getAttribute('data-due')) - now));
    });
    if (crossed) redraw();
}

/** @param {any} p */
function pausedCard(p) {
    const now = Date.now();
    const hasReset = p.resetsAt !== null && p.resetsAt <= now;
    const other = !p.inThisWindow;
    return h(
        'div',
        { class: 'card' },
        h('div', { class: 'card-title', title: p.title }, p.title),
        h('div', { class: 'meta' }, `${whereOf(p)} · ${p.limitLabel} · reached ${at(p.hitAt)}`),
        p.resetsAt === null
            ? h('div', { class: 'reset-line' }, 'Claude Code didn\'t record when this limit resets.')
            : p.liftedAt
              ? // Lifted before its reset (a free reset): the figures showed the limit well under 100% again.
                h(
                    'div',
                    { class: 'reset-line ready', title: 'The usage figures fetched after this stop show the limit well under 100% before its reset time, so it was reset early.' },
                    `Reset early ${at(p.liftedAt)}${p.plannedResetAt ? ` (it was due ${at(p.plannedResetAt)})` : ''}. Waiting for the session to continue.`,
                )
              : hasReset
              ? h('div', { class: 'reset-line ready', 'data-resets': p.resetsAt, 'data-done': '1' }, `Reset ${at(p.resetsAt)}. Waiting for the session to continue.`)
              : h(
                    'div',
                    { class: 'reset-line' },
                    h('span', { class: 'countdown', 'data-resets': p.resetsAt }, countdown(p.resetsAt - now)),
                    h('span', { class: 'resets-at' }, ` until it resets ${at(p.resetsAt)}`),
                ),
        h(
            'div',
            { class: 'actions' },
            h(
                'button',
                {
                    class: 'primary',
                    title: p.needsSwitch
                        ? `This session is in your ${p.account} account's own chats. Asks to switch the Claude Code panel back to it first.`
                        : other
                        ? `This session belongs to ${p.project}. Opens that folder in a new window.`
                        : `Opens the session with "${state.settings.continueMessage}" typed in. Press Enter to send it.` +
                          (p.account ? ` It was last used on ${p.account}; it goes on with the account the panel uses now.` : ''),
                    onclick: () => vscode.postMessage({ type: 'continue', id: p.id }),
                },
                'Continue',
            ),
            h('button', { onclick: () => vscode.postMessage({ type: 'open', id: p.id }) }, 'Open'),
            h(
                'button',
                { class: 'link', title: 'Stop showing this session here', onclick: () => vscode.postMessage({ type: 'dismiss', id: p.id }) },
                'Dismiss',
            ),
        ),
    );
}

/**
 * @param {string} label
 * @param {boolean} checked
 * @param {(v: boolean) => void} onChange
 * @param {(Node|string)[]} desc
 * @param {boolean} [disabled]
 */
function toggle(label, checked, onChange, desc, disabled = false) {
    return h(
        'label',
        { class: disabled ? 'setting disabled' : 'setting' },
        h('input', { type: 'checkbox', checked, disabled, onchange: (/** @type {any} */ e) => onChange(e.target.checked) }),
        h('span', { class: 'setting-text' }, h('span', { class: 'setting-label' }, label), h('span', { class: 'desc' }, ...desc)),
    );
}

/** The auto-continue hook's state, under its switch. @param {any} s */
function hookLine(s) {
    const hook = s.hook || { installed: false };
    const logLink = hook.logExists
        ? [' ', h('a', { href: '#', onclick: (/** @type {Event} */ e) => (e.preventDefault(), vscode.postMessage({ type: 'openHookLog' })) }, 'Open its log')]
        : [];
    const install = (/** @type {string} */ label) => h('button', { class: 'primary', onclick: () => vscode.postMessage({ type: 'installHook' }) }, label);
    if (hook.installed && hook.problem) return h('p', { class: 'hook-state warn' }, `The hook can't run: ${hook.problem} `, install('Repair the hook'));
    if (s.autoContinue === true && !hook.installed)
        return h('p', { class: 'hook-state warn' }, "The hook isn't installed, so sessions in the VS Code panel won't continue by themselves. ", install('Install the hook'));
    if (hook.installed) return h('p', { class: 'hook-state' }, 'The hook is installed.', ...logLink);
    return null;
}

// The Limits tab's settings: what happens when a limit stops a session, and the alerts before it does.
function limitSettingsSection() {
    const s = state.settings;
    const delayMin = Math.round(s.reminderDelaySeconds / 60);
    const delayText = s.reminderDelaySeconds < 60 ? `${s.reminderDelaySeconds} seconds` : `${delayMin} minute${delayMin === 1 ? '' : 's'}`;
    return h(
        'section',
        {},
        h('h2', {}, 'Limit settings'),
        h(
            'div',
            { class: 'group settings-group' },
        toggle(
            h('span', {}, 'Continue automatically at usage limit', accountPill()),
            s.autoContinue === true,
            (v) => vscode.postMessage({ type: 'setAutoContinue', value: v }),
            [
                "When a usage limit stops a session, Claude continues the task once the limit resets. Turning this on sets Claude Code's own ",
                h('code', {}, 'autoContinueAtUsageLimit'),
                " setting, which works in the terminal, and adds Headroom's hook to Claude Code's ",
                h('a', { href: '#', onclick: (/** @type {Event} */ e) => (e.preventDefault(), vscode.postMessage({ type: 'openSettingsFile' })) }, 'settings.json'),
                ", which does the same in the VS Code panel. It doesn't wait more than 8 hours, so after a weekly limit it continues only if the limit is reset early.",
            ],
        ),
        hookLine(s),
        toggle('Tell me when a session continues', s.notifyContinued !== false, (v) => vscode.postMessage({ type: 'setOption', key: 'notifyContinued', value: v }), [
            'When a session continues by itself after its limit resets, show a notification with an Open Session button.',
        ]),
        toggle('Limit alerts', s.limitAlerts, (v) => vscode.postMessage({ type: 'setOption', key: 'limitAlerts', value: v }), [
            `Show a notification when the 5-hour or weekly limit reaches ${s.alertPercent > 75 ? `75% and ${s.alertPercent}%` : `${s.alertPercent}%`}, and when it will run out within 30 minutes at your pace. Each alert shows once per limit window.`,
            (state.accounts || []).length > 1 ? ' With more than one account, it offers to switch (see Accounts).' : '',
        ]),
        s.limitAlerts
            ? h(
                  'label',
                  { class: 'setting text' },
                  h('span', { class: 'setting-label' }, 'Almost at the limit at'),
                  h(
                      'select',
                      { onchange: (/** @type {any} */ e) => vscode.postMessage({ type: 'setOption', key: 'alertPercent', value: Number(e.target.value) }) },
                      ...[...new Set([80, 85, 90, 95, 98, s.alertPercent])]
                          .sort((a, b) => a - b)
                          .map((v) => h('option', { value: String(v), selected: v === s.alertPercent }, `${v}%`)),
                  ),
                  h('span', { class: 'desc' }, 'When the alert says a limit is almost reached.'),
              )
            : null,
        toggle('Remind me at reset', s.remindAtReset, (v) => vscode.postMessage({ type: 'setOption', key: 'remindAtReset', value: v }), [
            `If a session hasn't continued ${delayText} after its limit resets, show a notification with a Continue button.`,
        ]),
        h(
            'label',
            { class: 'setting text' },
            h('span', { class: 'setting-label' }, 'Continue message'),
            h('input', {
                type: 'text',
                value: s.continueMessage,
                onchange: (/** @type {any} */ e) => vscode.postMessage({ type: 'setOption', key: 'continueMessage', value: e.target.value.trim() || 'Continue' }),
            }),
            h('span', { class: 'desc' }, 'The text the Continue button types into the session. Claude Code doesn\'t let other extensions send messages, so you press Enter yourself.'),
        ),
        ),
    );
}

// Billing and the plan price show what Headroom found, as text: most people never change them. Change opens the
// control. Not kept in the panel's state: a closed control is the usual view.
let billingOpen = false;
let planPriceOpen = false;

/** @param {string} key @param {boolean} open @param {() => void} toggle */
function changeLink(key, open, toggle) {
    return h('button', { class: 'link', 'data-focus': `change-${key}`, 'aria-expanded': open ? 'true' : 'false', onclick: () => (toggle(), render()) }, open ? 'Done' : 'Change');
}

// "Claude Pro plan, from your Claude Code sign-in.", or what the Billing setting forces.
function billingFound() {
    if (state.billingSetting === 'plan') return 'A Claude plan, as you chose.';
    if (state.billingSetting === 'api') return 'API billing, as you chose.';
    const active = (state.accounts || []).find((/** @type {any} */ a) => a.active);
    if (state.billing === 'api') {
        if (state.provider) return `API billing, through ${state.provider}.`;
        return active && active.signedIn ? 'API billing, from your Claude Code sign-in.' : 'API billing: no Claude plan sign-in found.';
    }
    return `${active && active.plan ? `Claude ${active.plan} plan` : 'A Claude plan'}, from your Claude Code sign-in.`;
}

// "$40 a month: 2 Pro plans (Main and Work) at $20 each.", or null when a plan has no known price.
function planPriceFound() {
    const s = state.settings;
    if (s.planPrice > 0) return `${planUsd(s.planPrice)} a month, as you set it.`;
    /** @type {{ name: string, plan: string | null, price: number | null }[]} */
    const list = state.planPrices || [];
    if (list.length === 0 || list.some((p) => p.price === null)) return null;
    const total = list.reduce((a, p) => a + /** @type {number} */ (p.price), 0);
    /** @param {string[]} xs */
    const and = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
    if (list.length === 1) return `${planUsd(total)} a month: ${list[0].plan}'s US price.`;
    if (list.every((p) => p.plan === list[0].plan))
        return `${planUsd(total)} a month: ${list.length} ${list[0].plan} plans (${and(list.map((p) => p.name))}) at ${planUsd(/** @type {number} */ (list[0].price))} each.`;
    return `${planUsd(total)} a month: ${and(list.map((p) => `${p.name}'s ${p.plan} (${planUsd(/** @type {number} */ (p.price))})`))}.`;
}

// The Settings tab, in sections: plan and billing, the background /usage runs, API prices, then (built elsewhere) the
// Usage tab's sections and the beta features. The limit settings are on the Limits tab.
function settingsSections() {
    return [planSettings(), refreshSettings(), pricesSettings()];
}

// What Headroom found about the plan, each with Change for when it's wrong.
function planSettings() {
    const s = state.settings;
    const priceFound = planPriceFound();
    return h(
        'section',
        {},
        h('h2', {}, 'Plan and billing'),
        h(
            'div',
            { class: 'group settings-group' },
            h(
                'div',
                { class: 'setting text' },
                h('span', { class: 'setting-label' }, 'Billing'),
                h('span', { class: 'found' }, billingFound(), ' ', changeLink('billing', billingOpen, () => (billingOpen = !billingOpen))),
                billingOpen &&
                    h(
                        'select',
                        {
                            class: 'period',
                            'aria-label': 'Billing',
                            onchange: (/** @type {any} */ e) => vscode.postMessage({ type: 'setOption', key: 'billing', value: e.target.value === 'auto' ? undefined : e.target.value }),
                        },
                        h('option', { value: 'auto', selected: state.billingSetting !== 'plan' && state.billingSetting !== 'api' }, `Automatic: ${state.billing === 'api' ? 'API billing' : 'a Claude plan'}`),
                        h('option', { value: 'plan', selected: state.billingSetting === 'plan' }, 'A Claude plan'),
                        h('option', { value: 'api', selected: state.billingSetting === 'api' }, 'API billing'),
                    ),
                billingOpen &&
                    h(
                        'span',
                        { class: 'desc' },
                        'Change it only if this is wrong, for example when you use an API key but are still signed in to a plan. With a plan, Headroom shows your usage limits. With API billing, it hides them and the Limits tab, and shows what you' + "'" + 're billed.',
                    ),
            ),
            !apiBilling() &&
                h(
                    'div',
                    { class: 'setting text' },
                    h('span', { class: 'setting-label' }, 'Plan price'),
                    // What Headroom found, unless it knows no price (a Team or Enterprise plan): then the field shows at once.
                    priceFound !== null && h('span', { class: 'found' }, priceFound, ' ', changeLink('plan-price', planPriceOpen, () => (planPriceOpen = !planPriceOpen))),
                    (priceFound === null || planPriceOpen) &&
                        h('input', {
                            'aria-label': 'Plan price per month in US dollars',
                            type: 'text',
                            inputmode: 'decimal',
                            value: s.planPrice > 0 ? String(s.planPrice) : '',
                            placeholder: planPlaceholder(),
                            'data-focus': 'plan-price',
                            onchange: (/** @type {any} */ e) => {
                                // The field stays open until Done, also when it showed because no price was known.
                                planPriceOpen = true;
                                // Empty: the plan's own price. Anything that isn't a number goes back to what was there.
                                if (String(e.target.value).trim() === '') return vscode.postMessage({ type: 'setOption', key: 'planPrice', value: undefined });
                                const v = typedNumber(e.target.value);
                                if (v === null) e.target.value = s.planPrice > 0 ? String(s.planPrice) : '';
                                else vscode.postMessage({ type: 'setOption', key: 'planPrice', value: v > 0 ? v : undefined });
                            },
                        }),
                    (priceFound === null || planPriceOpen) &&
                        h(
                            'span',
                            { class: 'desc' },
                            'What you pay a month in US dollars, with all your accounts' + "'" + ' plans added up. Set it if you pay a different price, for example billed yearly; leave it empty for the US list prices (Pro $20, Max 5x $100, Max 20x $200). Headroom uses it only to compare with what your use would cost on the API, in Models and API cost.',
                        ),
                ),
        ),
    );
}

// The background /usage run. Through a cloud provider there's none, so the section says that instead.
function refreshSettings() {
    const s = state.settings;
    const minutes = s.refreshUsageMinutes > 0 ? s.refreshUsageMinutes : 5;
    return h(
        'section',
        {},
        h('h2', {}, apiBilling() ? 'Usage tips' : 'Usage figures'),
        h(
            'div',
            { class: 'group settings-group' },
            state.provider
                ? h('p', { class: 'desc' }, `Claude Code runs through ${state.provider} here, so there are no plan-limit figures or tips to fetch.`)
                : toggle(
                      apiBilling() ? 'Refresh usage tips' : 'Refresh usage figures',
                      s.refreshUsageMinutes > 0,
                      // On goes back to the default (5 minutes).
                      (v) => vscode.postMessage({ type: 'setOption', key: 'refreshUsageMinutes', value: v ? undefined : 0 }),
                      [
                          apiBilling()
                              ? "Runs Claude Code's /usage in the background once an hour, for the Tips tab. It uses no tokens."
                              : `Runs Claude Code's /usage in the background to keep the plan-limit figures current: every ${minutes} minutes while you use Claude Code, every 30 minutes otherwise, and straight after a limit stops a chat. It uses no tokens.`,
                      ],
                  ),
        ),
        !apiBilling() && h('p', { class: 'desc' }, 'Limit alerts, reminders and continuing automatically are on the Limits tab.'),
    );
}

// The API prices per model, for Cost, Biggest requests and the estimates.
function pricesSettings() {
    return h('section', {}, h('h2', {}, 'API prices'), h('div', { class: 'group settings-group' }, pricesEditor()));
}

// The Settings tab's last section: features that are still a beta, each off until turned on here.
function betaSettings() {
    return h(
        'section',
        {},
        h('h2', {}, 'Beta features'),
        h(
            'div',
            { class: 'group settings-group' },
            // Remote Control needs a Claude plan's sign-in: with API billing the switch is greyed and says why.
            toggle(
                h('span', {}, 'Remote Control tab', h('span', { class: 'beta-pill', title: BETA_TIP }, 'Beta')),
                !apiBilling() && state.settings.remoteControlTab === true,
                (v) => vscode.postMessage({ type: 'setOption', key: 'remoteControlTab', value: v || undefined }),
                [
                    apiBilling()
                        ? 'Not available with API billing: Remote Control needs a Claude plan (Pro, Max, Ultra, Team or Enterprise) signed in through claude.ai, not an API key or a cloud provider.'
                        : 'Show the RC tab after Usage: your chats of the last 30 days, with whether Remote Control is on, and a button that turns it on.',
                ],
                apiBilling(),
            ),
        ),
    );
}

// The model the prices editor shows, kept like the panel's other choices (it starts at the model used most).
/** @type {string | null} */
let priceModel = typeof saved.priceModel === 'string' ? saved.priceModel : null;

// A number as typed: "2.5", "2,5" (a decimal comma), " $20 "; null for anything else, such as "-3" or "2.5.1".
/** @param {string} text */
function typedNumber(text) {
    const t = String(text).trim().replace(/^\$\s*/, '').replace(',', '.');
    return /^(\d+(\.\d*)?|\.\d+)$/.test(t) ? parseFloat(t) : null;
}

const PRICE_FIELDS = [
    ['input', 'Input'],
    ['output', 'Output'],
    ['cacheWrite5m', 'Cache write, 5 minutes'],
    ['cacheWrite1h', 'Cache write, 1 hour'],
    ['cacheRead', 'Cache read'],
];

// headroom.prices in the Settings tab: one model at a time, its prices per million tokens filled in, each change saved
// at once; a model whose prices differ from the list prices is marked, with a way back.
function pricesEditor() {
    const p = state.settings.prices;
    if (!p) return null;
    const models = Object.keys(p.models);
    const used = (state.usage.models?.periods?.[0]?.rows || []).map((/** @type {any} */ r) => r.model).find((/** @type {string} */ k) => models.includes(k));
    if (!priceModel || !models.includes(priceModel)) priceModel = used ?? models[0];
    const model = /** @type {string} */ (priceModel);
    const changed = (/** @type {string} */ k) => JSON.stringify(p.models[k]) !== JSON.stringify(p.builtIn[k]);
    const anyChanged = models.some(changed);
    const entry = p.models[model];
    const base = p.builtIn[model];
    /** @param {string} field @param {string} label @param {number} value @param {number | undefined} listed */
    const field = (field, label, value, listed) =>
        h(
            'label',
            { class: 'price-field' },
            h('span', {}, label),
            h('input', {
                type: 'text',
                inputmode: 'decimal',
                value: String(value),
                class: listed !== undefined && listed !== value ? 'changed' : '',
                title: listed !== undefined && listed !== value ? `List price: $${listed}` : '',
                onchange: (/** @type {any} */ e) => {
                    const v = typedNumber(e.target.value);
                    if (v !== null) vscode.postMessage({ type: 'setPrice', model, field, value: v });
                    else e.target.value = String(value);
                },
            }),
        );
    return h(
        'div',
        { class: 'setting text' },
        h('span', { class: 'setting-label' }, 'Model'),
        h(
            'select',
            { class: 'period', 'aria-label': 'Model', onchange: (/** @type {any} */ e) => ((priceModel = e.target.value), remember(), render()) },
            ...models.map((k) => h('option', { value: k, selected: k === model }, `${p.names[k] || k}${changed(k) ? ' · changed' : ''}`)),
        ),
        h('div', { class: 'price-grid' }, ...PRICE_FIELDS.map(([f, label]) => field(f, label, entry[f], base?.[f]))),
        entry.longPrompt
            ? h(
                  'div',
                  {},
                  h('div', { class: 'meta' }, `For a prompt over ${Math.round(entry.longPrompt.over / 1000)}K tokens`),
                  h('div', { class: 'price-grid' }, ...PRICE_FIELDS.map(([f, label]) => field(`longPrompt.${f}`, label, entry.longPrompt[f], base?.longPrompt?.[f]))),
              )
            : null,
        changed(model) || anyChanged
            ? h(
                  'div',
                  { class: 'actions' },
                  changed(model) ? h('button', { onclick: () => vscode.postMessage({ type: 'resetPrice', model }) }, base ? 'Back to list prices' : 'Remove this model') : null,
                  anyChanged ? h('button', { class: 'link', onclick: () => vscode.postMessage({ type: 'resetPrice' }) }, 'Reset all prices') : null,
              )
            : null,
        h(
            'span',
            { class: 'desc' },
            `US dollars per million tokens, filled in with Anthropic's list prices of ${p.asOf}. Cost, Biggest requests and the estimates use them. Change them if you pay different prices, for example through a cloud provider. A change recalculates every reply, which takes a few seconds. To add a model, add it to headroom.prices in settings.json.`,
        ),
    );
}

// A session's project, and its account when it's on one the Claude Code panel doesn't use now.
/** @param {{ project: string, account?: string | null }} x */
function whereOf(x) {
    return x.account ? `${x.project} · on ${x.account}` : x.project;
}

// The plan price field's hint: the price Headroom uses when the field is empty.
function planPlaceholder() {
    // The plans' US prices added up, as the line above the field says.
    const list = state.planPrices || [];
    if (list.length > 0 && list.every((/** @type {any} */ p) => p.price !== null)) return String(list.reduce((/** @type {number} */ a, /** @type {any} */ p) => a + p.price, 0));
    const plan = state.usage.models && state.usage.models.plan;
    const name = state.usage.snapshot && state.usage.snapshot.plan;
    if (plan && plan.defaultPrice) return plan.count > 1 ? `${plan.defaultPrice} (${plan.name ?? `${plan.count} plans`})` : `${plan.defaultPrice} (${name} plan)`;
    return name ? `No US price known for the ${name} plan` : '';
}

/** @param {any} l */
function outcome(l) {
    switch (l.outcome) {
        case 'you':
            return h('span', { class: 'badge you' }, `You continued ${at(l.continuedAt)}`);
        case 'automatic':
            return h('span', { class: 'badge auto', title: l.continuedVia ? `Started by: ${l.continuedVia}` : '' }, `Continued automatically ${at(l.continuedAt)}`);
        default:
            return Date.now() - l.hitAt > 8 * 24 * 3600_000 || state.paused.every((/** @type {any} */ p) => p.id !== l.id)
                ? h('span', { class: 'badge none' }, 'Not continued')
                : h('span', { class: 'badge waiting' }, 'Waiting');
    }
}

function historySection() {
    const rows = state.history;
    return h(
        'section',
        {},
        h(
            'h2',
            { class: 'collapsible section-head', onclick: () => ((historyOpen = !historyOpen), render()) },
            h('span', {}, `${historyOpen ? '▾' : '▸'} Limit history`, h('span', { class: 'count' }, ` ${rows.length}`)),
            lastReply() ? h('span', { class: 'updated', title: REPLY_TIP }, `Updated ${at(/** @type {number} */ (lastReply()))}`) : null,
        ),
        historyOpen && h('p', { class: 'desc history-scope' }, `Limits reached in the last ${state.historyDays} days.`),
        historyOpen &&
            (rows.length === 0
                ? h('p', { class: 'empty' }, `No usage limits in the last ${state.historyDays} days.`)
                : h(
                      'ul',
                      { class: 'history group' },
                      ...rows.map((/** @type {any} */ l) =>
                          h(
                              'li',
                              { title: l.message },
                              h(
                                  'div',
                                  { class: 'row-top' },
                                  h('span', { class: 'hit' }, when(l.hitAt)),
                                  h(
                                      'span',
                                      { class: 'kind', title: l.hits > 1 ? `Reached ${l.hits} times before it reset. Each attempt before the reset stops at the limit again.` : '' },
                                      l.hits > 1 ? `${l.limitLabel} ×${l.hits}` : l.limitLabel,
                                  ),
                              ),
                              h('div', { class: 'row-title' }, `${whereOf(l)} — ${l.title}`),
                              h(
                                  'div',
                                  { class: 'row-bottom' },
                                  l.resetsAt ? h('span', { class: 'resets' }, l.liftedAt ? `Reset early ${at(l.liftedAt)}` : `${l.resetsAt > Date.now() ? 'Resets' : 'Reset'} ${at(l.resetsAt)}`) : null,
                                  outcome(l),
                              ),
                          ),
                      ),
                  )),
    );
}

// The active account's name in a pill, for what belongs to one account (its limits, credits, tips, sign-in and
// auto-continue), with the name from the Accounts tab. Only with more than one account.
function accountPill() {
    const list = state.accounts || [];
    const active = list.find((/** @type {any} */ a) => a.active);
    if (list.length < 2 || !active) return null;
    return h('span', { class: 'account-pill', title: `These figures are ${active.name}'s, the account the Claude Code panel uses now.` }, active.name);
}

// A section heading with, on the right, when its figures last changed, and for figures the background /usage run
// updates, a countdown to its next run ("next in 4m 10s"; tick() keeps it current).
/**
 * @param {string} title
 * @param {number | null | undefined} t
 * @param {string} tip
 * @param {number | null} [next] when the next background run starts (ms)
 * @param {boolean} [ofAccount] the section is the active account's alone: its name goes beside the title
 */
function sectionHead(title, t, tip, next = null, ofAccount = false) {
    const running = state.refresh && state.refresh.running;
    // A small pill beside the time: "↻ 4:08" counting down, "↻ updating…" while the run is going.
    const countdown =
        next === null
            ? null
            : h(
                  'span',
                  { class: 'next-update', title: running ? 'Headroom is running /usage now to update these.' : NEXT_TIP, 'aria-label': running ? 'Updating now' : nextLabel(next - Date.now()) },
                  h('span', { class: 'next-icon', 'aria-hidden': 'true' }, '↻'),
                  running ? h('span', {}, 'updating…') : h('span', { class: 'next-time', 'data-due': next }, nextIn(next - Date.now())),
              );
    return h('h2', { class: 'section-head' }, h('span', {}, title, ofAccount ? accountPill() : null), t ? h('span', { class: 'updated' }, h('span', { title: tip }, `Updated ${at(t)}`), countdown) : null);
}

// When the next background run for the figures or the report (tips) starts: null when the refresh is off.
/** @param {'figures' | 'report'} which @returns {number | null} */
function nextRun(which) {
    const next = state.refresh && state.refresh.next;
    return next && typeof next[which] === 'number' ? next[which] : null;
}

const NEXT_TIP =
    "When Headroom next runs Claude Code's /usage in the background to update these (see Settings). It checks once a minute, so it can start up to a minute later. Claude Code also updates the figures itself while it's running, so they can change sooner.";

// The pill's spoken label: "Next update in 4:08", or "Next update soon".
/** @param {number} ms */
function nextLabel(ms) {
    const text = nextIn(ms);
    return text === 'soon' ? 'Next update soon' : `Next update in ${text}`;
}

// The countdown in the pill beside "Updated at", like a timer: "4:08", "1:05:10", or "soon" once it's due.
/** @param {number} ms */
function nextIn(ms) {
    if (ms <= 0) return 'soon';
    const s = Math.ceil(ms / 1000);
    const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
    const hh = Math.floor(s / 3600);
    const mm = Math.floor((s % 3600) / 60);
    return hh > 0 ? `${hh}:${two(mm)}:${two(s % 60)}` : `${mm}:${two(s % 60)}`;
}

/** @returns {number | null} */
function lastReply() {
    return state.usage && state.usage.lastReplyAt ? state.usage.lastReplyAt : null;
}

const FETCH_TIP = 'When Claude Code last checked your usage with Anthropic. It checks roughly every half hour while it\'s running.';
const REPLY_TIP = 'Your latest Claude Code reply on this PC. The dashboard reads new replies within a second.';

// ---- Usage tab ----

// A group's left and right padding and border, which a chart inside it has to leave free.
const GROUP_INSET = 26;

const SVG = 'http://www.w3.org/2000/svg';
/**
 * @param {string} tag
 * @param {Record<string, string|number>} [attrs]
 * @param {...Node} children
 */
function svg(tag, attrs, ...children) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
    for (const c of children) el.append(c);
    return el;
}

/** @param {number} n */
function compact(n) {
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
    if (n >= 1e4) return `${(n / 1e3).toFixed(0)}K`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
    return String(Math.round(n));
}

/** @param {number} n */
function full(n) {
    return Math.round(n).toLocaleString();
}

/** @param {number} p */
function pct(p) {
    return `${p < 10 && p % 1 !== 0 ? p.toFixed(1) : Math.round(p)}%`;
}

/** @param {number[]} t */
function usedOf(t) {
    return t[0] + t[1] + t[2];
}

/** @param {number} amount @param {string} currency */
function money(amount, currency) {
    try {
        return amount.toLocaleString(undefined, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' });
    } catch {
        return `${amount.toFixed(2)} ${currency}`;
    }
}

/**
 * @param {any} w
 * @param {...(Node|null|false)} extra lines shown at the end of the group
 */
function meterRow(w, ...extra) {
    // The reset passed since the extension sent these figures: show it as reset until new ones come.
    if (!w.hasReset && w.resetsAt !== null && w.resetsAt <= Date.now()) w = { ...w, hasReset: true, percent: 0, reachedAt: null };
    const sev = w.percent >= 90 ? 'critical' : w.percent >= 75 ? 'warning' : 'normal';
    const fill = h('div', { class: `meter-fill ${sev}` });
    fill.style.width = `${w.percent}%`;
    const detail = w.hasReset
        ? h('div', { class: 'meter-detail' }, `Reset ${at(w.resetsAt)}. Claude Code updates this figure on its next check.`)
        : w.resetsAt
          ? h(
                'div',
                { class: 'meter-detail' },
                `Resets ${at(w.resetsAt)} (in `,
                h('span', { 'data-resets': w.resetsAt }, countdown(w.resetsAt - Date.now())),
                ')',
            )
          : null;
    const exact = typeof w.precise === 'number' && w.precise !== w.percent ? `Exactly ${w.precise}%. Like /usage, this shows the figure rounded up to a whole number.` : '';
    return h(
        'div',
        { class: 'meter-row group' },
        h('div', { class: 'meter-name' }, w.label),
        // Used on the left, left on the right: the two ends of the bar below.
        h(
            'div',
            { class: 'meter-head' },
            h('span', { class: 'meter-figure', title: exact }, `${pct(w.percent)} used`),
            h('span', { class: 'meter-figure' }, `${pct(100 - w.percent)} left`),
        ),
        h(
            'div',
            { class: 'meter', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': w.percent, 'aria-label': `${w.label}: ${pct(w.percent)} used` },
            fill,
        ),
        w.reachedAt
            ? h(
                  'div',
                  { class: 'status critical', title: "From the limit message in your session. Claude Code's own figures can take a minute or two to catch up." },
                  `⛔ Limit reached ${at(w.reachedAt)}`,
              )
            : sev !== 'normal' && h('div', { class: `status ${sev}` }, sev === 'critical' ? '⛔ Almost at the limit' : '⚠ Getting close to the limit'),
        detail,
        // The chart first, then the text that explains it.
        !w.hasReset && w.curve && limitChart(w),
        // Nothing of this window's use is in this PC's chats: say why there's no chart rather than leave a gap.
        !w.hasReset && w.noLocalUse
            ? h(
                  'div',
                  { class: 'meter-detail' },
                  "No chart or estimates for this window yet: Headroom works them out from this account's chats on this PC, and none of this window's use happened here (it was used on another device, or before you added the account here). They appear once you use it on this PC.",
              )
            : null,
        !w.hasReset &&
            !w.noLocalUse &&
            h(
                'div',
                {
                    class: 'meter-detail',
                    title:
                        'Counts input, output and cache-write tokens, from your session files.' +
                        (w.leftAtPace !== null
                            ? '\nThe estimate assumes the rest of the limit goes at the same number of tokens per percent as this window so far. Anthropic reports limits only as percentages, so the real figure can differ.'
                            : ''),
                },
                `${compact(usedOf(w.tokens))} tokens used so far`,
                w.leftAtPace !== null ? ` · about ${compact(w.leftAtPace)} left at this rate` : '',
            ),
        !w.hasReset && lastsLine(w),
        // The weekly forecast needs 2 weeks of this account's chats here; until then the estimate uses the last day.
        !w.hasReset && !w.noLocalUse && w.forecastFrom
            ? h(
                  'div',
                  { class: 'meter-detail', title: 'The forecast compares the rest of this week with the same days and hours of your past weeks, so it needs at least 2 of them.' },
                  `The usual-week forecast starts ${at(w.forecastFrom)}, once there are 2 weeks of this account's chats on this PC. Until then the estimate uses the last day's pace.`,
              )
            : null,
        ...extra,
    );
}

/** @param {number} t */
function clock(t) {
    return new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

// % of the limit used over the window: the line so far, and dashed, where the recent pace takes it.
/** @param {any} w */
function limitChart(w) {
    const app = /** @type {HTMLElement} */ (document.getElementById('app'));
    const width = Math.max(200, app.clientWidth - GROUP_INSET);
    const height = 118;
    const m = { left: 34, right: 10, top: 10, bottom: 18 };
    const plotW = width - m.left - m.right;
    const plotH = height - m.top - m.bottom;
    const x = (/** @type {number} */ t) => m.left + ((t - w.start) / (w.end - w.start)) * plotW;
    const y = (/** @type {number} */ p) => m.top + plotH - (p / 100) * plotH;
    const week = w.end - w.start > 24 * 3600_000;
    const tickTime = (/** @type {number} */ t) => (week ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : clock(t));
    /** @type {[number, number][]} */
    const curve = w.curve;
    const [now, nowPct] = curve[curve.length - 1];
    const f = w.forecast;
    // The line ahead: the usual week's typical path (the weekly limit, with 2 or more past weeks), or the straight
    // line at the current pace. None once the limit is reached: the line ends at 100%.
    /** @type {[number, number][]} */
    const ahead = f ? f.mid : w.projection ?? [[now, nowPct], [now, nowPct]];
    const [endT, endPct] = f ? (f.midRunsOutAt !== null ? [f.midRunsOutAt, 100] : ahead[ahead.length - 1]) : ahead[ahead.length - 1];
    const runsOut = !w.reachedAt && endPct >= 100 && endT < w.end;
    // A path's % at time t, between its points.
    const along = (/** @type {[number, number][]} */ p, /** @type {number} */ t) => {
        let k = 1;
        while (k < p.length - 1 && p[k][0] < t) k++;
        const [t0, p0] = p[k - 1];
        const [t1, p1] = p[k];
        return t1 === t0 ? p1 : p0 + ((p1 - p0) * (t - t0)) / (t1 - t0);
    };

    const pace = f ? 'in your usual week' : 'at the current pace';
    const chart = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': `${w.label}: ${pct(nowPct)} used now; ${runsOut ? `runs out around ${clock(endT)} ${pace}` : `${pct(Math.min(100, endPct))} at the reset ${pace}`}` });
    for (const p of [0, 50, 100]) {
        chart.append(svg('line', { class: p === 0 ? 'axis' : 'grid', x1: m.left, x2: width - m.right, y1: y(p), y2: y(p) }));
        const label = svg('text', { class: 'tick', x: m.left - 6, y: y(p) + 3, 'text-anchor': 'end' });
        label.textContent = `${p}%`;
        chart.append(label);
    }
    const pts = curve.map(([t, p]) => `${x(t).toFixed(1)},${y(p).toFixed(1)}`).join(' ');
    chart.append(svg('polygon', { class: 'area', points: `${x(curve[0][0])},${y(0)} ${pts} ${x(now)},${y(0)}` }));
    chart.append(svg('polyline', { class: 'line', points: pts }));
    if (f) {
        // The band from the quietest past week to the busiest, and the typical one dashed through it, up to 100%.
        const capped = (/** @type {[number, number][]} */ p) => p.map(([t, v]) => `${x(t).toFixed(1)},${y(Math.min(100, v)).toFixed(1)}`);
        chart.append(svg('polygon', { class: 'band', points: [...capped(f.high), ...capped(f.low).reverse()].join(' ') }));
        const mid = f.mid.filter(([t]) => t <= endT);
        if (mid[mid.length - 1][0] < endT) mid.push([endT, endPct]);
        chart.append(svg('polyline', { class: 'line projection', points: capped(mid).join(' ') }));
    } else if (w.projection) chart.append(svg('line', { class: 'line projection', x1: x(now), y1: y(nowPct), x2: x(endT), y2: y(endPct) }));
    chart.append(svg('circle', { class: 'dot', cx: x(now), cy: y(nowPct), r: 4 }));
    if (runsOut) chart.append(svg('circle', { class: 'dot out', cx: x(endT), cy: y(100), r: 4 }));
    if (w.reachedAt) chart.append(svg('circle', { class: 'dot out', cx: x(w.reachedAt), cy: y(100), r: 4 }));
    // Time along the bottom: the window's start, now, and the reset.
    /** @type {[number, string, string][]} */
    const ticks = [
        [w.start, tickTime(w.start), 'start'],
        [now, 'Now', 'middle'],
        [w.end, week ? tickTime(w.end) : clock(w.end), 'end'],
    ];
    for (const [t, text, anchor] of ticks) {
        const tx = x(t);
        // Skip "Now" when it would run into the start or end label.
        if (anchor === 'middle' && (tx - m.left < 34 || width - m.right - tx < 34)) continue;
        const label = svg('text', { class: 'tick', x: tx, y: height - 4, 'text-anchor': anchor });
        label.textContent = text;
        chart.append(label);
    }

    // Crosshair: the readout at the pointer's time, from the line so far or the dashed line ahead.
    const cross = svg('line', { class: 'crosshair', x1: 0, x2: 0, y1: m.top, y2: m.top + plotH });
    cross.style.display = 'none';
    chart.append(cross);
    const hit = svg('rect', { class: 'hit', x: m.left, y: m.top, width: plotW, height: plotH });
    hit.addEventListener('mousemove', (e) => {
        const box = chart.getBoundingClientRect();
        const t = w.start + ((/** @type {MouseEvent} */ (e).clientX - box.left - m.left) / plotW) * (w.end - w.start);
        let value;
        let ahead = false;
        if (t <= now) {
            let k = 1;
            while (k < curve.length - 1 && curve[k][0] < t) k++;
            const [t0, p0] = curve[k - 1];
            const [t1, p1] = curve[k];
            value = t1 === t0 ? p1 : p0 + ((p1 - p0) * (t - t0)) / (t1 - t0);
        } else if (f) {
            ahead = true;
            value = along(f.mid, t);
        } else if (t <= endT) {
            ahead = true;
            value = nowPct + ((endPct - nowPct) * (t - now)) / (endT - now);
        } else {
            ahead = true;
            value = 100;
        }
        cross.setAttribute('x1', String(x(t)));
        cross.setAttribute('x2', String(x(t)));
        cross.style.display = '';
        // "at 2:58 pm", or "at Tue 2:58 pm" on the weekly chart.
        const moment = (/** @type {string} */ word, /** @type {number} */ at) =>
            `${word} ${week ? `${new Date(at).toLocaleDateString(undefined, { weekday: 'short' })} ` : ''}${clock(at)}`;
        const used = pct(Math.max(0, Math.min(100, value)));
        const basis = f ? 'In your usual week' : 'At your current pace';
        /** @type {[string, string]} */
        const [title, sub] = !ahead
            ? [`${used} used ${moment('at', t)}`, '']
            : w.reachedAt
              ? [`Limit reached ${moment('at', w.reachedAt)}`, `It resets ${moment('at', w.end)}`]
              : runsOut && t > endT
                ? [`Limit reached ${moment('at about', endT)}`, basis]
                : [`About ${used} used ${moment('by', t)}`, basis];
        showTip(/** @type {MouseEvent} */ (e), [
            h('div', { class: 'tip-title' }, title),
            sub ? h('div', { class: 'tip-sub' }, sub) : null,
            f && ahead && h('div', { class: 'tip-sub' }, `Your past weeks: ${pct(Math.min(100, along(f.low, t)))} to ${pct(Math.min(100, along(f.high, t)))}`),
        ]);
    });
    hit.addEventListener('mouseleave', () => {
        cross.style.display = 'none';
        hideTip();
    });
    chart.append(hit);

    return h(
        'div',
        { class: 'limit-chart' },
        h('div', { class: 'chart' }, chart),
        h(
            'div',
            { class: 'legend' },
            // Each key stays on one line with its label when the legend wraps.
            h('span', { class: 'legend-item' }, h('span', { class: 'key key-line' }), 'Used'),
            f ? h('span', { class: 'legend-item' }, h('span', { class: 'key key-dash' }), 'Typical week') : null,
            f ? h('span', { class: 'legend-item' }, h('span', { class: 'key key-band' }), 'Quietest to busiest') : null,
            !f && w.projection ? h('span', { class: 'legend-item' }, h('span', { class: 'key key-dash' }), 'Projected at your current pace') : null,
            runsOut ? h('span', { class: 'legend-item' }, h('span', { class: 'key key-out' }), `Limit reached ${aboutAt(endT)}`) : null,
            w.reachedAt ? h('span', { class: 'legend-item' }, h('span', { class: 'key key-out' }), `Limit reached ${at(w.reachedAt)}`) : null,
        ),
    );
}

/** @param {number} ms */
function duration(ms) {
    const m = Math.max(1, Math.round(ms / 60_000));
    if (m < 60) return `${m}m`;
    const hrs = Math.floor(m / 60);
    if (hrs < 48) return `${hrs}h ${String(m % 60).padStart(2, '0')}m`;
    return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
}

/** @param {number} n */
function aboutReplies(n) {
    if (n < 1) return 'not even one more reply';
    const r = n < 20 ? Math.floor(n) : n < 100 ? Math.round(n / 5) * 5 : n < 1000 ? Math.round(n / 10) * 10 : Math.round(n / 100) * 100;
    return `about ${r.toLocaleString()} more ${r === 1 ? 'reply' : 'replies'}`;
}

// How long the limit lasts: in time at the recent pace, and in replies at what the current conversation costs now.
/** @param {any} w */
function lastsLine(w) {
    if (w.forecast) return forecastLines(w);
    const parts = [];
    if (w.runsOutAt !== null) {
        parts.push(
            'At your current pace, you\'ll reach this limit in ',
            h('strong', {}, `about ${duration(w.runsOutAt - Date.now())}`),
            ` (${aboutAt(w.runsOutAt)}), before it resets.`,
        );
    } else if (w.lastsUntilReset) {
        parts.push('At your current pace, this limit will last until it resets.');
    }
    if (w.repliesLeft !== null) {
        parts.push(` That leaves room for ${aboutReplies(w.repliesLeft)} in your current conversation.`);
    }
    if (parts.length === 0) return null;
    return h(
        'div',
        {
            class: 'meter-detail',
            title:
                'These are estimates. The time is based on how fast you used the limit over the last ' +
                (w.label.startsWith('5-hour') ? 'hour' : 'day') +
                '. The replies use what your latest conversation\'s last few replies cost: a long conversation re-reads its whole context on every reply, so it fits fewer. Switching model or starting a new conversation changes both.',
        },
        ...parts,
    );
}

// The weekly limit with 2 or more past weeks: where your usual week takes it, and the usual day behind that.
/** @param {any} w */
function forecastLines(w) {
    const f = w.forecast;
    const atReset = (/** @type {[number, number][]} */ p) => Math.min(100, p[p.length - 1][1]);
    const parts = [];
    if (f.midRunsOutAt !== null) {
        parts.push(
            'At your usual pace, you\'ll reach this limit in ',
            h('strong', {}, `about ${duration(f.midRunsOutAt - Date.now())}`),
            ` (${aboutAt(f.midRunsOutAt)}), before it resets.`,
        );
    } else {
        parts.push('At your usual pace, this limit reaches about ', h('strong', {}, pct(Math.round(atReset(f.mid)))), ` by the reset (${Math.round(atReset(f.low))} to ${pct(Math.round(atReset(f.high)))}).`);
        if (f.highRunsOutAt !== null) parts.push(` In a week like your busiest, it would run out ${aboutAt(f.highRunsOutAt)}.`);
    }
    if (w.repliesLeft !== null) parts.push(` That leaves room for ${aboutReplies(w.repliesLeft)} in your current conversation.`);
    const top = Math.max(...f.usualDays, 0.1);
    const names = [1, 2, 3, 4, 5, 6, 0].map((d) => new Date(2026, 10, 1 + d).toLocaleDateString(undefined, { weekday: 'short' }));
    return h(
        'div',
        {},
        h(
            'div',
            {
                class: 'meter-detail',
                title: `An estimate. It adds what you used in the same days and hours of your last ${f.weeks} weeks to what you've used so far: the typical week, with your quietest and busiest as the range. Anthropic gives limits only as percentages, so the real figure can differ.`,
            },
            ...parts,
        ),
        h(
            'div',
            { class: 'usual-week', role: 'img', 'aria-label': `Your usual day, from the last ${f.weeks} weeks: ${f.usualDays.map((/** @type {number} */ v, /** @type {number} */ i) => `${names[i]} ${pct(Math.round(v))}`).join(', ')}` },
            ...f.usualDays.map((/** @type {number} */ v, /** @type {number} */ i) => {
                const bar = h('div', { class: 'usual-bar', title: `${names[i]}: about ${pct(Math.round(v * 10) / 10)} of the limit on a typical ${names[i]}` });
                bar.style.height = `${Math.max(2, (v / top) * 100)}%`;
                return h('div', { class: 'usual-day' }, h('div', { class: 'usual-track' }, bar), h('div', { class: 'usual-name' }, names[i]));
            }),
        ),
        h('div', { class: 'meter-detail usual-note' }, `Your usual day, from the last ${f.weeks} weeks.`),
    );
}

/** @param {any} snap */
function limitsSection(snap) {
    const stale = Date.now() - snap.fetchedAt > 2 * 3600_000;
    // Anthropic's split of the week's use by product. Only worth a line when more than one product has use.
    const products = snap.weeklyBreakdown.filter((/** @type {any} */ r) => r.percent > 0);
    return h(
        'section',
        {},
        sectionHead('Plan limits', snap.fetchedAt, FETCH_TIP, nextRun('figures'), true),
        h(
            'p',
            { class: 'desc as-of', title: 'Claude Code saves these figures each time it checks your usage, roughly every half hour while it\'s running.' },
            snap.plan ? `${snap.plan} plan` : 'Your plan',
            state.refresh && state.refresh.running ? ' · Updating…' : '',
            state.refresh && state.refresh.error ? ` · Couldn't update: ${state.refresh.error}` : '',
            stale ? ' · Claude Code updates these figures while it\'s running' : '',
        ),
        snap.fiveHour && meterRow(snap.fiveHour),
        snap.weekly &&
            meterRow(
                snap.weekly,
                products.length > 1 &&
                    h(
                        'div',
                        { class: 'meter-detail' },
                        'This week\'s usage by product: ',
                        products.map((/** @type {any} */ r) => `${r.name} ${r.percent}%`).join(', '),
                        '.',
                    ),
            ),
        ...snap.modelWeekly.map((/** @type {any} */ w) => meterRow(w)),
    );
}

/** @param {any} c */
function creditsSection(c) {
    const used = c.used ?? 0;
    const spent = `${money(used, c.currency)} spent`;
    /** @type {[string, string]} */
    let figures;
    /** @type {HTMLElement | null} */
    let bar = null;
    let note;
    if (!c.enabled) {
        figures = ['Off', spent];
        note = `${c.offReason}.`;
    } else if (c.limit) {
        // Laid out like a plan limit: spent on the left, left on the right, the bar between them.
        const p = Math.min(100, (used / c.limit) * 100);
        const fill = h('div', { class: `meter-fill ${p >= 90 ? 'critical' : p >= 75 ? 'warning' : 'normal'}` });
        fill.style.width = `${p}%`;
        bar = h('div', { class: 'meter', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': p, 'aria-label': `Usage credits: ${pct(p)} of the monthly limit spent` }, fill);
        figures = [spent, `${money(Math.max(0, c.limit - used), c.currency)} left`];
        note = `Monthly limit ${money(c.limit, c.currency)}.`;
    } else {
        figures = [spent, 'No monthly limit'];
        note = 'Usage credits are on, with no monthly limit.';
    }
    return h(
        'section',
        {},
        sectionHead('Usage credits', state.usage.snapshot && state.usage.snapshot.fetchedAt, FETCH_TIP, nextRun('figures'), true),
        h(
            'div',
            { class: 'meter-row group' },
            h('div', { class: 'meter-name' }, 'This month'),
            h('div', { class: 'meter-head' }, h('span', { class: 'meter-figure' }, figures[0]), h('span', { class: 'meter-figure' }, figures[1])),
            bar,
            h('div', { class: 'meter-detail' }, `${note} Credits cover usage beyond your plan limits.`),
        ),
    );
}

// ---- Where tokens went ----

/** @type {'week' | number} the 7 days, or one day's index in state.usage.days */
let spendPeriod = 'week';
/** @type {string} 'all', or the id of the session the breakdown is narrowed to */
let spendSession = typeof saved.spendSession === 'string' ? saved.spendSession : 'all';
// A day chosen before the panel was hidden, by its start (an index would point at another day after midnight):
// resolved to its index in render(), or the 7 days when it's no longer among them.
/** @type {number | null} */
let spendDayStart = typeof saved.spendDay === 'number' ? saved.spendDay : null;
// The kinds whose rows are open to show each MCP server, skill or tool in them (keys of KINDS).
/** @type {string[]} */
let spendOpen = Array.isArray(saved.spendOpen) ? saved.spendOpen : [];

// An item's name as people know it: claude.ai's connectors are MCP servers named claude_ai_<Name>.
/** @param {string} key @param {string} name */
function itemName(key, name) {
    if (key === 'mcp' && name.startsWith('claude_ai_')) return `claude.ai ${name.slice(10).replace(/_/g, ' ')}`;
    return name;
}

// What a kind's items are called, for the toggle's spoken label.
/** @type {Record<string, string>} */
const ITEM_KINDS = { mcp: 'MCP servers', skills: 'skills', tools: 'tools' };

/** @type {Record<string, [string, string]>} each kind of work: its name and what it covers */
const KINDS = {
    reload: [
        'Reloading conversations',
        'Writing a conversation\'s whole context to the cache again: after a break of over an hour, after a compaction, or when a session starts or resumes.',
    ],
    shell: ['Shell commands', 'Running commands, and the output they send back.'],
    read: ['Reading and searching files', 'Read, Grep and Glob, and the file contents they send back.'],
    edit: ['Editing files', 'Edit and Write: the changes Claude writes, and the confirmations.'],
    agent: ['Subagents', 'Starting subagents, their own work, and the reports they send back.'],
    reply: ['Claude\'s replies', 'What Claude writes to you, including its thinking.'],
    prompt: ['Your messages', 'What you type, with the reminders Claude Code adds to it.'],
    web: ['Web pages and searches', 'WebFetch and WebSearch, and the pages they send back.'],
    mcp: ['MCP tools', 'Tools from MCP servers, and what they send back.'],
    skills: ['Skills', 'Loading skills\' instructions, and following them.'],
    tools: ['Other tools', 'Other built-in tools, such as planning, questions and scheduling.'],
};

/**
 * @param {any[]} kinds
 * @returns {number}
 */
function totalOf(kinds) {
    return kinds.reduce((/** @type {number} */ a, /** @type {any} */ k) => a + k.used, 0);
}

// "at your prices" when the Prices setting changes a model, as Models and API cost says.
function spendPrices() {
    return state && state.usage && state.usage.models && state.usage.models.customPrices ? 'at your prices' : 'at API prices';
}

/**
 * @param {{ week: any[], days: any[][], sessions: any[] }} spend
 * @param {any[]} days
 */
function spendSection(spend, days) {
    const ofPeriod = (/** @type {{ week: any[], days: any[][] }} */ x) => (spendPeriod === 'week' ? x.week : x.days[spendPeriod] ?? []);
    const sessions = (spend.sessions || []).map((/** @type {any} */ s) => ({ ...s, used: totalOf(ofPeriod(s)) }));
    const chosen = sessions.find((/** @type {any} */ s) => s.id === spendSession);
    if (!chosen) spendSession = 'all';
    const kinds = chosen ? ofPeriod(chosen) : ofPeriod(spend);
    const total = kinds.reduce((/** @type {number} */ a, /** @type {any} */ k) => a + k.used, 0);
    const max = kinds.length ? kinds[0].used : 1;
    const dayName = (/** @type {number} */ i) =>
        i === days.length - 1 ? 'Today' : new Date(days[i].start).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    const picker = h(
        'select',
        {
            class: 'period',
            'aria-label': 'Period',
            onchange: (/** @type {any} */ e) => {
                spendPeriod = e.target.value === 'week' ? 'week' : Number(e.target.value);
                render();
            },
        },
        h('option', { value: 'week', selected: spendPeriod === 'week' }, 'Last 7 days'),
        ...days.map((_, i) => days.length - 1 - i).map((i) => h('option', { value: String(i), selected: spendPeriod === i }, dayName(i))),
    );
    const sessionPicker = h(
        'select',
        {
            class: 'period session-picker',
            'aria-label': 'Session',
            onchange: (/** @type {any} */ e) => {
                spendSession = e.target.value;
                render();
            },
        },
        h('option', { value: 'all', selected: spendSession === 'all' }, 'All sessions from the last 7 days'),
        ...sessions.map((/** @type {any} */ s) => h('option', { value: s.id, selected: s.id === spendSession }, `${s.title} (${whereOf(s)})`)),
    );
    // The sessions of the period, largest first: a click narrows the breakdown above to that session.
    const ranked = sessions.filter((/** @type {any} */ s) => s.used > 0).sort((/** @type {any} */ a, /** @type {any} */ b) => b.used - a.used);
    const topSession = ranked.length ? ranked[0].used : 1;
    const periodTotal = totalOf(ofPeriod(spend));
    const bySession =
        ranked.length === 0
            ? null
            : h(
                  'div',
                  { class: 'by-session' },
                  h('div', { class: 'sub-head' }, 'By session'),
                  h(
                      'p',
                      { class: 'desc session-scope' },
                      spendPeriod === 'week'
                          ? 'Sessions used in the last 7 days.'
                          : `${spendPeriod === days.length - 1 ? 'Sessions used today' : `Sessions used on ${dayName(/** @type {number} */ (spendPeriod))}`}. Only the last 7 days are shown.`,
                  ),
                  ...ranked.map((/** @type {any} */ s) => {
                      const bar = h('div', { class: s.id === spendSession || spendSession === 'all' ? 'spend-bar session-bar' : 'spend-bar session-bar dim' });
                      bar.style.width = `${Math.max(1, (s.used / topSession) * 100)}%`;
                      const row = h(
                          'div',
                          {
                              class: s.id === spendSession ? 'spend-row session selected' : 'spend-row session',
                              tabindex: 0,
                              role: 'button',
                              'aria-pressed': s.id === spendSession ? 'true' : 'false',
                              onclick: () => {
                                  spendSession = spendSession === s.id ? 'all' : s.id;
                                  hideTip();
                                  render();
                              },
                          },
                          h(
                              'div',
                              { class: 'meter-head' },
                              h('span', { class: 'session-title' }, s.title),
                              h('span', { class: 'spend-figure' }, `${compact(s.used)} · ${pct(periodTotal ? (s.used / periodTotal) * 100 : 0)}`),
                          ),
                          h('div', { class: 'session-project' }, whereOf(s)),
                          bar,
                      );
                      row.addEventListener('mousemove', (e) =>
                          showTip(/** @type {MouseEvent} */ (e), [
                              h('div', { class: 'tip-title' }, `${full(s.used)} tokens`),
                              h('div', {}, s.title),
                              h('div', { class: 'tip-sub' }, `${whereOf(s)} · last used ${when(s.lastAt)}`),
                              ...ofPeriod(s)
                                  .slice(0, 3)
                                  .map((/** @type {any} */ k) => h('div', { class: 'tip-sub' }, `${(KINDS[k.key] ?? [k.key])[0]}: ${full(k.used)}`)),
                              h('div', { class: 'tip-sub' }, s.id === spendSession ? 'Click to show every session above again.' : 'Click to show only this session above.'),
                          ]),
                      );
                      row.addEventListener('mouseleave', hideTip);
                      return row;
                  }),
              );
    return h(
        'section',
        {},
        sectionHead('Where tokens went', lastReply(), REPLY_TIP),
        h(
            'div',
            { class: 'group' },
            h('div', { class: 'meter-head' }, picker, h('span', { class: 'meter-figure' }, `${compact(total)} used`)),
            sessions.length > 0 && sessionPicker,
            kinds.length === 0
                ? h('p', { class: 'empty' }, 'No tokens used in this period.')
                : h(
                      'div',
                      { class: 'spend-list' },
                      ...kinds.flatMap((/** @type {any} */ k) => {
                          const [name, about] = KINDS[k.key] ?? [k.key, ''];
                          const bar = h('div', { class: `spend-bar kind-${k.key}` });
                          bar.style.width = `${Math.max(1, (k.used / max) * 100)}%`;
                          // MCP tools, skills and other tools open to show each server, skill or tool in them.
                          const items = k.items || [];
                          const open = items.length > 0 && spendOpen.includes(k.key);
                          // A click anywhere on the row opens it (the tooltip says so); the button is for the keyboard,
                          // and its click reaches the row too.
                          const label =
                              items.length > 0
                                  ? h(
                                        'button',
                                        {
                                            class: 'spend-toggle',
                                            'data-focus': `spend-${k.key}`,
                                            'aria-expanded': String(open),
                                            'aria-label': `${name}: ${open ? 'hide' : 'show'} each of its ${items.length} ${ITEM_KINDS[k.key] ?? 'items'}`,
                                        },
                                        h('span', { class: 'spend-chevron', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
                                        name,
                                        h('span', { class: 'quiet' }, ` (${items.length})`),
                                    )
                                  : h('span', {}, name);
                          const row = h(
                              'div',
                              { class: 'spend-row', tabindex: items.length > 0 ? undefined : 0 },
                              h('div', { class: 'meter-head' }, label, h('span', { class: 'spend-figure' }, `${compact(k.used)} · ${pct((k.used / total) * 100)}`)),
                              bar,
                          );
                          const tip = (/** @type {MouseEvent} */ e) =>
                              showTip(e, [
                                  h('div', { class: 'tip-title' }, `${full(k.used)} tokens`),
                                  h('div', {}, name),
                                  h('div', { class: 'tip-sub' }, about),
                                  typeof k.cost === 'number' && h('div', { class: 'tip-sub' }, `${usd(k.cost)} ${spendPrices()}`),
                                  h('div', { class: 'tip-sub' }, `Cache reads: ${full(k.cacheReads)} (not counted in the tokens or the cost)`),
                                  items.length > 0 && h('div', { class: 'tip-sub' }, open ? 'Click to hide each one.' : `Click to see each of the ${items.length}.`),
                              ]);
                          row.addEventListener('mousemove', tip);
                          row.addEventListener('mouseleave', hideTip);
                          if (items.length > 0) {
                              row.classList.add('opens');
                              row.addEventListener('click', () => {
                                  spendOpen = open ? spendOpen.filter((x) => x !== k.key) : [...spendOpen, k.key];
                                  render();
                              });
                          }
                          if (!open) return [row];
                          const top = items[0].used || 1;
                          const list = h(
                              'div',
                              { class: 'spend-items', role: 'list', 'aria-label': `${name}: each of its ${ITEM_KINDS[k.key] ?? 'items'}` },
                              ...items.map((/** @type {any} */ it) => {
                                  const shown = itemName(k.key, it.name);
                                  const itemBar = h('div', { class: `spend-bar item kind-${k.key}` });
                                  itemBar.style.width = `${Math.max(1, (it.used / top) * 100)}%`;
                                  const cost = typeof it.cost === 'number' ? ` · ${usd(it.cost)}` : '';
                                  const el = h(
                                      'div',
                                      { class: 'spend-item', role: 'listitem', tabindex: 0, 'aria-label': `${shown}: ${compact(it.used)} tokens, ${pct((it.used / total) * 100)}${cost}` },
                                      h('div', { class: 'meter-head' }, h('span', { class: 'session-title' }, shown), h('span', { class: 'spend-figure' }, `${compact(it.used)}${cost}`)),
                                      itemBar,
                                  );
                                  el.addEventListener('mousemove', (e) =>
                                      showTip(/** @type {MouseEvent} */ (e), [
                                          h('div', { class: 'tip-title' }, `${full(it.used)} tokens · ${pct((it.used / total) * 100)} of ${chosen ? 'the session' : 'the period'}`),
                                          h('div', {}, shown),
                                          shown !== it.name && h('div', { class: 'tip-sub' }, it.name),
                                          typeof it.cost === 'number' && h('div', { class: 'tip-sub' }, `${usd(it.cost)} ${spendPrices()}, from each request's own model`),
                                          h('div', { class: 'tip-sub' }, `${pct((it.used / k.used) * 100)} of ${name}`),
                                      ]),
                                  );
                                  el.addEventListener('mouseleave', hideTip);
                                  return el;
                              }),
                          );
                          return [row, list];
                      }),
                  ),
            h(
                'p',
                { class: 'desc chart-note' },
                'Output counts toward what Claude did (a reply or a tool call), input toward what it received (your message or a tool' + "'" + 's result). Cache reads count in neither. Click a day in the chart or a session below to narrow it down. ' +
                    `Open MCP tools, Skills or Other tools to see each one and ${apiBilling() ? 'its cost' : 'its cost at API prices'}. Subagents' own tool calls count under Subagents.`,
            ),
            bySession,
        ),
    );
}

let showTable = saved.showTable === true;
/** @type {HTMLElement | null} */
let tooltip = null;

// A line may be left out with null, false or undefined (the chart's range line ahead of now, say): replaceChildren
// would show those as text.
/** @param {MouseEvent} e @param {(Node | null | false | undefined)[]} lines */
function showTip(e, lines) {
    if (!tooltip) {
        tooltip = h('div', { class: 'tooltip', role: 'tooltip' });
        document.body.append(tooltip);
    }
    tooltip.replaceChildren(...lines.filter(/** @returns {l is Node} */ (l) => !!l));
    tooltip.style.display = 'block';
    const r = tooltip.getBoundingClientRect();
    // Right of the pointer, or left of it when it wouldn't fit there.
    const x = e.clientX + 12 + r.width <= window.innerWidth - 4 ? e.clientX + 12 : e.clientX - 12 - r.width;
    const y = e.clientY - r.height - 10 < 0 ? e.clientY + 14 : e.clientY - r.height - 10;
    tooltip.style.left = `${Math.max(4, x)}px`;
    tooltip.style.top = `${y}px`;
}

function hideTip() {
    if (tooltip) tooltip.style.display = 'none';
}
// Leaving the panel hides a tooltip whatever it belongs to.
document.documentElement.addEventListener('mouseleave', hideTip);

/** @param {number} max */
function niceMax(max) {
    if (max <= 0) return 2;
    const p = Math.pow(10, Math.floor(Math.log10(max)));
    // Under 10, only even tops, so the halfway line's label is a whole number (3 would label 1.5 as "2").
    for (const m of [1, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= max && (m * p >= 10 || (m * p) % 2 === 0)) return m * p;
    return 10 * p;
}

/** @param {any[]} days */
function tokensSection(days) {
    const app = /** @type {HTMLElement} */ (document.getElementById('app'));
    const width = Math.max(200, app.clientWidth - GROUP_INSET);
    const height = 150;
    const m = { left: 34, right: 4, top: 18, bottom: 20 };
    const plotW = width - m.left - m.right;
    const plotH = height - m.top - m.bottom;
    const values = days.map((d) => usedOf(d.tokens));
    const top = niceMax(Math.max(...values));
    const y = (/** @type {number} */ v) => m.top + plotH - (v / top) * plotH;
    const band = plotW / days.length;
    const barW = Math.min(24, band * 0.6);
    const todayIdx = days.length - 1;

    const chart = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'Tokens used per day, last 7 days' });
    // A week with no use has only its 0 line: a scale above it would be made up.
    for (const t of Math.max(...values) > 0 ? [0, top / 2, top] : [0]) {
        chart.append(svg('line', { class: t === 0 ? 'axis' : 'grid', x1: m.left, x2: width - m.right, y1: y(t), y2: y(t) }));
        const label = svg('text', { class: 'tick', x: m.left - 6, y: y(t) + 4, 'text-anchor': 'end' });
        label.textContent = compact(t);
        chart.append(label);
    }
    days.forEach((d, i) => {
        const v = values[i];
        const cx = m.left + band * i + band / 2;
        const x0 = cx - barW / 2;
        const yTop = y(v);
        const r = Math.min(4, (m.top + plotH - yTop) / 2, barW / 2);
        if (v > 0) {
            // Rounded at the data end, square at the baseline.
            const base = m.top + plotH;
            chart.append(
                svg('path', {
                    // With a day picked for "Where tokens went", the other days step back.
                    class: spendPeriod !== 'week' && spendPeriod !== i ? 'bar dim' : 'bar',
                    d: `M${x0},${base} V${yTop + r} Q${x0},${yTop} ${x0 + r},${yTop} H${x0 + barW - r} Q${x0 + barW},${yTop} ${x0 + barW},${yTop + r} V${base} Z`,
                }),
            );
        }
        const day = new Date(d.start);
        const lbl = svg('text', { class: 'tick', x: cx, y: height - 5, 'text-anchor': 'middle' });
        lbl.textContent = i === todayIdx ? 'Today' : day.toLocaleDateString(undefined, { weekday: 'short' });
        chart.append(lbl);
        // Each day's total sits on its column (the user's choice: 7 values, so they stay readable).
        const val = svg('text', { class: 'value', x: cx, y: (v > 0 ? yTop : m.top + plotH) - 5, 'text-anchor': 'middle' });
        val.textContent = compact(v);
        chart.append(val);
        const hit = svg('rect', { class: 'hit', x: m.left + band * i, y: m.top, width: band, height: plotH + m.bottom });
        hit.addEventListener('mousemove', (e) =>
            showTip(/** @type {MouseEvent} */ (e), [
                h('div', { class: 'tip-title' }, day.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })),
                h('div', {}, `${full(v)} tokens`),
                h('div', { class: 'tip-sub' }, `Input ${full(d.tokens[0])} · output ${full(d.tokens[1])} · cache writes ${full(d.tokens[2])}`),
                h('div', { class: 'tip-sub' }, `Cache reads: ${full(d.tokens[3])} (not counted in the total)`),
                h('div', { class: 'tip-sub' }, spendPeriod === i ? 'Click again to show all 7 days below.' : 'Click to see where they went, below.'),
            ]),
        );
        hit.addEventListener('mouseleave', hideTip);
        hit.addEventListener('click', () => {
            spendPeriod = spendPeriod === i ? 'week' : i;
            hideTip();
            render();
        });
        chart.append(hit);
    });

    const week = values.reduce((a, b) => a + b, 0);
    return h(
        'section',
        {},
        sectionHead('Tokens used, last 7 days', lastReply(), REPLY_TIP),
        h(
            'div',
            { class: 'group' },
        // The totals sit above the chart the way a limit's "% left" sits above its bar.
        h(
            'div',
            { class: 'meter-head', title: `${full(week)} tokens in 7 days, ${full(values[todayIdx])} today` },
            h('span', { class: 'meter-figure' }, `${compact(values[todayIdx])} today`),
            h('span', { class: 'meter-figure' }, `${compact(week)} this week`),
        ),
        showTable
            ? h(
                  'table',
                  { class: 'data' },
                  h('thead', {}, h('tr', {}, h('th', {}, 'Day'), h('th', {}, 'Used'), h('th', {}, 'Cache reads'))),
                  h(
                      'tbody',
                      {},
                      ...days.map((d, i) =>
                          h(
                              'tr',
                              {},
                              h('td', {}, new Date(d.start).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })),
                              h('td', {}, full(values[i])),
                              h('td', {}, full(d.tokens[3])),
                          ),
                      ),
                  ),
              )
            : h('div', { class: 'chart' }, chart),
        h('p', { class: 'desc chart-note' }, 'Counts input, output and cache-write tokens. Hover over a day to see cache reads.'),
        h(
            'a',
            { href: '#', class: 'small-link', onclick: (/** @type {Event} */ e) => (e.preventDefault(), (showTable = !showTable), render()) },
            showTable ? 'Show as chart' : 'Show as table',
        ),
        ),
    );
}

// ---- Models and API cost ----

/** @type {'today' | 'week' | 'month'} */
let modelPeriod = ['today', 'week', 'month'].includes(saved.modelPeriod) ? saved.modelPeriod : 'week';

// Dollars as the section shows them: cents under $100, whole dollars above.
/** @param {number} x */
function usd(x) {
    return x >= 100 ? `$${Math.round(x).toLocaleString()}` : money(x, 'USD');
}

// A plan's price: whole dollars without cents ("$20"), as plans are priced.
/** @param {number} x */
function planUsd(x) {
    return Number.isInteger(x) ? `$${x.toLocaleString()}` : money(x, 'USD');
}

/** @type {[string, string, string][]} each part of the cost: its key, name and colour class */
const COST_PARTS = [
    ['reads', 'Cache reads', 'part-reads'],
    ['writes', 'Cache writes', 'part-writes'],
    ['output', 'Output', 'part-output'],
    ['input', 'Input', 'part-input'],
];

// Which models did the work, and what the same requests would cost on the Claude API, against what the plan costs.
/** @param {any} m */
function modelsSection(m) {
    if (!m) return null;
    const p = m.periods.find((/** @type {any} */ x) => x.key === modelPeriod) ?? m.periods[1];
    const picker = h(
        'select',
        {
            class: 'period',
            'aria-label': 'Period',
            onchange: (/** @type {any} */ e) => {
                modelPeriod = e.target.value;
                render();
            },
        },
        ...[
            ['today', 'Today'],
            ['week', 'Last 7 days'],
            ['month', 'Last 30 days'],
        ].map(([v, label]) => h('option', { value: v, selected: p.key === v }, label)),
    );
    // A month at this period's rate, against the plan's price. Not for today alone: one day says little about a month.
    let compare = null;
    if (!apiBilling() && m.plan && p.key !== 'today' && p.coveredMs >= 2 * 24 * 3600_000 && p.cost > 0) {
        const month = (p.cost * 30 * 24 * 3600_000) / p.coveredMs;
        const times = month / m.plan.price;
        const several = m.plan.count > 1;
        const planName = several ? `${m.plan.count} plans${m.plan.name ? ` (${m.plan.name})` : ''}` : m.plan.name ? `${m.plan.name} plan` : 'plan';
        compare = h(
            'div',
            {
                class: 'compare',
                title: m.plan.fromSetting
                    ? 'The plan price is the one you set in Settings.'
                    : several
                      ? `${planUsd(m.plan.price)} is your accounts' plans' US prices added up, billed monthly. The cost above is all your accounts' chats on this PC. Set your own price in Settings.`
                      : `${planUsd(m.plan.price)} is the ${planName}'s US price, billed monthly. Set your own in Settings.`,
            },
            `About ${usd(month)} a month at this rate: `,
            h('strong', {}, `${times >= 10 ? Math.round(times) : times.toFixed(1)}×`),
            ` what your ${planName} ${several ? 'cost' : 'costs'} (${planUsd(m.plan.price)}).`,
        );
    }
    const partsTotal = COST_PARTS.reduce((a, [k]) => a + p.parts[k], 0);
    const stack = h('div', { class: 'cost-stack', role: 'img', 'aria-label': COST_PARTS.map(([k, name]) => `${name} ${usd(p.parts[k])}`).join(', ') });
    for (const [k, , cls] of COST_PARTS) {
        if (partsTotal <= 0 || p.parts[k] / partsTotal < 0.005) continue;
        const seg = h('div', { class: cls });
        seg.style.width = `${(p.parts[k] / partsTotal) * 100}%`;
        stack.append(seg);
    }
    const top = Math.max(...p.rows.map((/** @type {any} */ r) => r.cost ?? 0), 0.0001);
    const unpriced = p.rows.filter((/** @type {any} */ r) => r.cost === null);
    return h(
        'section',
        {},
        sectionHead(apiBilling() ? 'Cost' : 'Models and API cost', lastReply(), REPLY_TIP),
        h(
            'div',
            { class: 'group' },
            h('div', { class: 'meter-head' }, picker, h('span', { class: 'meter-figure' }, usd(p.cost))),
            ...(p.rows.length === 0
                ? [h('p', { class: 'empty' }, 'No requests in this period.')]
                : [
                      h('div', { class: 'meter-detail' }, `${m.customPrices ? 'at your prices' : 'at Claude API list prices'} · ${full(p.requests)} requests`),
                      compare,
                      partsTotal > 0 && stack,
                      partsTotal > 0 &&
                          h(
                              'div',
                              { class: 'legend' },
                              ...COST_PARTS.filter(([k]) => p.parts[k] / partsTotal >= 0.005).map(([k, name, cls]) =>
                                  h('span', { class: 'legend-item' }, h('span', { class: `key key-part ${cls}` }), `${name} ${usd(p.parts[k])}`),
                              ),
                          ),
                      h(
                          'div',
                          { class: 'spend-list' },
                          ...p.rows.map((/** @type {any} */ r) => {
                              const bar = h('div', { class: 'spend-bar' });
                              bar.style.width = `${r.cost === null ? 1 : Math.max(1, (r.cost / top) * 100)}%`;
                              const sub = r.subagentRequests / r.requests;
                              const row = h(
                                  'div',
                                  { class: 'spend-row' },
                                  h(
                                      'div',
                                      { class: 'meter-head' },
                                      h('span', { class: 'session-title' }, r.name, sub > 0 ? h('span', { class: 'quiet' }, sub >= 0.5 ? ' · mostly subagents' : ` · ${pct(Math.round(sub * 100))} subagents`) : null),
                                      h('span', { class: 'spend-figure' }, `${full(r.requests)} req · ${r.cost === null ? 'price unknown' : usd(r.cost)}`),
                                  ),
                                  bar,
                              );
                              row.addEventListener('mousemove', (e) =>
                                  showTip(/** @type {MouseEvent} */ (e), [
                                      h('div', { class: 'tip-title' }, `${r.name}: ${r.cost === null ? 'price unknown' : usd(r.cost)}`),
                                      h('div', { class: 'tip-sub' }, `${full(r.requests)} requests${r.subagentRequests ? `, ${full(r.subagentRequests)} by subagents` : ''}`),
                                      h('div', { class: 'tip-sub' }, `Input ${full(r.tokens[0])} · output ${full(r.tokens[1])}`),
                                      h('div', { class: 'tip-sub' }, `Cache writes ${full(r.tokens[2] + r.tokens[3])} · cache reads ${full(r.tokens[4])}`),
                                  ]),
                              );
                              row.addEventListener('mouseleave', hideTip);
                              return row;
                          }),
                      ),
                  ]),
            h(
                'p',
                { class: 'desc chart-note' },
                (m.customPrices
                    ? `What these requests cost at your prices (the Prices setting).${apiBilling() ? '' : " It's the value of your use, not a bill: your plan doesn't charge per token."}`
                    : apiBilling()
                      ? `About what Anthropic bills, at its list prices of ${m.pricesAsOf}. Your invoice can differ (discounts, the Batch API, cloud providers' prices); the Prices setting takes your own.`
                      : `What the same requests would cost on the Claude API, at Anthropic's list prices of ${m.pricesAsOf}. It's the value of your use, not a bill: your plan doesn't charge per token.`) +
                    (unpriced.length ? ` ${unpriced.map((/** @type {any} */ r) => r.name).join(', ')} ${unpriced.length === 1 ? 'has' : 'have'} no price here, so ${unpriced.length === 1 ? "it isn't" : "they aren't"} in the total.` : ''),
            ),
        ),
    );
}

// ---- Biggest requests ----

const HOUR_BREAK_MS = 55 * 60_000;

// What fed a request, as a row says it: "reload after 6h 10m", "your message", "after a shell command".
/** @param {any} r */
function requestKind(r) {
    if (r.feed === 'reload') return r.gapMs !== null && r.gapMs > HOUR_BREAK_MS ? `reload after ${duration(r.gapMs)}` : 'reload';
    if (r.feed === 'prompt') return 'your message';
    if (r.feed === 'agent') return 'subagent';
    /** @type {Record<string, string>} */
    const after = { shell: 'a shell command', read: 'reading files', edit: 'an edit', web: 'a web page', mcp: 'an MCP tool', skill: 'a skill', tool: 'a tool' };
    const what = after[r.feed.split(':')[0]];
    return what ? `after ${what}` : r.feed;
}

// The part that made a request big: "652K written" (cache writes), "38K output" or "90K input".
/** @param {number[]} t */
function requestSize(t) {
    if (t[2] >= t[1] && t[2] >= t[0]) return `${compact(t[2])} written`;
    if (t[1] >= t[0]) return `${compact(t[1])} output`;
    return `${compact(t[0])} input`;
}

// A line above the list when reloads are most of it, since they are the ones a habit can avoid.
/** @param {any[]} rows */
function biggestFinding(rows) {
    const reloads = rows.filter((r) => r.feed === 'reload');
    if (rows.length < 3 || reloads.length * 2 < rows.length) return null;
    const count = reloads.length === rows.length ? `All ${rows.length} were reloads` : `${reloads.length} of ${rows.length} were reloads`;
    const afterBreak = reloads.filter((r) => r.gapMs !== null && r.gapMs > HOUR_BREAK_MS).length;
    if (afterBreak === reloads.length) {
        return `${count} after a break of over an hour. The conversation's cache had expired, so its whole context was written to the cache again.`;
    }
    return `${count}: the whole conversation written to the cache again${afterBreak ? `, ${afterBreak} of them after a break of over an hour` : ''}.`;
}

// The largest single requests of the last 7 days, each with its share of the week's tokens.
/** @param {any[] | undefined} rows */
function biggestSection(rows) {
    if (!rows) return null;
    const top = rows.length ? rows[0].used : 1;
    const finding = biggestFinding(rows);
    return h(
        'section',
        {},
        sectionHead('Biggest requests', lastReply(), REPLY_TIP),
        h(
            'div',
            { class: 'group' },
            rows.length === 0 ? h('p', { class: 'empty' }, 'No requests in the last 7 days.') : null,
            finding && h('p', { class: 'finding' }, finding),
            ...rows.map((r) => {
                const key = r.feed.startsWith('skill:') ? 'skills' : r.feed.startsWith('mcp:') ? 'mcp' : r.feed.startsWith('tool:') ? 'tools' : r.feed;
                const bar = h('div', { class: `spend-bar kind-${key}` });
                bar.style.width = `${Math.max(1, (r.used / top) * 100)}%`;
                const open = () => vscode.postMessage({ type: 'openSession', sessionId: r.sessionId });
                const time = new Date(r.at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
                const row = h(
                    'div',
                    {
                        class: 'spend-row session',
                        tabindex: 0,
                        role: 'button',
                        onclick: open,
                        onkeydown: (/** @type {KeyboardEvent} */ e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open()),
                    },
                    h(
                        'div',
                        { class: 'meter-head' },
                        h('span', { class: 'session-title' }, r.title),
                        h('span', { class: 'spend-figure' }, apiBilling() && typeof r.tokens[5] === 'number' ? `${usd(r.tokens[5])} · ${pct(r.share * 100)}` : pct(r.share * 100)),
                    ),
                    h('div', { class: 'session-project' }, `${time} · ${r.subagent ? 'subagent' : requestKind(r)} · ${requestSize(r.tokens)}`),
                    bar,
                );
                row.addEventListener('mousemove', (e) =>
                    showTip(/** @type {MouseEvent} */ (e), [
                        h('div', { class: 'tip-title' }, `${full(r.used)} tokens · ${pct(r.share * 100)} of the week`),
                        h('div', {}, r.title),
                        h('div', { class: 'tip-sub' }, `${whereOf(r)} · ${when(r.at)}${r.subagent ? ' · by a subagent' : ''}`),
                        h('div', { class: 'tip-sub' }, `Input ${full(r.tokens[0])} · output ${full(r.tokens[1])} · cache writes ${full(r.tokens[2])}`),
                        h('div', { class: 'tip-sub' }, `Cache reads: ${full(r.tokens[3])} (not counted in the total)`),
                        h('div', { class: 'tip-sub' }, 'Click to open this session in Claude Code.'),
                    ]),
                );
                row.addEventListener('mouseleave', hideTip);
                return row;
            }),
            rows.length > 0 &&
                h(
                    'p',
                    { class: 'desc chart-note' },
                    'Counts input, output and cache writes, as Where tokens went does. Click a request to open its session in Claude Code.' +
                        (finding ? ' Starting fresh with /clear after a long break costs far less than a reload. The Cache tab shows when each conversation' + "'" + 's cache expires.' : ''),
                ),
        ),
    );
}

// ---- Conversation caches ----

// Each conversation used in the last day, with when its cache expires. A message after that reloads the whole
// context (the biggest kind in "Where tokens went"), so it pays to send it before, or to start fresh with /clear.
/** @param {any[]} caches */
function cacheSection(caches) {
    const now = Date.now();
    const live = caches.filter((c) => c.expiresAt > now).sort((a, b) => a.expiresAt - b.expiresAt);
    const expired = caches.filter((c) => c.expiresAt <= now);
    const row = (/** @type {any} */ c, /** @type {boolean} */ isLive) => {
        const soon = isLive && c.expiresAt - now <= 10 * 60_000;
        return h(
            'div',
            { class: 'cache-row' },
            h(
                'div',
                { class: 'meter-head' },
                h('span', { class: 'session-title' }, c.title),
                isLive
                    ? h('span', { class: soon ? 'cache-left soon' : 'cache-left' }, soon ? '⚠ ' : '', h('span', { 'data-resets': c.expiresAt }, countdown(c.expiresAt - now)))
                    : h('span', { class: 'cache-left gone' }, 'Expired'),
            ),
            h('div', { class: 'session-project' }, whereOf(c)),
            h(
                'div',
                { class: 'meter-detail' },
                isLive
                    ? `Context ${compact(c.context)} tokens · cache expires ${aboutAt(c.expiresAt)}. ` +
                          (soon ? 'Send your next message before then, or it reloads the whole context.' : '')
                    : `Expired ${at(c.expiresAt)}. Your next message here reloads about ${compact(c.context)} tokens; starting fresh with /clear costs far less.`,
            ),
        );
    };
    return h(
        'section',
        {},
        sectionHead('Conversation caches', lastReply(), REPLY_TIP),
        h(
            'div',
            { class: 'group' },
            caches.length === 0 ? h('p', { class: 'empty' }, 'No conversations in the last day.') : null,
            ...live.map((c) => row(c, true)),
            ...expired.map((c) => row(c, false)),
            h(
                'p',
                { class: 'desc chart-note' },
                'Anthropic keeps a conversation' + "'" + 's context cached for an hour after its last request. A message after that writes the whole context again (a reload), which was the biggest share of your tokens this week. Times are about a minute late at most: they count from when each reply was saved.',
            ),
        ),
    );
}

// ---- Context windows ----

// Each conversation used in the last 7 days, with how full its context window is: what its latest request sent, out
// of what its model can hold. A full context makes every reply re-read more, and Claude Code compacts it near the end.
/** @param {any[]} contexts */
function contextSection(contexts) {
    return h(
        'section',
        {},
        sectionHead('Context windows', lastReply(), REPLY_TIP),
        h(
            'div',
            { class: 'group' },
            contexts.length === 0 ? h('p', { class: 'empty' }, 'No conversations in the last 7 days.') : null,
            ...contexts.map((c) => {
                const share = c.window ? Math.min(100, (c.context / c.window) * 100) : null;
                const sev = share === null ? 'normal' : share >= 80 ? 'critical' : share >= 50 ? 'warning' : 'normal';
                const fill = h('div', { class: `meter-fill ${sev}` });
                fill.style.width = `${share ?? 0}%`;
                return h(
                    'div',
                    { class: 'cache-row' },
                    h(
                        'div',
                        { class: 'meter-head' },
                        h('span', { class: 'session-title' }, c.title),
                        h('span', { class: 'spend-figure' }, share === null ? compact(c.context) : pct(Math.round(share))),
                    ),
                    h('div', { class: 'session-project' }, `${whereOf(c)}${c.model ? ` · ${c.model}` : ''} · last used ${when(c.lastAt)}`),
                    share !== null &&
                        h(
                            'div',
                            { class: 'meter', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(share), 'aria-label': `${c.title}: context window ${pct(Math.round(share))} full` },
                            fill,
                        ),
                    h('div', { class: 'meter-detail' }, c.window ? `${compact(c.context)} of ${c.window % 1e6 === 0 ? `${c.window / 1e6}M` : compact(c.window)} tokens` : `${compact(c.context)} tokens; the context window of ${c.model || 'this model'} isn't known`),
                );
            }),
            contexts.length > 0 &&
                h(
                    'p',
                    { class: 'desc chart-note' },
                    "A conversation's context is everything Claude reads again on each reply: your messages, its replies, tool results and files. The fuller it is, the more each reply costs, and near the limit Claude Code compacts it. /compact summarizes it now; /clear starts fresh. The figure is what the conversation's latest request sent.",
                ),
        ),
    );
}

// ---- RC (beta) ----

// The RC tab, a beta (headroom.remoteControlTab): the last 30 days' chats, most recent first, with whether Remote
// Control is on. A chat without it gets a button that opens it with the panel's /remote-control typed in: only the
// panel can turn it on, so the user presses Enter there. Off chats only: on a chat that has it, the command turns it off.
/** @param {{ readable: boolean, chats: any[] }} rc */
function rcSection(rc) {
    const chats = rc.chats;
    const on = chats.filter((c) => c.remote === true).length;
    const open = (/** @type {any} */ c) => vscode.postMessage({ type: 'openSession', sessionId: c.id });
    return h(
        'section',
        {},
        h('h2', { class: 'section-head' }, h('span', {}, 'Remote Control', h('span', { class: 'beta-pill', title: BETA_TIP }, 'Beta'))),
        h(
            'div',
            { class: 'group' },
            // On Team and Enterprise an Owner turns Remote Control on for the organization first; Headroom can't see
            // that setting, so it says so.
            teamPlan() &&
                h(
                    'p',
                    { class: 'desc' },
                    `On a ${teamPlan()} plan, an Owner has to turn on Remote Control in Claude Code's admin settings first. Until then, /remote-control says it isn't enabled.`,
                ),
            !rc.readable &&
                h(
                    'p',
                    { class: 'hook-state warn' },
                    "Headroom can't tell which chats have Remote Control on: this version of Claude Code keeps its links in a form Headroom doesn't know. Type /remote-control in a chat to turn it on or off.",
                ),
            chats.length === 0
                ? h('p', { class: 'empty' }, 'No chats in the last 30 days.')
                : h('p', { class: 'meter-detail' }, `${chats.length} ${chats.length === 1 ? 'chat' : 'chats'} in the last 30 days${on ? ` · Remote Control on in ${on}` : ''}`),
            ...chats.map((c) =>
                h(
                    'div',
                    { class: 'chat-row' },
                    h(
                        'div',
                        {
                            class: 'chat-main',
                            tabindex: 0,
                            role: 'button',
                            'data-focus': `chat-${c.id}`,
                            title: 'Open this chat in Claude Code',
                            onclick: () => open(c),
                            onkeydown: (/** @type {KeyboardEvent} */ e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open(c)),
                        },
                        h('div', { class: 'session-title' }, c.title),
                        h('div', { class: 'session-project' }, `${whereOf(c)}${c.model ? ` · ${c.model}` : ''} · ${when(c.lastAt)}`),
                    ),
                    c.remote === true
                        ? h('span', { class: 'remote-on', title: 'Remote Control is on: you can carry on with this chat from claude.ai or the Claude app.' }, '● Remote')
                        : c.remote === false
                          ? h(
                                'button',
                                {
                                    class: 'remote-add',
                                    'data-focus': `remote-${c.id}`,
                                    title: 'Opens this chat in Claude Code with /remote-control typed in. Press Enter there to turn Remote Control on.',
                                    'aria-label': `Turn on Remote Control for ${c.title}`,
                                    onclick: () => vscode.postMessage({ type: 'remoteControl', sessionId: c.id }),
                                },
                                '+ Remote',
                            )
                          : null,
                ),
            ),
            h(
                'p',
                { class: 'desc chart-note' },
                'Click a chat to open it in Claude Code. Remote Control lets you carry on with a chat from claude.ai or the Claude app while it runs here. Headroom can' +
                    "'" +
                    't turn it on by itself: + Remote opens the chat with /remote-control typed in, and you press Enter. If the chat is open already, type /remote-control there.',
            ),
        ),
    );
}

// "Team" or "Enterprise" when the active account is on one, else null.
function teamPlan() {
    const active = (state.accounts || []).find((/** @type {any} */ a) => a.active);
    return active && (active.plan === 'Team' || active.plan === 'Enterprise') ? active.plan : null;
}

const BETA_TIP =
    'A beta feature: it may change in a later version.';

// ---- Claude Code's tips ----

// The tips /usage gives ("What's contributing to your usage?"), saved from the dashboard's background runs.
/** @param {any} report */
function tipsSection(report) {
    if (!report || !report.periods || report.periods.length === 0) return null;
    const label = (/** @type {string} */ l) => l.replace(/^Last 24h$/, 'Last 24 hours').replace(/^Last 7d$/, 'Last 7 days');
    return h(
        'section',
        {},
        sectionHead('Claude Code' + "'" + 's tips', report.at, 'From Claude Code' + "'" + 's /usage, which the dashboard runs in the background.', nextRun('report'), true),
        h(
            'div',
            { class: 'group' },
            ...report.periods.map((/** @type {any} */ p, /** @type {number} */ i) =>
                h(
                    'div',
                    { class: i ? 'tips-period later' : 'tips-period' },
                    h('div', { class: 'sub-head' }, `${label(p.label)} · ${p.summary}`),
                    ...p.tips.map((/** @type {any} */ t) =>
                        h(
                            'div',
                            { class: 'tip-row' },
                            h('span', { class: 'tip-pct' }, `${t.percent}%`),
                            h('span', { class: 'tip-text' }, t.text, t.detail ? h('span', { class: 'tip-detail' }, ` · ${t.detail}`) : null),
                        ),
                    ),
                    ...p.notes.map((/** @type {string} */ n) => h('div', { class: 'meter-detail' }, n)),
                ),
            ),
            h(
                'p',
                { class: 'desc chart-note' },
                'The share of your usage each tip applies to, as Claude Code works it out from the sessions on this PC. Approximate, and the shares overlap.',
            ),
        ),
    );
}

// ---- Sign-in warning ----

// Claude Code warns on /usage when its sign-in ends soon; shown on every tab until a run no longer warns.
function signInBanner() {
    const r = state.usage && state.usage.report;
    if (!r || !r.signInWarning) return null;
    const m = /between (\d{4}-\d{2}-\d{2}) and (\d{4}-\d{2}-\d{2})(?: \(([^)]*)\))?/.exec(r.signInWarning);
    const day = (/** @type {string} */ d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const when = m ? `between ${day(m[1])} and ${day(m[2])}${m[3] ? ` (${m[3]})` : ''}` : null;
    return h(
        'div',
        { class: 'banner', role: 'alert', title: `Claude Code: ${r.signInWarning}` },
        h('strong', {}, '⚠ Claude Code sign-in ends soon.'),
        accountPill(),
        ' ',
        when ? `It ends ${when}. ` : `${r.signInWarning.replace(/[.\s]*$/, '')}. `,
        'Sign in again before then: run ',
        h('code', {}, 'claude auth login'),
        ' in a terminal, or sign out and back in from the Claude Code panel. ',
        // Headroom checks again by itself soon after you sign in; this checks now.
        state.refresh && state.refresh.running
            ? h('span', { class: 'quiet' }, 'Checking…')
            : h('a', { href: '#', onclick: (/** @type {Event} */ e) => (e.preventDefault(), vscode.postMessage({ type: 'checkUsage' })) }, 'Check again'),
    );
}

// ---- The Usage tab's sections ----

// Every Usage section in its default order, with its name and whether it needs a Claude plan. The keys are the
// headroom.usageSections setting's (USAGE_SECTIONS in usageView.ts).
const USAGE_SECTIONS = ['limits', 'credits', 'tokens', 'spend', 'models', 'biggest'];
const DEFAULT_SECTIONS = ['limits', 'credits', 'tokens', 'spend', 'models', 'biggest'];
/** @type {Record<string, string>} */
const SECTION_NAMES = {
    limits: 'Plan limits',
    credits: 'Usage credits',
    tokens: 'Tokens used',
    spend: 'Where tokens went',
    models: 'Models and API cost',
    biggest: 'Biggest requests',
};
const PLAN_ONLY = ['limits', 'credits'];

/** @param {string} key */
function sectionName(key) {
    return key === 'models' && apiBilling() ? 'Cost' : SECTION_NAMES[key];
}

// The sections to show, in order. Without the extension's list (the preview), all of them.
function shownSections() {
    return Array.isArray(state.usageSections) ? state.usageSections : USAGE_SECTIONS;
}

/** @param {string} key */
function isCollapsed(key) {
    return Array.isArray(state.collapsedSections) && state.collapsedSections.includes(key);
}

// The section whose ⋯ menu is open, if any.
/** @type {string | null} */
let sectionMenu = null;

// Saves the shown sections (in order) and shows the change at once, before the extension posts it back.
/** @param {string[] | undefined} list */
function setSections(list) {
    state.usageSections = list ?? DEFAULT_SECTIONS;
    vscode.postMessage({ type: 'setUsageSections', value: list });
    render();
}

// Sends the whole list, so two quick clicks can't undo each other in the extension.
/** @param {string} key */
function toggleCollapsed(key) {
    const was = Array.isArray(state.collapsedSections) ? state.collapsedSections : [];
    state.collapsedSections = isCollapsed(key) ? was.filter((/** @type {string} */ k) => k !== key) : [...was, key];
    vscode.postMessage({ type: 'setCollapsed', value: state.collapsedSections });
    render();
}

// Swaps a section with the next one up or down among `among`: the sections the Usage tab draws, so a move from its
// ⋯ menu passes over ones that aren't drawn (Plan limits with API billing, Usage credits without credits) instead of
// seeming to do nothing.
/** @param {string} key @param {number} by -1 up, 1 down @param {string[]} among */
function moveSection(key, by, among) {
    const list = [...shownSections()];
    const at = among.indexOf(key);
    const other = among[at + by];
    if (at < 0 || other === undefined) return;
    const i = list.indexOf(key);
    const j = list.indexOf(other);
    if (i < 0 || j < 0) return;
    [list[i], list[j]] = [list[j], list[i]];
    setSections(list);
}

// The ⋯ menu closes on a click elsewhere or Esc.
document.addEventListener('click', (e) => {
    if (sectionMenu === null || /** @type {HTMLElement} */ (e.target).closest('.section-menu, .section-more')) return;
    sectionMenu = null;
    render();
});
document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || sectionMenu === null) return;
    sectionMenu = null;
    render();
});

// One line for a collapsed section, from what the panel already has.
/** @param {string} key @returns {string} */
function sectionSummary(key) {
    const u = state.usage;
    switch (key) {
        case 'limits': {
            const snap = u.snapshot;
            if (!snap) return 'No usage figures yet';
            const ws = [snap.fiveHour, snap.weekly].filter(Boolean);
            return ws.length ? ws.map((/** @type {any} */ w) => `${w.label.replace(/ limit$/, '')} ${pct(Math.round(w.percent))}`).join(' · ') : 'No usage figures yet';
        }
        case 'credits': {
            const c = u.snapshot && u.snapshot.credits;
            if (!c) return 'No figures yet';
            if (!c.enabled) return 'Off';
            const used = money(c.used ?? 0, c.currency);
            return c.limit ? `${used} of ${money(c.limit, c.currency)} spent this month` : `${used} spent this month`;
        }
        case 'tokens': {
            const days = u.days || [];
            if (!days.length) return 'No use yet';
            const today = usedOf(days[days.length - 1].tokens);
            const week = days.reduce((/** @type {number} */ a, /** @type {any} */ d) => a + usedOf(d.tokens), 0);
            return `${compact(today)} today · ${compact(week)} in 7 days`;
        }
        case 'spend': {
            const kinds = (u.spend && u.spend.week) || [];
            const total = totalOf(kinds);
            if (!total) return 'No use in the last 7 days';
            return kinds
                .slice(0, 2)
                .map((/** @type {any} */ k) => `${(KINDS[k.key] || [k.key])[0]} ${pct(Math.round((k.used / total) * 100))}`)
                .join(' · ');
        }
        case 'models': {
            const p = u.models && u.models.periods.find((/** @type {any} */ x) => x.key === 'week');
            if (!p || !p.rows.length) return 'No use in the last 7 days';
            const top = [...p.rows].sort((/** @type {any} */ a, /** @type {any} */ b) => (b.cost ?? 0) - (a.cost ?? 0))[0];
            return `${usd(p.cost)} in 7 days · mostly ${top.name}`;
        }
        case 'biggest': {
            const r = u.biggest && u.biggest[0];
            return r ? `Largest: ${requestSize(r.tokens)}, ${requestKind(r)}` : 'No requests in the last 7 days';
        }
    }
    return '';
}

// Gives a section its collapse button and ⋯ menu, and when collapsed keeps only its heading and summary. `drawn` is
// every section the tab draws, in order, for Move up and Move down.
/** @param {HTMLElement} el @param {string} key @param {string[]} drawn */
function decorateSection(el, key, drawn) {
    el.dataset.section = key;
    const head = /** @type {HTMLElement | null} */ (el.querySelector('h2'));
    if (!head) return el;
    const collapsed = isCollapsed(key);
    const name = sectionName(key);
    head.classList.add('collapsible', 'section-head');
    // The toggle goes inside the title, so the heading's layout (title left, "Updated" right) stays as it was. The
    // title is the heading's first span that isn't "Updated at"; a heading of plain text takes it at its start.
    const title = [...head.children].find((c) => c.tagName === 'SPAN' && !c.classList.contains('updated')) || head;
    title.prepend(
        h(
            'button',
            {
                class: 'section-toggle',
                'data-focus': `toggle-${key}`,
                'aria-expanded': String(!collapsed),
                'aria-label': `${collapsed ? 'Expand' : 'Collapse'} ${name}`,
                title: collapsed ? 'Expand' : 'Collapse to a summary',
                onclick: (/** @type {Event} */ e) => (e.stopPropagation(), toggleCollapsed(key)),
            },
            collapsed ? '▸' : '▾',
        ),
    );
    // Beside "Updated at" when the heading has it, so the two stay on one line together.
    const right = head.querySelector('.updated') || head;
    right.append(
        h(
            'button',
            {
                class: 'section-more',
                'data-focus': `more-${key}`,
                'aria-label': `${name}: move or hide`,
                'aria-expanded': String(sectionMenu === key),
                title: 'Move or hide this section',
                onclick: (/** @type {Event} */ e) => {
                    e.stopPropagation();
                    sectionMenu = sectionMenu === key ? null : key;
                    render();
                },
            },
            '⋯',
        ),
    );
    // A click on the heading's free space collapses or expands it too; its links and buttons keep their own.
    head.addEventListener('click', (e) => {
        if (/** @type {HTMLElement} */ (e.target).closest('a, button, select, input')) return;
        toggleCollapsed(key);
    });
    const i = drawn.indexOf(key);
    const menu =
        sectionMenu === key &&
        h(
            'div',
            { class: 'section-menu actions', role: 'group', 'aria-label': `${name} section` },
            h('button', { 'data-focus': `up-${key}`, disabled: i <= 0, onclick: () => moveSection(key, -1, drawn) }, '↑ Move up'),
            h('button', { 'data-focus': `down-${key}`, disabled: i < 0 || i >= drawn.length - 1, onclick: () => moveSection(key, 1, drawn) }, '↓ Move down'),
            h('button', { onclick: () => ((sectionMenu = null), setSections(shownSections().filter((k) => k !== key))) }, 'Hide'),
            h('button', { class: 'link', onclick: () => ((sectionMenu = null), selectTab('settings')) }, 'All sections…'),
        );
    if (collapsed) {
        el.replaceChildren(head);
        if (menu) el.append(menu);
        el.append(h('p', { class: 'section-summary' }, sectionSummary(key)));
        el.classList.add('collapsed');
    } else if (menu) {
        head.after(menu);
    }
    return el;
}

/** @param {string} key @returns {HTMLElement | null | false} */
function buildSection(key) {
    const u = state.usage;
    const snap = u.snapshot;
    switch (key) {
        case 'limits':
            return snap
                ? limitsSection(snap)
                : h(
                      'section',
                      {},
                      h('h2', {}, h('span', {}, 'Plan limits', accountPill())),
                      h('p', { class: 'empty' }, 'No usage figures yet. Claude Code saves them when it checks your usage, which it does while it\'s running.'),
                  );
        case 'credits':
            return snap && snap.credits ? creditsSection(snap.credits) : null;
        case 'tokens':
            return tokensSection(u.days);
        case 'spend':
            return spendSection(u.spend, u.days);
        case 'models':
            return modelsSection(u.models);
        case 'biggest':
            return biggestSection(u.biggest);
    }
    return null;
}

function usageTab() {
    const keys = shownSections().filter((k) => !(apiBilling() && PLAN_ONLY.includes(k)));
    /** @type {[string, HTMLElement][]} */
    const built = [];
    for (const key of keys) {
        const el = buildSection(key);
        if (el) built.push([key, el]);
    }
    const drawn = built.map(([key]) => key);
    const out = built.map(([key, el]) => decorateSection(el, key, drawn));
    if (out.length === 0) {
        // Hidden by choice, or chosen but with nothing to draw (Plan limits with API billing, Usage credits off).
        const why = shownSections().length === 0 ? 'Every Usage section is hidden. ' : 'The Usage sections you chose have nothing to show here. ';
        out.push(
            h(
                'section',
                {},
                h('p', { class: 'empty' }, why, h('a', { href: '#', onclick: (/** @type {Event} */ e) => (e.preventDefault(), selectTab('settings')) }, 'Choose sections in Settings'), '.'),
            ),
        );
    }
    return out;
}

// The Settings tab's list of Usage sections: shown ones in their order, then the hidden ones.
function usageSectionsSettings() {
    const shown = shownSections();
    const hidden = USAGE_SECTIONS.filter((k) => !shown.includes(k));
    const isDefault = shown.length === DEFAULT_SECTIONS.length && shown.every((k, i) => k === DEFAULT_SECTIONS[i]);
    const row = (/** @type {string} */ key) => {
        const i = shown.indexOf(key);
        const on = i >= 0;
        const planOnly = apiBilling() && PLAN_ONLY.includes(key);
        return h(
            'div',
            { class: 'section-choice' },
            h(
                'label',
                { class: 'section-choice-name' },
                h('input', {
                    type: 'checkbox',
                    'data-focus': `settings-show-${key}`,
                    checked: on,
                    onchange: (/** @type {any} */ e) => setSections(e.target.checked ? [...shown, key] : shown.filter((k) => k !== key)),
                }),
                h('span', {}, sectionName(key)),
                planOnly ? h('span', { class: 'quiet' }, ' · plans only') : null,
            ),
            h('button', { class: 'icon', 'data-focus': `settings-up-${key}`, disabled: !on || i === 0, 'aria-label': `Move ${sectionName(key)} up`, onclick: () => moveSection(key, -1, shown) }, '↑'),
            h('button', { class: 'icon', 'data-focus': `settings-down-${key}`, disabled: !on || i === shown.length - 1, 'aria-label': `Move ${sectionName(key)} down`, onclick: () => moveSection(key, 1, shown) }, '↓'),
        );
    };
    return h(
        'section',
        {},
        h('h2', {}, 'Usage sections'),
        h(
            'div',
            { class: 'group' },
            ...shown.map(row),
            ...hidden.map(row),
            h('div', { class: 'actions' }, h('button', { disabled: isDefault, onclick: () => setSections(undefined) }, 'Reset to default')),
            h(
                'p',
                { class: 'desc chart-note' },
                'Which sections the Usage tab shows, and in what order. ▾ beside a section' + "'" + 's title collapses it to a one-line summary, and ⋯ moves or hides it. Hiding a section doesn' + "'" + 't stop its alerts or status bar countdowns.',
            ),
        ),
    );
}

// ---- Tabs ----

/** @typedef {'usage'|'cache'|'tips'|'limits'|'accounts'|'rc'|'settings'} Tab */
/** @type {Tab} */
let tab = saved.tab || 'usage';

// Saves the tab and the choices made in the panel (see `saved`).
function remember() {
    const day = typeof spendPeriod === 'number' && state && state.usage ? state.usage.days[spendPeriod] : null;
    vscode.setState({ tab, historyOpen, spendSession, spendOpen, showTable, modelPeriod, spendDay: day ? day.start : null, priceModel });
}

/** @param {Tab} t */
function selectTab(t) {
    tab = t;
    hideTip();
    render();
}

function tabBar() {
    const waiting = state.paused.length;
    /** @type {[Tab, string | Node][]} */
    const tabs = [
        ['usage', 'Usage'],
        ['cache', 'Cache'],
        ['tips', 'Tips'],
        ['limits', waiting ? `Limits (${waiting})` : 'Limits'],
        ['accounts', 'Accounts'],
        ['settings', '⚙'],
    ];
    // The Limits tab doesn't exist with API billing.
    if (apiBilling()) tabs.splice(3, 1);
    // The RC tab, a beta, after Usage and only when it's turned on in Settings; a β in a blue circle marks it.
    if (state.remoteControl && !apiBilling()) tabs.splice(1, 0, ['rc', h('span', {}, 'RC', h('span', { class: 'beta-mark', 'aria-hidden': 'true' }, 'β'))]);
    return h(
        'nav',
        // Seven tabs need tighter spacing to stay on one line in a narrow sidebar.
        { class: tabs.length > 6 ? 'tabs tight' : 'tabs', role: 'tablist' },
        ...tabs.map(([id, label]) =>
            // Settings is a gear at the end, so six tabs fit a sidebar on one line; its name is its tooltip and label.
            h(
                'button',
                {
                    role: 'tab',
                    class: `${id === tab ? 'tab selected' : 'tab'}${id === 'settings' ? ' tab-icon' : ''}`,
                    'aria-selected': id === tab ? 'true' : 'false',
                    title: id === 'settings' ? 'Settings' : id === 'rc' ? 'Remote Control (beta)' : undefined,
                    'aria-label': id === 'settings' ? 'Settings' : id === 'rc' ? 'Remote Control, beta' : undefined,
                    onclick: () => selectTab(id),
                },
                label,
            ),
        ),
    );
}

function render() {
    if (!state) return;
    // Every element is rebuilt, so the one a tooltip belongs to is gone and would never say the mouse left it. The
    // tooltip comes back with the next mouse movement.
    hideTip();
    // A day chosen before the panel was hidden: its index today, or the 7 days when it's no longer among them.
    if (spendDayStart !== null && state.usage && state.usage.days) {
        const i = state.usage.days.findIndex((/** @type {any} */ d) => d.start === spendDayStart);
        spendPeriod = i >= 0 ? i : 'week';
        spendDayStart = null;
    }
    const app = /** @type {HTMLElement} */ (document.getElementById('app'));
    const scanning = state.scanning.total > 0;
    /** @type {(Node|null|false)[]} */
    let body;
    // The Limits tab doesn't exist with API billing.
    if (tab === 'limits' && apiBilling()) tab = 'usage';
    // Nor the RC tab once it's turned off.
    if (tab === 'rc' && (!state.remoteControl || apiBilling())) tab = 'usage';
    if (tab === 'usage') body = usageTab();
    else if (tab === 'cache') body = [cacheSection(state.usage.caches || []), contextSection(state.usage.contexts || [])];
    else if (tab === 'limits')
        body = [
            h(
                'section',
                {},
                sectionHead('Waiting for reset', lastReply(), REPLY_TIP),
                state.paused.length === 0
                    ? h('p', { class: 'empty' }, scanning ? 'Reading your Claude Code sessions…' : 'No session is waiting for a usage limit to reset.')
                    : h('div', { class: 'cards' }, ...state.paused.map(pausedCard)),
            ),
            limitSettingsSection(),
            historySection(),
        ];
    else if (tab === 'accounts') body = accountsTab();
    else if (tab === 'rc') body = [rcSection(state.remoteControl)];
    else if (tab === 'tips')
        body = [
            tipsSection(state.usage.report) ??
                h(
                    'section',
                    {},
                    h('h2', {}, 'Claude Code' + "'" + 's tips', accountPill()),
                    h(
                        'p',
                        { class: 'empty' },
                        state.provider
                            ? `No tips: they come from Claude Code's /usage, which needs a Claude sign-in. Claude Code runs through ${state.provider} here.`
                            : `No tips yet. The dashboard gets them from Claude Code's /usage, which it runs in the background when ${apiBilling() ? 'Refresh usage tips' : 'Refresh usage figures'} is on (Settings tab).`,
                    ),
                ),
        ];
    else body = [...settingsSections(), usageSectionsSettings(), betaSettings()];
    // Every element is rebuilt, so the focused control would be lost (and a keyboard user's place with it): one with
    // a data-focus key gets the focus back on its new copy.
    // Only while the panel has the focus: restoring it otherwise could take it from wherever the user is typing.
    const focused = document.hasFocus() && document.activeElement instanceof HTMLElement ? document.activeElement.dataset.focus : undefined;
    app.replaceChildren(
        ...[signInBanner()].filter((x) => x),
        tabBar(),
        ...body.filter(/** @returns {x is Node} */ (x) => !!x),
        h(
            'footer',
            {},
            scanning ? `Reading session files (${state.scanning.done} of ${state.scanning.total})…` : 'Session files are up to date.',
            !scanning && state.scanning.nextSweepAt
                ? h(
                      'span',
                      { title: 'The dashboard reads each change as soon as Claude Code writes it. Once a minute it also checks every file, in case it missed one.' },
                      ' Next full check ',
                      h('span', { 'data-next': state.scanning.nextSweepAt }, `in ${Math.max(0, Math.ceil((state.scanning.nextSweepAt - Date.now()) / 1000))}s`),
                      '.',
                  )
                : null,
            ' ',
            h('a', { href: '#', onclick: (/** @type {Event} */ e) => (e.preventDefault(), vscode.postMessage({ type: 'rescan' })) }, 'Rescan'),
        ),
    );
    if (focused) {
        const again = /** @type {HTMLElement | null} */ (app.querySelector(`[data-focus="${CSS.escape(focused)}"]`));
        if (again) again.focus();
    }
    // Every choice in the panel ends in a render, so this keeps them all.
    remember();
}

// The chart is drawn to the view's width: redraw it when the sidebar is resized.
let lastWidth = 0;
new ResizeObserver(() => {
    const w = /** @type {HTMLElement} */ (document.getElementById('app')).clientWidth;
    if (Math.abs(w - lastWidth) > 4) {
        lastWidth = w;
        if (tab === 'usage') render();
    }
}).observe(/** @type {HTMLElement} */ (document.getElementById('app')));

// ---- Accounts ----

// One window's figures in an account card: a small bar with its percentage, or the reset when it has passed.
/** @param {string} label @param {any} w */
function accountMeter(label, w) {
    if (!w) return null;
    const reset = w.resetsAt !== null && w.resetsAt <= Date.now();
    const percent = reset ? 0 : w.percent;
    const sev = percent >= 90 ? 'critical' : percent >= 75 ? 'warning' : 'normal';
    const fill = h('div', { class: `meter-fill ${sev}` });
    fill.style.width = `${percent}%`;
    return h(
        'div',
        { class: 'account-meter' },
        h('div', { class: 'account-meter-head' }, h('span', {}, label), h('span', { class: 'meter-figure' }, `${pct(percent)} used`)),
        h('div', { class: 'meter mini', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent, 'aria-label': `${label}: ${pct(percent)} used` }, fill),
        h('div', { class: 'meta' }, reset ? `Reset ${at(w.resetsAt)}` : w.resetsAt ? `Resets ${at(w.resetsAt)}` : ''),
    );
}

// Whose chats an account lists. Accounts share Main's chats by default; one with chats of its own keeps them.
/** @param {any} a */
function historyLine(a) {
    if (a.history === 'main' || !a.history) return null;
    if (a.history === 'shared') {
        return h('div', { class: 'meta', title: "Its chat folders link to Main's: the Claude Code panel lists every chat whichever account is active, and each reply counts towards the account that made it." }, "Chats: shared with Main");
    }
    if (a.shareError) return h('div', { class: 'meta warn', title: a.shareError }, `Chats: not shared yet (${a.shareError}). Headroom tries again in a few minutes.`);
    if (a.history === 'own') {
        return h('div', { class: 'meta', title: "It had chats of its own before sharing, so Headroom leaves its folders alone: sharing would mean moving those chats." }, 'Chats: its own');
    }
    return null;
}

/** @param {any} a */
function accountCard(a) {
    const u = a.usage;
    const busy = (state.running || []).length > 0;
    // Through a cloud provider there's no Claude sign-in to ask for: billing goes through the cloud account.
    const signedIn = a.signedIn || !!a.provider;
    const details = [a.email, a.provider ? a.provider : a.plan ? `${a.plan} plan` : a.billing === 'api' && a.signedIn ? 'API billing' : null].filter(Boolean).join(' · ');
    const figures = a.provider
        ? h('p', { class: 'desc' }, `Claude Code runs through ${a.provider}, billed by your cloud account: no Claude sign-in and no usage limits.`)
        : !a.signedIn
        ? h('p', { class: 'desc' }, 'Not signed in yet. Sign in, and Claude Code saves the account in its folder.')
        : u
          ? h(
                'div',
                {},
                h('div', { class: 'account-meters' }, accountMeter('5-hour', u.fiveHour), accountMeter('Weekly', u.weekly)),
                h(
                    'div',
                    { class: 'meta' },
                    `Figures saved ${at(u.fetchedAt)} · `,
                    a.checking
                        ? h('span', { class: 'quiet' }, 'Checking…')
                        : h('a', { href: '#', title: "Runs Claude Code's /usage for this account now (no tokens).", onclick: (/** @type {Event} */ e) => (e.preventDefault(), vscode.postMessage({ type: 'checkAccount', id: a.id })) }, 'Check now'),
                ),
            )
          : h('p', { class: 'desc' }, a.billing === 'api' ? 'API billing: no usage limits.' : 'No usage figures yet. Check now, or use the account in Claude Code.');
    return h(
        'div',
        { class: a.active ? 'card account active' : 'card account' },
        h(
            'div',
            { class: 'account-head' },
            h('span', { class: 'card-title' }, a.name),
            a.active ? h('span', { class: 'badge auto', title: 'The Claude Code panel uses this account for new and reopened sessions.' }, 'Active') : null,
            !signedIn ? h('span', { class: 'badge none' }, 'Not signed in') : null,
        ),
        details ? h('div', { class: 'meta' }, details) : null,
        h('div', { class: 'meta folder', title: a.folder }, a.folder),
        a.signedIn && !a.provider
            ? h(
                  'div',
                  { class: 'meta', title: "Claude Code keeps this setting per account. Switch to the account, then turn it on in the Limits tab." },
                  `Continue automatically at usage limit: ${a.autoContinue ? 'on' : 'off'}`,
              )
            : null,
        historyLine(a),
        figures,
        h(
            'div',
            { class: 'actions' },
            !a.active
                ? h(
                      'button',
                      {
                          class: 'primary',
                          disabled: busy,
                          title: busy
                              ? 'Claude is still working in a chat. Switch once it has finished.'
                              : 'New and reopened Claude Code sessions use this account. Sessions already open keep theirs.',
                          onclick: () => vscode.postMessage({ type: 'switchAccount', id: a.id }),
                      },
                      'Switch',
                  )
                : null,
            !signedIn ? h('button', { class: a.active ? 'primary' : '', onclick: () => vscode.postMessage({ type: 'signInAccount', id: a.id }) }, 'Sign in') : null,
            h('button', { onclick: () => vscode.postMessage({ type: 'renameAccount', id: a.id }) }, 'Rename'),
            a.added ? h('button', { class: 'link', title: 'Stop listing it in Headroom. Its folder stays on your computer.', onclick: () => vscode.postMessage({ type: 'removeAccount', id: a.id }) }, 'Remove') : null,
        ),
    );
}

// While Claude works in a chat on the active account, switching waits: says which chat.
function runningNote() {
    const running = state.running || [];
    if (running.length === 0 || (state.accounts || []).length < 2) return null;
    const names = running.map((/** @type {any} */ r) => `"${r.title}" (${whereOf(r)})`).join(', ');
    return h('p', { class: 'banner', role: 'status' }, `Claude is working in ${names}. Switching waits until ${running.length === 1 ? 'it has' : 'they have'} finished.`);
}

function accountsTab() {
    const list = state.accounts || [];
    return [
        h(
            'section',
            {},
            h('h2', {}, 'Accounts'),
            h(
                'p',
                { class: 'desc' },
                'Each account is its own Claude Code folder, signed in there. The Claude Code panel uses the active one for new and reopened sessions; sessions already open keep theirs. Headroom never reads or copies a sign-in.',
            ),
            runningNote(),
            h('div', { class: 'cards' }, ...list.map(accountCard)),
            h('div', { class: 'actions' }, h('button', { onclick: () => vscode.postMessage({ type: 'addAccount' }) }, 'Add account')),
            list.length > 1
                ? h('p', { class: 'desc' }, `With more than one account, the limit alert at ${state.settings.alertPercent}% offers to switch (Limits tab). Nothing switches unless you choose to.`)
                : null,
        ),
    ];
}
