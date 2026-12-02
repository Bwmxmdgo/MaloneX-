// MaloneX design system — the single source of truth for response formatting.
//
// Every redesigned command composes its reply through these helpers so the bot
// speaks one visual language (see the official mockup):
//   • deep panels headed "ICON MALONEX · MODULE"
//   • short rules, bold labels, "label: value" rows, one functional icon max
//   • WhatsApp blockquotes (grey text) for hints and examples
//   • "👑 MaloneX · <tagline> · <time>" footers
// Do NOT reintroduce per-plugin box art (╭─❏ walls), fancy-font command walls
// or second formatting systems. If a helper is missing, add it HERE.
import fs from 'fs';
import path from 'path';
import { DateTime } from 'luxon';

export const BRAND = Object.freeze({
    name: 'MaloneX',
    upper: 'MALONEX',
    tagline: 'More Than a Bot',
    taglines: {
        ping: 'Fast. Stable. Powerful.',
        downloader: 'Downloads. Delivered.',
        owner: 'Always Here For You',
        settings: 'Your Bot, Your Rules',
        menu: 'Fast · Powerful · Reliable',
        update: 'Always Up To Date'
    },
    repo: 'https://github.com/brianmalone63/MaloneX-'
});

const ICONS = Object.freeze({
    menu: '👑', ping: '⚡', settings: '⚙️', downloader: '⬇️', owner: '👑',
    group: '👥', ai: '🧠', tools: '🛠️', privacy: '🛡️', heroku: '☁️',
    dev: '🧑‍💻', update: '🚀', warn: '⚠️', error: '❌', ok: '✅', info: 'ℹ️'
});
export const ICON = ICONS;

// Version lives in package.json; cached so commands never re-read the file.
let _version;
export function version() {
    if (_version) return _version;
    try {
        _version = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')).version || '1.0.0';
    } catch {
        _version = '1.0.0';
    }
    return _version;
}

const RULE = '─────────────────────';
const time = () => DateTime.now().setZone('Africa/Nairobi').toLocaleString(DateTime.TIME_SIMPLE);

export function timeGreeting(hour = DateTime.now().setZone('Africa/Nairobi').hour) {
    if (hour >= 5 && hour < 12) return 'Good morning';
    if (hour >= 12 && hour < 17) return 'Good afternoon';
    if (hour < 21) return 'Good evening';
    return 'Good night';
}

// ── primitives ──────────────────────────────────────────────────────────────
export const rule = () => RULE;

// "⚡ MALONEX · PING"
export function title(module, icon) {
    const ic = icon || ICONS[String(module || '').toLowerCase()] || '';
    return `*${ic ? ic + ' ' : ''}${BRAND.upper} · ${String(module || '').toUpperCase()}*`;
}

// "▸ PERFORMANCE"
export const section = (name) => `*▸ ${String(name).toUpperCase()}*`;

// "▸ APK & Apps (5)" — preserves the label's own case (mockup group rows).
export const sectionRaw = (label) => `*▸ ${String(label)}*`;

// "⏱ Uptime: 2d 14h" — one functional icon, bold label, plain value.
export const row = (label, value, icon = '') => `${icon ? icon + ' ' : ''}*${label}:* ${String(value)}`;

// Grey blockquote line — WhatsApp renders these muted; use for hints/examples.
export const note = (text) => `> ${text}`;

// " > .play <song name>" — command example line.
export const example = (prefix, cmd, args = '') => `> \`${prefix}${cmd}${args ? ' ' + args : ''}\``;

// ── status indicators ───────────────────────────────────────────────────────
export const onOff = (v) => (v === true || v === 'true' || v === 1 ? '✅ ON' : '❌ OFF');

export function statusText(v, { on = 'ON', off = 'OFF' } = {}) {
    if (v === true || v === 'true' || v === 1) return `✅ ${on}`;
    if (v === false || v === 'false' || v === 0 || v == null) return `❌ ${off}`;
    return `⚙️ ${String(v)}`;
}

// ── footers ─────────────────────────────────────────────────────────────────
// "👑 MaloneX · Fast. Stable. Powerful. · 22:19"
export function footer(tagline, { withTime = true } = {}) {
    const parts = [`👑 *${BRAND.name}*`];
    if (tagline) parts.push(String(tagline));
    if (withTime) parts.push(time());
    return parts.join(' · ');
}

// ── card shells ─────────────────────────────────────────────────────────────
// Full panel: title, rule, body lines, rule, footer.
export function card({ module, icon, body, tagline, withTime = true }) {
    return [title(module, icon), RULE, ...(Array.isArray(body) ? body : [body]), RULE, footer(tagline, { withTime })].join('\n');
}

export function errorCard(module, message, { hint } = {}) {
    const body = [`*❌ FAILED*`, '', String(message)];
    if (hint) body.push('', note(hint));
    return card({ module, icon: ICONS.error, body, tagline: '' });
}

export function okCard(module, message) {
    return card({ module, icon: ICONS.ok, body: [`*✅ DONE*`, '', String(message)], tagline: '' });
}

// ── menu composition ────────────────────────────────────────────────────────
// Welcome head used by every menu variant: greeting, identity, session facts.
export function menuHead({ senderName, prefix, mode, totalCommands }) {
    return [
        `Hello, *${senderName}* — ${timeGreeting().toLowerCase()}.`,
        '',
        row('Bot', `${BRAND.name} v${version()}`, '🤖'),
        row('Prefix', prefix || '.', '⌨️'),
        row('Mode', mode || 'public', '📡'),
        row('Commands', String(totalCommands), '📦')
    ];
}

// Command list body for one category: "cmd — description" or bare names.
export function commandList(commands, { perLine = 1, descriptions = null } = {}) {
    if (perLine === 1) {
        return commands.map(c => `• ${descriptions?.[c] ? `*${c}* — ${descriptions[c]}` : `*${c}*`}`);
    }
    const out = [];
    for (let i = 0; i < commands.length; i += perLine) {
        out.push(`• ` + commands.slice(i, i + perLine).map(c => `*${c}*`).join('  '));
    }
    return out;
}
