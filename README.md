# Claude Phone

Talk to Claude from any regular phone, including basic phones without internet access.
Calls go through a Yemot HaMashiach IVR line, are transcribed, answered by Claude, and read back to the caller. Every conversation is saved and can be continued later.

**Current version: 1.0.0**

---

## How a Call Works

1. **Authorization**: A number that is not on the allowed list hears a "not authorized" message and is disconnected before Claude is contacted.
2. **Main menu**: The caller hears a greeting, then "For a new conversation press 1, for previous conversations press 2."
3. **New conversation (1)**: After the tone, the caller asks a question. Recordings can be up to 2 minutes long.
4. **Waiting**: While Claude is answering, hold music plays. It is built from 12 short segments, and the system checks between segments whether the answer is ready.
5. **Answer**: The answer is read aloud. The caller can then ask a follow-up question in the same conversation, and Claude remembers everything said in it.
6. **Previous conversations (2)**: Conversations are read three at a time by their opening words. Keys 1 to 3 select a conversation, 4 moves to the next page, and 0 returns to the menu.

---

## Architecture

Everything runs in a single Cloudflare Worker. No additional server is required.

| Component | Role |
|---|---|
| Cloudflare Workers | Handles the call flow. JavaScript (ES modules) with no external libraries. `wrangler` is used only for deployment |
| Cloudflare KV | Stores conversations and call state |
| Claude API | Answers questions. Default model `claude-sonnet-5-5`, configurable. Answers are limited to 500 tokens, and prompt caching makes follow-up questions faster and cheaper |
| Workers AI (Whisper large-v3-turbo) | Transcribes recordings. If it fails and a Gemini key is set, Gemini is used as a backup |
| Yemot HaMashiach | The phone line, using an API-type extension. Answers are read in the Yemot HaMashiach voice |
| Gemini (optional) | Generates the menu recordings through `/admin-tts` |

---

## Setup

### 1. Anthropic
1. Create an account at console.anthropic.com, add credit, and create an API key.
2. Under **Limits**, set a monthly spending limit. See [Cost Control](#cost-control).

### 2. Cloudflare
1. In the `worker` folder, run `npm install` and `npx wrangler login`.
2. Copy `wrangler.toml.example` to `wrangler.toml` and fill in `name` and `account_id`.
3. Run `npx wrangler kv namespace create KV` and copy the `id` into `wrangler.toml`.
4. Set each secret from `.dev.vars.example` with `npx wrangler secret put <NAME>`. Required: `ANTHROPIC_API_KEY`, `YEMOT_USERNAME`, `YEMOT_PASSWORD`, `YEMOT_SECRET` and `ALLOWED_PHONE`.
5. Run `npx wrangler deploy`.

### 3. Yemot HaMashiach
1. Choose an extension, or the system root if Claude should be the first thing callers hear.
2. Configure it as shown in `yemot/ext.ini.example`:
   - `type=api`
   - `api_link=https://<worker>/yemot`
   - `api_hangup_send=yes`
   - `api_add_0=secret=<same value as YEMOT_SECRET>`
3. Upload the recordings listed in `yemot/prompts.json` to the extension folder, each as `<name>.wav`. They can be recorded by phone, uploaded as files, or generated through `/admin-tts`. The suggested wording in the file is in Hebrew.

### 4. Test
Call from an allowed number, and confirm that a different number hears the "not authorized" message.

---

## Cost

- **Claude API**: Charged per token at Anthropic's current rates. Each question sends the conversation so far and receives an answer of up to 500 tokens. Most of the conversation history is served from the prompt cache, which is billed at a much lower rate than regular input. A typical call costs a few cents. Check Anthropic's current pricing before use.
- **Yemot HaMashiach**: According to your plan (units or minutes). This does not depend on the code.
- **Cloudflare**: Free, including transcription within the daily Workers AI allowance.
- **Gemini**: Optional, on the free tier.

---

## Cost Control

- **Monthly limit at Anthropic**: The main safeguard. When the limit is reached, Claude simply stops answering.
- **Prepaid credit**: Credit can be added in advance without automatic top-up.
- **Answer length**: Set with `MAX_ANSWER_TOKENS`.

---

## Security

- **Shared secret**: Every request without `YEMOT_SECRET` is rejected, so the Worker address cannot be called directly from outside. Always set this secret; if it is empty, the check is skipped.
- **Allowed numbers**: Numbers that are not on the list are disconnected without contacting Claude, and therefore at no cost. If `ALLOWED_PHONE` is empty, no number is allowed.
- **Per-question limits**: Recordings up to 2 minutes, answers up to 500 tokens, up to 15 seconds for Claude to respond, a 90-second overall wait limit, and a single Claude request per question.
- **Admin addresses**: `/api/...` is disabled unless `VIEWER_PASSWORD` is set. `/admin-tts` is disabled unless `TTS_KEY` is set.
- **Caller ID spoofing**: Caller ID can be faked, which could let an unauthorized caller pass the number check. In that case, the Anthropic spending limit caps the damage.
- **No daily quota**: The code does not limit the number of questions per day.

All secrets are stored as Cloudflare secrets. `wrangler.toml`, `.dev.vars`, `.env` and `ext.ini` are excluded from Git by `.gitignore`.

---

## Limitations

- **Daily volume**: The Cloudflare free plan allows 1,000 KV writes per day. Each question writes about 8 times, so more than about 100 questions per day requires the paid Workers plan.
- **Speech**: Answers are read in the Yemot HaMashiach voice. Punctuation and symbols are removed before reading, and answers longer than 2,500 characters are truncated.
- **Transcription**: English words and technical terms are not always transcribed correctly.
- **Previous conversations** are listed by their opening words, without dates.
- **Interface language**: The menu recordings, spoken answers and system messages are designed for Hebrew.

---

## Testing Status

| Area | Status |
|---|---|
| Full call flow | In daily use: recording, transcription, Claude, reading the answer aloud, follow-up questions and previous conversations |
| This copy | Builds successfully in a dry-run deployment. Local tests confirmed that requests without the secret are rejected, unknown numbers are disconnected, multiple allowed numbers are accepted, the menu, "no previous conversations" and recording steps work, and the admin addresses are blocked without a password |
| Full question to Claude in this copy | Not tested, since it requires real keys and a live line. The code for this part is identical to the version in use |

---

## Project Files

| Path | Purpose |
|---|---|
| `worker/src/index.js` | Entry point, admin addresses and `/admin-tts` |
| `worker/src/yemot.js` | Call flow for the Yemot HaMashiach API extension |
| `worker/src/claude.js` | Claude requests and transcription |
| `worker/src/storage.js` | Conversation storage in KV |
| `worker/wrangler.toml.example` | Example Worker configuration |
| `worker/.dev.vars.example` | Example secrets with empty values |
| `yemot/ext.ini.example` | Example extension settings for Yemot HaMashiach |
| `yemot/prompts.json` | List of menu recordings with suggested Hebrew wording |

---

## License

MIT License. See [LICENSE](LICENSE).

This project is not affiliated with or endorsed by Anthropic or Yemot HaMashiach.
