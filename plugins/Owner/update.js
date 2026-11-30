import ownerMiddleware from '../../utils/botUtil/Ownermiddleware.js';
import { sendInteractive } from '../../lib/sendInteractive.js';
import { herokuAppName, getHerokuApiKey } from '../../config/settings.js';
import { cmpVer, fetchLatestVersion, fetchRemoteHead, readDeployCommit, writeDeployCommit, evaluateBotSync } from '../../lib/updateCheck.js';
import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import axios from 'axios';
import fs from 'fs';
import path from 'path';

const execAsync = promisify(exec);
const fmt = (msg) => `╭─❏ 「 UPDATE」\n│ ${msg}\n╰───────────────\n> ©𝐏𝐨𝐰𝐞𝐫𝐞𝐝 𝐁𝐲 𝐌𝐚𝐥𝐨𝐧𝐞𝐗`;
const REPO = (process.env.GITHUB_REPO || 'brianmalone63/MaloneX-').replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '');
const SKIP = new Set(['.git', 'node_modules', '.env', 'config.env', 'session.json', 'creds.json', 'auth', 'Session', 'session', '.deploy_commit']);
const doRestart = (root) => {
    setTimeout(() => {
        exec('pm2 restart malonex || pm2 restart all', { cwd: root }, (err) => {
            if (err) {
                try {
                    const out = fs.openSync(path.join(root, 'bot.log'), 'a');
                    const child = spawn('npm', ['start'], { cwd: root, detached: true, stdio: ['ignore', out, out], shell: process.platform === 'win32' });
                    child.unref();
                } catch {}
            }
            process.exit(0);
        });
    }, 1500);
};

function readVersion(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).version || null; } catch { return null; }
}

async function localHeadSha(opts) {
    try {
        const { stdout } = await execAsync('git rev-parse HEAD', opts);
        return stdout.trim() || null;
    } catch { return null; }
}

function baileysInfo(root) {
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
        const spec = pkg.dependencies?.['@whiskeysockets/baileys'] || '';
        const m = String(spec).match(/github:([^#]+)(?:#(.+))?/);
        if (m) return { repo: m[1], branch: m[2] || 'main', installSpec: '@whiskeysockets/baileys@' + spec };
    } catch {}
    return { repo: 'xhclintohn/Baileys', branch: 'test', installSpec: '@whiskeysockets/baileys@github:xhclintohn/Baileys#test' };
}

async function reinstallBaileys(root, opts, installSpec) {
    await execAsync('npm install --no-audit --no-fund ' + installSpec, { ...opts, timeout: 10 * 60 * 1000 });
}

async function performGitUpdate(client, m, opts, root) {
    await sendInteractive(client, m, fmt('Git repo — pulling latest code...'));
    let branch = 'main';
    try {
        const r = await execAsync('git rev-parse --abbrev-ref HEAD', opts);
        if (r.stdout?.trim() && r.stdout.trim() !== 'HEAD') branch = r.stdout.trim();
    } catch {}
    await execAsync('git fetch origin', opts);
    await execAsync('git reset --hard origin/' + branch, opts);
    const { stdout: full } = await execAsync('git rev-parse HEAD', opts);
    // record what this deployment now corresponds to, so future .update runs can
    // verify sync by commit instead of relying on version bumps
    writeDeployCommit(root, full.trim());
    const { stdout: head } = await execAsync('git rev-parse --short HEAD', opts);
    let depNote = 'deps ok';
    try { await execAsync('npm install --no-audit --no-fund', opts); depNote = 'deps installed'; } catch (e) { depNote = String(e.message||e).split('\n')[0]; }
    return { head: head.trim(), depNote };
}

async function performHerokuUpdate(client, m, apiKey, appName) {
    await sendInteractive(client, m, fmt('Heroku — triggering rebuild on ' + appName + '...'));
    await axios.post('https://api.heroku.com/apps/' + appName + '/builds',
        { source_blob: { url: 'https://github.com/' + REPO + '/tarball/main' } },
        { headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/vnd.heroku+json; version=3', 'Content-Type': 'application/json' }, timeout: 60000 });
    client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
    return sendInteractive(client, m, fmt('Rebuild triggered for ' + appName + '.\n│ Bot restarts after build completes.'));
}

async function performZipUpdate(client, m, opts, root) {
    let AdmZip;
    try { AdmZip = (await import('adm-zip')).default; } catch { throw new Error('adm-zip missing. Run npm install.'); }
    await sendInteractive(client, m, fmt('No git — downloading latest from GitHub...'));
    const zipPath = path.join(root, '.toxic_update.zip');
    const exRoot  = path.join(root, '.toxic_update');
    const res = await axios.get('https://github.com/' + REPO + '/archive/refs/heads/main.zip', {
        responseType: 'arraybuffer', timeout: 120000, maxContentLength: Infinity, maxBodyLength: Infinity,
        headers: { 'User-Agent': 'MaloneX' }
    });
    fs.writeFileSync(zipPath, Buffer.from(res.data));
    fs.rmSync(exRoot, { recursive: true, force: true });
    new AdmZip(zipPath).extractAllTo(exRoot, true);
    const repoName = REPO.split('/').pop();
    let srcDir = path.join(exRoot, repoName + '-main');
    if (!fs.existsSync(srcDir)) {
        const dirs = fs.readdirSync(exRoot).map(d => path.join(exRoot, d)).filter(p => fs.statSync(p).isDirectory());
        if (dirs.length) srcDir = dirs[0];
    }
    fs.cpSync(srcDir, root, {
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
    let depNote = 'deps ok';
    try { await execAsync('npm install --no-audit --no-fund', opts); depNote = 'deps installed'; } catch (e) { depNote = String(e.message||e).split('\n')[0]; }
    // the zip was cut from main's HEAD at download time; record the matching
    // commit (tiny race if a push lands between download and this API call)
    const headSha = await fetchRemoteHead(REPO, 'main').catch(() => null);
    if (headSha) writeDeployCommit(root, headSha);
    return { depNote };
}

export default {
    name: 'update',
    aliases: ['botupdate', 'selfupdate', 'checkupdate', 'upd'],
    description: 'Update MaloneX and Baileys — checks versions first and only updates what is outdated (.update check / .update force)',
    run: async (context) => {
        await ownerMiddleware(context, async () => {
            const { client, m, args } = context;
            const root = process.cwd();
            const opts = { cwd: root, timeout: 300000, maxBuffer: 1024 * 1024 * 20 };
            const sub = (args?.[0] || '').toLowerCase();
            const mode = sub === 'check' ? 'check' : sub === 'force' ? 'force' : 'update';
            client.sendMessage(m.chat, { react: { text: '⌛', key: m.reactKey } }).catch(() => {});
            try {
                const bInfo = baileysInfo(root);
                const botLocal = readVersion(path.join(root, 'package.json'));
                const bailsLocal = readVersion(path.join(root, 'node_modules', '@whiskeysockets', 'baileys', 'package.json'));

                let botLatest = null;
                let bailsLatest = null;
                let remoteHead = null;
                try { botLatest = await fetchLatestVersion(REPO, 'main'); } catch {}
                try { bailsLatest = await fetchLatestVersion(bInfo.repo, bInfo.branch); } catch {}
                try { remoteHead = await fetchRemoteHead(REPO, 'main'); } catch {}
                const checkFailed = !botLatest && !remoteHead;

                let isGit = false;
                try { await execAsync('git rev-parse --is-inside-work-tree', opts); isGit = true; } catch {}
                // git deployments: compare HEAD; zip deployments: compare the recorded commit
                const localCommit = isGit ? await localHeadSha(opts) : readDeployCommit(root);

                const sync = evaluateBotSync({ botLocal, botLatest, localCommit, remoteHead });
                const botOutdated = sync.botOutdated;
                const bailsOutdated = !bailsLocal || (bailsLatest ? cmpVer(bailsLatest, bailsLocal) > 0 : false);

                const shortSha = (sha) => (sha ? String(sha).slice(0, 7) : 'unknown');
                const statusLines = [
                    'MaloneX: ' + (botLocal || 'unknown') + ' @ ' + shortSha(localCommit) + ' → '
                        + (botLatest || 'unknown') + ' @ ' + shortSha(remoteHead)
                        + (botOutdated ? ' ⬆️' : sync.unverified ? ' ⚠️' : sync.commitKnown ? ' ✅' : ''),
                    'Baileys: ' + (bailsLocal || 'not installed') + ' → ' + (bailsLatest || 'unknown') + (bailsOutdated ? ' ⬆️' : ' ✅')
                ];

                if (mode === 'check') {
                    client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
                    const verdict = (botOutdated || bailsOutdated)
                        ? 'Update available — run .update to apply it.'
                        : sync.unverified
                            ? 'Version matches, but the deployed commit is not recorded.\n│ Run .update to sync and record the commit.'
                            : sync.commitKnown
                                ? 'Everything is up to date.'
                                : 'Versions match, but the commit check could not reach GitHub.\n│ Run .update force to sync to be certain.';
                    return sendInteractive(client, m, fmt(statusLines.join('\n│ ') + '\n│ ' + verdict));
                }

                if (checkFailed && mode !== 'force') {
                    client.sendMessage(m.chat, { react: { text: '❌', key: m.reactKey } }).catch(() => {});
                    return sendInteractive(client, m, fmt(statusLines.join('\n│ ') + '\n│ Could not reach GitHub to check for updates.\n│ Nothing was changed. Try again, or use .update force.'));
                }

                if (mode !== 'force' && !botOutdated && !bailsOutdated && !sync.unverified) {
                    client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
                    if (!sync.commitKnown) {
                        return sendInteractive(client, m, fmt(statusLines.join('\n│ ')
                            + '\n│ Versions match, but the commit check could not reach GitHub — sync cannot be verified.\n│ Nothing was changed. Run .update force to sync to be certain.'));
                    }
                    return sendInteractive(client, m, fmt(statusLines.join('\n│ ') + '\n│ Already up to date — verified at commit ' + shortSha(localCommit) + '.'));
                }

                await sendInteractive(client, m, fmt(statusLines.join('\n│ ') + '\n│ Updating' + (mode === 'force' ? ' (forced)' : '') + '...'));

                const isHeroku = !!(process.env.DYNO || process.env.HEROKU);
                if (isHeroku) {
                    const apiKey = getHerokuApiKey();
                    const appName = herokuAppName;
                    if (!apiKey || !appName) {
                        client.sendMessage(m.chat, { react: { text: '❌', key: m.reactKey } }).catch(() => {});
                        return sendInteractive(client, m, fmt('Set HEROKU_API_KEY and HEROKU_APP_NAME first.'));
                    }
                    return await performHerokuUpdate(client, m, apiKey, appName);
                }

                const notes = [];
                if (botOutdated || sync.unverified || mode === 'force') {
                    if (isGit) {
                        const r = await performGitUpdate(client, m, opts, root);
                        notes.push('MaloneX updated to ' + r.head + ' (' + r.depNote + ')');
                    } else {
                        const r = await performZipUpdate(client, m, opts, root);
                        notes.push('MaloneX updated from zip (' + r.depNote + ')');
                    }
                }

                if (bailsOutdated || mode === 'force') {
                    await sendInteractive(client, m, fmt('Updating Baileys (' + (bailsLocal || 'none') + ' → ' + (bailsLatest || 'latest') + ')...'));
                    await reinstallBaileys(root, opts, bInfo.installSpec);
                    const bailsAfter = readVersion(path.join(root, 'node_modules', '@whiskeysockets', 'baileys', 'package.json'));
                    notes.push('Baileys updated: ' + (bailsLocal || 'none') + ' → ' + (bailsAfter || 'unknown'));
                }

                client.sendMessage(m.chat, { react: { text: '✅', key: m.reactKey } }).catch(() => {});
                await sendInteractive(client, m, fmt(notes.join('\n│ ') + '\n│ Restarting...'));
                doRestart(root);
            } catch (e) {
                client.sendMessage(m.chat, { react: { text: '❌', key: m.reactKey } }).catch(() => {});
                return sendInteractive(client, m, fmt('Update failed: ' + String(e?.response?.data?.message || e?.message || e).split('\n')[0]));
            }
        });
    }
};
