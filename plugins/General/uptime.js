import { sendInteractive } from '../../lib/sendInteractive.js';

export default async (context) => {
  const { client, m, text, botname } = context;

  if (text) {
    await client.sendMessage(m.chat, { react: { text: '⌛', key: m.reactKey } });
    return sendInteractive(client, m, `╭─❏ 「 Eʀʀᴏʀ 」\n│ Extra input detected, @${m.sender.split('@')[0].split(':')[0]}.\n│ Usage: uptime\n╰───────────────\n> ©𝐏𝐨𝐰𝐞𝐫𝐞𝐝 𝐁𝐲 𝐌𝐚𝐥𝐨𝐧𝐞𝐗`);
  }

  try {
    const formatUptime = (seconds) => {
      const days = Math.floor(seconds / (3600 * 24));
      const hours = Math.floor((seconds % (3600 * 24)) / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      const secs = Math.floor(seconds % 60);
      const daysDisplay = days > 0 ? `${days} ${days === 1 ? 'day' : 'days'}, ` : '';
      const hoursDisplay = hours > 0 ? `${hours} ${hours === 1 ? 'hour' : 'hours'}, ` : '';
      const minutesDisplay = minutes > 0 ? `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}, ` : '';
      const secsDisplay = secs > 0 ? `${secs} ${secs === 1 ? 'second' : 'seconds'}` : '';
      return (daysDisplay + hoursDisplay + minutesDisplay + secsDisplay).replace(/,\s*$/, '');
    };

    const uptimeText = formatUptime(process.uptime());
    const replyText = `╭─❏ 「 Uᴘᴛɪᴍᴇ」\n│ *${botname || 'MaloneX'} Uptime*\n│ \n│ Running for: *${uptimeText}*.\n╰───────────────\n> ©𝐏𝐨𝐰𝐞𝐫𝐞𝐝 𝐁𝐲 𝐌𝐚𝐥𝐨𝐧𝐞𝐗`;
    await sendInteractive(client, m, replyText);
  } catch (error) {
    await client.sendMessage(m.chat, { react: { text: '❌', key: m.reactKey } }).catch(() => {});
    await sendInteractive(client, m, `╭─❏ 「 Eʀʀᴏʀ」\n│ Uptime check failed.\n│ Try again later.\n╰───────────────\n> ©𝐏𝐨𝐰𝐞𝐫𝐞𝐝 𝐁𝐲 𝐌𝐚𝐥𝐨𝐧𝐞𝐗`);
  }
};
