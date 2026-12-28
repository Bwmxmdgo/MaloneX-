// .update — owner-only command (same access policy as Toxic-MD's .update).
// The shared engine in lib/updater.js serializes runs, applies updates safely
// (session, credentials and user data are never touched) and reports
// success/failure truthfully.
import { runUpdateCommand } from '../../lib/updater.js';
import ownerMiddleware from '../../utils/botUtil/Ownermiddleware.js';

export default {
    name: 'update',
    aliases: ['botupdate', 'selfupdate', 'checkupdate', 'upd'],
    description: 'Check and update MaloneX — .update check to only compare versions, .update force to resync (owner only)',
    run: async (context) => {
        return ownerMiddleware(context, async () => {
            const { args } = context;
            const sub = (args?.[0] || '').toLowerCase();
            const mode = sub === 'check' ? 'check' : sub === 'force' ? 'force' : 'update';
            return runUpdateCommand(context, { mode, isOwner: true });
        });
    }
};
