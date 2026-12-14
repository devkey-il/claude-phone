// Claude Phone — שיחה עם Claude מטלפון רגיל, דרך שלוחת API בימות המשיח.
//   /yemot        — הכתובת שימות המשיח פונה אליה (ראו yemot/ext.ini.example)
//   /api/...      — ניהול השיחות השמורות (מוגן ב-VIEWER_PASSWORD, בכותרת Authorization: Bearer ...)
//   /admin-tts    — יצירת הקלטות תפריט בקול של Gemini (מוגן ב-TTS_KEY; רשות)
import { handleYemot, yemotDownload } from "./yemot.js";
import { transcribeAudioWithGemini } from "./claude.js";
import { listChats, getChat, deleteChat, importChat, createChat } from "./storage.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (request.method === "OPTIONS") {
        return corsResponse(new Response(null, { status: 204 }));
      }
      if (url.pathname === "/yemot") {
        return handleYemot(request, env, url, ctx);
      }
      if (url.pathname === "/admin-tts" && request.method === "POST") {
        // יצירת הקלטות התפריט בקול של Gemini (ברירת מחדל: Orus) — מוגן במפתח TTS_KEY
        if (!env.TTS_KEY || request.headers.get("x-tts-key") !== env.TTS_KEY) return new Response("forbidden", { status: 403 });
        const { text, voice = "Orus", model = "gemini-2.5-flash-preview-tts", style = "" } = await request.json();
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
          body: JSON.stringify({
            contents: [{ parts: [{ text: (style ? style + ": " : "") + text }] }],
            generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
          }),
        });
        if (!r.ok) return new Response("gemini " + r.status + " " + (await r.text()).slice(0, 400), { status: 502 });
        const j = await r.json();
        const part = j.candidates?.[0]?.content?.parts?.find((x) => x.inlineData);
        if (!part) return new Response("no audio " + JSON.stringify(j).slice(0, 600), { status: 502 });
        return new Response(JSON.stringify({ mime: part.inlineData.mimeType, data: part.inlineData.data }), { headers: { "content-type": "application/json" } });
      }
      if (url.pathname.startsWith("/api/")) {
        if (!checkViewerAuth(request, env)) {
          return corsResponse(new Response("unauthorized", { status: 401 }));
        }
        return corsResponse(await handleApi(request, env, url));
      }
      return new Response("Claude Phone Bridge", { status: 200 });
    } catch (err) {
      console.error(err);
      return new Response("error", { status: 500 });
    }
  }
};
function checkViewerAuth(request, env) {
  if (!env.VIEWER_PASSWORD) return false;
  const auth = request.headers.get("authorization") || "";
  const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  return safeEqual(given, env.VIEWER_PASSWORD);
}
function safeEqual(a, b) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}
async function handleApi(request, env, url) {
  const path = url.pathname;
  if (path === "/api/chats" && request.method === "GET") {
    const chats = await listChats(env);
    return jsonResponse(chats);
  }
  const chatIdMatch = path.match(/^\/api\/chat\/([a-zA-Z0-9-]+)$/);
  if (chatIdMatch) {
    const id = chatIdMatch[1];
    if (request.method === "GET") {
      const chat = await getChat(env, id);
      return chat ? jsonResponse(chat) : new Response("not found", { status: 404 });
    }
    if (request.method === "DELETE") {
      await deleteChat(env, id);
      return jsonResponse({ ok: true });
    }
  }
  if (path === "/api/import" && request.method === "POST") {
    const body = await request.json();
    const chat = await importChat(env, body);
    return jsonResponse(chat);
  }
  if (path === "/api/transcribe-test" && request.method === "POST") {
    const t0 = Date.now();
    const ypath = url.searchParams.get("yemot");
    const bytes = ypath ? await yemotDownload(env, ypath) : new Uint8Array(await request.arrayBuffer());
    const t1 = Date.now();
    const engine = url.searchParams.get("engine") || "";
    const text = await transcribeAudioWithGemini(engine === "gemini" ? { ...env, AI: null } : env, bytes);
    return jsonResponse({ text, bytes: bytes.length, downloadMs: t1 - t0, transcribeMs: Date.now() - t1 });
  }
  if (path === "/api/yemot-file" && request.method === "GET") {
    const bytes = await yemotDownload(env, url.searchParams.get("path") || "");
    return new Response(new TextDecoder().decode(bytes), { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  if (path === "/api/yemot-upload" && request.method === "POST") {
    const target = url.searchParams.get("path") || "";
    if (!/^ivr2:\/[\w\/.-]+\.wav$/.test(target)) return new Response("bad path", { status: 400 });
    const fd = new FormData();
    fd.append("token", `${env.YEMOT_USERNAME}:${env.YEMOT_PASSWORD}`);
    fd.append("path", target);
    fd.append("convertAudio", "0");
    fd.append("file", new Blob([await request.arrayBuffer()], { type: "audio/wav" }), target.split("/").pop());
    const r = await fetch("https://www.call2all.co.il/ym/api/UploadFile", { method: "POST", body: fd });
    return new Response(await r.text(), { status: r.status, headers: { "content-type": "application/json" } });
  }
  if (path === "/api/new" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const chat = await createChat(env, body.title || "שיחה חדשה");
    return jsonResponse(chat);
  }
  return new Response("not found", { status: 404 });
}
function jsonResponse(data) {
  return new Response(JSON.stringify(data), {
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}
function corsResponse(res) {
  return res;
}
