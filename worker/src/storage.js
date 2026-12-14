// שמירת שיחות ומצב שיחת טלפון ב-Cloudflare KV.
export async function listChats(env) {
  const raw = await env.KV.get("chats:index");
  return raw ? JSON.parse(raw) : [];
}
export async function getChat(env, id) {
  const raw = await env.KV.get(`chat:${id}`);
  return raw ? JSON.parse(raw) : null;
}
export async function saveChat(env, chat) {
  chat.updated = Date.now();
  if (!chat.provider) chat.provider = "claude";
  await env.KV.put(`chat:${chat.id}`, JSON.stringify(chat));
  await upsertIndex(env, { id: chat.id, title: chat.title, provider: chat.provider, updated: chat.updated });
  return chat;
}
export async function createChat(env, title, provider = "claude") {
  const chat = {
    id: crypto.randomUUID(),
    title: (title || "שיחה חדשה").slice(0, 80),
    provider,
    created: Date.now(),
    updated: Date.now(),
    messages: []
  };
  await saveChat(env, chat);
  return chat;
}
export async function deleteChat(env, id) {
  await env.KV.delete(`chat:${id}`);
  const index = await listChats(env);
  const filtered = index.filter((c) => c.id !== id);
  await env.KV.put("chats:index", JSON.stringify(filtered));
}
export async function appendMessage(env, chatId, role, content) {
  let chat = await getChat(env, chatId);
  if (!chat) return null;
  chat.messages.push({ role, content, ts: Date.now() });
  if (chat.title === "שיחה חדשה" && role === "user" && chat.messages.filter((m) => m.role === "user").length === 1) {
    chat.title = content.slice(0, 40).replace(/\s+/g, " ").trim() || chat.title;
  }
  await saveChat(env, chat);
  return chat;
}
export async function importChat(env, { title, messages, provider }) {
  if (!Array.isArray(messages)) throw new Error("messages must be an array");
  const chat = {
    id: crypto.randomUUID(),
    title: (title || "שיחה מיובאת").slice(0, 80),
    provider: "claude",
    created: Date.now(),
    updated: Date.now(),
    messages: messages.map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: String(m.content || "").slice(0, 2e5),
      ts: m.ts || Date.now()
    }))
  };
  await saveChat(env, chat);
  return chat;
}
async function upsertIndex(env, entry) {
  const index = await listChats(env);
  const without = index.filter((c) => c.id !== entry.id);
  without.unshift(entry);
  without.sort((a, b) => b.updated - a.updated);
  await env.KV.put("chats:index", JSON.stringify(without.slice(0, 500)));
}
export async function getCallState(env, callId) {
  const raw = await env.KV.get(`call:${callId}`);
  return raw ? JSON.parse(raw) : null;
}
export async function setCallState(env, callId, state) {
  await env.KV.put(`call:${callId}`, JSON.stringify(state), { expirationTtl: 3600 });
}
