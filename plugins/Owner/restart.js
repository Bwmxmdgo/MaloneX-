// .restart — owner-only. Uses the supervisor-aware engine in lib/updater.js:
// pm2 → `pm2 restart`, platform-managed hosting (Heroku/Railway/Render/...) →
// clean exit for the platform supervisor, bare host → detached bootstrap that
// waits for this process to exit before starting the bot (no duplicate
// processes racing on the same WhatsApp session). Auth/session files are never
// touched — the Baileys reconnect handler restores the session after the boot.
import { performRestart } from '../../lib/updater.js';
import ownerMiddleware from '../../utils/botUtil/Ownermiddleware.js';

export default async (context) => {
    await ownerMiddleware(context, async () => {
        const { client, m } = context;
        await client.sendMessage(m.chat, { react: { text: '⌛', key: m.reactKey } }).catch(() => {});
        await performRestart(client, m, { via: '.restart command' });
    });
};
