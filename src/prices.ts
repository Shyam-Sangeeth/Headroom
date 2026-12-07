// Claude API list prices, for what a request would cost on the API, and for weighting each reply in the estimates.
// Plans don't charge per token: these only put a price on use. Update them (and PRICES_AS_OF) when Anthropic changes
// its prices; the Usage tab shows the date.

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
const PRICES: Record<string, Price> = {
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
const LONG_PROMPT: Record<string, { over: number; price: Price }> = {
    'claude-haiku-5-5': { over: 100_000, price: price(0.5, 2.5, 0.05) },
};

// For a model not in the table: Opus 5.5's prices, so the estimates still weigh its replies sensibly. Its cost isn't
// shown as a price.
export const FALLBACK_PRICE = PRICES['claude-opus-5-5'];

export function modelKey(model: string): string {
    return model.replace(/-\d{8}$/, '');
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
