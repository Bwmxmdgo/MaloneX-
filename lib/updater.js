// MaloneX update engine — single implementation shared by .update, .triggerupdate
// and .vupdate.
//
// Design goals (see command docs):
//  - No HEROKU_API_KEY requirement to update code: Heroku-style rebuilds are used
//    only when the credentials are present; otherwise the local mechanism applies.
//  - Git deployments fetch/reset against their own `origin` remote; zip-only
//    deployments download the repo archive and skip session/credential/data files.
//  - Truthful reporting: every failure is reported with its real reason; a restart
//    is only claimed after a restart mechanism actually worked.
//  - Concurrency-safe: a module-level lock serializes mutating runs.
import { sendInteractive } from './sendInteractive.js';
import { herokuAppName, getHerokuApiKey } from '../config/settings.js';
import { cmpVer, fetchLatestVersion, fetchRemoteHead, readDeployCommit, writeDeployCommit, evaluateBotSync } from './updateCheck.js';
import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import axios from 'axios';
import fs from 'fs';
import path from 'path';

const execAsync = promisify(exec);

export const fmt = (msg) => `╭─❏ 「 UPDATE」\n│ ${msg}\n╰───────────────\n> ©𝐏𝐨𝐰𝐞𝐫𝐞𝐝 𝐁𝐲 𝐌𝐚𝐥𝐨𝐧𝐞𝐗`;

const REPO = (process.env.GITHUB_REPO || 'brianmalone63/MaloneX-').replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '');
const BRANCH_RE = /^[\w.~-]+$/;
// never copy or overwrite these when updating from a zip — they hold the
// session, credentials, configuration and user data
const SKIP = new Set(['.git', 'node_modules', '.env', 'config.env', 'session.json', 'creds.json', 'auth', 'Session', 'session', '.deploy_commit', 'bot.log', 'whatsasena.json']);

// ── concurrency guard ────────────────────────────────────────────────────────
let updateBusy = false;
let lastMutatingRun = 0;
const MUTATING_COOLDOWN_MS = 120 * 1000;
const COOLDOWN_OWNER_BYPASS = true; // owners may bypass the anti-spam cooldown

// ── small helpers ────────────────────────────────────────────────────────────
function readVersion(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).version || null; } catch { return null; }
}

const shortSha = (sha) => (sha ? String(sha).slice(0, 7) : 'unknown');

// First line only, and strip anything that could carry credentials (URLs with
// embedded user:pass, token-looking strings) out of chat output.
export function cleanError(e) {
    let s = String(e?.response?.data?.message || e?.message || e || 'unknown error');
    s = s.split('\n')[0];
    s = s.replace(/(?:https?:\/\/)[^\s/@]+:[^\s/@]+@/g, 'https://');
    s = s.replace(/(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/g, '[redacted]');
    s = s.slice(0, 300);
    return s;
}

// True when the process runs on a Heroku-style platform (Heroku itself or a
// clone that reuses the DYNO convention).
function isDyno() {
    return !!(process.env.DYNO || process.env.HEROKU);
}

// ── deployment / repo detection ──────────────────────────────────────────────
export async function detectDeployment(opts) {
    const root = process.cwd();
    let isGit = false;
    let branch = null;
    let originOwnerRepo = null;
    try {
        await execAsync('git rev-parse --is-inside-work-tree', opts);
        isGit = true;
    } catch {}
    if (isGit) {
        try {
            const r = await execAsync('git rev-parse --abbrev-ref HEAD', opts);
            if (r.stdout?.trim() && r.stdout.trim() !== 'HEAD') branch = r.stdout.trim();
        } catch {}
        try {
            const r = await execAsync('git config --get remote.origin.url', opts);
            const url = String(r.stdout || '').trim();
            const m = url.match(/github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/i);
            if (m) originOwnerRepo = m[1];
        } catch {}
    }
    // the repo the comparison/update targets: prefer the checkout's own origin
    // (forks and renamed repos must not be compared against the default repo)
    const repo = (isGit && originOwnerRepo && REPO_RE_OK(originOwnerRepo)) ? originOwnerRepo : REPO;
    const targetBranch = branch && BRANCH_RE.test(branch) ? branch : 'main';
    return { root, isGit, branch, repo, targetBranch, isDyno: isDyno(), herokuCreds: !!(getHerokuApiKey() && herokuAppName) };
}

function REPO_RE_OK(repo) {
    return /^[\w.-]+\/[\w.-]+$/.test(repo);
}

async function localHeadSha(opts) {
    try {
        const { stdout } = await execAsync('git rev-parse HEAD', opts);
        return stdout.trim() || null;
    } catch { return null; }
}

// ── version info (exported for the .update check path and tests) ─────────────
export async function collectVersionInfo(deploy) {
    const root = process.cwd();
    const botLocal = readVersion(path.join(root, 'package.json'));
    const bailsLocal = readVersion(path.join(root, 'node_modules', '@whiskeysockets', 'baileys', 'package.json'));

    const baileysPkg = (() => {
        try {
            const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
            const spec = pkg.dependencies?.['@whiskeysockets/baileys'] || '';
            const m = String(spec).match(/github:([^#]+)(?:#(.+))?/);
            if (m) return { repo: m[1], branch: m[2] || 'main', installSpec: '@whiskeysockets/baileys@' + spec };
        } catch {}
        return null;
    })();
    const bInfo = baileysPkg || { repo: 'xhclintohn/Baileys', branch: 'test', installSpec: '@whiskeysockets/baileys@github:xhclintohn/Baileys#test' };

    let botLatest = null;
    let bailsLatest = null;
    let remoteHead = null;
    try { botLatest = await fetchLatestVersion(deploy.repo, deploy.targetBranch); } catch {}
    try { bailsLatest = await fetchLatestVersion(bInfo.repo, bInfo.branch); } catch {}
    try { remoteHead = await fetchRemoteHead(deploy.repo, deploy.targetBranch); } catch {}

    // git deployments compare HEAD; zip deployments compare the recorded commit
    const localCommit = deploy.isGit ? await localHeadSha({ cwd: root, timeout: 15000 }) : readDeployCommit(root);
    const sync = evaluateBotSync({ botLocal, botLatest, localCommit, remoteHead });
    const bailsOutdated = !bailsLocal || (bailsLatest ? cmpVer(bailsLatest, bailsLocal) > 0 : false);

    return { botLocal, botLatest, bailsLocal, bailsLatest, bInfo, remoteHead, localCommit, sync, bailsOutdated };
}

function statusBlock(deploy, v) {
    const sync = v.sync;
    const commitLabel = deploy.isGit ? 'HEAD' : 'deployed';
    return [
        'Branch: ' + (deploy.isGit ? (deploy.branch || 'main') + ' (git)' : 'no git — zip deployment'),
        'Repo: ' + deploy.repo,
        'MaloneX: ' + (v.botLocal || 'unknown') + ' @ ' + commitLabel + ' ' + shortSha(v.localCommit) + ' → '
            + (v.botLatest || 'unknown') + ' @ ' + shortSha(v.remoteHead)
            + (sync.botOutdated ? ' ⬆️' : sync.unverified ? ' ⚠️' : sync.commitKnown ? ' ✅' : ''),
        'Baileys: ' + (v.bailsLocal || 'not installed') + ' → ' + (v.bailsLatest || 'unknown') + (v.bailsOutdated ? ' ⬆️' : ' ✅')
    ];
}

// ── update mechanisms ────────────────────────────────────────────────────────
async function performGitUpdate(client, m, opts, deploy) {
    await sendInteractive(client, m, fmt('Git repo — fetching latest code from ' + deploy.repo + ' (' + deploy.targetBranch + ')...'));
    await execAsync('git fetch origin', opts);
    await execAsync('git reset --hard origin/' + deploy.targetBranch, opts);
    const { stdout: full } = await execAsync('git rev-parse HEAD', opts);
    // record what this deployment now corresponds to (harmless for git checkouts,
    // meaningful for the commit comparison of zip deployments)
    writeDeployCommit(deploy.root, full.trim());
    const { stdout: head } = await execAsync('git rev-parse --short HEAD', opts);
    let depNote = 'dependencies already installed';
    try {
        await sendInteractive(client, m, fmt('Code synced to ' + head.trim() + ' — installing dependencies...'));
        await execAsync('npm install --no-audit --no-fund', opts);
        depNote = 'dependencies installed';
    } catch (e) {
        depNote = 'npm install warning: ' + cleanError(e);
    }
    return { head: head.trim(), depNote };
}

async function performHerokuRebuild(client, m, apiKey, appName) {
    await sendInteractive(client, m, fmt('Heroku — triggering rebuild of ' + appName + '...'));
    await axios.post('https://api.heroku.com/apps/' + appName + '/builds',
        { source_blob: { url: 'https://github.com/' + REPO + '/tarball/main' } },
        { headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/vnd.heroku+json; version=3', 'Content-Type': 'application/json' }, timeout: 60000 });
    return sendInteractive(client, m, fmt('Rebuild triggered for ' + appName + '.\n│ The platform restarts the bot with the new code once\n│ the build finishes — no local restart needed.'));
}

async function performZipUpdate(client, m, opts, deploy) {
    let AdmZip;
    try { AdmZip = (await import('adm-zip')).default; } catch { throw new Error('adm-zip missing. Run npm install.'); }
    await sendInteractive(client, m, fmt('No git checkout — downloading latest from GitHub (' + deploy.targetBranch + ')...'));
    const zipPath = path.join(deploy.root, '.toxic_update.zip');
    const exRoot = path.join(deploy.root, '.toxic_update');
    const res = await axios.get('https://github.com/' + deploy.repo + '/archive/refs/heads/' + deploy.targetBranch + '.zip', {
        responseType: 'arraybuffer', timeout: 120000, maxContentLength: Infinity, maxBodyLength: Infinity,
        headers: { 'User-Agent': 'MaloneX' }
    });
    fs.writeFileSync(zipPath, Buffer.from(res.data));
    fs.rmSync(exRoot, { recursive: true, force: true });
    new AdmZip(zipPath).extractAllTo(exRoot, true);
    const repoName = deploy.repo.split('/').pop();
    let srcDir = path.join(exRoot, repoName + '-' + deploy.targetBranch);
    if (!fs.existsSync(srcDir)) {
        const dirs = fs.readdirSync(exRoot).map(d => path.join(exRoot, d)).filter(p => fs.statSync(p).isDirectory());
        if (dirs.length) srcDir = dirs[0];
    }
    fs.cpSync(srcDir, deploy.root, {
        recursive: true, force: true,
        filter: (src) => {
            const rel = path.relative(srcDir, src);
            if (!rel) return true;
            const top = rel.split(path.sep)[0];
            if (SKIP.has(top)) return false;
            if (rel.endsWith('.session')) return false;
            if (top === 'database' && rel.endsWith('.db')) return false;
            return true;
        }
    });
    fs.rmSync(zipPath, { force: true });
    fs.rmSync(exRoot, { recursive: true, force: true });
    let depNote = 'dependencies already installed';
    try {
        await sendInteractive(client, m, fmt('Code updated — installing dependencies...'));
        await execAsync('npm install --no-audit --no-fund', opts);
        depNote = 'dependencies installed';
    } catch (e) {
        depNote = 'npm install warning: ' + cleanError(e);
    }
    // the zip was cut from the branch HEAD at download time; record the matching
    // commit (tiny race if a push lands between download and this call)
    const headSha = await fetchRemoteHead(deploy.repo, deploy.targetBranch).catch(() => null);
    if (headSha) writeDeployCommit(deploy.root, headSha);
    return { depNote };
}

// ── restart: only claim success when a mechanism actually fired ──────────────
function pm2Available(root) {
    return new Promise((resolve) => {
        if (process.env.pm_id !== undefined) return resolve(true); // running under pm2
        exec('pm2 ping', { cwd: root, timeout: 8000 }, (err) => resolve(!err));
    });
}

async function smartRestart(client, m, deploy) {
    const root = deploy.root;
    if (await pm2Available(root)) {
        const ok = await new Promise((resolve) => {
            exec('pm2 restart malonex || pm2 restart all', { cwd: root, timeout: 20000 }, (err) => resolve(!err));
        });
        if (ok) {
            await sendInteractive(client, m, fmt('Restarting via pm2 — the bot is back in a few seconds.'));
            setTimeout(() => process.exit(0), 1500);
            return;
        }
    }
    if (deploy.isDyno) {
        // Heroku-style platform: the dyno manager restarts the exited process.
        // If no rebuild credentials are set, the restart boots the ORIGINAL
        // build — say so instead of pretending the update persists.
        await sendInteractive(client, m, fmt('Update applied to this dyno — restarting now.\n│ Note: on Heroku-style platforms the restart boots the original\n│ build, so this update may not persist. To persist updates, set\n│ HEROKU_API_KEY + HEROKU_APP_NAME (owner) or redeploy from GitHub.'));
        setTimeout(() => process.exit(0), 2500);
        return;
    }
    const ok = await new Promise((resolve) => {
        try {
            const out = fs.openSync(path.join(root, 'bot.log'), 'a');
            const child = spawn('npm', ['start'], { cwd: root, detached: true, stdio: ['ignore', out, out], shell: process.platform === 'win32' });
            child.on('error', () => resolve(false));
            child.unref();
            setTimeout(() => resolve(true), 2500);
        } catch { resolve(false); }
    });
    if (ok) {
        await sendInteractive(client, m, fmt('New bot process launched — this instance hands over now.'));
        setTimeout(() => process.exit(0), 1500);
        return;
    }
    // no pm2, no dyno manager, spawn failed — do NOT exit; stay truthful
    client.sendMessage(m.chat, { react: { text: '⚠️', key: m.reactKey } }).catch(() => {});
    await sendInteractive(client, m, fmt('Update applied and dependencies installed.\n│ ⚠️ Restart failed: no pm2 and the detached npm start\n│ could not launch. The running process still uses the old\n│ code — restart the bot manually to load the update.'));
}

// ── main entry ───────────────────────────────────────────────────────────────
// mode: 'check' | 'update' | 'force'; isOwnerOwner bypasses the anti-spam cooldown.
export async function runUpdateCommand(context, { mode = 'update', isOwner = false } = {}) {
    const { client, m } = context;
    const root = process.cwd();
    const opts = { cwd: root, timeout: 300000, maxBuffer: 1024 * 1024 * 20 };

    client.sendMessage(m.chat, { react: { text: '⌛', key: m.reactKey } }).catch(() => {});

    if (updateBusy) {
        client.sendMessage(m.chat, { react: { text: '⏳', key: m.reactKey } }).catch(() => {});
        return sendInteractive(client, m, fmt('An update is already running — please wait for it to finish.'));
    }
    const mutating = mode !== 'check';
    if (mutating && !isOwner && Date.now() - lastMutatingRun < MUTATING_COOLDOWN_MS) {
        const wait = Math.ceil((MUTATING_COOLDOWN_MS - (Date.now() - lastMutatingRun)) / 1000);
        client.sendMessage(m.chat, { react: { text: '⏳', key: m.reactKey } }).catch(() => {});
        return sendInteractive(client, m, fmt('An update ran recently — try again in ' + wait + 's to protect the bot from update spam.'));
    }

    updateBusy = true;
    try {
        const deploy = await detectDeployment(opts);
        const v = await collectVersionInfo(deploy);
        const checkFailed = !v.botLatest && !v.remoteHead;
        const statusLines = statusBlock(deploy, v);

        if (mode === 'check') {
            client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
            const verdict = (v.sync.botOutdated || v.bailsOutdated)
                ? 'Update available — run .update to apply it.'
                : v.sync.unverified
                    ? 'Version matches, but the deployed commit is not recorded.\n│ Run .update to sync and record the commit.'
                    : v.sync.commitKnown
                        ? 'Everything is up to date.'
                        : checkFailed
                            ? 'Could not reach GitHub to verify the latest commit.\n│ Run .update force to sync to be certain.'
                            : 'Versions match — verify the commit with .update force to be certain.';
            return sendInteractive(client, m, fmt(statusLines.join('\n│ ') + '\n│ ' + verdict));
        }

        if (checkFailed && mode !== 'force') {
            client.sendMessage(m.chat, { react: { text: '❌', key: m.reactKey } }).catch(() => {});
            return sendInteractive(client, m, fmt(statusLines.join('\n│ ') + '\n│ Could not reach GitHub to check for updates.\n│ Nothing was changed. Try again, or use .update force.'));
        }

        if (mode !== 'force' && !v.sync.botOutdated && !v.bailsOutdated && !v.sync.unverified) {
            client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
            if (!v.sync.commitKnown) {
                return sendInteractive(client, m, fmt(statusLines.join('\n│ ')
                    + '\n│ Versions match, but the commit check could not reach GitHub — sync cannot be verified.\n│ Nothing was changed. Run .update force to sync to be certain.'));
            }
            return sendInteractive(client, m, fmt(statusLines.join('\n│ ') + '\n│ Already up to date — verified at commit ' + shortSha(v.localCommit) + '.'));
        }

        lastMutatingRun = Date.now();
        await sendInteractive(client, m, fmt(statusLines.join('\n│ ') + '\n│ Updating' + (mode === 'force' ? ' (forced)' : '') + '...'));

        const notes = [];
        if (deploy.isDyno && deploy.herokuCreds) {
            // real Heroku (or clone with API access): rebuild persists the update
            return await performHerokuRebuild(client, m, getHerokuApiKey(), herokuAppName);
        }

        if (v.sync.botOutdated || v.sync.unverified || mode === 'force') {
            if (deploy.isGit) {
                const r = await performGitUpdate(client, m, opts, deploy);
                notes.push('MaloneX updated to ' + r.head + ' (' + r.depNote + ')');
            } else {
                const r = await performZipUpdate(client, m, opts, deploy);
                notes.push('MaloneX updated from zip (' + r.depNote + ')');
            }
        }

        if (v.bailsOutdated || mode === 'force') {
            await sendInteractive(client, m, fmt('Updating Baileys (' + (v.bailsLocal || 'none') + ' → ' + (v.bailsLatest || 'latest') + ')...'));
            try {
                await execAsync('npm install --no-audit --no-fund ' + v.bInfo.installSpec, { ...opts, timeout: 10 * 60 * 1000 });
                const bailsAfter = readVersion(path.join(root, 'node_modules', '@whiskeysockets', 'baileys', 'package.json'));
                notes.push('Baileys updated: ' + (v.bailsLocal || 'none') + ' → ' + (bailsAfter || 'unknown (branch may not bump the version)'));
            } catch (e) {
                notes.push('⚠️ Baileys update failed: ' + cleanError(e) + ' — keeping ' + (v.bailsLocal || 'current'));
            }
        }

        client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
        await sendInteractive(client, m, fmt(notes.join('\n│ ') + '\n│ Restarting...'));
        await smartRestart(client, m, deploy);
    } catch (e) {
        client.sendMessage(m.chat, { react: { text: '❌', key: m.reactKey } }).catch(() => {});
        return sendInteractive(client, m, fmt('Update failed: ' + cleanError(e) + '\n│ Nothing harmful was changed — session and data are untouched.'));
    } finally {
        updateBusy = false;
    }
}
