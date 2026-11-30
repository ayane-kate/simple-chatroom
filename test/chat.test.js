import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { io } from "socket.io-client";

process.env.DATA_PATH = join(mkdtempSync(join(tmpdir(), "chat-")), "store.json");
process.env.RATE_LIMIT = "1000";

const { createChatServer } = await import("../server.js");

function cookieHeader(response) {
    return response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
}

async function post(port, path, body, cookie) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(cookie ? { cookie } : {})
        },
        body: JSON.stringify(body)
    });
    const data = await response.json();
    return { status: response.status, data, cookie: cookieHeader(response) || cookie };
}

function connect(port, cookie) {
    return io(`http://127.0.0.1:${port}`, {
        extraHeaders: { cookie },
        transports: ["websocket"]
    });
}

function once(socket, event) {
    return new Promise((resolve) => socket.once(event, resolve));
}

test("register, realtime chat, history cap and rate limit", { timeout: 30000 }, async () => {
    const server = createChatServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    try {
        const alice = await post(port, "/api/register", { username: "alice", password: "secret1" });
        const duplicate = await post(port, "/api/register", { username: "alice", password: "secret1" });
        const bob = await post(port, "/api/register", { username: "bob", password: "secret1" });
        assert.equal(alice.status, 200);
        assert.equal(duplicate.status, 400);
        assert.equal(bob.status, 200);

        const left = connect(port, alice.cookie);
        const right = connect(port, bob.cookie);
        await Promise.all([once(left, "ready"), once(right, "ready")]);
        const leftHistory = once(left, "history");
        const rightHistory = once(right, "history");
        left.emit("join", { room: "lobby" });
        right.emit("join", { room: "lobby" });
        await Promise.all([leftHistory, rightHistory]);

        const incoming = once(right, "chat");
        left.emit("message", { room: "lobby", text: "你好，鲍勃" });
        const received = await incoming;
        assert.equal(received.text, "你好，鲍勃");
        assert.equal(received.username, "alice");

        for (let i = 0; i < 55; i += 1) {
            await new Promise((resolve, reject) => {
                left.timeout(3000).emit("message", { room: "lobby", text: `m${i}` }, (err, result) => {
                    if (err || !result?.ok) reject(err || new Error(result?.message || "发送失败"));
                    else resolve();
                });
            });
        }
        const historyPromise = once(left, "history");
        left.emit("join", { room: "lobby" });
        const history = await historyPromise;
        assert.equal(history.messages.length, 50);
        assert.equal(history.messages.at(-1).text, "m54");

        left.disconnect();
        right.disconnect();

        await new Promise((resolve) => setTimeout(resolve, 3200));
        process.env.RATE_LIMIT = "5";
        process.env.RATE_WINDOW_MS = "3000";
        const limited = connect(port, alice.cookie);
        await once(limited, "ready");
        const studyHistory = once(limited, "history");
        limited.emit("join", { room: "study" });
        await studyHistory;
        let blocked = null;
        for (let i = 0; i < 6; i += 1) {
            const result = await new Promise((resolve) => {
                limited.emit("message", { room: "study", text: `fast${i}` }, resolve);
            });
            if (!result.ok) blocked = result;
        }
        assert.equal(blocked?.message, "发送太频繁，请稍后再试");
        limited.disconnect();
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
