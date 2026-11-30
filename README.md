# 简易聊天室

按简历中的技术栈重做的可运行版本：Node.js、Express、Socket.IO。支持注册登录、三个房间的多用户实时聊天。

进入房间只回放最近 50 条消息。默认限制同一用户 3 秒内最多发送 5 条。

## 运行

```powershell
npm install
npm start
```

打开 http://127.0.0.1:3000 。用两个浏览器窗口分别注册，即可看到实时消息和在线用户。

## 测试

```powershell
npm test
```
