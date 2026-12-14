// השלוחה בימות המשיח (type=api): כל לחיצה / הקלטה מגיעה לכאן, והתשובה היא פקודות לימות המשיח.
// זרימה: תפריט → הקלטה → הורדת ההקלטה מימות המשיח → תמלול → Claude → הקראת התשובה בקול (TTS של ימות המשיח).
// בזמן ש-Claude חושב, המתקשר שומע נעימת המתנה (cp_m00..cp_m11), והמערכת בודקת כל שנייה אם התשובה מוכנה.
import { listChats, getChat, createChat, appendMessage, getCallState, setCallState } from "./storage.js";
import { askClaude, transcribeAudioWithGemini } from "./claude.js";

const MAX_RECORD_SEC = 120; // אורך הקלטה מקסימלי בשניות
export async function handleYemot(request, env, url, ctx) {
  const p = await collectParams(request, url);
  // סוד משותף עם ההגדרה בימות המשיח (api_add_0=secret=...), כדי שאף אחד אחר לא יפנה לכתובת הזו
  if (env.YEMOT_SECRET && p.get("secret") !== env.YEMOT_SECRET) {
    return new Response("forbidden", { status: 403 });
  }
  if (p.get("hangup") === "yes") return yemotResponse([]);
  const callId = p.get("ApiCallId") || crypto.randomUUID();
  const phone = p.get("ApiPhone") || "";
  // רק מספרים מורשים (ALLOWED_PHONE, אפשר כמה מופרדים בפסיק). השוואה לפי 9 הספרות האחרונות
  const allowed = String(env.ALLOWED_PHONE || "").split(",").map(last9).filter((x) => x.length === 9);
  if (!allowed.includes(last9(phone))) {
    return yemotResponse(["f-cp_unauthorized", "go_to_folder=hangup"]);
  }
  let state = await getCallState(env, callId) || { stage: "menu", n: 0 };
  try {
    const response = await step(env, state, p, ctx, callId);
    await setCallState(env, callId, state);
    return response;
  } catch (err) {
    console.error(err);
    const params = {};
    for (const [k, v] of p) params[k] = v;
    await env.KV.put(`debug:${Date.now()}`, JSON.stringify({ stage: state.stage, error: String(err && err.message || err), params }), { expirationTtl: 259200 }).catch(() => {
    });
    if (state.chatId) {
      const r = recordResponse(state, ["f-cp_error"]);
      await setCallState(env, callId, state);
      return r;
    }
    return yemotResponse(["f-cp_error", "go_to_folder=hangup"]);
  }
}
const PAGE = 3; // כמה שיחות קודמות מוקראות בכל עמוד
const MELODY_PARTS = 12; // קטעי נעימת ההמתנה
async function step(env, state, p, ctx, callId) {
  // תחילת שיחה: ברכה ותפריט — 1 שיחה חדשה, 2 שיחות קודמות
  if (state.stage === "menu") return subMenu(state, ["f-cp_welcome"]);
  if (state.stage === "main") {
    const d = (p.get(`m${state.n}`) || "").trim();
    if (d === "1") {
      const chat = await createChat(env, "שיחה חדשה");
      state.chatId = chat.id;
      return recordResponse(state, ["f-cp_new_chat"]);
    }
    if (d === "2") {
      const all = (await listChats(env)).filter((c) => c.title !== "שיחה חדשה");
      state.history = all.map((c) => ({ id: c.id, title: c.title }));
      state.page = 0;
      if (!state.history.length) return subMenu(state, ["f-cp_no_chats"]);
      return historyMenu(state);
    }
    return subMenu(state, ["f-cp_invalid"]);
  }
  if (state.stage === "history") {
    const d = (p.get(`h${state.n}`) || "").trim();
    if (d === "0") return subMenu(state);
    const start = state.page * PAGE;
    const hasMore = state.history.length > start + PAGE;
    if (d === "4") {
      if (!hasMore) return historyMenu(state, ["f-cp_no_more"]);
      state.page++;
      return historyMenu(state);
    }
    const entry = state.history[start + parseInt(d, 10) - 1];
    if (!entry || !/^[1-3]$/.test(d)) return historyMenu(state, ["f-cp_invalid"]);
    const chat = await getChat(env, entry.id);
    if (!chat) return historyMenu(state, ["f-cp_invalid"]);
    state.chatId = chat.id;
    state.history = null;
    return recordResponse(state, [say(chat.title.split(" ").slice(0, 6).join(" ")), "f-cp_cont_chat"]);
  }
  if (state.stage === "listening") {
    const recPath = p.get(`rec${state.n}`) || "";
    if (!recPath || recPath === "None") return recordResponse(state, ["f-cp_no_audio"]);
    const jobKey = `job:${callId}:${state.n}`;
    state.job = jobKey;
    state.jobStarted = Date.now();
    state.waits = 0;
    const path = toYemotPath(recPath, state.recFile, p.get("ApiExtension"));
    ctx.waitUntil(runJob(env, jobKey, state.chatId, path));
    return waitResponse(state, "f-cp_wait");
  }
  if (state.stage === "waiting") {
    const raw = await env.KV.get(state.job);
    const job = raw ? JSON.parse(raw) : null;
    if (job && job.status === "done") return recordResponse(state, [sayLong(job.answer)]);
    if (job && job.status === "error") return recordResponse(state, [job.file || "f-cp_error"]);
    if (Date.now() - state.jobStarted > 9e4) return recordResponse(state, ["f-cp_too_long"]);
    return waitResponse(state, `f-cp_m${String(((state.waits || 1) - 1) % MELODY_PARTS).padStart(2, "0")}`);
  }
  return yemotResponse(["go_to_folder=hangup"]);
}
function subMenu(state, before = []) {
  state.n++;
  state.stage = "main";
  return yemotResponse([...before, `read=f-cp_sub_claude=m${state.n},no,1,1,10,No`]);
}
function historyMenu(state, before = []) {
  state.n++;
  state.stage = "history";
  const start = state.page * PAGE;
  const items = state.history.slice(start, start + PAGE);
  const hasMore = state.history.length > start + PAGE;
  const parts = [...before];
  if (state.page === 0) parts.push("f-cp_history");
  items.forEach((c, i) => {
    parts.push(say(c.title.split(" ").slice(0, 6).join(" ")));
    parts.push(`f-cp_press${i + 1}`);
  });
  const prompt = hasMore ? "f-cp_more" : "f-cp_back";
  return yemotResponse([...parts, `read=${prompt}=h${state.n},no,1,1,10,No`]);
}
async function runJob(env, jobKey, chatId, path) {
  const t = { start: Date.now() };
  const put = (obj) => env.KV.put(jobKey, JSON.stringify({ ...obj, t }), { expirationTtl: 3600 });
  try {
    await put({ status: "running" });
    const audio = await yemotDownload(env, path);
    t.download = Date.now() - t.start;
    const transcript = (await transcribeAudioWithGemini(env, audio) || "").trim();
    t.transcribe = Date.now() - t.start - t.download;
    if (!transcript) {
      await put({ status: "error", file: "f-cp_not_understood" });
      return;
    }
    const chat = await getChat(env, chatId);
    const out = await askClaude(env, chat, transcript);
    t.claude = Date.now() - t.start - t.download - t.transcribe;
    await appendMessage(env, chatId, "user", transcript);
    const answer = out.text;
    await appendMessage(env, chatId, "assistant", answer);
    t.total = Date.now() - t.start;
    await put({ status: "done", answer });
    await env.KV.put(`timing:${Date.now()}`, JSON.stringify({ ...t, chars: answer.length, transcript }), { expirationTtl: 604800 });
  } catch (err) {
    console.error(err);
    await put({ status: "error", error: String(err && err.message || err) });
    await env.KV.put(`debug:${Date.now()}`, JSON.stringify({ stage: "job", error: String(err && err.message || err), path, t }), { expirationTtl: 259200 }).catch(() => {
    });
  }
}
function waitResponse(state, text) {
  state.n++;
  state.waits = (state.waits || 0) + 1;
  state.stage = "waiting";
  return yemotResponse([`read=${text}=w${state.n},no,1,1,1,No,no,no,,,1,Ok,None`]);
}
function recordResponse(state, messages) {
  state.n++;
  state.stage = "listening";
  state.recFile = `cp_${Date.now()}`;
  let prompt = "f-cp_next";
  const last = messages[messages.length - 1];
  if (last === "f-cp_new_chat" || last === "f-cp_cont_chat") prompt = messages.pop();
  const read = `read=${prompt}=rec${state.n},no,record,,${state.recFile},no,no,,1,${MAX_RECORD_SEC}`;
  return yemotResponse([...messages, read]);
}
function yemotResponse(parts) {
  const cmds = [];
  let tts = [];
  for (const x of parts) {
    if (x.startsWith("t-") || x.startsWith("f-")) {
      tts.push(x);
      continue;
    }
    if (tts.length) {
      cmds.push(`id_list_message=${tts.join(".")}`);
      tts = [];
    }
    cmds.push(x);
  }
  if (tts.length) cmds.push(`id_list_message=${tts.join(".")}`);
  const body = cmds.join("&");
  return new Response(body, { headers: { "content-type": "text/plain; charset=utf-8" } });
}
function clean(text) {
  return String(text || "").replace(/[*#_`~>\[\](){}]/g, " ").replace(/[.\-"'&|=,?!:;*^%#]/g, " ").replace(/\s+/g, " ").trim();
}
function say(text, _standalone = true) {
  return `t-${clean(text)}`;
}
function sayLong(text) {
  const MAX = 2500;
  let t = String(text || "");
  if (t.length > MAX) t = t.slice(0, MAX) + ". ועוד. אפשר לבקש שאמשיך";
  const segs = t.split(/[.!?\n:;]+/).map(clean).filter(Boolean);
  return segs.length ? segs.map((s) => `t-${s}`).join(".") : "t-לא התקבלה תשובה";
}
function last9(s) {
  return String(s || "").replace(/\D+/g, "").slice(-9);
}
async function collectParams(request, url) {
  const p = new URLSearchParams(url.search);
  if (request.method === "POST") {
    const ct = request.headers.get("content-type") || "";
    try {
      if (ct.includes("application/x-www-form-urlencoded") || ct.includes("multipart/form-data")) {
        const form = await request.formData();
        for (const [k, v] of form) if (typeof v === "string") p.set(k, v);
      } else if (ct.includes("application/json")) {
        const j = await request.json();
        for (const [k, v] of Object.entries(j || {})) p.set(k, String(v));
      }
    } catch (_) {
    }
  }
  return p;
}
function toYemotPath(value, fileName, ext) {
  let v = String(value || "").trim();
  if (v && v.includes("/")) {
    v = v.replace(/^ivr2:/, "");
    if (!v.startsWith("/")) v = "/" + v;
    if (!/\.\w{2,4}$/.test(v)) v += ".wav";
    return "ivr2:" + v;
  }
  const folder = String(ext || "").replace(/^\/+|\/+$/g, "");
  return `ivr2:/${folder ? folder + "/" : ""}${fileName}.wav`;
}
export async function yemotDownload(env, path) {
  const u = new URL("https://www.call2all.co.il/ym/api/DownloadFile");
  u.searchParams.set("token", `${env.YEMOT_USERNAME}:${env.YEMOT_PASSWORD}`);
  u.searchParams.set("path", path);
  const res = await fetch(u.toString());
  if (!res.ok) throw new Error(`Yemot download ${res.status}`);
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("json")) {
    throw new Error(`Yemot download failed: ${(await res.text()).slice(0, 200)}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}
