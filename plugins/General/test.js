import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { sendInteractive } from '../../lib/sendInteractive.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export default {
  name: 'test',
  aliases: ['tst', 'testcmd'],
  description: 'Sends a test voice note to check if you\'re worthy',
  run: async (context) => {
    const { client, m, botname, text } = context;

    if (text) {
      await client.sendMessage(m.chat, { react: { text: '⌛', key: m.reactKey } });
      return client.sendMessage(m.chat, { text: `╭─❏ 「 Eʀʀᴏʀ」
│ @${m.sender.split('@')[0].split(':')[0]}, extra input detected.\n│ Just use .test.\n╰───────────────\n> ©𝐏𝐨𝐰𝐞𝐫𝐞𝐝 𝐁𝐲 𝐌𝐚𝐥𝐨𝐧𝐞𝐗` }, { mentions: [m.sender] });
    }

    try {
      const possibleAudioPaths = [
        path.join(__dirname, 'MaloneX', 'test.mp3'),
        path.join(process.cwd(), 'MaloneX', 'test.mp3'),
        path.join(__dirname, '..', 'MaloneX', 'test.mp3'),
      ];

      let audioPath = null;
      for (const possiblePath of possibleAudioPaths) {
        if (fs.existsSync(possiblePath)) {
          audioPath = possiblePath;
          break;
        }
      }

      if (audioPath) {
        console.log(`✅ Found audio file at: ${audioPath}`);
        await client.sendMessage(m.chat, {
          audio: { url: audioPath },
          ptt: true,
          mimetype: 'audio/mpeg',
          fileName: 'test.mp3'
        });
      } else {
        console.error('❌ Audio file not found at any of the following paths:', possibleAudioPaths);
        await sendInteractive(client, m, `╭─❏ 「 Fᴀɪʟᴇᴅ」
│ Couldn't find test.mp3 in\n│ the MaloneX directory.\n╰───────────────\n> ©𝐏𝐨𝐰𝐞𝐫𝐞𝐝 𝐁𝐲 𝐌𝐚𝐥𝐨𝐧𝐞𝐗`);
      }
    } catch (error) {
    await client.sendMessage(m.chat, { react: { text: '❌', key: m.reactKey } }).catch(() => {});
      console.error('Error in test command:', error);
      await sendInteractive(client, m, `╭─❏ 「 Eʀʀᴏʀ」
│ Something went wrong with the\n│ test audio. Try again later.\n╰───────────────\n> ©𝐏𝐨𝐰𝐞𝐫𝐞𝐝 𝐁𝐲 𝐌𝐚𝐥𝐨𝐧𝐞𝐗`);
    }
  }
};
