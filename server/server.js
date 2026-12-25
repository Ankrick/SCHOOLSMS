require("dotenv").config();
const express = require("express");
const cors = require("cors");
const connectDB = require("./config/db");
const errorHandler = require("./middleware/errorHandler");
const auth = require("./middleware/auth");
const { requireRole, MANAGE_FINANCE } = require("./middleware/roleGuard");

if (!process.env.JWT_SECRET) {
  console.error("Missing required environment variable: JWT_SECRET");
  process.exit(1);
}

// The logins are optional on purpose: a missing value disables those logins instead of
// taking the whole server down on a deploy where it wasn't set yet.
if (!process.env.OWNER_USERNAME || !process.env.OWNER_PASSWORD) {
  console.warn("OWNER_USERNAME / OWNER_PASSWORD not set — the owner login is disabled.");
}
["FINANCE_ACCOUNTS", "OPERATOR_ACCOUNTS"].forEach((key) => {
  if (!process.env[key]) console.warn(`${key} not set — no ${key.split("_")[0].toLowerCase()} logins.`);
});

const app = express();

connectDB();

app.use(cors());
// Payment slips ride along with "mark invoice paid" as base64 data URLs, which blow past
// body-parser's 100 KB default; the controller caps a single slip at 4 MB.
app.use(express.json({ limit: "10mb" }));

// Lightweight endpoint for uptime pingers — keeps a free-tier host from spinning down idle.
app.get("/health", (_req, res) => res.status(200).json({ status: "ok" }));

app.use("/api/auth", require("./routes/auth"));

// Any signed-in account may READ students and batches; operators get them without fees or
// billing details (the controllers trim the fields). Writing them is owner/finance only,
// enforced per-verb inside these two routers.
app.use("/api/students", auth, require("./routes/students"));
app.use("/api/batches", auth, require("./routes/batches"));

// Billing records — what is owed and what has been collected: owner and finance. Dues are
// derived from each student's billing schedule rather than stored, so there is no monthly
// "generate" step and any month, past or future, can be asked for.
app.use("/api/dues", auth, requireRole(...MANAGE_FINANCE), require("./routes/dues"));
app.use("/api/payment-history", auth, requireRole(...MANAGE_FINANCE), require("./routes/paymentHistory"));
// Settings: finance reads them (invoice previews use the prefix and currency); only the
// owner changes them — enforced per-verb inside the router.
app.use("/api/settings", auth, requireRole(...MANAGE_FINANCE), require("./routes/settings"));

// Payroll, the sales pipeline and destructive data management are the owner's alone.
app.use("/api/teachers", auth, requireRole("owner"), require("./routes/teachers"));
app.use("/api/leads", auth, requireRole("owner"), require("./routes/leads"));
app.use("/api/data", auth, requireRole("owner"), require("./routes/data"));
// Lesson reports (RRD): roles are checked per route inside the router. The worker that
// transcribes and analyses uploads runs in this process; without its keys it waits idle and
// the Lesson Reports tab says what is missing.
app.use("/api/rrd", auth, require("./routes/rrd"));
require("./rrd/worker").start();
require("./rrd/serviceAccountStore").load().then(() => {
  const rrd = require("./rrd/config").setupStatus();
  if (!rrd.ready) console.warn(`Lesson reports not set up. Missing: ${rrd.missing.join("; ")}`);
});

app.use(errorHandler);

const PORT = process.env.PORT || 5001;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
