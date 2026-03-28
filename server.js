const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);

const allowedOrigins = process.env.CLIENT_URL
  ? [process.env.CLIENT_URL, 'http://localhost:5173', 'http://localhost:3000']
  : ['http://localhost:5173', 'http://localhost:3000'];

const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

app.use(cors({ origin: allowedOrigins, credentials: true }));
app.use(express.json());

// In-memory room store
const rooms = new Map();

app.get('/health', (req, res) => {
  res.json({ status: 'ok', rooms: rooms.size, timestamp: Date.now() });
});

app.post('/room/create', (req, res) => {
  const roomId = uuidv4().slice(0, 8).toUpperCase();
  rooms.set(roomId, { id: roomId, users: [], createdAt: Date.now() });
  res.json({ roomId });
});

app.get('/room/:roomId/exists', (req, res) => {
  const { roomId } = req.params;
  const exists = rooms.has(roomId.toUpperCase());
  const room = rooms.get(roomId.toUpperCase());
  res.json({
    exists,
    userCount: room ? room.users.length : 0,
    full: room ? room.users.length >= 2 : false,
  });
});

io.on('connection', (socket) => {
  console.log(`[+] Socket connected: ${socket.id}`);

  // ── Join Room ──────────────────────────────────────────────────────────────
  socket.on('join-room', ({ roomId, userName }) => {
    const id = roomId.toUpperCase();

    if (!rooms.has(id)) {
      rooms.set(id, { id, users: [], createdAt: Date.now() });
    }

    const room = rooms.get(id);

    if (room.users.length >= 2) {
      socket.emit('room-full', { roomId: id });
      return;
    }

    // Remove any previous entry (reconnect safety)
    room.users = room.users.filter((u) => u.socketId !== socket.id);

    const user = { socketId: socket.id, userName: userName || 'Anonymous', joinedAt: Date.now() };
    room.users.push(user);

    socket.join(id);
    socket.roomId = id;
    socket.userName = userName;

    console.log(`[Room ${id}] ${userName} joined (${room.users.length}/2)`);

    // Tell the joiner who is already in the room
    socket.emit('room-joined', {
      roomId: id,
      users: room.users,
      isInitiator: room.users.length === 1,
    });

    // Notify others
    socket.to(id).emit('user-joined', { socketId: socket.id, userName });
  });

  // ── WebRTC Signaling ───────────────────────────────────────────────────────
  socket.on('offer', ({ to, offer }) => {
    io.to(to).emit('offer', { from: socket.id, offer });
  });

  socket.on('answer', ({ to, answer }) => {
    io.to(to).emit('answer', { from: socket.id, answer });
  });

  socket.on('ice-candidate', ({ to, candidate }) => {
    io.to(to).emit('ice-candidate', { from: socket.id, candidate });
  });

  // ── In-call messaging (optional) ──────────────────────────────────────────
  socket.on('call-message', ({ roomId, message }) => {
    socket.to(roomId).emit('call-message', { from: socket.id, message });
  });

  // ── Leave / Disconnect ─────────────────────────────────────────────────────
  const leaveRoom = () => {
    const id = socket.roomId;
    if (!id || !rooms.has(id)) return;

    const room = rooms.get(id);
    room.users = room.users.filter((u) => u.socketId !== socket.id);

    console.log(`[Room ${id}] ${socket.userName} left (${room.users.length}/2)`);

    socket.to(id).emit('user-left', { socketId: socket.id, userName: socket.userName });

    if (room.users.length === 0) {
      rooms.delete(id);
      console.log(`[Room ${id}] deleted (empty)`);
    }
  };

  socket.on('leave-room', leaveRoom);
  socket.on('disconnect', () => {
    console.log(`[-] Socket disconnected: ${socket.id}`);
    leaveRoom();
  });
});

// Cleanup stale rooms every 30 min
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, room] of rooms.entries()) {
    if (room.users.length === 0 && room.createdAt < cutoff) {
      rooms.delete(id);
    }
  }
}, 10 * 60 * 1000);

const PORT = process.env.PORT || 4000;
server.listen(PORT, () => {
  console.log(`\n🚀 FaceCall Server running on port ${PORT}`);
  console.log(`   Health: http://localhost:${PORT}/health\n`);
});
