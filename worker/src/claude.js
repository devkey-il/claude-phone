// Claude (תשובות) ותמלול ההקלטה (Workers AI Whisper, ואם נכשל — Gemini).
const SYSTEM_PROMPT = `אתה עוזר קולי בשיחת טלפון. התשובות שלך יוקראו בהקראה אוטומטית ב-TTS עברי.
כללי מענה חשובים:
- תשובות קצרות וברורות - עד 3-4 משפטים כשאפשר
- אל תשתמש בטבלאות, רשימות ממוספרות, או עיצוב markdown (נקרא רע ב-TTS)
- אל תכתוב קוד ארוך כקטעי טקסט - תן את העקרונות במילים
- בעברית תקנית וברורה
- אם התשובה דורשת פירוט - תחלק אותה ותאמר "האם אפרט עוד?"`;

// שאלה ל-Claude עם כל היסטוריית השיחה (עם prompt caching, כדי שהמשך שיחה יהיה זול ומהיר)
export async function askClaude(env, chat, newUserMessage) {
  const body = {
    model: env.CLAUDE_MODEL || "claude-sonnet-5-5",
    max_tokens: Number(env.MAX_ANSWER_TOKENS || 500),
    system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    messages: null
  };
  const messages = [
    ...chat.messages.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: newUserMessage }
  ];
  if (messages.length >= 2) {
    const cacheIdx = messages.length - 2;
    messages[cacheIdx] = {
      role: messages[cacheIdx].role,
      content: [
        { type: "text", text: messages[cacheIdx].content, cache_control: { type: "ephemeral" } }
      ]
    };
  }
  body.messages = messages;
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15e3) // עד 15 שניות לתשובה
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Claude API ${res.status}: ${txt.slice(0, 200)}`);
  }
  const data = await res.json();
  const text = (data.content || []).filter((c) => c.type === "text").map((c) => c.text).join(" ").trim();
  return { text: text || "לא התקבלה תשובה." };
}

export async function transcribeAudioWithGemini(env, audioBytes, mimeType = "audio/wav") {
  const b64 = base64FromBytes(audioBytes);
  if (env.AI) {
    try {
      const r = await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio: b64, language: "he" });
      const t = (r && r.text || "").trim();
      if (t) return t;
    } catch (e) {
      console.error("whisper failed", e);
    }
  }
  if (!env.GEMINI_API_KEY) return "";
  return transcribeGemini(env, b64, mimeType);
}
async function transcribeGemini(env, b64, mimeType) {
  const body = {
    contents: [{
      role: "user",
      parts: [
        { text: "תמלל את ההקלטה הזו לעברית. החזר רק את התמלול, ללא שום טקסט נוסף, ללא מרכאות." },
        { inline_data: { mime_type: mimeType, data: b64 } }
      ]
    }],
    generationConfig: { temperature: 0 }
  };
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_TRANSCRIBE_MODEL || "gemini-3.1-flash-lite"}:generateContent`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8e3)
    }
  );
  if (!res.ok) throw new Error(`Gemini transcribe ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return (data.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
}
function base64FromBytes(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
  }
  return btoa(s);
}
