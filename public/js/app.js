const auth = document.getElementById("auth");
const chat = document.getElementById("chat");
const authError = document.getElementById("auth-error");
const messages = document.getElementById("messages");
const roomList = document.getElementById("room-list");
const roomName = document.getElementById("room-name");
const online = document.getElementById("online");
const text = document.getElementById("text");

let socket;
let me;
let rooms = [];
let currentRoom = "lobby";

function showError(message) {
    authError.hidden = false;
    authError.textContent = message;
}

function toast(message) {
    const node = document.getElementById("toast");
    node.hidden = false;
    node.textContent = message;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => {
        node.hidden = true;
    }, 2400);
}

async function request(url, body) {
    const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || "请求失败");
    return data;
}

function formatTime(iso) {
    const date = new Date(iso);
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function addBubble(message, stick) {
    const node = document.createElement("article");
    node.className = message.username === me.username ? "bubble mine" : "bubble";
    const who = document.createElement("div");
    who.className = "who";
    const name = document.createElement("span");
    name.textContent = message.username;
    const time = document.createElement("time");
    time.textContent = formatTime(message.createdAt);
    who.append(name, time);
    const body = document.createElement("p");
    body.textContent = message.text;
    node.append(who, body);
    messages.append(node);
    if (stick) messages.scrollTop = messages.scrollHeight;
}

function renderRooms() {
    roomList.replaceChildren();
    rooms.forEach((room) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "room-btn" + (room.id === currentRoom ? " active" : "");
        button.textContent = room.name;
        button.addEventListener("click", () => {
            currentRoom = room.id;
            roomName.textContent = room.name;
            messages.replaceChildren();
            renderRooms();
            socket.emit("join", { room: room.id });
        });
        roomList.append(button);
    });
}

function renderPresence(list) {
    online.replaceChildren();
    list.forEach((person) => {
        const item = document.createElement("li");
        const room = rooms.find((entry) => entry.id === person.room);
        item.textContent = `${person.username} · ${room ? room.name : "大厅"}`;
        online.append(item);
    });
}

function connect() {
    socket = io();
    socket.on("ready", (payload) => {
        me = payload.me;
        rooms = payload.rooms;
        currentRoom = "lobby";
        roomName.textContent = "大厅";
        renderRooms();
        renderPresence(payload.presence);
        socket.emit("join", { room: "lobby" });
    });
    socket.on("history", (payload) => {
        if (payload.room !== currentRoom) return;
        messages.replaceChildren();
        payload.messages.forEach((message) => addBubble(message, false));
        messages.scrollTop = messages.scrollHeight;
    });
    socket.on("chat", (message) => {
        if (message.room !== currentRoom) return;
        addBubble(message, true);
    });
    socket.on("presence", renderPresence);
    socket.on("error_msg", (payload) => toast(payload.message));
    socket.on("connect_error", () => toast("连接失败，请重新登录"));
}

document.getElementById("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
        await request("/api/login", { username: form.get("username"), password: form.get("password") });
        enter();
    } catch (error) {
        showError(error.message);
    }
});

document.getElementById("register-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
        await request("/api/register", { username: form.get("username"), password: form.get("password") });
        enter();
    } catch (error) {
        showError(error.message);
    }
});

document.getElementById("composer").addEventListener("submit", (event) => {
    event.preventDefault();
    const value = text.value.trim();
    if (!value || !socket) return;
    socket.emit("message", { room: currentRoom, text: value }, (result) => {
        if (result && result.ok) text.value = "";
    });
});

document.getElementById("logout").addEventListener("click", async () => {
    socket?.disconnect();
    await request("/api/logout", {});
    chat.hidden = true;
    auth.hidden = false;
});

function enter() {
    auth.hidden = true;
    chat.hidden = false;
    connect();
}

fetch("/api/me").then(async (response) => {
    if (!response.ok) return;
    enter();
});
