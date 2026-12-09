// Sunrise and sunset worked out here, with no network: the Alexa schedule that
// switches the heavy loads follows the sun, so the service must not switch them
// back on outside the same hours. Accurate to a couple of minutes, which is all
// that is needed. Positions are read from the standard "sunrise equation".

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;
const J2000 = 2451545;
const ALONG_THE_HORIZON = -0.833; // refraction and the sun's own radius

const sin = (degrees) => Math.sin(degrees * RAD);
const mod = (n, m) => ((n % m) + m) % m;

/** Sunrise, solar noon and sunset (ms since 1970) of the solar day number `n`, or null when the sun does not rise or set. */
function solarDay(latitude, longitude, n) {
  const mean = n - longitude / 360; // east is earlier
  const anomaly = mod(357.5291 + 0.98560028 * mean, 360);
  const centre = 1.9148 * sin(anomaly) + 0.02 * sin(2 * anomaly) + 0.0003 * sin(3 * anomaly);
  const eclipticLongitude = mod(anomaly + centre + 180 + 102.9372, 360);
  const transit = J2000 + mean + 0.0053 * sin(anomaly) - 0.0069 * sin(2 * eclipticLongitude);
  const declination = Math.asin(sin(eclipticLongitude) * sin(23.4397)) / RAD;
  const cosine = (sin(ALONG_THE_HORIZON) - sin(latitude) * sin(declination)) / (Math.cos(latitude * RAD) * Math.cos(declination * RAD));
  if (cosine < -1 || cosine > 1) return null;
  const half = Math.acos(cosine) / RAD / 360;
  const ms = (julian) => (julian - 2440587.5) * DAY_MS;
  return { rise: ms(transit - half), noon: ms(transit), set: ms(transit + half) };
}

/**
 * The sunrise and sunset around `at`: of the solar day whose noon is nearest, so
 * a moment late in the evening still belongs to the day that has just ended.
 * @returns {{rise:number, set:number}|null}
 */
export function sunTimes(latitude, longitude, at) {
  const today = Math.round((at / DAY_MS + 2440587.5) - J2000 + longitude / 360);
  let best = null;
  for (const n of [today - 1, today, today + 1]) {
    const day = solarDay(latitude, longitude, n);
    if (day && (!best || Math.abs(day.noon - at) < Math.abs(best.noon - at))) best = day;
  }
  return best && { rise: best.rise, set: best.set };
}

const clockText = (ms, timeZone) =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);

/**
 * When a heavy load may be switched back on, as the Alexa schedule does it: from
 * `after` minutes past sunrise to `before` minutes ahead of sunset. Ask it with
 * the time; it answers null where the sun does not rise or set.
 * @returns {(at:number)=>{from:number, to:number, fromText:string, toText:string}|null}
 */
export function sunWindow(latitude, longitude, { timeZone = "Asia/Beirut", after = 60, before = 75 } = {}) {
  return (at) => {
    const sun = sunTimes(latitude, longitude, at);
    if (!sun) return null;
    const [from, to] = [sun.rise + after * 60_000, sun.set - before * 60_000];
    return { from, to, fromText: clockText(from, timeZone), toText: clockText(to, timeZone) };
  };
}
