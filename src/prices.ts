// Claude API list prices, for what a request would cost on the API, and for weighting each reply in the estimates.
// Plans don't charge per token: these only put a price on use. Update them (and PRICES_AS_OF, and the default of
// headroom.prices in package.json, which a test keeps equal to BUILT_IN) when Anthropic changes its prices; the Usage
// tab shows the date. The headroom.prices setting (setPrices) can change any model's prices or add a model: for a
// cloud provider's or a negotiated price.

export const PRICES_AS_OF = '3 Nov 2026';

// Dollars per million tokens. Cache writes cost 1.25x input for the 5-minute cache and 2x for the 1-hour cache; cache
// reads differ by model (0.1x input on most, 0.05x on Opus 5.5 and Sonnet 5.5, 0.025x on Fable 5.1 and 5.2).
export interface Price {
    input: number;
    output: number;
    write5m: number;
    write1h: number;
    read: number;
}

function price(input: number, output: number, read: number): Price {
    return { input, output, write5m: input * 1.25, write1h: input * 2, read };
}

// By model id, without a date suffix.
const BUILT_IN: Record<string, Price> = {
    'claude-fable-5-2': price(8, 40, 0.2),
    'claude-mythos-5-2': price(8, 40, 0.2),
    'claude-fable-5-1': price(10, 50, 0.25),
    'claude-mythos-5-1': price(10, 50, 0.25),
    'claude-fable-5': price(10, 50, 1),
    'claude-mythos-5': price(10, 50, 1),
    'claude-opus-5-5': price(4, 20, 0.2),
    'claude-opus-5': price(5, 25, 0.5),
    'claude-opus-4-8': price(5, 25, 0.5),
    'claude-opus-4-7': price(5, 25, 0.5),
    'claude-opus-4-6': price(5, 25, 0.5),
    'claude-sonnet-5-5': price(2, 10, 0.1),
    'claude-sonnet-5': price(2, 10, 0.2),
    'claude-sonnet-4-6': price(3, 15, 0.3),
    'claude-haiku-5-5': price(0.1, 0.5, 0.01),
    'claude-haiku-4-5': price(1, 5, 0.1),
};

// Haiku 5.5 costs 5x for a prompt over 100K tokens.
const BUILT_IN_LONG: Record<string, { over: number; price: Price }> = {
    'claude-haiku-5-5': { over: 100_000, price: price(0.5, 2.5, 0.05) },
};

// For a model not in the table: Opus 5.5's prices, so the estimates still weigh its replies sensibly. Its cost isn't
// shown as a price.
export const FALLBACK_PRICE = BUILT_IN['claude-opus-5-5'];

// The prices in use: the built-in ones with headroom.prices on top.
let PRICES: Record<string, Price> = { ...BUILT_IN };
let LONG_PROMPT: Record<string, { over: number; price: Price }> = { ...BUILT_IN_LONG };
let custom = false;

// One model's prices as the headroom.prices setting writes them: US dollars per million tokens.
export interface PriceSetting {
    input: number;
    output: number;
    cacheWrite5m: number;
    cacheWrite1h: number;
    cacheRead: number;
    // A higher price for a prompt (input, cache writes and reads) over `over` tokens (Haiku 5.5's).
    longPrompt?: { over: number; input: number; output: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number };
}

function toSetting(p: Price): Omit<PriceSetting, 'longPrompt'> {
    const r = (n: number) => Math.round(n * 1e6) / 1e6;
    return { input: r(p.input), output: r(p.output), cacheWrite5m: r(p.write5m), cacheWrite1h: r(p.write1h), cacheRead: r(p.read) };
}

// The built-in prices in the setting's form: headroom.prices' default.
export function builtInPriceSetting(): Record<string, PriceSetting> {
    const out: Record<string, PriceSetting> = {};
    for (const [model, p] of Object.entries(BUILT_IN)) {
        const long = BUILT_IN_LONG[model];
        out[model] = long ? { ...toSetting(p), longPrompt: { over: long.over, ...toSetting(long.price) } } : toSetting(p);
    }
    return out;
}

// One entry of the setting as a Price, or null when a figure is missing or not a number of 0 or more.
function fromSetting(v: any): Price | null {
    const keys = ['input', 'output', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead'];
    if (!v || typeof v !== 'object' || !keys.every((k) => typeof v[k] === 'number' && Number.isFinite(v[k]) && v[k] >= 0)) return null;
    return { input: v.input, output: v.output, write5m: v.cacheWrite5m, write1h: v.cacheWrite1h, read: v.cacheRead };
}

// Applies the headroom.prices setting: each valid entry replaces that model's built-in prices or adds a model; an
// entry with a figure missing is skipped. True when the prices in use changed (the scans then need costing again).
export function setPrices(setting: unknown): boolean {
    const before = priceKey();
    PRICES = { ...BUILT_IN };
    LONG_PROMPT = { ...BUILT_IN_LONG };
    if (setting && typeof setting === 'object' && !Array.isArray(setting)) {
        for (const [model, v] of Object.entries(setting as Record<string, any>)) {
            const p = fromSetting(v);
            if (!p) continue;
            const key = modelKey(model);
            PRICES[key] = p;
            const long = v.longPrompt && typeof v.longPrompt.over === 'number' ? fromSetting(v.longPrompt) : null;
            if (long) LONG_PROMPT[key] = { over: v.longPrompt.over, price: long };
            else delete LONG_PROMPT[key];
        }
    }
    custom = JSON.stringify(PRICES) !== JSON.stringify(BUILT_IN) || JSON.stringify(LONG_PROMPT) !== JSON.stringify(BUILT_IN_LONG);
    return priceKey() !== before;
}

// The prices in use, every model in the setting's form: the Settings tab's prices editor shows them.
export function priceTable(): Record<string, PriceSetting> {
    const out: Record<string, PriceSetting> = {};
    for (const [model, p] of Object.entries(PRICES)) {
        const long = LONG_PROMPT[model];
        out[model] = long ? { ...toSetting(p), longPrompt: { over: long.over, ...toSetting(long.price) } } : toSetting(p);
    }
    return out;
}

// A setting with one figure of one model changed (`field`: "output", or "longPrompt.output" for Haiku 5.5's long
// prompts), keeping only the models whose prices differ from the built-in ones, so later price updates still reach
// the rest. Undefined when nothing differs: the setting can go.
export function withPrice(setting: unknown, model: string, field: string, value: number): Record<string, PriceSetting> | undefined {
    const table = priceTable();
    const key = modelKey(model);
    const entry: any = JSON.parse(JSON.stringify(table[key] ?? { input: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 }));
    const [a, b] = field.split('.');
    if (b) {
        if (!entry[a]) return changedOnly(setting);
        entry[a][b] = value;
    } else entry[a] = value;
    const own = setting && typeof setting === 'object' && !Array.isArray(setting) ? { ...(setting as Record<string, any>) } : {};
    for (const k of Object.keys(own)) if (modelKey(k) === key) delete own[k];
    own[key] = entry;
    return changedOnly(own);
}

// A setting without one model's own prices (back to the built-in ones).
export function withoutPrice(setting: unknown, model: string): Record<string, PriceSetting> | undefined {
    const own = setting && typeof setting === 'object' && !Array.isArray(setting) ? { ...(setting as Record<string, any>) } : {};
    for (const k of Object.keys(own)) if (modelKey(k) === modelKey(model)) delete own[k];
    return changedOnly(own);
}

function changedOnly(setting: unknown): Record<string, PriceSetting> | undefined {
    const builtIn = builtInPriceSetting();
    const out: Record<string, PriceSetting> = {};
    if (setting && typeof setting === 'object' && !Array.isArray(setting)) {
        for (const [k, v] of Object.entries(setting as Record<string, any>)) {
            // An entry the editor can't read (a figure missing, as VS Code merges it with the default) stays as written.
            if (!fromSetting(v)) {
                out[k] = v;
                continue;
            }
            const key = modelKey(k);
            if (JSON.stringify(v) !== JSON.stringify(builtIn[key])) out[key] = v;
        }
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

// Whether headroom.prices changes any price, for the Usage tab's wording.
export function customPrices(): boolean {
    return custom;
}

// The prices in use, as text: the scan cache keeps it, since each reply's cost is worked out when its file is read.
export function priceKey(): string {
    return JSON.stringify([PRICES, LONG_PROMPT]);
}

// A model id as the table spells it, whatever the provider's spelling: without a date, the "[1m]" suffix, Bedrock's
// region ("us.", "us-gov.") and "anthropic." prefix and version ("us.anthropic.claude-sonnet-5-5-20261101-v1:0"), or Vertex's
// "@20261101".
export function modelKey(model: string): string {
    return model
        .trim()
        .replace(/\[1m\]$/i, '')
        .replace(/^(?:[a-z]{2,6}(?:-[a-z]+)?\.)?anthropic\./i, '')
        .replace(/-v\d+(?::\d+)?$/i, '')
        .replace(/@\d{8}$/, '')
        .replace(/-\d{8}$/, '');
}

// The price of a request on `model` whose prompt (input, cache writes and cache reads) is `promptTokens` long; null
// for a model not in the table.
export function priceOf(model: string | null, promptTokens = 0): Price | null {
    if (!model) return null;
    const key = modelKey(model);
    const long = LONG_PROMPT[key];
    if (long && promptTokens > long.over) return long.price;
    return PRICES[key] ?? null;
}

// Dollars for a request's tokens at a price.
export function dollars(p: Price, input: number, output: number, write5m: number, write1h: number, read: number): number {
    return (input * p.input + output * p.output + write5m * p.write5m + write1h * p.write1h + read * p.read) / 1e6;
}

// A model's context window in tokens: 1M for every model in the table except Haiku 4.5 (200K), from the claude-api
// skill's model list (3 Nov 2026). Null for a model not in the table.
export function contextWindowOf(model: string | null): number | null {
    if (!model) return null;
    const key = modelKey(model);
    if (!PRICES[key]) return null;
    return key === 'claude-haiku-4-5' ? 200_000 : 1_000_000;
}

// A model's name as people say it: "claude-opus-5-5" is "Opus 5.5".
export function modelName(model: string): string {
    const m = /^claude-([a-z]+)-(\d+(?:-\d+)?)$/.exec(modelKey(model));
    if (!m) return model;
    return `${m[1].charAt(0).toUpperCase()}${m[1].slice(1)} ${m[2].replace('-', '.')}`;
}

// What each plan costs a month in US dollars, billed monthly (Anthropic's help center, checked on 2026-12-07). Prices
// differ by country and with yearly billing, so the headroom.planPrice setting overrides it.
export const PLAN_PRICES: Record<string, number> = {
    Pro: 20,
    'Max 5x': 100,
    'Max 20x': 200,
};
