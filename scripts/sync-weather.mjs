// scripts/sync-weather.mjs
const SUPABASE_URL = process.env.SUPABASE_URL || "https://vjtkrnmozkoytzvqbdcw.supabase.co";
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "sb_publishable_478Sn1yzkrUUVVs2l0ZFmg_DEsXZu9N";

const LOCATION = {
  province: "贵州省",
  city: "贵阳市",
  county: "观山湖区",
  displayName: "贵阳·观山湖区"
};

function getShanghaiDateKey(offsetDays = 0) {
  const now = new Date(Date.now() + offsetDays * 86400000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(now);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function mapChineseWeatherToEmoji(text) {
  const t = String(text || "");
  if (t.includes("雷")) return "⛈️";
  if (t.includes("雪") || t.includes("冰雹")) return "❄️";
  if (t.includes("暴雨") || t.includes("大雨") || t.includes("中雨") || t.includes("冻雨")) return "🌧️";
  if (t.includes("雨")) return "🌦️";
  if (t.includes("雾") || t.includes("霾") || t.includes("沙") || t.includes("尘")) return "🌫️";
  if (t.includes("阴")) return "☁️";
  if (t.includes("多云")) return "⛅";
  if (t.includes("晴")) return "☀️";
  return "⛅";
}

async function supabaseFetch(path, options = {}) {
  const baseUrl = SUPABASE_URL.replace(/\/rest\/v1\/?$/, "").replace(/\/+$/, "");
  const headers = {
    apikey: SUPABASE_ANON_KEY,
    "Content-Type": "application/json",
    Prefer: "return=representation",
    ...(options.headers || {})
  };
  if (SUPABASE_ANON_KEY.startsWith("eyJ")) {
    headers.Authorization = `Bearer ${SUPABASE_ANON_KEY}`;
  }
  const res = await fetch(`${baseUrl}/rest/v1/${path}`, { ...options, headers });
  if (!res.ok) {
    throw new Error(`Supabase error (${res.status}): ${await res.text()}`);
  }
  return res.status === 204 ? null : res.json();
}

async function fetchOfficialWeather() {
  const params = new URLSearchParams({
    source: "pc",
    weather_type: "observe|forecast_24h",
    province: LOCATION.province,
    city: LOCATION.city,
    county: LOCATION.county
  });
  const url = `https://wis.qq.com/weather/common?${params.toString()}`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
    }
  });
  if (!res.ok) throw new Error(`天气接口请求失败: ${res.status}`);
  const json = await res.json();
  if (json.status !== 200 || !json.data) {
    throw new Error(`天气接口返回异常: ${JSON.stringify(json)}`);
  }
  return json.data;
}

async function upsertWeatherDay(dateKey, condition, tempMin, tempMax, humidity) {
  const emoji = mapChineseWeatherToEmoji(condition);
  const weatherMeta = {
    emoji,
    condition,
    tempMin,
    tempMax,
    humidity,
    location: LOCATION.displayName
  };
  const summary = `${condition} · ${tempMin}°C~${tempMax}°C${humidity !== null ? ` · 湿度 ${humidity}%` : ""}`;

  // 先删除该日期旧天气（避免重复），再写入最新官方数据
  await supabaseFetch(`diary_entries?type=eq.weather&date_key=eq.${dateKey}`, { method: "DELETE" });
  await supabaseFetch("diary_entries", {
    method: "POST",
    body: JSON.stringify({
      date_key: dateKey,
      type: "weather",
      author: LOCATION.displayName,
      content: summary,
      reply: JSON.stringify(weatherMeta)
    })
  });
  console.log(`✅ 已写入 ${dateKey} (${LOCATION.displayName}): ${emoji} ${summary}`);
}

async function main() {
  const data = await fetchOfficialWeather();
  const forecastList = Object.values(data.forecast_24h || {});
  const observe = data.observe || {};
  const todayKey = getShanghaiDateKey(0);
  const yesterdayKey = getShanghaiDateKey(-1);

  // 同步昨天和今天（顺手把昨天有误差的数据一起覆盖修正）
  const targetDates = [yesterdayKey, todayKey];

  for (const dateKey of targetDates) {
    const dayItem = forecastList.find(item => item && item.time === dateKey);
    if (!dayItem) {
      console.log(`⚠️ 接口未返回 ${dateKey} 的数据，已跳过`);
      continue;
    }
    const condition = dayItem.day_weather || dayItem.night_weather || observe.weather || "多云";
    const tempMin = Number(dayItem.min_degree);
    const tempMax = Number(dayItem.max_degree);
    const humidity = dateKey === todayKey && observe.humidity !== undefined && observe.humidity !== ""
      ? Math.round(Number(observe.humidity))
      : null;

    if (Number.isNaN(tempMin) || Number.isNaN(tempMax)) {
      console.log(`⚠️ ${dateKey} 温度无效，已跳过`);
      continue;
    }
    await upsertWeatherDay(dateKey, condition, tempMin, tempMax, humidity);
  }
}

main().catch(err => {
  console.error("❌ 同步天气失败:", err);
  process.exit(1);
});
