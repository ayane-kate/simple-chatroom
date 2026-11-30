import express from "express";
import session from "express-session";
import { createServer } from "http";
import { Server } from "socket.io";
import { scryptSync, randomBytes, timingSafeEqual } from "crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath, pathToFileURL } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));

export const ROOMS = [
    { id: "lobby", name: "大厅" },
    { id: "study", name: "学习" },
    { id: "casual", name: "闲聊" }
];

const HISTORY_LIMIT = 50;

function dataFile() {
    return process.env.DATA_PATH || join(__dirname, "data", "store.json");
}

function loadStore() {
    const file = dataFile();
    if (!existsSync(file)) {
        return { users: [], messages: [], seq: 1 };
    }
    return JSON.parse(readFileSync(file, "utf8"));
}

function saveStore(store) {
    const file = dataFile();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(store));
}

function hashPassword(password) {
    const salt = randomBytes(16).toString("hex");
    const hash = scryptSync(password, salt, 32).toString("hex");
    return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
    const [salt, hash] = stored.split(":");
    const actual = Buffer.from(hash, "hex");
    const expected = scryptSync(password, salt, 32);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function validUsername(username) {
    return typeof username === "string" && /^[A-Za-z0-9_\u4e00-\u9fa5]{2,16}$/.test(username);
}

function recentMessages(store, room) {
    return store.messages.filter((item) => item.room === room).slice(-HISTORY_LIMIT);
}

export function createChatServer() {
    const app = express();
    const httpServer = createServer(app);
    const io = new Server(httpServer);
    const buckets = new Map();
    const sessionMiddleware = session({
        secret: process.env.SESSION_SECRET || "chatroom-dev-secret",
        resave: false,
        saveUninitialized: false,
        cookie: { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 }
    });

    app.use(express.json());
    app.use(sessionMiddleware);
    app.use(express.static(join(__dirname, "public")));

    app.post("/api/register", (req, res) => {
        const username = String(req.body?.username || "").trim();
        const password = String(req.body?.password || "");
        if (!validUsername(username)) {
            return res.status(400).json({ message: "用户名需为 2-16 位字母、数字或中文" });
        }
        if (password.length < 6) {
            return res.status(400).json({ message: "密码至少 6 位" });
        }
        const store = loadStore();
        if (store.users.some((user) => user.username === username)) {
            return res.status(400).json({ message: "用户名已存在" });
        }
        const user = { id: store.seq++, username, passwordHash: hashPassword(password) };
        store.users.push(user);
        saveStore(store);
        req.session.user = { id: user.id, username: user.username };
        res.json({ id: user.id, username: user.username });
    });

    app.post("/api/login", (req, res) => {
        const username = String(req.body?.username || "").trim();
        const password = String(req.body?.password || "");
        const store = loadStore();
        const user = store.users.find((item) => item.username === username);
        if (!user || !verifyPassword(password, user.passwordHash)) {
            return res.status(400).json({ message: "用户名或密码错误" });
        }
        req.session.user = { id: user.id, username: user.username };
        res.json(req.session.user);
    });

    app.post("/api/logout", (req, res) => {
        req.session.destroy(() => res.json({ ok: true }));
    });

    app.get("/api/me", (req, res) => {
        if (!req.session.user) {
            return res.status(401).json({ message: "请先登录" });
        }
        res.json(req.session.user);
    });

    io.engine.use(sessionMiddleware);
    io.use((socket, next) => {
        const user = socket.request.session?.user;
        if (!user) return next(new Error("未登录"));
        socket.user = user;
        next();
    });

    function presence() {
        const users = new Map();
        for (const socket of io.sockets.sockets.values()) {
            if (!socket.user) continue;
            users.set(socket.user.id, {
                id: socket.user.id,
                username: socket.user.username,
                room: socket.roomId || "lobby"
            });
        }
        return [...users.values()];
    }

    function allowSend(userId) {
        const limit = Number(process.env.RATE_LIMIT || 5);
        const windowMs = Number(process.env.RATE_WINDOW_MS || 3000);
        const now = Date.now();
        const recent = (buckets.get(userId) || []).filter((time) => now - time < windowMs);
        if (recent.length >= limit) {
            buckets.set(userId, recent);
            return false;
        }
        recent.push(now);
        buckets.set(userId, recent);
        return true;
    }

    io.on("connection", (socket) => {
        socket.emit("ready", { rooms: ROOMS, me: socket.user, presence: presence() });

        socket.on("join", (payload = {}) => {
            const room = payload.room;
            if (!ROOMS.some((item) => item.id === room)) return;
            if (socket.roomId) socket.leave(socket.roomId);
            socket.roomId = room;
            socket.join(room);
            const store = loadStore();
            socket.emit("history", { room, messages: recentMessages(store, room) });
            io.emit("presence", presence());
        });

        socket.on("message", (payload = {}, ack) => {
            const room = payload.room;
            const text = String(payload.text || "").trim().slice(0, 500);
            const reply = (body) => {
                if (typeof ack === "function") ack(body);
            };
            if (!text || !ROOMS.some((item) => item.id === room) || socket.roomId !== room) {
                reply({ ok: false, message: "消息无效" });
                return;
            }
            if (text.length === 500 && String(payload.text || "").trim().length > 500) {
                socket.emit("error_msg", { message: "消息不能超过 500 字" });
                reply({ ok: false, message: "消息不能超过 500 字" });
                return;
            }
            if (!allowSend(socket.user.id)) {
                const body = { ok: false, message: "发送太频繁，请稍后再试" };
                socket.emit("error_msg", body);
                reply(body);
                return;
            }
            const store = loadStore();
            const message = {
                id: store.seq++,
                room,
                userId: socket.user.id,
                username: socket.user.username,
                text,
                createdAt: new Date().toISOString()
            };
            store.messages.push(message);
            saveStore(store);
            io.to(room).emit("chat", message);
            reply({ ok: true, message });
        });

        socket.on("disconnect", () => io.emit("presence", presence()));
    });

    return httpServer;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
    const port = Number(process.env.PORT || 3000);
    createChatServer().listen(port, () => {
        console.log(`聊天室已启动 http://127.0.0.1:${port}`);
    });
}
