<div align="center">

<img src="toxic.jpg" width="100%" alt="MaloneX" />

# MaloneX — WhatsApp Bot

**Smart • Fast • Reliable — a multi-device WhatsApp bot for group control, automation, AI chat, media, and more.**

[![Node.js](https://img.shields.io/badge/Node.js-22%2B-brightgreen?style=flat-square&logo=node.js)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/Platform-WhatsApp-25D366?style=flat-square&logo=whatsapp&logoColor=white)](https://www.whatsapp.com)
[![Multi-Device](https://img.shields.io/badge/Multi--Device-Supported-blue?style=flat-square)]()
[![Version](https://img.shields.io/badge/Version-1.2.30-blue?style=flat-square)](CHANGELOG.md)

[![Official Pairing Site](https://img.shields.io/badge/%F0%9F%94%97%20OFFICIAL%20PAIRING%20SITE-brian.pairsite.space-25D366?style=for-the-badge)](https://brian.pairsite.space/)

[![Repository](https://img.shields.io/badge/GitHub-brianmalone63%2FMaloneX--black?style=for-the-badge&logo=github)](https://github.com/brianmalone63/MaloneX-)
[![Changelog](https://img.shields.io/badge/Changelog-1.2.30-blue?style=for-the-badge)](CHANGELOG.md)

</div>

---

## Introduction

MaloneX is a self-hosted WhatsApp bot built for people who want real control over their WhatsApp experience. It connects as a linked device to your WhatsApp account and stays connected without constant QR scanning, so you can moderate groups, automate repetitive work, chat with an AI assistant, download media, create stickers and logos, and play games — all from the chat window.

The bot is configured entirely through chat commands: switch modes, set prefixes, manage sudo users, enable protection features, and change the reply language (17 languages available). Everything runs on your own server or hosting account, so your data stays yours.

> **Official pairing website:** <https://brian.pairsite.space/>
> This is the only official MaloneX pairing service. Any other pairing site is not affiliated with MaloneX.

<details>
<summary>Read this README in your language</summary>

This README is in English by default. Full translations live in the [`Langs/`](Langs) folder:

| Language | Link |
|---|---|
| Swahili | [Read the Swahili (Kiswahili) README](Langs/sw.md) |
| Spanish | [Read the Spanish (Español) README](Langs/es.md) |
| French | [Read the French (Français) README](Langs/fr.md) |
| German | [Read the German (Deutsch) README](Langs/de.md) |
| Portuguese | [Read the Portuguese (Português) README](Langs/pt.md) |
| Arabic | [Read the Arabic (العربية) README](Langs/ar.md) |
| Hindi | [Read the Hindi (हिन्दी) README](Langs/hi.md) |
| Chinese | [Read the Chinese (中文) README](Langs/zh.md) |
| Japanese | [Read the Japanese (日本語) README](Langs/ja.md) |
| Korean | [Read the Korean (한국어) README](Langs/ko.md) |
| Russian | [Read the Russian (Русский) README](Langs/ru.md) |
| Turkish | [Read the Turkish (Türkçe) README](Langs/tr.md) |
| Indonesian | [Read the Indonesian (Bahasa Indonesia) README](Langs/id.md) |
| Hausa | [Read the Hausa README](Langs/ha.md) |
| Yoruba | [Read the Yoruba (Yorùbá) README](Langs/yo.md) |
| Amharic | [Read the Amharic (አማርኛ) README](Langs/am.md) |

Change the bot's reply language anytime with: `.language <code>` (owner only)

</details>

---

## Features

**Automation**

- Auto-read messages, auto-view and auto-like statuses
- Auto AI chat (Groq/Llama) with a configurable personality
- Custom auto replies and auto bio
- Auto reports — daily group statistics posted automatically

**Group protection and moderation**

- Anti-link (WhatsApp and external links), anti-bad-word with per-group lists
- Anti-group-status, anti-bot, anti-delete, anti-foreign, anti-spam
- View-once media recovery, anti-status-mention, anti-demote / anti-promote
- Welcome and goodbye messages with customizable text and images
- Warning system with auto kick, join-request approval by country code

**Media and tools**

- Sticker maker (image / video / GIF) with custom pack names
- Downloader for YouTube, TikTok, Instagram, Facebook and more, with automatic proxy fallback
- Logo and image effects (brat, trigger, wanted, wasted, and dozens more)
- QR generator, CDN upload, profile and group info lookup

**Fun and games**

- Mini games, random memes, quotes and facts
- Live sports scores, fixtures and league tables (football, basketball and more)

**System**

- Public / private / group / inbox modes
- Multi-language replies (17 languages, switch with `.language`)
- Compact SQLite sessions — one small file instead of thousands of JSON records
- Update system with rollback support across hosting platforms

---

## Installation and setup

### Requirements

- **Node.js 22 or newer**
- Git
- A server or hosting account (VPS, Pterodactyl panel, Heroku, or any Node.js host)

### Local / VPS installation

```bash
# 1. Clone the repository
git clone https://github.com/brianmalone63/MaloneX-.git
cd MaloneX-

# 2. Install dependencies
npm install

# 3. Configure your session (see Pairing and session setup below)
#    or start directly and use the console pairing code
npm start
```

The bot starts a small web dashboard on port 3000 (configurable via `PORT`) and prints its status to the console.

---

## Pairing and session setup

MaloneX supports two ways to connect your WhatsApp account.

### Option A — Official pairing website (recommended)

1. Open the official pairing website: **<https://brian.pairsite.space/>**
2. Enter your WhatsApp number and follow the on-screen instructions.
3. Open WhatsApp on your phone → **Settings → Linked Devices → Link a Device**.
4. Complete the pairing and copy the **session ID** you receive.
5. Set it in your environment:

```env
SESSION=YOUR_SESSION_ID
```

6. Start the bot — it restores your session automatically.

### Option B — Pairing code in the console

1. Start the bot with no existing session.
2. The console prints a pairing code.
3. Open WhatsApp → **Settings → Linked Devices → Link a Device → Link with phone number instead**, and enter the code.
4. The session is saved locally and reused on every restart.

You can also generate fresh session IDs from a running bot with the `.pair` command (owner only). The session ID can be reused to deploy the same WhatsApp connection on a different host.

---

## Configuration

### Environment variables

| Variable | Required | Description |
|---|---|---|
| `SESSION` | Yes* | Session ID generated by pairing (restores your WhatsApp connection) |
| `DEVICE` | No | `android` (default), `ios`, or `default` — iOS uses text-only responses |
| `OWNER_NUMBER` | No | Comma-separated owner numbers (defaults to the configured owners) |
| `GITHUB_TOKEN` | No | GitHub token for repository features (AI agent, uploads) |
| `GITHUB_OWNER` | No | Default GitHub owner for uploads |
| `GROQ_API_KEY` | No | Groq API key for AI features (multiple keys: `GROQ_API_KEYS`, comma-separated) |
| `PORT` | No | Web dashboard port (default `3000`) |
| `HEROKU_APP_NAME` / `HEROKU_API_KEY` | No | Only needed for the Heroku update commands |

\* On a fresh start without `SESSION`, the bot prints a console pairing code instead (Option B above).

### In-chat settings

Most settings are managed with commands inside WhatsApp:

- `.settings` — overview of the current configuration
- `.mode public` / `.mode private` — who can use the bot
- `.language <code>` — reply language (17 available, e.g. `en`, `sw`, `es`)
- `.addsudo` / `.delsudo` — manage sudo users (trusted operators)
- `.setprefix` — change the command prefix
- `.setwelcome` / `.setgoodbye` — group greeting messages

Data is stored in SQLite locally, or in PostgreSQL when a `DATABASE_URL` is provided (this is automatic on Heroku, see below).

---

## Commands overview

Use `.menu` for the full interactive command list, or `.help <command>` for details. The main categories:

| Category | Examples |
|---|---|
| **General** | `.menu`, `.ping`, `.uptime`, `.script`, `.stalk`, `.fetch` |
| **Group** | `.add`, `.kick`, `.promote`, `.demote`, `.warn`, `.antilink`, `.welcome` |
| **Owner** | `.block`, `.ban`, `.broadcast`, `.powner`, `.join`, `.leave` |
| **Settings** | `.mode`, `.language`, `.setprefix`, `.setwelcome`, `.addsudo` |
| **Downloader** | `.ytmp3`, `.ytmp4`, `.tiktok`, `.igdl`, `.fbdl`, `.mediafire` |
| **Editing & Logos** | `.brat`, `.trigger`, `.wanted`, `.wasted`, `.logos`, `.effects` |
| **AI** | `.maloneai`, `.maloneagent`, `.remini`, `.imgedit` |
| **Anime & Fun** | `.waifu`, `.neko`, `.roast`, `.meme`, `.fact`, `.game` |
| **Search** | `.yts`, `.google`, `.wiki`, `.weather`, `.aisong` |
| **Tools** | `.sticker`, `.qr`, `.translate`, `.fancy`, `.calc` |
| **Dev** | `.eval`, `.getfunc`, `.getcmd`, `$` / `>` console shortcuts |

The exact command set grows with updates — run `.menu` on your instance for the authoritative list.

---

## Deployment instructions

### Heroku

1. Fork the repository to your GitHub account.
2. Create a new Heroku app and connect it to your fork (or use the Heroku "Deploy via app.json" flow).
3. The included `app.json` provisions PostgreSQL automatically and sets the required buildpacks.
4. Set the `SESSION` (and optionally `DEVICE`) config vars.
5. Deploy and start. Updates can be pushed from the bot with `.update`.

### VPS / panel (Pterodactyl, Docker-like environments)

1. Install Node.js 22+ and clone the repository.
2. Run `npm install` once; `npm start` runs the bot (`prestart` applies small compatibility patches to the Baileys library).
3. For a persistent setup, run it under a process manager, for example:

```bash
npm install -g pm2
pm2 start index.js --name malonex
pm2 save
```

### Any other Node.js host

Any host that provides Node.js 22+, persistent storage (or a `SESSION` ID), and outbound internet access will work. Set `SESSION` through the host's environment-variable UI, then start the bot.

---

## Troubleshooting

| Problem | Solution |
|---|---|
| Session expired / logged out | Generate a fresh session ID on the [official pairing site](https://brian.pairsite.space/), set `SESSION`, and restart |
| Bot not responding | Check the console/hosting logs; verify the bot account is not logged out |
| Features error after an update | Run `.update` so the patched library matches the running version |
| `npm start` fails on install | Confirm Node.js 22+ (`node -v`); older versions are not supported |
| AI commands not working | Set `GROQ_API_KEY` (or `GROQ_API_KEYS`) in the environment |
| Database errors on Heroku | Confirm the PostgreSQL addon is attached (`DATABASE_URL` config var) |
| Ban warning from WhatsApp | Reduce automation, use private mode, consider a secondary number |

---

## Owner information

| | |
|---|---|
| **Owner** | Brian Malone |
| **Owner numbers** | +254 794 730 077 · +254 750 586 079 |
| **Official pairing site** | <https://brian.pairsite.space/> |
| **Repository** | <https://github.com/brianmalone63/MaloneX-> |

Both owner numbers hold full owner privileges in **public and private mode**: they can run owner commands, manage settings, and control the bot regardless of the current mode. Owner accounts are additionally protected from moderation commands issued by other users.

---

## Safety notice

> Using unofficial WhatsApp APIs (including Baileys-based bots) may violate WhatsApp's Terms of Service. Accounts can be banned. MaloneX is self-hosted software — you are responsible for how you use it.

Recommended practices:

- Use a secondary WhatsApp number, not your primary one
- Enable two-step verification on your WhatsApp account
- Avoid spamming commands or mass-messaging
- Use private mode to limit who can control the bot

---

## Usage disclaimer

> All features provided by MaloneX are strictly for **educational purposes only**. The developers are not responsible for any misuse, account bans, or violations of WhatsApp's policies that may result from using this bot.

---

## Credits and acknowledgements

MaloneX is not claimed to be built from scratch. It is based on the work of the original authors and the open-source WhatsApp bot community:

- **[Toxic-MD](https://github.com/xhclintohn/Toxic-MD)** by [xhclintohn](https://github.com/xhclintohn) — the base codebase of MaloneX. All core bot logic, command architecture and features originate from this project. Full credit to the original author.
- **[Baileys](https://github.com/WhiskeySockets/Baileys)** — the WhatsApp Web API library powering the connection (pinned in `package.json` as a customized fork for MaloneX-specific features).
- **[Hisoka-Morou](https://github.com/DikaArdnt/Hisoka-Morou)** by DikaArdnt — an earlier base project in this codebase's lineage.

The upstream projects do not ship a license file; they are credited here in good faith. If you are an original author and want attribution changed or removed, open an issue on this repository.

</div>
