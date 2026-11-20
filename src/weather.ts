const WEATHER_REQUEST_TIMEOUT_MS = 10_000;

export async function queryWeather(location: string, parentSignal?: AbortSignal) {
  const timeoutSignal = AbortSignal.timeout(WEATHER_REQUEST_TIMEOUT_MS);
  const signal = parentSignal
    ? AbortSignal.any([parentSignal, timeoutSignal])
    : timeoutSignal;
  const geocodingUrl = new URL("https://geocoding-api.open-meteo.com/v1/search");
  geocodingUrl.search = new URLSearchParams({
    name: location,
    count: "1",
    language: "zh",
    format: "json"
  }).toString();
  const geocodingResponse = await fetch(geocodingUrl, {
    signal
  });
  if (!geocodingResponse.ok) throw new Error("地点查询服务暂时不可用");
  const geocoding = (await geocodingResponse.json()) as {
    results?: Array<{
      name: string;
      country?: string;
      admin1?: string;
      latitude: number;
      longitude: number;
      timezone?: string;
    }>;
  };
  const place = geocoding.results?.[0];
  if (!place) throw new Error("没有找到这个地点");

  const weatherUrl = new URL("https://api.open-meteo.com/v1/forecast");
  weatherUrl.search = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: [
      "temperature_2m",
      "apparent_temperature",
      "relative_humidity_2m",
      "weather_code",
      "wind_speed_10m"
    ].join(","),
    timezone: "auto",
    forecast_days: "1"
  }).toString();
  const weatherResponse = await fetch(weatherUrl, {
    signal
  });
  if (!weatherResponse.ok) throw new Error("天气服务暂时不可用");
  const weather = (await weatherResponse.json()) as {
    timezone?: string;
    current?: Record<string, number | string>;
    current_units?: Record<string, string>;
  };
  return {
    location: [place.name, place.admin1, place.country]
      .filter(Boolean)
      .join("，"),
    timezone: weather.timezone ?? place.timezone,
    current: weather.current,
    units: weather.current_units,
    source: "Open-Meteo"
  };
}
