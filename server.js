
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));

const rooms = new Map();
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateCode() {
  let code;
  do {
    code = Array.from(
      { length: 5 },
      () => alphabet[crypto.randomInt(alphabet.length)]
    ).join("");
  } while (rooms.has(code));
  return code;
}

io.on("connection", socket => {
  socket.on("create-room", callback => {
    if (typeof callback !== "function") return;

    const code = generateCode();

    rooms.set(code, {
      host: socket.id,
      members: new Set([socket.id]),
      viewers: new Set(),
      streaming: false
    });

    socket.join(code);
    socket.data.room = code;
    socket.data.role = "host";

    callback({ success: true, code });
  });

  socket.on("join-room", code => {
    code = String(code || "").toUpperCase().trim();

    const room = rooms.get(code);

    if (!room) {
      return socket.emit("room-error", "Sala não encontrada.");
    }

    if (room.members.size >= 6) {
      return socket.emit("room-error", "Sala cheia.");
    }

    if (socket.data.room) return;

    room.members.add(socket.id);
    room.viewers.add(socket.id);

    socket.join(code);
    socket.data.room = code;
    socket.data.role = "viewer";

    socket.emit("room-joined", {
      code,
      streaming: room.streaming,
      hostId: room.host
    });

    io.to(code).emit("participants", room.members.size);

    io.to(room.host).emit("viewer-joined", {
      viewerId: socket.id
    });
  });

  socket.on("start-stream", () => {
    const room = rooms.get(socket.data.room);
    if (!room || room.host !== socket.id) return;

    room.streaming = true;
    io.to(socket.data.room).emit("stream-status", true);
  });

  socket.on("stop-stream", () => {
    const room = rooms.get(socket.data.room);
    if (!room || room.host !== socket.id) return;

    room.streaming = false;
    io.to(socket.data.room).emit("stream-status", false);
  });

  socket.on("offer", ({ target, offer } = {}) => {
    const room = rooms.get(socket.data.room);
    if (!room || room.host !== socket.id ||
        !room.viewers.has(target)) return;

    io.to(target).emit("offer", {
      offer,
      hostId: socket.id
    });
  });

  socket.on("answer", ({ target, answer } = {}) => {
    const room = rooms.get(socket.data.room);
    if (!room || room.host !== target ||
        !room.viewers.has(socket.id)) return;

    io.to(target).emit("answer", {
      answer,
      viewerId: socket.id
    });
  });

  socket.on("ice-candidate", ({ target, candidate } = {}) => {
    const room = rooms.get(socket.data.room);
    if (!room || !room.members.has(target)) return;

    io.to(target).emit("ice-candidate", {
      candidate,
      sender: socket.id
    });
  });

  socket.on("delete-room", () => {
    const code = socket.data.room;
    const room = rooms.get(code);

    if (!room || room.host !== socket.id) return;

    io.to(code).emit("room-closed");

    for (const id of room.members) {
      const member = io.sockets.sockets.get(id);
      if (member) {
        member.leave(code);
        delete member.data.room;
        delete member.data.role;
      }
    }

    rooms.delete(code);
  });

  socket.on("leave-room", () => leaveRoom(socket));
  socket.on("disconnect", () => leaveRoom(socket));

  function leaveRoom(client) {
    const code = client.data.room;
    if (!code) return;

    const room = rooms.get(code);
    if (!room) return;

    if (room.host === client.id) {
      io.to(code).emit("room-closed");

      for (const id of room.members) {
        const member = io.sockets.sockets.get(id);
        if (member) {
          member.leave(code);
          delete member.data.room;
          delete member.data.role;
        }
      }

      rooms.delete(code);
      return;
    }

    room.members.delete(client.id);
    room.viewers.delete(client.id);

    client.leave(code);
    delete client.data.room;
    delete client.data.role;

    io.to(room.host).emit("viewer-left", client.id);
    io.to(code).emit("participants", room.members.size);
  }
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`UltraScreen rodando na porta ${PORT}`);
});
