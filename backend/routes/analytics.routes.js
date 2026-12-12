import express from "express";
import { queueSessionSummary } from "../utils/analyticsService.js";

const router = express.Router();

router.get("/config", (req, res) => {
  res.json({
    clarityProjectId: process.env.CLARITY_PROJECT_ID || "zrv3a7wj17",
  });
});

router.post("/session", (req, res) => {
  try {
    queueSessionSummary(req.body, req);
  } catch (err) {
    console.error("[Analytics] Session handler error:", err.message);
  }
  res.status(204).end();
});

export default router;
