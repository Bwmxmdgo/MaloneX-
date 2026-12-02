import { sendInteractive } from '../../lib/sendInteractive.js';
  import { youtubeSearch } from '../../lib/downloaderChain.js';
export default async (context) => {
  const { client, m, text } = context;
  await client.sendMessage(m.chat, { react: { text: '⌛', key: m.reactKey } });

  const formatStylishReply = (message) => {
    return `╭─❏ 「 SONG 」\n│ ${message}\n╰───────────────\n> ©𝐏𝐨𝐰𝐞𝐫𝐞𝐝 𝐁𝐲 𝐌𝐚𝐥𝐨𝐧𝐞𝐗`;
  };

  if (!text) {
    await client.sendMessage(m.chat, { react: { text:'❌', key: m.reactKey } }).catch(() => {});
    return sendInteractive(client, m, formatStylishReply("Provide a song name. 🎵"));
  }

  if (text.length > 100) {
    await client.sendMessage(m.chat, { react: { text: '❌', key: m.reactKey } }).catch(() => {});
    return sendInteractive(client, m, formatStylishReply("Keep the song name short — max 100 characters."));
  }

  const videos = await youtubeSearch(text, { limit: 1 });
  if (!videos || videos.length === 0) {
    await client.sendMessage(m.chat, { react: { text: '❌', key: m.reactKey } }).catch(() => {});
    return sendInteractive(client, m, formatStylishReply("No songs found. Try different keywords."));
  }

  const song = videos[0];
  const title = song.title;
  const artist = song.channel || "Unknown Artist";
  const views = song.views ? song.views.toLocaleString() : "Unknown";
  const duration = song.duration || "Unknown";
  const uploaded = song.published || "Unknown";
  const thumbnail = song.thumbnail || "";
  const videoUrl = song.url;

  const response = `╭─❏ 「 SONG 」\n` +
                  `│ *${title}* found for @${m.sender.split('@')[0].split(':')[0]}! 🎶\n` +
                  `│🎤 *Artist*: ${artist}\n` +
                  `│👀 *Views*: ${views}\n` +
                  `│⏱ *Duration*: ${duration}\n` +
                  `│📅 *Uploaded*: ${uploaded}\n` +
                  (thumbnail ? `│🖼 *Thumbnail*: ${thumbnail}\n` : '') +
                  `│🔗 *Video*: ${videoUrl}\n` +
                  `╰───────────────
> ©𝐏𝐨𝐰𝐞𝐫𝐞𝐝 𝐁𝐲 𝐌𝐚𝐥𝐨𝐧𝐞𝐗\n` +
                  `Powered by MaloneX`;

  await sendInteractive(client, m, formatStylishReply(response));
};