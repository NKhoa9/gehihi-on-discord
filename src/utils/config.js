import fs from "fs";
import path from "path";
import { logger } from "./logger.js";

export const CONFIG_FILE = path.resolve("settings/config.json");

export function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf-8"));
  } catch (err) {
    logger.warn("Failed to load settings/config.json, using defaults:", err.message);
    return {};
  }
}

export function saveConfig(config) {
  try {
    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), "utf-8");
    return true;
  } catch (err) {
    logger.error("Failed to save settings/config.json:", err.message);
    throw err;
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
