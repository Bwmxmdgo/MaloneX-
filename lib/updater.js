// MaloneX update engine — single implementation shared by .update, .triggerupdate
// and .vupdate.
//
// Lifecycle: detect hosting → check latest → report ONE clean status → apply the
// update only where it can actually persist → install dependencies reliably →
// restart safely → WhatsApp reconnects automatically → verify → report the real
// outcome.
//
// Hosting reality (the rule this engine follows):
//  - Platforms that build the app from GitHub (Railway, Heroku-style panels,
//    Render, Fly, Koyeb...) wipe everything inside the running container on the
//    next restart. Editing code in there can NOT permanently update the app, so
//    on those platforms the engine never edits code and never claims an
//    in-container update succeeded. The supported mechanism is the platform's
//    own redeploy from GitHub (automatic for push-connected apps); .update
//    reports the sync status and says exactly that, in one clean card.
//  - On a persistent checkout (own server / panel disk) the engine updates in
//    place: fetch/reset, dependencies, restart — and the reconnect handler
//    verifies what is actually running and reports it to the owner.
//  - Baileys is never bumped behind the user's back: npm install aligns with
//    the version pinned and tested in MaloneX's package.json; .updatebails
//    (owner-only) handles explicit library updates.
//  - A pending-update marker (.update_pending) records the expected commit
//    before restarting; after reconnect the REAL outcome is reported.
//  - Truthful reporting: every failure is reported with a short real reason, a
//    restart is only claimed after a restart mechanism actually fired, and no
//    update is ever claimed successful unless it actually was. No API keys or
//    app names are required from users; credentials are only used silently when
//    the owner has already configured them.
//  - session.json (the deployed SESSION_ID) is never overwritten by the
//    repository copy — it is snapshotted around `git reset --hard` and restored
//    (older checkouts still track the file; without this the bot re-pairs on
//    every update). Sessions, credentials, configuration and user data are
//    never touched by an update.
//  - Concurrency-safe: a module-level lock serializes mutating runs.
import { sendInteractive } from './sendInteractive.js';
import { herokuAppName, getHerokuApiKey } from '../config/settings.js';
import { cmpVer, fetchLatestVersion, fetchRemoteHead, fetchReleaseNotes, readDeployCommit, writeDeployCommit, evaluateBotSync } from './updateCheck.js';
import { writePendingUpdate } from './updateVerify.js';
import { BRAND, rule, footer as brandFooter } from './brand.js';
import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import { pipeline } from 'stream/promises';
import os from 'os';
import axios from 'axios';
import fs from 'fs';
import path from 'path';

const execAsync = promisify(exec);

// Branded update card. Accepts plain lines (no box-art prefixes).
const fmt = (msg) => `*🚀 ${BRAND.upper} · UPDATE*
${rule()}
${msg}
${rule()}
${brandFooter()}`;
export { fmt };

const REPO = (process.env.GITHUB_REPO || 'brianmalone63/MaloneX-').replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '');
const BRANCH_RE = /^[\w.~-]+$/;
// never copy or overwrite these when updating from an archive — they hold the
// session, credentials, configuration and user data. NOTE: config/ is NOT in
// this list because MaloneX ships runtime code there (config/settings.js);
// the runtime-configuration FILES (.env, config.env, session.json) are
// protected individually.
const SKIP = new Set([
    '.git', 'node_modules',
    // credentials & session state (every layout seen in the wild)
    '.env', 'config.env', 'session.json', 'creds.json', 'store.json',
    'auth', 'Session', 'session', 'sessions', 'auth_info', 'auth_info_baileys',
    // user data & runtime state (database/ is handled per-file in the copy
    // filter: shipped database/*.js code updates, runtime .db/bin state not)
    'data', 'tmp', 'temp', 'medias', 'message_data',
    'bot.log', 'whatsasena.json',
    // user-customized root assets (menu images the owner replaced locally)
    'menu.jpg', 'menu.jpeg', 'menu.png', 'menu.webp',
    // updater bookkeeping
    '.deploy_commit', '.update_pending',
    '.toxic_update', '.toxic_update.zip', '.malonex_update', '.malonex_update.zip'
]);
// Files whose deployed contents must survive a git reset even if the checkout
// still tracks them (legacy deployments): the deployed SESSION_ID above all.
const RESET_PROTECT = ['session.json'];

// ── concurrency guard ────────────────────────────────────────────────────────
let updateBusy = false;
let lastMutatingRun = 0;
const MUTATING_COOLDOWN_MS = 120 * 1000;
const COOLDOWN_OWNER_BYPASS = true; // owners may bypass the anti-spam cooldown

// ── small helpers ────────────────────────────────────────────────────────────
function readVersion(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).version || null; } catch { return null; }
}

function readJsonFile(file) {
    try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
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

// Internal error type: a mutating step failed in a state the caller should roll
// back (never shown to users as-is; the command handler turns it into one short,
// honest card).
class UpdateFailed extends Error {
    constructor(message, { rollback = false } = {}) {
        super(message);
        this.rollback = rollback;
    }
}

// True when the app runs on a platform that builds from GitHub and keeps only
// ephemeral container storage — in-place code changes there cannot persist.
export function platformManaged() {
    return !!(process.env.DYNO || process.env.HEROKU
        || process.env.RAILWAY_PROJECT_NAME || process.env.RAILWAY_SERVICE_NAME
        || process.env.RENDER || process.env.FLY_APP_NAME || process.env.KOYEB_APP_NAME);
}

// True only for Heroku-style platforms where the owner has already configured
// rebuild credentials: then the platform itself can rebuild the update. Never
// printed or required.
function platformRebuildPossible() {
    return !!(process.env.DYNO || process.env.HEROKU) && !!(getHerokuApiKey() && herokuAppName);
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
    return { root, isGit, branch, repo, targetBranch, managed: platformManaged(), rebuildable: platformRebuildPossible() };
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

    let botLatest = null;
    let remoteHead = null;
    try { botLatest = await fetchLatestVersion(deploy.repo, deploy.targetBranch); } catch {}
    try { remoteHead = await fetchRemoteHead(deploy.repo, deploy.targetBranch); } catch {}

    // Baileys fork status (Toxic-MD parity): the version the pinned fork's
    // branch currently ships. Informational only — MaloneX never bumps the
    // library behind the user's back; .updatebails is the explicit path.
    let bailsLatest = null;
    try {
        const pkg = JSON.parse(readJsonFile(path.join(root, 'package.json')) || '{}');
        const m = String(pkg?.dependencies?.['@whiskeysockets/baileys'] || '').match(/github:([^#]+)(?:#(.+))?/);
        if (m) bailsLatest = await fetchLatestVersion(m[1], m[2] || 'main');
    } catch {}

    // git deployments compare HEAD; other deployments compare the recorded commit
    const localCommit = deploy.isGit ? await localHeadSha({ cwd: root, timeout: 15000 }) : readDeployCommit(root);
    const sync = evaluateBotSync({ botLocal, botLatest, localCommit, remoteHead });

    return { botLocal, botLatest, bailsLocal, bailsLatest, remoteHead, localCommit, sync };
}

// The status lines of the one clean update card (no hosting internals — users
// see what they have, what is available and what happens next).
function statusBlock(v) {
    const sync = v.sync;
    return [
        'MaloneX: ' + (v.botLocal || 'unknown') + (v.botLatest ? ' → ' + v.botLatest + (sync.botOutdated ? ' ⬆️' : ' ✅') : ''),
        'WhatsApp library: ' + (v.bailsLocal || 'not installed') + ' — kept stable here (.updatebails updates it explicitly)'
    ];
}

// ── memory guard (adapted from the reference boot updater's R14 fix) ─────────
// npm install on a small host can push past 850 MB and OOM-kill the whole
// container. npm therefore runs only when the host has enough memory; otherwise
// the update is HELD BACK before anything is modified and the bot stays on its
// working version (redeploying from GitHub installs new dependencies at build
// time, which is the correct way on platform hosting).
export const INSTALL_MIN_MEMORY_MB = 900;

export async function memoryLimitMB() {
    const fromEnv = Number(process.env.MEMORY_AVAILABLE);
    if (fromEnv > 0) return fromEnv;
    // os.totalmem() reports the HOST's memory inside containers — read the
    // cgroup limits first (v2 then v1).
    for (const file of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
        try {
            const value = Number(fs.readFileSync(file, 'utf8').trim());
            if (Number.isFinite(value) && value > 0 && value < 2 ** 50) return Math.floor(value / 1048576);
        } catch {}
    }
    if (platformManaged()) return 512; // conservative default for small platform instances
    try { return Math.floor(os.totalmem() / 1048576); } catch { return 1024; }
}

// npm child env with a heap cap sized to the host (40%, clamped 192–512 MB).
function npmEnv(memoryMB) {
    const heap = Math.max(192, Math.min(512, Math.floor((memoryMB || 1024) * 0.4)));
    return { ...process.env, NODE_OPTIONS: `--max-old-space-size=${heap}`, npm_config_update_notifier: 'false' };
}

// What actually forces an npm install: the dependency (and optionalDependency)
// sets. A version bump, script change or description edit alone does not.
function depsSignature(pkgText) {
    try {
        const p = JSON.parse(pkgText);
        return JSON.stringify({ d: p.dependencies || {}, o: p.optionalDependencies || {} });
    } catch { return null; }
}

const holdBackMessage = (memoryMB) =>
    'The new version needs dependency changes, but this host has only ' + memoryMB +
    ' MB of memory — installing them safely is not possible here. Nothing was changed. ' +
    'Redeploy from GitHub to install them at build time, or use a host with more memory.';

// ── update mechanisms (persistent checkouts only) ────────────────────────────
// Toxic-MD-style progress flow, MaloneX reliability: each step reports one
// short branded card — status → sync/install → restart — and failures never
// masquerade as success.
async function performGitUpdate(client, m, opts, deploy) {
    await sendInteractive(client, m, fmt('Updating MaloneX from GitHub (' + deploy.targetBranch + ')...'));
    // Protect the deployed session identity from a tracked session.json in
    // legacy checkouts: snapshot → reset → restore if the reset changed it.
    const protectedBefore = {};
    for (const rel of RESET_PROTECT) protectedBefore[rel] = readJsonFile(path.join(deploy.root, rel));
    await execAsync('git fetch origin', opts);
    // Memory guard BEFORE anything is modified: if the incoming code changed
    // dependencies and this host cannot run npm safely, hold the update back
    // with the checkout untouched instead of risking a half-installed tree.
    const memoryMB = await memoryLimitMB();
    if (memoryMB < INSTALL_MIN_MEMORY_MB) {
        let depsChanged = false;
        try {
            const { stdout: remotePkg } = await execAsync('git show origin/' + deploy.targetBranch + ':package.json', opts);
            depsChanged = depsSignature(remotePkg) !== depsSignature(readJsonFile(path.join(deploy.root, 'package.json')));
        } catch {} // probe failed → don't gate; the npm attempt handles the rest
        if (depsChanged) throw new UpdateFailed(holdBackMessage(memoryMB));
    }
    await execAsync('git reset --hard origin/' + deploy.targetBranch, opts);
    let restored = [];
    for (const rel of RESET_PROTECT) {
        const file = path.join(deploy.root, rel);
        const before = protectedBefore[rel];
        if (before != null && readJsonFile(file) !== before) {
            try { fs.writeFileSync(file, before); restored.push(rel); } catch {}
        }
    }
    // Record the tracked-file fix for future updates: the repo stopped tracking
    // session.json, but an existing checkout only untracks it via this call.
    try {
        const { stdout: tracked } = await execAsync('git ls-files --error-unmatch session.json', { ...opts, timeout: 10000 });
        if (String(tracked).includes('session.json')) {
            await execAsync('git rm --cached --quiet session.json', opts);
        }
    } catch {}
    const { stdout: full } = await execAsync('git rev-parse HEAD', opts);
    // record what this deployment now corresponds to (also used by reconnect
    // verification on deployments without a git checkout)
    writeDeployCommit(deploy.root, full.trim());
    const { stdout: head } = await execAsync('git rev-parse --short HEAD', opts);
    try {
        // Dependencies must really install — the update is not done until they
        // did. On failure the caller rolls the checkout back before reporting.
        await execAsync('npm install --no-audit --no-fund', { ...opts, env: npmEnv(memoryMB) });
    } catch (e) {
        throw new UpdateFailed('dependencies could not be installed (' + cleanError(e) + ')', { rollback: true });
    }
    return { head: head.trim(), fullHead: full.trim(), restored };
}

// Roll a persistent git checkout back to the state before a failed update and
// restore the dependency tree. Best effort — failures here are swallowed and
// the honest failure card still goes out.
async function rollbackGitUpdate(opts, deploy, prevCommit) {
    try {
        await execAsync('git reset --hard ORIG_HEAD', opts);
        if (prevCommit) writeDeployCommit(deploy.root, prevCommit);
        try { await execAsync('npm install --no-audit --no-fund', { ...opts, env: npmEnv(await memoryLimitMB()) }); } catch {}
    } catch {}
}

// Stream the branch archive to disk — the network phase must never hold the
// whole archive in memory (memory-limited dynos/panels OOM exactly here).
// Returns the zip path; rejects with UpdateFailed (nothing was touched yet) on
// transport or size problems. (Exported for the dry-run test harness.)
const MAX_UPDATE_BYTES = 250 * 1024 * 1024; // 250 MB hard ceiling

export async function streamArchiveTo(url, zipPath, opts) {
    let res;
    try {
        res = await axios.get(url, {
            responseType: 'stream', timeout: 180000,
            maxContentLength: MAX_UPDATE_BYTES, maxBodyLength: MAX_UPDATE_BYTES,
            headers: { 'User-Agent': 'MaloneX' },
            ...opts.axiosExtra
        });
    } catch (e) {
        throw new UpdateFailed('download failed (' + cleanError(e) + ')');
    }
    let bytes = 0;
    const writer = fs.createWriteStream(zipPath);
    res.data.on('data', (c) => {
        bytes += c.length;
        if (bytes > MAX_UPDATE_BYTES) res.data.destroy(new Error('archive exceeds size limit'));
    });
    try {
        await pipeline(res.data, writer);
    } catch (e) {
        try { fs.rmSync(zipPath, { force: true }); } catch {}
        throw new UpdateFailed('download interrupted (' + cleanError(e) + ')');
    }
    if (bytes < 1024) {
        try { fs.rmSync(zipPath, { force: true }); } catch {}
        throw new UpdateFailed('downloaded archive is too small to be valid (' + bytes + ' bytes)');
    }
    return bytes;
}

// Validate the downloaded archive BEFORE anything in the installation is
// touched: real zip central directory, non-empty entry list, package.json at
// the expected place. (Exported for the dry-run test harness.)
export function validateArchive(zipPath, repoName, branch) {
    const fd = fs.openSync(zipPath, 'r');
    const magic = Buffer.alloc(2);
    fs.readSync(fd, magic, 0, 2, 0);
    fs.closeSync(fd);
    if (magic.toString('ascii') !== 'PK') throw new UpdateFailed('the downloaded file is not a valid archive');
    return (async () => {
        let AdmZip;
        try { AdmZip = (await import('adm-zip')).default; } catch {
            throw new Error('adm-zip missing. Run npm install.');
        }
        let zip;
        try {
            zip = new AdmZip(zipPath);
            if (!zip.getEntries().length) throw new Error('empty archive');
        } catch (e) {
            throw new UpdateFailed('the downloaded archive is corrupted (' + cleanError(e) + ')');
        }
        const wanted = [repoName + '-' + branch + '/package.json', repoName + '-' + branch + '/index.js'];
        for (const w of wanted) {
            if (!zip.getEntry(w)) throw new UpdateFailed('the archive does not contain ' + w + ' — wrong repository or branch');
        }
        return zip;
    })();
}

// Decide whether dependency installation is actually needed: dependency sets
// and lockfile unchanged + an intact running dependency tree = reuse what
// exists (no npm install at all on memory-limited hosting). Returns
// 'unchanged' | 'changed' | 'missing'.
export function evaluateDependencies(srcDir, deploy) {
    const newPkgText = readJsonFile(path.join(srcDir, 'package.json'));
    const curPkgText = readJsonFile(path.join(deploy.root, 'package.json'));
    if (newPkgText == null || curPkgText == null) return 'changed';
    const newSig = depsSignature(newPkgText);
    const curSig = depsSignature(curPkgText);
    if (newSig == null || curSig == null || newSig !== curSig) return 'changed';
    const newLock = readJsonFile(path.join(srcDir, 'package-lock.json'));
    const curLock = readJsonFile(path.join(deploy.root, 'package-lock.json'));
    if ((newLock || null) !== (curLock || null)) return 'changed';
    // manifests semantically identical — is the installed tree usable? The bot
    // is running, so a present, resolvable key dependency is enough evidence.
    try {
        const bailPkg = path.join(deploy.root, 'node_modules', '@whiskeysockets', 'baileys', 'package.json');
        if (!fs.existsSync(bailPkg)) return 'missing';
        return 'unchanged';
    } catch { return 'missing'; }
}

// The archive copy filter, factored out of performZipUpdate so the protection
// contract can be verified directly in tests: session, credentials,
// configuration and user data are NEVER copied over by an archive sync.
export function archiveCopyFilter(srcDir) {
    return (src) => {
        const rel = path.relative(srcDir, src);
        if (!rel) return true;
        const top = rel.split(path.sep)[0];
        if (SKIP.has(top)) return false;
        if (rel.endsWith('.session') || rel.endsWith('.db')) return false;
        if (top === 'database' && rel.split(path.sep).includes('bin')) return false;
        return true;
    };
}

async function performZipUpdate(client, m, opts, deploy) {
    await sendInteractive(client, m, fmt('Downloading and installing the latest MaloneX...'));
    const zipPath = path.join(deploy.root, '.malonex_update.zip');
    const exRoot = path.join(deploy.root, '.malonex_update');
    try {
        fs.rmSync(exRoot, { recursive: true, force: true });
        await streamArchiveTo('https://github.com/' + deploy.repo + '/archive/refs/heads/' + deploy.targetBranch + '.zip', zipPath, opts);
        const zip = await validateArchive(zipPath, deploy.repo.split('/').pop(), deploy.targetBranch);
        fs.mkdirSync(exRoot, { recursive: true });
        zip.extractAllTo(exRoot, true);
    } finally {
        try { fs.rmSync(zipPath, { force: true }); } catch {}
    }
    const repoName = deploy.repo.split('/').pop();
    let srcDir = path.join(exRoot, repoName + '-' + deploy.targetBranch);
    if (!fs.existsSync(srcDir)) {
        const dirs = fs.readdirSync(exRoot).map(d => path.join(exRoot, d)).filter(p => fs.statSync(p).isDirectory());
        if (dirs.length) srcDir = dirs[0];
    }
    // Dependencies FIRST: install the new tree while the running code is still
    // the old one. If this fails nothing needs to be reverted except the two
    // manifest files — the bot keeps running its current working state.
    const depState = evaluateDependencies(srcDir, deploy);
    if (depState === 'unchanged') {
        // dependency sets and lockfile identical to the working installation —
        // preserve the existing dependency tree, skip the npm install entirely
    } else {
        const memoryMB = await memoryLimitMB();
        // Hold back update-caused installs when npm cannot run safely on this
        // host. 'missing' is exempt: the bot cannot run without those packages
        // at all, so it must try regardless of the memory limit.
        if (depState === 'changed' && memoryMB < INSTALL_MIN_MEMORY_MB) {
            fs.rmSync(exRoot, { recursive: true, force: true });
            throw new UpdateFailed(holdBackMessage(memoryMB));
        }
        const pkgBackup = {
            pkg: readJsonFile(path.join(deploy.root, 'package.json')),
            lock: readJsonFile(path.join(deploy.root, 'package-lock.json')),
        };
        try {
            fs.copyFileSync(path.join(srcDir, 'package.json'), path.join(deploy.root, 'package.json'));
            if (fs.existsSync(path.join(srcDir, 'package-lock.json'))) {
                fs.copyFileSync(path.join(srcDir, 'package-lock.json'), path.join(deploy.root, 'package-lock.json'));
            }
            await execAsync('npm install --no-audit --no-fund', { ...opts, env: npmEnv(memoryMB) });
        } catch (e) {
            if (pkgBackup.pkg != null) { try { fs.writeFileSync(path.join(deploy.root, 'package.json'), pkgBackup.pkg); } catch {} }
            if (pkgBackup.lock != null) { try { fs.writeFileSync(path.join(deploy.root, 'package-lock.json'), pkgBackup.lock); } catch {} }
            fs.rmSync(exRoot, { recursive: true, force: true });
            throw new UpdateFailed('dependencies could not be installed (' + cleanError(e) + ')');
        }
    }
    fs.cpSync(srcDir, deploy.root, {
        recursive: true, force: true,
        filter: archiveCopyFilter(srcDir)
    });
    fs.rmSync(exRoot, { recursive: true, force: true });
    // the archive was cut from the branch head at download time; record the
    // matching commit (tiny race if a push lands between download and this call)
    const headSha = await fetchRemoteHead(deploy.repo, deploy.targetBranch).catch(() => null);
    if (headSha) writeDeployCommit(deploy.root, headSha);
    return { fullHead: headSha, depsSkipped: depState === 'unchanged' };
}

// ── restart: only claim success when a mechanism actually fired ──────────────
// Completion prefix for the restart card, e.g. "Update applied — v2.0.1 @ 41d3440 —"
function doneLine(expectedSha, expectedVersion) {
    const ver = expectedVersion ? 'v' + expectedVersion : 'Update applied';
    const sha = expectedSha ? ' @ ' + shortSha(expectedSha) : '';
    return 'Update applied — ' + (expectedVersion ? ver + sha : ver) + ' —';
}

function underPm2() {
    return process.env.pm_id !== undefined;
}

// pm2 daemon-alive probe WITHOUT spawning a daemon: a live pm2 daemon always
// has rpc.sock/pub.sock in PM2_HOME. Probing with `pm2 ping` is not an option —
// it silently starts an empty daemon (false positive → bot exits, nothing
// restarts it → dead bot).
function pm2DaemonAlive() {
    if (process.platform === 'win32') return false;
    const home = process.env.PM2_HOME || path.join(os.homedir(), '.pm2');
    return ['rpc.sock', 'pub.sock'].some((f) => {
        try { fs.statSync(path.join(home, f)); return true; } catch { return false; }
    });
}

// The pm2 app name that manages THIS directory, or null when pm2 does not
// manage this bot at all (daemon down, app absent, or bot started outside pm2).
// Uses `pm2 jlist` (never `pm2 ping`) and matches the app's working directory.
async function pm2AppForRoot(root) {
    if (underPm2()) return /^[\w.-]+$/.test(String(process.env.name || 'malonex')) ? String(process.env.name || 'malonex') : 'malonex';
    if (!pm2DaemonAlive()) return null;
    try {
        const { stdout } = await execAsync('pm2 jlist', { cwd: root, timeout: 10000, maxBuffer: 4 * 1024 * 1024 });
        const list = JSON.parse(stdout);
        if (!Array.isArray(list)) return null;
        const mine = list.find((p) => {
            const cwd = String(p?.pm2_env?.pm_cwd || '');
            try { return cwd && path.resolve(cwd) === path.resolve(root); } catch { return false; }
        });
        if (!mine) return null;
        const name = String(mine.name || 'malonex');
        return /^[\w.-]+$/.test(name) ? name : null; // shell-safe app names only
    } catch { return null; }
}

// Supervisor-aware restart shared by .restart and the updater's smartRestart.
//
// Mechanisms, in the order they are probed:
//  1. pm2 present → `pm2 restart` — pm2 replaces the old process with the new
//     one, so two instances can never run at the same time.
//  2. Platform-managed hosting (Heroku dyno, Railway, Render, ...) → clean
//     process.exit(0) — the platform's own supervisor restarts the app with
//     the persisted image. Spawning a second process here would create a
//     duplicate web process on ephemeral storage and is never attempted.
//  3. Bare host / panel disk → a detached bootstrap process waits until THIS
//     process has exited and only then starts `npm start`. Waiting for the
//     parent to disappear is what prevents duplicate Baileys instances racing
//     on the same session credentials.
//
// Failure handling: if no mechanism can fire, the process does NOT exit and the
// card says so truthfully. Auth/session files are never touched — the WhatsApp
// session survives because nothing deletes or regenerates it, and the Baileys
// reconnect handler brings the session back automatically after the reboot.
//
// Loop prevention: a module-level cooldown ignores restart requests within
// 60 s of the last one (crash-bots and .restart spam could otherwise create a
// restart storm on panel hosting).
let lastRestartAt = 0;
const RESTART_COOLDOWN_MS = 60 * 1000;

// Spawn a detached bootstrap that waits until the CURRENT process has exited
// and only then starts `npm start` (optionally logging to logFile). This is the
// duplicate-prevention primitive: two Baileys instances must never run on the
// same session credentials at the same time.
function spawnDeferredStart(root, logFile) {
    return new Promise((resolve) => {
        let settled = false;
        const done = (v) => { if (!settled) { settled = true; resolve(v); } };
        try {
            // NOTE: the log fd must be declared BEFORE the spawn options object —
            // a `const` statement inside the object literal is a syntax error that
            // kills the bootstrap silently (stdio:'ignore'), leaving the bot dead.
            const logDecl = logFile
                ? "const out=require('fs').openSync(" + JSON.stringify(logFile) + ",'a');"
                : '';
            const stdioExpr = logFile
                ? "stdio:['ignore',out,out]"
                : "stdio:'ignore'";
            const bootstrap = 'const parent=' + process.pid + ';' + logDecl +
                '(function wait(){try{process.kill(parent,0);setTimeout(wait,400)}catch(e){' +
                "require('child_process').spawn('npm',['start'],{cwd:" + JSON.stringify(root) +
                ',detached:true,' + stdioExpr +
                ',shell:' + (process.platform === 'win32') + '}).unref()}})();';
            const child = spawn(process.execPath, ['-e', bootstrap], { cwd: root, detached: true, stdio: 'ignore' });
            child.on('error', () => done(false));
            // a bootstrap that exits before the parent (e.g. a parse error) can
            // never start the bot — report that honestly instead of after 2 s
            child.on('exit', (code) => { if (!code) done(false); });
            child.unref();
            setTimeout(() => done(true), 2000);
        } catch { done(false); }
    });
}

export async function performRestart(client, m, { via = 'manual restart' } = {}) {
    const root = process.cwd();
    if (Date.now() - lastRestartAt < RESTART_COOLDOWN_MS) {
        const wait = Math.ceil((RESTART_COOLDOWN_MS - (Date.now() - lastRestartAt)) / 1000);
        await client.sendMessage(m.chat, { react: { text: '⏳', key: m.reactKey } }).catch(() => {});
        return sendInteractive(client, m, fmt('A restart ran in the last minute — try again in ' + wait + 's to protect the session from restart loops.'));
    }
    lastRestartAt = Date.now();

    // 1. pm2 — only when pm2 really manages this bot (see pm2AppForRoot)
    const pm2App = await pm2AppForRoot(root);
    if (pm2App) {
        const ok = await new Promise((resolve) => {
            exec('pm2 restart ' + pm2App + ' || pm2 restart all', { cwd: root, timeout: 20000 }, (err) => resolve(!err));
        });
        if (ok || underPm2()) {
            await sendInteractive(client, m, fmt('Restarting via pm2 now — WhatsApp reconnects in a few seconds.'));
            client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
            setTimeout(() => process.exit(0), 1500);
            return true;
        }
        // pm2 CLI present and daemon alive, but the restart command failed and we
        // are not pm2-managed ourselves — fall through honestly to the next mechanism.
    }

    // 2. platform-managed hosting
    if (platformManaged()) {
        await sendInteractive(client, m, fmt('Restarting now — WhatsApp reconnects in a few seconds.'));
        client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
        setTimeout(() => process.exit(0), 1500);
        return true;
    }

    // 3. bare host: detached bootstrap waits for this process to exit, then starts
    const ok = await spawnDeferredStart(root, path.join(root, 'bot.log'));
    if (ok) {
        await sendInteractive(client, m, fmt('Restarting now — WhatsApp reconnects in a few seconds.'));
        client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
        setTimeout(() => process.exit(0), 1500);
        return true;
    }

    // nothing fired — stay up and say so
    await client.sendMessage(m.chat, { react: { text: '⚠️', key: m.reactKey } }).catch(() => {});
    await sendInteractive(client, m, fmt('The restart could not be started — the bot keeps running as-is.\nRestart it once manually if needed; the session is untouched.'));
    return false;
}

async function smartRestart(client, m, deploy, { expectedSha, expectedVersion, via }) {
    const root = deploy.root;
    // Record what SHOULD be running after this restart; handlers/connectionHandler
    // verifies it on reconnect and reports the true outcome to the bot owner.
    writePendingUpdate(root, { sha: expectedSha || '', version: expectedVersion || '', via: via || '' });

    const pm2App = await pm2AppForRoot(root);
    if (pm2App) {
        const ok = await new Promise((resolve) => {
            exec('pm2 restart ' + pm2App + ' || pm2 restart all', { cwd: root, timeout: 20000 }, (err) => resolve(!err));
        });
        if (ok || underPm2()) {
            await sendInteractive(client, m, fmt(doneLine(expectedSha, expectedVersion) + ' Restarting via pm2 now — WhatsApp reconnects in a few seconds.'));
            client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
            setTimeout(() => process.exit(0), 1500);
            return;
        }
    }
    if (platformManaged()) {
        // managed platforms reach smartRestart only via rebuildable-less edge
        // cases: exiting lets the platform supervisor bring the (rebuilt) app back
        await sendInteractive(client, m, fmt(doneLine(expectedSha, expectedVersion) + ' Restarting — WhatsApp reconnects in a few seconds.'));
        client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
        setTimeout(() => process.exit(0), 1500);
        return;
    }
    const ok = await spawnDeferredStart(root, path.join(root, 'bot.log'));
    if (ok) {
        await sendInteractive(client, m, fmt(doneLine(expectedSha, expectedVersion) + ' Restarting now — WhatsApp reconnects in a few seconds.'));
        client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
        setTimeout(() => process.exit(0), 1500);
        return;
    }
    // no pm2 and the detached start could not launch — do NOT exit; stay truthful
    client.sendMessage(m.chat, { react: { text: '⚠️', key: m.reactKey } }).catch(() => {});
    await sendInteractive(client, m, fmt('The update is in place, but the automatic restart failed.\nRestart the bot once manually — WhatsApp reconnects automatically.'));
}

// ── platform rebuild (only when the owner already configured credentials) ────
async function performPlatformRebuild(client, m, deploy) {
    const apiKey = getHerokuApiKey();
    const appName = herokuAppName;
    // Build from the SAME repo/branch the deployment tracks — not a hardcoded
    // fork/branch — so forks and feature branches rebuild from their own source.
    const tarball = 'https://github.com/' + deploy.repo + '/tarball/' + deploy.targetBranch;
    await axios.post('https://api.heroku.com/apps/' + appName + '/builds',
        { source_blob: { url: tarball } },
        { headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/vnd.heroku+json; version=3', 'Content-Type': 'application/json' }, timeout: 60000 });
    // The platform rebuilds and restarts with the new code; the pending marker
    // lets the reconnect handler confirm the new version once it is back.
    const expected = await fetchRemoteHead(deploy.repo, deploy.targetBranch).catch(() => null);
    writePendingUpdate(deploy.root, { sha: expected || '', version: readVersion(path.join(deploy.root, 'package.json')) || '', via: 'platform rebuild' });
    return sendInteractive(client, m, fmt('Update started — your platform is building the new version now.\nThe bot restarts automatically and WhatsApp reconnects when it finishes.'));
}

// ── main entry ───────────────────────────────────────────────────────────────
// mode: 'check' | 'update' | 'force'; owner bypasses the anti-spam cooldown.
// Status-only paths send one clean card; a real update runs the Toxic-MD-style
// progress flow (status → sync/install → restart) in MaloneX branding, and the
// reconnect report closes the loop with the verified outcome.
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
    let prevCommitSha = null; // surviving a failure: the commit to restore
    try {
        const deploy = await detectDeployment(opts);
        const v = await collectVersionInfo(deploy);
        const checkFailed = !v.botLatest && !v.remoteHead;
        const status = statusBlock(v).join('\n');
        const redeployNote = 'Updates arrive when your hosting platform redeploys from GitHub (automatic on push for connected apps).';

        if (mode === 'check') {
            client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
            // Toxic-MD-style "What's new": release notes accompany the check
            // card when a newer RELEASE exists. Informational only — a failed
            // probe just omits the section.
            let notesPart = '';
            if (v.sync.botOutdated && !checkFailed) {
                try {
                    const rel = await fetchReleaseNotes(deploy.repo);
                    if (rel.notes && (!rel.latest || cmpVer(rel.latest, v.botLocal || '0') > 0)) {
                        notesPart = '\n\nWhat\'s new in ' + (rel.latest || 'the new version') + ':\n' + rel.notes.slice(0, 1000);
                    }
                } catch {}
            }
            let verdict;
            if (checkFailed) {
                verdict = 'Could not reach GitHub just now — try again in a minute.';
            } else if (v.sync.botOutdated) {
                verdict = deploy.managed
                    ? 'A newer version is available on GitHub.\n' + redeployNote
                    : 'A newer version is available — run .update to apply it.';
            } else if (v.sync.unverified) {
                verdict = 'Version matches, but the running commit could not be verified — run .update force to sync.';
            } else {
                verdict = 'You are on the latest version.';
            }
            return sendInteractive(client, m, fmt(status + notesPart + '\n\n' + verdict));
        }

        // ── mutating modes ──────────────────────────────────────────────────
        // Platform-managed deployments: never edit code inside the container.
        // The only real update path is the platform's own redeploy from GitHub.
        if (deploy.managed) {
            client.sendMessage(m.chat, { react: { text: checkFailed || (!v.sync.botOutdated && !v.sync.unverified) ? '✅' : '⬆️', key: m.reactKey } }).catch(() => {});
            if (deploy.rebuildable && (v.sync.botOutdated || mode === 'force')) {
                // The owner already configured platform credentials: trigger a
                // real rebuild through the platform's own API (no setup asked
                // from the user, no credentials ever shown).
                return await performPlatformRebuild(client, m, deploy);
            }
            if (!v.sync.botOutdated && !v.sync.unverified && !checkFailed) {
                return sendInteractive(client, m, fmt(status + '\n\nYou are on the latest version.'));
            }
            if (checkFailed) {
                return sendInteractive(client, m, fmt(status + '\n\nCould not reach GitHub just now — nothing was changed. Try again in a minute.'));
            }
            return sendInteractive(client, m, fmt(status
                + '\n\nA newer version is available on GitHub — ' + redeployNote.toLowerCase().slice(0, 1) + redeployNote.slice(1)
                + '\n✅ Nothing was changed here; the bot reconnects automatically after the redeploy.'));
        }

        // Persistent checkout (own server / panel disk): update in place.
        if (!v.sync.botOutdated && !v.sync.unverified && mode !== 'force') {
            client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
            if (checkFailed) {
                return sendInteractive(client, m, fmt(status + '\n\nCould not reach GitHub to verify the latest commit — nothing was changed. Run .update force to sync and be certain.'));
            }
            if (!v.sync.commitKnown) {
                return sendInteractive(client, m, fmt(status + '\n\nVersions match, but the running commit could not be verified.\nRun .update force to sync and verify.'));
            }
            return sendInteractive(client, m, fmt(status + '\n\nYou are on the latest version — verified at commit ' + shortSha(v.localCommit) + '.'));
        }
        if (checkFailed && mode !== 'force') {
            client.sendMessage(m.chat, { react: { text: '❌', key: m.reactKey } }).catch(() => {});
            return sendInteractive(client, m, fmt(status + '\n\nCould not reach GitHub to check for updates.\nNothing was changed. Try again, or use .update force.'));
        }

        lastMutatingRun = Date.now();
        prevCommitSha = deploy.isGit ? await localHeadSha({ cwd: root, timeout: 15000 }) : readDeployCommit(root);
        await sendInteractive(client, m, fmt(status + '\n\nUpdating' + (mode === 'force' ? ' (forced sync)' : '') + '...'));
        let expectedSha = null;
        let via = 'direct update';
        if (deploy.isGit) {
            const r = await performGitUpdate(client, m, opts, deploy);
            expectedSha = r.fullHead || null;
        } else {
            const r = await performZipUpdate(client, m, opts, deploy);
            expectedSha = r.fullHead || null;
            via = 'GitHub sync';
        }

        client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
        await smartRestart(client, m, deploy, {
            expectedSha,
            expectedVersion: readVersion(path.join(root, 'package.json')),
            via,
        });
    } catch (e) {
        client.sendMessage(m.chat, { react: { text: '❌', key: m.reactKey } }).catch(() => {});
        let extra = '';
        if (e instanceof UpdateFailed && e.rollback) {
            // put the checkout back to the last working state before reporting
            const deploy = await detectDeployment({ cwd: process.cwd(), timeout: 60000 }).catch(() => null);
            if (deploy?.isGit) await rollbackGitUpdate({ cwd: deploy.root, timeout: 300000 }, deploy, prevCommitSha);
            extra = ' The previous version was restored — the bot keeps running unchanged.';
        }
        return sendInteractive(client, m, fmt('Update failed: ' + cleanError(e) + '.' + extra + '\nYour session and data are untouched.'));
    } finally {
        updateBusy = false;
    }
}
