export const decimal = (value: number, digits = 1) => value.toFixed(digits).replace('.', ',');

export const short = (value: number) => String(value).replace('.', ',');

export const clock = (seconds: number) => {
  const s = Math.floor(seconds);
  const pad = (n: number) => String(n).padStart(2, '0');
  const minutes = `${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${minutes}` : minutes;
};
