// Toxic-MD-style owner update notification — ported from Toxic-MD's
// lib/updateChecker.js and adapted to MaloneX.
//
// Workflow (identical to Toxic-MD): 30 s after WhatsApp connects, bot.js calls
// maybeSendTestUpdateAlert() first (fires only when the owner armed the test
// flag file) and then notifyOwnerOfUpdate(). The real check compares
// package.json against the latest GitHub release of the MaloneX repository and
// messages the bot owner an "UPDATE AVAILABLE" card with release notes.
// Dedupe is per version + calendar day (Africa/Nairobi), stored in
// data/updateNotified.json — file-based by design (Toxic-MD's own fallback
// path): data/ is on the updater's protected skip-list, so updates never
// clobber it and no database coupling is introduced.
//
// Nothing here requires credentials, and no deployment internals are exposed
// in any message. A failed GitHub probe is silent (checked:false) — the bot
// never claims an update exists when it could not actually verify one.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import axios from 'axios';
import { cmpVer } from './updateCheck.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = (process.env.GITHUB_REPO || 'brianmalone63/MaloneX-')
    .replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '');
const notifiedFile = path.join(__dirname, '..', 'data', 'updateNotified.json');
const testFlagFile = path.join(__dirname, '..', 'data', 'testUpdateAlert.json');

function readCurrentVersion() {
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
        return String(pkg.version || '0.0.0');
    } catch {
        return '0.0.0';
    }
}

// Toxic-MD checks once per calendar day in the owner's timezone (EAT — the
// bot's home region); the same convention is kept here.
function todayEAT() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
}

function getBotJid(client) {
    const rawBot = client.user?.id || '';
    const decodedBot = client.decodeJid ? client.decodeJid(rawBot) : rawBot;
    if (!decodedBot) return '';
    return decodedBot.includes(':') ? decodedBot.split(':')[0] + '@s.whatsapp.net' : decodedBot;
}

// Latest GitHub release of the MaloneX repository: tag, notes, URL.
export async function checkForUpdate() {
    const current = readCurrentVersion();
    const res = await axios.get(`https://api.github.com/repos/${REPO}/releases/latest`, {
        timeout: 20000,
        headers: { 'User-Agent': 'MaloneX', Accept: 'application/vnd.github+json' }
    });
    const data = res.data || {};
    const latest = String(data.tag_name || '').replace(/^v/i, '');
    const notes = String(data.body || '').trim();
    return {
        current,
        latest,
        notes,
        url: data.html_url || `https://github.com/${REPO}/releases`,
        publishedAt: data.published_at || '',
        updateAvailable: latest ? cmpVer(latest, current) > 0 : false,
        isLatestVersion: latest ? cmpVer(latest, current) <= 0 : true
    };
}

export function updateSteps() {
    return [
        'Run .update in the bot chat — it syncs the latest code and restarts safely',
        'Or download the latest version from github.com/' + REPO,
        'Keep your session, auth and database folders when replacing files manually',
        'Run npm install if package.json changed, then start the bot'
    ];
}

// MaloneX-branded card, consistent with the updater's report cards.
function buildUpdateMessage(info) {
    const lines = [
        `*🚀 MALONEX · UPDATE AVAILABLE*`,
        `─────────────────────`,
        `A new MaloneX version is out: *${info.latest}*`,
        `You are on *${info.current}*.`
    ];
    if (info.notes) {
        lines.push(``, `*What's new:*`,
            info.notes.slice(0, 1200).split('\n').map((l) => `│ ${l}`).join('\n'));
    }
    lines.push(``, `*How to update:*`,
        updateSteps().map((s, i) => `${i + 1}. ${s}`).join('\n'),
        ``,
        `Release page: ${info.url}`,
        `─────────────────────`,
        `👑 *MaloneX* · Always Up To Date`);
    return lines.join('\n');
}

function readNotified() {
    try { return JSON.parse(fs.readFileSync(notifiedFile, 'utf8')); } catch { return {}; }
}

function writeNotified(obj) {
    try {
        fs.mkdirSync(path.dirname(notifiedFile), { recursive: true });
        fs.writeFileSync(notifiedFile, JSON.stringify(obj));
    } catch {}
}

// Owner notification on connect. Returns what happened; never throws.
export async function notifyOwnerOfUpdate(client) {
    let info;
    try {
        info = await checkForUpdate();
    } catch {
        return { checked: false };
    }
    if (!info.updateAvailable) return { checked: true, updateAvailable: false, isLatestVersion: true };
    const today = todayEAT();
    const notified = readNotified();
    if (notified.latest === info.latest && notified.date === today) {
        return { checked: true, updateAvailable: true, alreadyNotified: true };
    }
    const botJid = getBotJid(client);
    if (!botJid) return { checked: true, updateAvailable: true };
    try {
        await client.sendMessage(botJid, { text: buildUpdateMessage(info) });
    } catch {
        return { checked: true, updateAvailable: true, notified: false };
    }
    writeNotified({ latest: info.latest, date: today });
    return { checked: true, updateAvailable: true, notified: true };
}

// Test path (Toxic-MD parity): when the owner creates data/testUpdateAlert.json
// containing {"armed":true}, the next connect sends a synthetic UPDATE card
// built from the current version +1 patch — a safe way to verify the
// notification pipeline without a real release. The flag is consumed on read.
export async function maybeSendTestUpdateAlert(client) {
    let armed = false;
    try { armed = !!JSON.parse(fs.readFileSync(testFlagFile, 'utf8')).armed; } catch { armed = false; }
    if (!armed) return { sent: false };
    try { fs.unlinkSync(testFlagFile); } catch {}
    const current = readCurrentVersion();
    let notes = '';
    let url = `https://github.com/${REPO}/releases`;
    try {
        const live = await checkForUpdate();
        notes = live.notes || '';
        url = live.url || url;
    } catch {}
    const parts = String(current || '0.0.0').split('.').map((x) => parseInt(x, 10) || 0);
    while (parts.length < 3) parts.push(0);
    parts[2] += 1;
    const info = { current, latest: parts.join('.'), notes, url, updateAvailable: true };
    const botJid = getBotJid(client);
    if (!botJid) return { sent: false };
    await client.sendMessage(botJid, { text: buildUpdateMessage(info) });
    return { sent: true, current, latest: info.latest };
}
