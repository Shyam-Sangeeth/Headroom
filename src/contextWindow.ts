// The context window Claude Code measures a conversation against, as /context shows it ("62.3k / 500.0k tokens").
// It's the model's own window unless Claude Code's auto-compact window is set lower: the CLAUDE_CODE_AUTO_COMPACT_WINDOW
// environment variable, or the autoCompactWindow setting (per model under modelSettings, else top-level). Read in
// Claude Code 2.1.340 on 2026-12-10, after a Mac with the variable at 500k showed 6% in Headroom and 12% in /context.
// Doesn't import vscode, so the tests can run it.
import { contextWindowOf, modelKey } from './prices';
import { claudeEnvs } from './provider';

export const COMPACT_WINDOW_VAR = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';

// Claude Code ignores a window below this ("at least 100000").
const MIN_WINDOW = 100_000;

// Where the window can be set, in the order Claude Code takes them. `env`: the variable's value from each place it can
// come from, the first set one wins (Claude Code's settings.json `env`, then the panel's claudeCode.environmentVariables,
// then VS Code's own environment). `settings`: the active account's settings.json.
export interface WindowSources {
    env: (string | undefined | null)[];
    settings: Record<string, any>;
}

// "500k", "1m", "200000" or 200000 in tokens; null for "auto", nothing, or a size Claude Code wouldn't take.
export function parseWindow(value: unknown): number | null {
    let n: number;
    if (typeof value === 'number') n = value;
    else if (typeof value === 'string') {
        const m = /^\s*(\d+(?:\.\d+)?)\s*([km]?)\s*$/i.exec(value);
        if (!m) return null;
        n = Number(m[1]) * (m[2].toLowerCase() === 'k' ? 1_000 : m[2].toLowerCase() === 'm' ? 1_000_000 : 1);
    } else return null;
    return Number.isFinite(n) && n >= MIN_WINDOW ? Math.round(n) : null;
}

// The same model whatever the spelling: dated ids, a "[1m]" suffix, Bedrock's and Vertex's ids (modelKey).
function sameModel(a: string, b: string): boolean {
    return modelKey(a.toLowerCase()) === modelKey(b.toLowerCase());
}

// The auto-compact window set for `model`, or null when it's left to "auto".
export function compactWindowSet(model: string | null, s: WindowSources): number | null {
    // The first place that sets the variable decides. "auto" means the model's window; a value Claude Code wouldn't
    // take (a typo, under 100000) counts as not set, so the settings below still apply.
    for (const v of s.env) {
        if (v === undefined || v === null || v === '') continue;
        if (String(v).trim().toLowerCase() === 'auto') return null;
        const n = parseWindow(v);
        if (n !== null) return n;
        break;
    }
    const perModel = s.settings?.modelSettings;
    if (model && perModel && typeof perModel === 'object') {
        for (const [key, value] of Object.entries(perModel)) {
            if (sameModel(key, model) && value && typeof value === 'object' && 'autoCompactWindow' in value) {
                const v = (value as any).autoCompactWindow;
                if (String(v).trim().toLowerCase() === 'auto') return null; // this model's own window, not the top-level one
                const n = parseWindow(v);
                if (n !== null) return n;
            }
        }
    }
    return parseWindow(s.settings?.autoCompactWindow);
}

// The window of each conversation, by its own account (SessionFile.accountId; the active account's when it names
// none). `accounts`: id, folder and whether it's active; `settingsOf`: a folder's settings.json; `panelSetting` and
// `processEnv` as claudeEnvs. Each account's settings are read once.
export function windowsByAccount(
    accounts: { id: string; folder: string; active: boolean }[],
    settingsOf: (folder: string) => Record<string, any>,
    panelSetting: unknown,
    processEnv: Record<string, unknown>,
): (model: string | null, file: { accountId?: string | null }) => number | null {
    const active = accounts.find((a) => a.active);
    const byAccount = new Map<string, WindowSources>();
    const sourcesOf = (id: string | null | undefined): WindowSources => {
        const account = accounts.find((a) => a.id === id) ?? active;
        const key = account?.id ?? '';
        let sources = byAccount.get(key);
        if (!sources) {
            const settings = account ? settingsOf(account.folder) : {};
            sources = { env: claudeEnvs(settings, panelSetting, processEnv).map((e) => e[COMPACT_WINDOW_VAR] as string | undefined), settings };
            byAccount.set(key, sources);
        }
        return sources;
    };
    return (model, file) => windowFor(model, sourcesOf(file.accountId));
}

// What /context divides by: the set window, but never more than the model's own. Null when neither is known.
export function windowFor(model: string | null, s: WindowSources): number | null {
    const max = contextWindowOf(model);
    const set = compactWindowSet(model, s);
    if (set === null) return max;
    return max === null ? set : Math.min(set, max);
}
