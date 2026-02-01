import { getState, setState } from "./store.js";

const LA_TIMEZONE = "America/Los_Angeles";
const DEFAULT_ANCHOR = "2026-01-04";
const DEFAULT_ORDER = ["doubles", "singles"];

function getLaParts(date) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: LA_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short"
  });
  const parts = fmt.formatToParts(date);
  const out = {};
  for (const p of parts) {
    if (p.type !== "literal") out[p.type] = p.value;
  }
  return out;
}

function isoFromUtcDate(date) {
  return date.toISOString().slice(0, 10);
}

export function getEventSundayISO(now = new Date()) {
  const parts = getLaParts(now);
  const weekday = parts.weekday;
  const weekdayIndex = {
    Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6
  }[weekday] ?? 0;
  const year = parseInt(parts.year, 10);
  const month = parseInt(parts.month, 10);
  const day = parseInt(parts.day, 10);
  const utcMidnight = Date.UTC(year, month - 1, day);
  const sundayUtc = new Date(utcMidnight - (weekdayIndex * 24 * 60 * 60 * 1000));
  return isoFromUtcDate(sundayUtc);
}

export function computeActiveFormat(db, eventSundayISO) {
  const anchor = getState(db, "rotation_anchor_sunday", DEFAULT_ANCHOR);
  const orderRaw = getState(db, "rotation_order", DEFAULT_ORDER.join(","));
  const order = orderRaw.split(",").map(v => v.trim()).filter(Boolean);
  const safeOrder = order.length ? order : DEFAULT_ORDER;

  const anchorMs = Date.parse(`${anchor}T00:00:00Z`);
  const eventMs = Date.parse(`${eventSundayISO}T00:00:00Z`);
  if (!Number.isFinite(anchorMs) || !Number.isFinite(eventMs)) {
    return safeOrder[0] || "";
  }
  const diffDays = Math.floor((eventMs - anchorMs) / (24 * 60 * 60 * 1000));
  const diffWeeks = Math.floor(diffDays / 7);
  const idx = ((diffWeeks % safeOrder.length) + safeOrder.length) % safeOrder.length;
  return safeOrder[idx] || "";
}

export function getTournamentSlugForFormat(db, format) {
  if (format === "doubles") return getState(db, "doubles_challonge_tournament_id", "");
  if (format === "singles") return getState(db, "singles_challonge_tournament_id", "");
  return "";
}

export function getActiveTournamentContext(db, envFallbackSlug) {
  const eventSunday = getEventSundayISO();
  const format = computeActiveFormat(db, eventSunday);
  const slug = getTournamentSlugForFormat(db, format) || envFallbackSlug || "";
  return { eventSunday, format, slug };
}

export function persistActiveContext(db, ctx) {
  setState(db, "active_event_sunday", ctx.eventSunday || "");
  setState(db, "active_format", ctx.format || "");
}
