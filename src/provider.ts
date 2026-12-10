// The cloud provider Claude Code runs through instead of an Anthropic sign-in: Amazon Bedrock, Google Vertex AI or
// Microsoft Foundry, chosen by an environment variable (CLAUDE_CODE_USE_BEDROCK=1 and so on; the names checked in
// Claude Code 2.1.340 on 2026-12-10). Such a setup has no Claude login, no plan, no usage limits and nothing for
// /usage to fetch: billing goes through the cloud account. Found on a work Mac on Bedrock, where the Accounts tab said
// "Not signed in" and offered to sign in. Doesn't import vscode, so the tests can run it.

const PROVIDERS: [string, string][] = [
    ['CLAUDE_CODE_USE_BEDROCK', 'Amazon Bedrock'],
    ['CLAUDE_CODE_USE_VERTEX', 'Google Vertex AI'],
    ['CLAUDE_CODE_USE_FOUNDRY', 'Microsoft Foundry'],
];

type Env = Record<string, unknown> | null | undefined;

// On as Claude Code counts it: "1", "true", "yes" or "on" (its isEnvTruthy); anything else is off.
function on(value: unknown): boolean {
    return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

// The provider's name, or null for Anthropic's own sign-in. `envs` in the order Claude Code takes them (its
// settings.json `env` first): for each variable the first place that sets it decides.
export function providerOf(envs: Env[]): string | null {
    for (const [name, provider] of PROVIDERS) {
        for (const env of envs) {
            const v = env && typeof env === 'object' ? env[name] : undefined;
            if (v === undefined || v === null || v === '') continue;
            if (on(v)) return provider;
            break;
        }
    }
    return null;
}

// The environment Claude Code runs with, in the order it takes it: the account's settings.json `env`, the panel's
// claudeCode.environmentVariables (`panelSetting`), then VS Code's own (`processEnv`).
export function claudeEnvs(settings: Record<string, any>, panelSetting: unknown, processEnv: Record<string, unknown>): Record<string, unknown>[] {
    const own = settings && settings.env && typeof settings.env === 'object' && !Array.isArray(settings.env) ? settings.env : {};
    return [own, envOfPanel(panelSetting), processEnv];
}

// claudeCode.environmentVariables ([{ name, value }]) as an object.
export function envOfPanel(setting: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    for (const e of Array.isArray(setting) ? setting : []) {
        if (e && typeof e.name === 'string' && typeof e.value === 'string') out[e.name] = e.value;
    }
    return out;
}
