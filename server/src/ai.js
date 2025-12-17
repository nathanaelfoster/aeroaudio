function clamp(x, lo, hi){ return Math.max(lo, Math.min(hi, x)); }
function mapWeatherToTargets(w){
  let tempo=110, energy=0.55, valence=0.55, acoustic=0.35, instrumental=0.1;
  if (w.temp_c >= 24){ tempo+=15; energy+=0.1; valence+=0.05; }
  else if (w.temp_c <= 5){ tempo-=10; energy-=0.1; acoustic+=0.1; instrumental+=0.05; }
  if (w.precip_mm >= 1){ valence-=0.15; acoustic+=0.15; energy-=0.05; }
  const c = w.cloud_pct/100; energy -= 0.2*c; acoustic += 0.2*c; valence -= 0.1*c;
  if (w.wind_kph >= 30){ tempo+=10; energy+=0.05; acoustic-=0.05; }
  if (w.pressure_trend < 0){ valence-=0.05; energy-=0.05; acoustic+=0.05; }
  if (w.hour >= 22 || w.hour <= 5){ tempo-=8; energy-=0.1; acoustic+=0.1; }
  if ([12,1,2].includes(w.month)) instrumental += 0.05;
  if ([6,7,8].includes(w.month)) valence += 0.05;
  return {
    target_tempo: Math.round(clamp(tempo, 70, 160)),
    target_energy: +clamp(energy, 0.05, 0.95).toFixed(2),
    target_valence: +clamp(valence, 0.05, 0.95).toFixed(2),
    target_acousticness: +clamp(acoustic, 0, 0.95).toFixed(2),
    target_instrumentalness: +clamp(instrumental, 0, 0.8).toFixed(2),
  };
}
module.exports = { mapWeatherToTargets };
