import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { errorHandler } from "./middleware/error-handler.js";
import healthRoute from "./routes/health.js";
import statusRoute from "./routes/status.js";
import issueRoutes from "./routes/issues.js";
import userRoutes from "./routes/users.js";
import commentRoutes from "./routes/comments.js";
import blockageRoutes from "./routes/blockages.js";
import syncRoutes from "./routes/sync.js";
import roadmapRoutes from "./routes/roadmaps.js";
import milestoneRoutes from "./routes/milestones.js";
import sessionRoutes from "./routes/sessions.js";
import configRoutes from "./routes/config.js";
import trackerInitRoutes from "./routes/tracker-init.js";

const app = new Hono();

// Middleware
app.use("/api/*", cors());
app.use("/api/*", logger());

// API routes
app.route("/api/health", healthRoute);
app.route("/api/status", statusRoute);
app.route("/api/issues", issueRoutes);
app.route("/api/issues", commentRoutes);
app.route("/api/issues", blockageRoutes);
app.route("/api/users", userRoutes);
app.route("/api/sync", syncRoutes);
app.route("/api/roadmaps", roadmapRoutes);
app.route("/api/milestones", milestoneRoutes);
app.route("/api/issues", sessionRoutes);
app.route("/api/config", configRoutes);
app.route("/api/tracker", trackerInitRoutes);

// Global error handler
app.onError(errorHandler);

const port = parseInt(process.env.PORT || "3001", 10);
console.log(`Server running on http://localhost:${port}`);

export default {
  port,
  fetch: app.fetch,
};
