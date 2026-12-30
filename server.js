const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const GEMINI_KEY = (process.env.GEMINI_API_KEY || "").trim();
const GEMINI_MODEL = (process.env.GEMINI_MODEL || "gemini-3.8-flash").trim();

let waiting = null;
const modeOf = new Map();
const partnerOf = new Map();

async function askAI(text) {
  if (!GEMINI_KEY) return "Missing GEMINI_API_KEY on Render.";

  const modelsToTry = [GEMINI_MODEL, "gemini-3.8-flash"].filter(
    (v, i, a) => v && a.indexOf(v) === i
  );
  const isBearer = GEMINI_KEY.startsWith("AQ.");

  for (const model of modelsToTry) {
    const baseUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const url = isBearer ? baseUrl : `${baseUrl}?key=${encodeURIComponent(GEMINI_KEY)}`;
    const headers = { "Content-Type": "application/json" };
    if (isBearer) headers.Authorization = `Bearer ${GEMINI_KEY}`;

    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text }] }]
        })
      });
      const data = await res.json();
      console.log("Gemini status:", model, res.status);

      if (res.ok) {
        const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (reply) return reply;
        console.log("Gemini empty body:", JSON.stringify(data));
        return "AI gave an empty reply.";
      }

      console.log("Gemini error:", model, res.status, JSON.stringify(data));
      if (res.status === 401 || res.status === 403) {
        return `AI auth failed (${res.status}). Try a fresh key in AI Studio under meany.`;
      }
    } catch (err) {
      console.log("Gemini fetch error:", model, err?.message || err);
    }
  }

  return "AI didn't respond. Check Render Logs for Gemini error.";
}

function pair(socket) {
  if (waiting && waiting.id !== socket.id && waiting.connected) {
    const other = waiting;
    waiting = null;
    partnerOf.set(socket.id, other.id);
    partnerOf.set(other.id, socket.id);
    socket.emit("matched");
    other.emit("matched");
  } else {
    waiting = socket;
    socket.emit("waiting");
  }
}

function unpair(socket, requeue = false) {
  if (waiting && waiting.id === socket.id) waiting = null;
  const partnerId = partnerOf.get(socket.id);
  if (partnerId) {
    partnerOf.delete(socket.id);
    partnerOf.delete(partnerId);
    const partner = io.sockets.sockets.get(partnerId);
    if (partner) {
      partner.emit("left");
      if (requeue && modeOf.get(partner.id) === "human") pair(partner);
    }
  }
}

io.on("connection", async (socket) => {
  const ip = (socket.handshake.headers["x-forwarded-for"] || socket.handshake.address || "")
    .split(",")[0]
    .trim();
  try {
    const r = await fetch(`https://ipapi.co/${ip}/json/`);
    const j = await r.json();
    console.log("User loc:", socket.id, ip, j.city, j.region, j.country_name);
  } catch {
    console.log("User ip:", socket.id, ip);
  }

  modeOf.set(socket.id, "human");
  pair(socket);

  socket.on("mode", (mode) => {
    mode = mode === "ai" ? "ai" : "human";
    modeOf.set(socket.id, mode);
    unpair(socket, true);
    if (mode === "ai") socket.emit("ai_ready");
    else pair(socket);
  });

  socket.on("msg", async (text) => {
    if (typeof text !== "string" || !text.trim()) return;
    const clean = text.trim().slice(0, 500);
    if (modeOf.get(socket.id) === "ai") {
      socket.emit("seen");
      const reply = await askAI(clean);
      socket.emit("msg", reply);
      return;
    }
    const p = partnerOf.get(socket.id);
    if (p) io.to(p).emit("msg", clean);
  });

  socket.on("seen", () => {
    const p = partnerOf.get(socket.id);
    if (p) io.to(p).emit("seen");
  });

  socket.on("next", () => {
    unpair(socket, true);
    if (modeOf.get(socket.id) === "ai") socket.emit("ai_ready");
    else pair(socket);
  });

  socket.on("disconnect", () => {
    modeOf.delete(socket.id);
    unpair(socket, false);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log("Listening on", PORT));
