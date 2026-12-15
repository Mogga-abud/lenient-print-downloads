import { getSettings } from "../config/settings.js";

type LogLevel = "debug" | "info" | "warn" | "error";
const levels: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

function log(level: LogLevel, scope: string, message: string, error?: any) {
  const settings = getSettings();
  const currentLevel = (settings.logLevel as LogLevel) || "info";
  
  if (levels[level] >= levels[currentLevel]) {
    const time = new Date().toISOString();
    const prefix = `[${time}] [${level.toUpperCase()}] [${scope}]`;
    
    if (level === "error" && error) {
      console.error(prefix, message, error);
    } else if (level === "warn") {
      console.warn(prefix, message);
    } else {
      console.log(prefix, message);
    }
  }
}

export const logger = {
  debug: (scope: string, msg: string) => log("debug", scope, msg),
  info: (scope: string, msg: string) => log("info", scope, msg),
  warn: (scope: string, msg: string) => log("warn", scope, msg),
  error: (scope: string, msg: string, err?: any) => log("error", scope, msg, err),
};