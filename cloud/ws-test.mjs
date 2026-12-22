import WebSocket from "ws";

const jwt = process.argv[2];
if (!jwt) {
  console.error("Usage: node ws-test.mjs <device_jwt>");
  process.exit(1);
}

const ws = new WebSocket(`ws://localhost:3000/ws/device?token=${jwt}`);

ws.on("open", () => {
  console.log("CONNECTED");
  ws.send(JSON.stringify({ type: "ping" }));
  setTimeout(() => {
    console.log("Closing after 5s...");
    ws.close();
  }, 5000);
});

ws.on("message", (m) => console.log("MSG:", m.toString()));
ws.on("close", (code, reason) => console.log("CLOSED code=" + code, "reason=" + reason.toString()));
ws.on("error", (e) => console.log("ERR:", e.message));
