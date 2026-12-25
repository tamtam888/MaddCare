// Calendar dates are local wall-clock dates, not UTC date strings.
export function localDateKey(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseCalendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T12:00:00`);
  return localDateKey(date) === value ? date : null;
}

export function defaultAppointmentSlot(day, now = new Date()) {
  const start = parseCalendarDate(day);
  if (!start) return null;
  // Keep the selected day even after clinic hours; never silently jump to tomorrow.
  const hour = localDateKey(now) === day && now.getHours() >= 9 && now.getHours() < 18
    ? now.getHours() + 1 : 9;
  start.setHours(hour, 0, 0, 0);
  const end = new Date(start);
  end.setMinutes(end.getMinutes() + 30);
  return { start, end };
}

export function parseAppointmentDateTime(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return "";
  if (!parseCalendarDate(value.slice(0, 10))) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const time = [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, "0")).join(":");
  // Reject nonexistent local times during a daylight-saving transition.
  if (`${localDateKey(date)}T${time}` !== value) return "";
  return date.toISOString();
}
