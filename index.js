// Launcher entry point.
//
// Applies node_modules patches via DYNAMIC import before the bot's static
// import graph (bot.js) is linked. This order matters: a named-import failure
// anywhere in the graph (e.g. the pinned Baileys fork shipping an export its
// Utils doesn't provide) aborts LINKING before any module body could run, so
// the patches can never live in a statically imported module.
import { runBootPatches } from './lib/bootPatch.js';
await runBootPatches();
await import('./bot.js');
