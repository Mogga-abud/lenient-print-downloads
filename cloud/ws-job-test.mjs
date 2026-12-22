import WebSocket from "ws";
const jwt = process.argv[2];
const ws = new WebSocket(`ws://localhost:3000/ws/device?token=${jwt}`);
ws.on("open", () => {
  console.log("CONNECTED");
  ws.send(JSON.stringify({ type: "ping" }));
});
ws.on("message", (m) => {
  const data = JSON.parse(m.toString());
  console.log("MSG:", JSON.stringify(data));
  if (data.type === "job") {
    ws.send(JSON.stringify({ type: "ack", job_id: data.job_id, status: "delivered" }));
    setTimeout(() => {
      ws.send(JSON.stringify({ type: "ack", job_id: data.job_id, status: "completed" }));
    }, 500);
  }
});
ws.on("close", (code, reason) => console.log("CLOSED", code, reason.toString()));
ws.on("error", (e) => console.log("ERR:", e.message));
setTimeout(() => { console.log("Timeout — closing"); ws.close(); }, 20000);
