const axios = require('axios');
async function fetchWeather(lat, lon){
  const url = 'https://api.open-meteo.com/v1/forecast';
  const params = {
    latitude: lat, longitude: lon,
    hourly: 'precipitation,cloudcover,pressure_msl,windspeed_10m,temperature_2m',
    current_weather: true, forecast_hours: 6
  };
  const { data } = await axios.get(url, { params });
  const cur = data.current_weather;
  const hour = Number(cur.time.slice(-5,-3));
  return {
    temp_c: cur.temperature,
    precip_mm: data.hourly.precipitation[0],
    cloud_pct: data.hourly.cloudcover[0],
    wind_kph: data.hourly.windspeed_10m[0] * 3.6,
    pressure_trend: data.hourly.pressure_msl[1] - data.hourly.pressure_msl[0],
    hour, month: Number(cur.time.slice(5,7))
  };
}
module.exports = { fetchWeather };
