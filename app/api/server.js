const express = require("express");
const os = require("os");
const { Pool } = require("pg");

const app = express();
app.use(express.json());

// ---- Logging that respects LOG_LEVEL (from the ConfigMap) ----
const LOG_LEVEL = process.env.LOG_LEVEL || "info";
const LEVELS = ["debug", "info", "error"];
function log(level, msg) {
  if (LEVELS.indexOf(level) >= LEVELS.indexOf(LOG_LEVEL)) {
    console.log(`[${level}] ${msg}`);
  }
}

// ---- Database connection (settings come from ConfigMap + Secret) ----
const pool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME || "rideboard",
  user: process.env.DB_USER || "postgres",
  password: process.env.DB_PASSWORD,
  connectionTimeoutMillis: 3000,
});

// ---- Health check: is the database reachable? ----
app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok", db: "connected", servedBy: os.hostname(), logLevel: LOG_LEVEL });
  } catch (err) {
    log("error", `health check failed: ${err.message}`);
    res.status(503).json({ status: "error", db: "unreachable", error: err.message, servedBy: os.hostname() });
  }
});

// ---- List rides ----
app.get("/api/rides", async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT id, pickup, dropoff, created_at FROM rides ORDER BY id DESC"
    );
    log("debug", `returned ${rows.length} rides`);
    res.json({ servedBy: os.hostname(), rides: rows });
  } catch (err) {
    log("error", `list rides failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// ---- Create a ride ----
app.post("/api/rides", async (req, res) => {
  const { pickup, dropoff } = req.body || {};
  if (!pickup || !dropoff) {
    return res.status(400).json({ error: "pickup and dropoff are required" });
  }
  try {
    const { rows } = await pool.query(
      "INSERT INTO rides (pickup, dropoff) VALUES ($1, $2) RETURNING id, pickup, dropoff, created_at",
      [pickup, dropoff]
    );
    log("info", `created ride ${rows[0].id}: ${pickup} -> ${dropoff}`);
    res.status(201).json({ servedBy: os.hostname(), ride: rows[0] });
  } catch (err) {
    log("error", `create ride failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// ---- Anything else ----
app.use((req, res) => res.status(404).json({ error: "not found", path: req.path }));

// ---- Start ----
const PORT = Number(process.env.PORT || 3000);
const server = app.listen(PORT, () => {
  log("info", `rideboard api listening on ${PORT}, DB_HOST=${process.env.DB_HOST}`);
});

// ---- Shut down cleanly when Kubernetes stops the pod ----
process.on("SIGTERM", () => {
  log("info", "SIGTERM received, closing server");
  server.close(() => pool.end(() => process.exit(0)));
});