export const decimal = (value: number, digits = 1) => value.toFixed(digits).replace('.', ',');

/** Rounded down, or .9 would show from .85 and the next whole calorie before the treadmill counts it. */
export const calories = (kcal: number) => decimal(Math.floor(kcal * 10 + 1e-6) / 10);

export const short = (value: number) => String(value).replace('.', ',');

export const clock = (seconds: number) => {
  const s = Math.floor(seconds);
  const pad = (n: number) => String(n).padStart(2, '0');
  const minutes = `${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${minutes}` : minutes;
};
