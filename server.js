const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

let waiting = null;
const partnerOf = new Map();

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
      if (requeue) pair(partner);
    }
  }
}

io.on("connection", (socket) => {
  pair(socket);
  socket.on("msg", (text) => {
    const p = partnerOf.get(socket.id);
    if (p && typeof text === "string" && text.trim()) {
      io.to(p).emit("msg", text.trim().slice(0, 500));
    }
  });
  socket.on("seen", () => {
    const p = partnerOf.get(socket.id);
    if (p) io.to(p).emit("seen");
  });
  socket.on("next", () => {
    unpair(socket, true);
    pair(socket);
  });
  socket.on("disconnect", () => unpair(socket, false));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log("Listening on", PORT));
