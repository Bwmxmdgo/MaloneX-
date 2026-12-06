// Status auto-view/auto-like engine tests.
// Feeds fake CB:status stanzas (all three shapes) and a fake messages.upsert
// into lib/statusEngine.js with a stubbed client, asserting exactly ONE react
// per status id, correct gating, dedupe across paths, and claim release on
// like failure. Run: node test/statusEngine.test.mjs
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createStatusEngine, parseStatusNode } from '../lib/statusEngine.js';

const BOT_JID = '254794730077:0@s.whatsapp.net';
const POSTER = '254700000111@s.whatsapp.net';
const POSTER_LID = '111222333444555@lid';
const POSTER_PHONE_FROM_LID = '254700000222@s.whatsapp.net';

let passed = 0, failed = 0;
const results = [];
const t = (name, fn) => {
    try {
        const r = fn();
        if (r instanceof Promise) throw new Error('use tAsync');
        passed++;
        results.push(`PASS  ${name}`);
    } catch (e) {
        failed++;
        results.push(`FAIL  ${name} — ${e.message}`);
    }
};
const tAsync = async (name, fn) => {
    try {
        await fn();
        passed++;
        results.push(`PASS  ${name}`);
    } catch (e) {
        failed++;
        results.push(`FAIL  ${name} — ${e.message}`);
    }
};

function makeHarness({ settings, failFirstLike = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mx-status-'));
    const likes = [];   // sendMessage react calls
    const views = [];   // readMessages calls
    let likeCallCount = 0;
    const client = {
        user: { id: BOT_JID },
        decodeJid: (j) => j,
        async readMessages(keys) { views.push(...keys); return {}; },
        async sendMessage(jid, content, opts) {
            likeCallCount++;
            if (failFirstLike && likeCallCount === 1) throw new Error('simulated send failure');
            likes.push({ jid, content, opts });
            return { key: { id: 'sent' + likeCallCount } };
        },
    };
    const engine = createStatusEngine({
        sessionDir: dir,
        getSettings: () => settings,
        resolveLid: async () => POSTER_PHONE_FROM_LID,
        lidPhoneCache: new Map(),
    });
    return { engine, client, likes, views, dir };
}

const personalNode = (id) => ({ attrs: { from: POSTER, id, type: 'text' } });
const lidNode = (id) => ({ attrs: { from: POSTER_LID, id, type: 'text' } });
const broadcastNode = (id, participant = POSTER) => ({ attrs: { from: 'status@broadcast', id, participant, type: 'text' } });
const upsertMek = (id, participant = POSTER) => ({
    key: { remoteJid: 'status@broadcast', id, participant, participantAlt: participant, fromMe: false },
});

// ── parseStatusNode shapes
t('parse: personal @s.whatsapp.net shape → poster = from', () => {
    const p = parseStatusNode(personalNode('S1'));
    assert.strictEqual(p.skip, undefined);
    assert.strictEqual(p.id, 'S1');
    assert.strictEqual(p.participant, POSTER);
});
t('parse: status@broadcast + participant shape → poster = participant', () => {
    const p = parseStatusNode(broadcastNode('S2'));
    assert.strictEqual(p.participant, POSTER);
});
t('parse: @lid shape → poster = lid jid', () => {
    const p = parseStatusNode(lidNode('S3'));
    assert.strictEqual(p.participant, POSTER_LID);
});
t('parse: newsletter / group / malformed stanzas are skipped', () => {
    assert.ok(parseStatusNode({ attrs: { from: '123@newsletter', id: 'N1' } }).skip);
    assert.ok(parseStatusNode({ attrs: { from: '123-456@g.us', id: 'G1' } }).skip);
    assert.ok(parseStatusNode({ attrs: { from: POSTER, id: '' } }).skip);
    assert.ok(parseStatusNode({ attrs: { from: 'status@broadcast', id: 'X' } }).skip); // no participant
});

// ── gating
await tAsync('both settings off → zero calls', async () => {
    const h = makeHarness({ settings: { autolike: false, autoview: false } });
    await h.engine.handleStatusNode(h.client, personalNode('OFF1'));
    await h.engine.handleUpsertStatus(h.client, upsertMek('OFF1'));
    assert.strictEqual(h.likes.length + h.views.length, 0);
});

// ── primary behavior: one react per status id
await tAsync('personal jid stanza: exactly one react + one view, correct key', async () => {
    const h = makeHarness({ settings: { autolike: true, autoview: true, autolikeemoji: '🔥' } });
    await h.engine.handleStatusNode(h.client, personalNode('A1'));
    assert.strictEqual(h.likes.length, 1, `expected 1 react, got ${h.likes.length}`);
    assert.strictEqual(h.views.length, 1);
    const { jid, content, opts } = h.likes[0];
    assert.strictEqual(jid, 'status@broadcast');
    assert.strictEqual(content.react.text, '🔥');
    assert.strictEqual(content.react.key.remoteJid, 'status@broadcast');
    assert.strictEqual(content.react.key.id, 'A1');
    assert.strictEqual(content.react.key.participant, POSTER);
    assert.strictEqual(content.react.key.fromMe, false);
    assert.deepStrictEqual([...opts.statusJidList].sort(), [POSTER, BOT_JID].sort());
});
await tAsync('duplicate stanza (same id, same path) → no second react', async () => {
    const h = makeHarness({ settings: { autolike: true, autoview: true } });
    await h.engine.handleStatusNode(h.client, personalNode('A2'));
    await h.engine.handleStatusNode(h.client, personalNode('A2'));
    assert.strictEqual(h.likes.length, 1);
});
await tAsync('cross-path dedupe: upsert for the same id → no second react', async () => {
    const h = makeHarness({ settings: { autolike: true, autoview: true } });
    await h.engine.handleStatusNode(h.client, personalNode('A3'));
    await h.engine.handleUpsertStatus(h.client, upsertMek('A3'));
    assert.strictEqual(h.likes.length, 1);
});
await tAsync('@lid stanza: resolves to phone jid, still exactly ONE react per id', async () => {
    const h = makeHarness({ settings: { autolike: true, autoview: true } });
    await h.engine.handleStatusNode(h.client, lidNode('A4'));
    assert.strictEqual(h.likes.length, 1, `expected 1 react, got ${h.likes.length}`);
    assert.strictEqual(h.likes[0].content.react.key.participant, POSTER_PHONE_FROM_LID);
});
await tAsync('status@broadcast + participant stanza: one react', async () => {
    const h = makeHarness({ settings: { autolike: true, autoview: true } });
    await h.engine.handleStatusNode(h.client, broadcastNode('A5'));
    assert.strictEqual(h.likes.length, 1);
    assert.strictEqual(h.likes[0].content.react.key.participant, POSTER);
});
await tAsync('autolike off but autoview on → views, zero reacts', async () => {
    const h = makeHarness({ settings: { autolike: false, autoview: true } });
    await h.engine.handleStatusNode(h.client, personalNode('A6'));
    assert.strictEqual(h.likes.length, 0);
    assert.strictEqual(h.views.length, 1);
});
await tAsync('string settings "true" accepted', async () => {
    const h = makeHarness({ settings: { autolike: 'true', autoview: 'true' } });
    await h.engine.handleStatusNode(h.client, personalNode('A7'));
    assert.strictEqual(h.likes.length, 1);
});
await tAsync('like failure RELEASES claim → next delivery retries (2 attempts)', async () => {
    const h = makeHarness({ settings: { autolike: true, autoview: true }, failFirstLike: true });
    await h.engine.handleStatusNode(h.client, personalNode('A8')); // like fails, claim released
    assert.strictEqual(h.likes.length, 0, 'failed like must not count as sent');
    await h.engine.handleStatusNode(h.client, personalNode('A8')); // retry delivery
    assert.strictEqual(h.likes.length, 1, 'claim must be released so retry happens');
    assert.strictEqual(h.likes[0].content.react.key.id, 'A8');
});
await tAsync('like failure is logged, not swallowed', async () => {
    const h = makeHarness({ settings: { autolike: true, autoview: false }, failFirstLike: true });
    const errs = [];
    const orig = console.error;
    console.error = (...a) => errs.push(a.join(' '));
    try { await h.engine.handleStatusNode(h.client, personalNode('A9')); } finally { console.error = orig; }
    assert.ok(errs.some((e) => e.includes('[STATUS]') && e.includes('like failed') && e.includes('simulated send failure')),
        `expected logged error, got: ${errs.join(' | ')}`);
});
await tAsync('own status is skipped (poster == bot)', async () => {
    const h = makeHarness({ settings: { autolike: true, autoview: true } });
    await h.engine.handleStatusNode(h.client, personalNode('A10')); // poster != bot
    const h2 = makeHarness({ settings: { autolike: true, autoview: true } });
    await h2.engine.handleStatusNode(h2.client, { attrs: { from: BOT_JID, id: 'A10-me', type: 'text' } });
    assert.strictEqual(h2.likes.length, 0, 'own status must not be reacted to');
});
await tAsync('random emoji fallback when autolikeemoji missing/invalid', async () => {
    for (const emoji of [undefined, '', 'random', 42]) {
        const h = makeHarness({ settings: { autolike: true, autoview: false, autolikeemoji: emoji } });
        await h.engine.handleStatusNode(h.client, personalNode('A11-' + Math.random()));
        assert.strictEqual(h.likes.length, 1);
        assert.ok(typeof h.likes[0].content.react.text === 'string' && h.likes[0].content.react.text.length > 0);
    }
});
await tAsync('claims persist to status-likes.json and survive a fresh engine', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mx-status-'));
    const settings = { autolike: true, autoview: false };
    const client = {
        user: { id: BOT_JID }, decodeJid: (j) => j,
        async readMessages() { return {}; },
        async sendMessage(j, c) { return { key: { id: 'x' } }; },
    };
    const e1 = createStatusEngine({ sessionDir: dir, getSettings: () => settings, resolveLid: async () => null, lidPhoneCache: new Map() });
    await e1.handleStatusNode(client, personalNode('P1'));
    e1.flush();
    assert.ok(fs.existsSync(path.join(dir, 'status-likes.json')), 'claim file must exist');
    const e2 = createStatusEngine({ sessionDir: dir, getSettings: () => settings, resolveLid: async () => null, lidPhoneCache: new Map() });
    const likes2 = [];
    const client2 = { ...client, async sendMessage(j, c) { likes2.push(c); return { key: { id: 'y' } }; } };
    await e2.handleStatusNode(client2, personalNode('P1'));
    assert.strictEqual(likes2.length, 0, 'persisted claim must block re-like after restart');
});

console.log(results.join('\n'));
console.log(`\n${passed}/${passed + failed} status-engine tests passed`);
process.exit(failed ? 1 : 0);
