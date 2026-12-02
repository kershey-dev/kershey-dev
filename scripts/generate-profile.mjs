// Generates stats.svg and building.svg from public GitHub data.
// Usage: GITHUB_TOKEN=... GH_USER=name node scripts/generate-profile.mjs <outDir>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const user = process.env.GH_USER;
const token = process.env.GITHUB_TOKEN;
const outDir = process.argv[2] || "dist";
if (!user) throw new Error("GH_USER is required");

const MONO = "ui-monospace,SFMono-Regular,Consolas,'Liberation Mono',monospace";
const SANS = "-apple-system,'Segoe UI',Helvetica,Arial,sans-serif";
const RM = "@media (prefers-reduced-motion:reduce){*{animation:none!important;opacity:1!important}}";
const esc = (s) =>
  String(s)
    .replace(/[\u0000-\u001f]/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "..." : s);

const headers = {
  Accept: "application/vnd.github+json",
  "User-Agent": "profile-readme-generator",
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
};
async function api(path, tok) {
  const h = tok ? { ...headers, Authorization: `Bearer ${tok}` } : headers;
  const res = await fetch(`https://api.github.com${path}`, { headers: h });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}
async function graphql(query) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers,
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error(`graphql: ${res.status}`);
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  return json.data;
}

const LANG_COLORS = {
  JavaScript: "#f1e05a", TypeScript: "#3178c6", HTML: "#e34c26", CSS: "#a371f7",
  Dart: "#00b4ab", Python: "#3572a5", Java: "#b07219", Kotlin: "#a97bff",
  Swift: "#f05138", PHP: "#8892bf", C: "#8b949e", "C++": "#f34b7d", "C#": "#178600",
  Shell: "#89e051", Go: "#00add8", Rust: "#dea584", SCSS: "#c6538c",
};

// ---------- data ----------
// /users/:user/repos only returns public repositories, so private repo names and
// code never appear in the generated images.
const publicRepos = (await api(`/users/${user}/repos?per_page=100&type=owner&sort=pushed`)).filter(
  (r) => !r.fork
);
const publicNames = new Set(publicRepos.map((r) => r.full_name));

// Optional: a read-only token (STATS_TOKEN) lets the language and repo totals include
// private repos. Only totals are used. Private repo names and commits are never drawn;
// the activity feed below stays public-only.
let repos = publicRepos;
let includesPrivate = false;
const statsToken = process.env.STATS_TOKEN;
if (statsToken) {
  try {
    repos = (
      await api(`/user/repos?per_page=100&affiliation=owner&sort=pushed`, statsToken)
    ).filter((r) => !r.fork);
    includesPrivate = true;
  } catch (e) {
    console.warn("STATS_TOKEN not usable, falling back to public repos:", e.message);
  }
}
const stars = repos.reduce((n, r) => n + r.stargazers_count, 0);

// Languages that mostly come from generated platform scaffolding (Flutter, Xcode,
// Android Studio) rather than hand-written code. Edit to taste.
const IGNORE_LANGS = new Set([
  "CMake", "C++", "C", "Swift", "Objective-C", "Kotlin", "Ruby", "Shell", "Batchfile", "Makefile",
]);
const bytes = {};
for (const r of repos) {
  try {
    const langs = await api(`/repos/${r.full_name}/languages`, includesPrivate ? statsToken : undefined);
    for (const [k, v] of Object.entries(langs)) {
      if (!IGNORE_LANGS.has(k)) bytes[k] = (bytes[k] || 0) + v;
    }
  } catch {}
}
const totalBytes = Object.values(bytes).reduce((a, b) => a + b, 0) || 1;
const top = Object.entries(bytes)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 5)
  .map(([name, b]) => ({ name, pct: (b / totalBytes) * 100 }));

let days = [];
try {
  const from = new Date(Date.now() - 365 * 864e5).toISOString();
  const d = await graphql(
    `{ user(login: "${user}") { contributionsCollection(from: "${from}") { contributionCalendar { totalContributions weeks { contributionDays { date contributionCount } } } } } }`
  );
  const cal = d.user.contributionsCollection.contributionCalendar;
  days = cal.weeks.flatMap((w) => w.contributionDays).sort((a, b) => a.date.localeCompare(b.date));
} catch (e) {
  console.warn("contributions unavailable:", e.message);
}
const contributions = days.length ? days.reduce((n, d) => n + d.contributionCount, 0) : null;
const activeDays = days.length ? days.filter((d) => d.contributionCount > 0).length : null;

// Streaks. Today may still be empty, so the current streak starts from yesterday in that case.
let current = 0;
if (days.length) {
  let i = days.length - 1;
  if (days[i].contributionCount === 0) i--;
  while (i >= 0 && days[i].contributionCount > 0) { current++; i--; }
}
let longest = 0, longestStart = null, longestEnd = null;
{
  let run = 0, runStart = null;
  for (let i = 0; i < days.length; i++) {
    if (days[i].contributionCount > 0) {
      if (run === 0) runStart = days[i].date;
      run++;
      if (run > longest) { longest = run; longestStart = runStart; longestEnd = days[i].date; }
    } else run = 0;
  }
}

const events = await api(`/users/${user}/events/public?per_page=50`);
const seen = new Set();
const pushes = [];
for (const ev of events) {
  // Only repos that are public right now, so a repo made private later never shows up.
  if (ev.type !== "PushEvent" || seen.has(ev.repo.name) || !publicNames.has(ev.repo.name)) continue;
  seen.add(ev.repo.name);
  pushes.push(ev);
  if (pushes.length === 4) break;
}
const activity = [];
for (const ev of pushes) {
  let msg = "pushed changes";
  try {
    const c = await api(`/repos/${ev.repo.name}/commits/${ev.payload.head}`);
    msg = c.commit.message.split("\n")[0];
  } catch {}
  const d = new Date(ev.created_at);
  activity.push({
    repo: ev.repo.name.split("/")[1],
    msg,
    date: d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
  });
}

// ---------- stats.svg ----------
const kpis = [
  [includesPrivate ? "Repos" : "Public repos", repos.length],
  ["Active days, past year", activeDays ?? "-"],
];
const bars = top
  .map((l, i) => {
    const y = 74 + i * 30;
    const w = Math.max(4, Math.round((l.pct / 100) * 250));
    const color = LANG_COLORS[l.name] || "#8b949e";
    return `<g class="row" style="animation-delay:${0.2 + i * 0.12}s">
<text class="sans" x="28" y="${y}" font-size="13" fill="#e6edf3">${esc(l.name)}</text>
<rect x="130" y="${y - 10}" width="250" height="10" rx="5" fill="#21262d"/>
<rect class="fill" x="130" y="${y - 10}" width="${w}" height="10" rx="5" fill="${color}" style="animation-delay:${0.5 + i * 0.12}s"/>
<text class="mono" x="${390}" y="${y}" font-size="12" fill="#8b949e">${l.pct.toFixed(1)}%</text>
</g>`;
  })
  .join("\n");
const kpiSvg = kpis
  .map(([label, value], i) => {
    const y = 92 + i * 78;
    return `<g class="row" style="animation-delay:${0.3 + i * 0.15}s">
<text class="sans" x="520" y="${y}" font-size="30" font-weight="700" fill="#e6edf3">${esc(value)}</text>
<text class="sans" x="520" y="${y + 20}" font-size="12" fill="#8b949e">${esc(label)}</text>
</g>`;
  })
  .join("\n");
const stats = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="240" viewBox="0 0 900 240" role="img" aria-label="GitHub stats: top languages and totals">
<style>
  .mono{font-family:${MONO}}
  .sans{font-family:${SANS}}
  .row{opacity:0;animation:rise .6s ease-out forwards}
  .fill{transform-box:fill-box;transform-origin:left center;transform:scaleX(0);animation:grow .9s ease-out forwards}
  .dot{fill:#58a6ff;animation:pulse 2.4s ease-in-out infinite}
  @keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
  @keyframes grow{to{transform:scaleX(1)}}
  @keyframes pulse{0%,100%{opacity:1}50%{opacity:.3}}
  ${RM}
</style>
<rect x="1" y="1" width="898" height="238" rx="10" fill="#161b22" stroke="#30363d"/>
<circle class="dot" cx="30" cy="30" r="4"/>
<text class="mono" x="44" y="34" font-size="12" letter-spacing="1" fill="#8b949e">TOP LANGUAGES</text>
<text class="mono" x="520" y="34" font-size="12" letter-spacing="1" fill="#8b949e">NUMBERS</text>
${bars}
${kpiSvg}
${includesPrivate ? '<text class="sans" x="28" y="224" font-size="11" fill="#6e7681">Includes private repos. Names are never shown.</text>' : ""}
</svg>
`;

// ---------- building.svg ----------
const rows = activity
  .map((a, i) => {
    const y = 84 + i * 44;
    return `<g class="row" style="animation-delay:${0.2 + i * 0.15}s">
<circle cx="32" cy="${y - 5}" r="3.5" fill="${i === 0 ? "#3fb950" : "#58a6ff"}"${i === 0 ? ' class="live"' : ""}/>
<text class="mono" x="48" y="${y}" font-size="13" fill="#58a6ff">${esc(clip(a.repo, 24))}</text>
<text class="sans" x="260" y="${y}" font-size="13" fill="#e6edf3">${esc(clip(a.msg, 72))}</text>
<text class="mono" x="870" y="${y}" font-size="12" fill="#8b949e" text-anchor="end">${esc(a.date)}</text>
</g>`;
  })
  .join("\n");
const h = 64 + Math.max(activity.length, 1) * 44 + 12;
const building = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="${h}" viewBox="0 0 900 ${h}" role="img" aria-label="Latest public activity">
<style>
  .mono{font-family:${MONO}}
  .sans{font-family:${SANS}}
  .row{opacity:0;animation:rise .6s ease-out forwards}
  .live{animation:pulse 1.6s ease-in-out infinite}
  .dot{fill:#3fb950;animation:pulse 1.6s ease-in-out infinite}
  @keyframes rise{from{opacity:0;transform:translateX(-10px)}to{opacity:1;transform:none}}
  @keyframes pulse{0%,100%{opacity:1}50%{opacity:.3}}
  ${RM}
</style>
<rect x="1" y="1" width="898" height="${h - 2}" rx="10" fill="#161b22" stroke="#30363d"/>
<circle class="dot" cx="30" cy="30" r="4"/>
<text class="mono" x="44" y="34" font-size="12" letter-spacing="1" fill="#8b949e">NOW BUILDING  /  LATEST PUBLIC COMMITS</text>
${rows || `<text class="sans" x="30" y="84" font-size="13" fill="#8b949e">No recent public activity.</text>`}
</svg>
`;

// ---------- streak cards ----------
const fmtDate = (iso) =>
  iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "";
const fmtNum = (n) => Number(n).toLocaleString("en-US");
const tier = current >= 30 ? "#ffd33d" : current >= 7 ? "#f0883e" : current >= 3 ? "#3fb950" : "#58a6ff";
const nextLevel = [3, 7, 30, 100].find((m) => m > current);
const hint = nextLevel ? `next level at ${nextLevel} days` : "max level";
const frac = Math.min(current, 30) / 30;
const longestRange = longest ? `${fmtDate(longestStart)} - ${fmtDate(longestEnd)}` : "";

function columns() {
  return `<g class="row" style="animation-delay:.1s">
<text class="sans" x="150" y="100" font-size="38" font-weight="700" fill="#e6edf3" text-anchor="middle">${esc(fmtNum(contributions ?? "-"))}</text>
<text class="sans" x="150" y="128" font-size="13" fill="#e6edf3" text-anchor="middle">Total contributions</text>
<text class="mono" x="150" y="148" font-size="11" fill="#8b949e" text-anchor="middle">past year</text>
</g>
<g class="row" style="animation-delay:.3s">
<text class="sans" x="750" y="100" font-size="38" font-weight="700" fill="#e6edf3" text-anchor="middle">${esc(fmtNum(longest))}</text>
<text class="sans" x="750" y="128" font-size="13" fill="#e6edf3" text-anchor="middle">Longest streak</text>
<text class="mono" x="750" y="148" font-size="11" fill="#8b949e" text-anchor="middle">${esc(longestRange)}</text>
</g>`;
}

const streakDefault = (() => {
  const r = 58, C = +(2 * Math.PI * r).toFixed(1);
  const to = +(C * (1 - Math.max(frac, current ? 0.03 : 0))).toFixed(1);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="210" viewBox="0 0 900 210" role="img" aria-label="Contribution streak: ${current} days current, ${longest} days longest, ${contributions} contributions in the past year">
<style>
  .mono{font-family:${MONO}}
  .sans{font-family:${SANS}}
  .row{opacity:0;animation:rise .6s ease-out forwards}
  .arc{stroke-dasharray:${C};stroke-dashoffset:${C};animation:draw 1.6s ease-out .3s forwards}
  .halo{fill:none;stroke:${tier};stroke-width:2;transform-box:fill-box;transform-origin:center;animation:ping 2.6s ease-out infinite}
  @keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
  @keyframes draw{to{stroke-dashoffset:${to}}}
  @keyframes ping{0%{opacity:.6;transform:scale(1)}100%{opacity:0;transform:scale(1.25)}}
  @media (prefers-reduced-motion:reduce){*{animation:none!important;opacity:1!important}.arc{stroke-dashoffset:${to}!important}}
</style>
<rect x="1" y="1" width="898" height="208" rx="10" fill="#161b22" stroke="#30363d"/>
${columns()}
<circle cx="450" cy="92" r="${r}" fill="none" stroke="#21262d" stroke-width="8"/>
${current >= 3 ? `<circle class="halo" cx="450" cy="92" r="${r}"/>` : ""}
<circle class="arc" cx="450" cy="92" r="${r}" fill="none" stroke="${tier}" stroke-width="8" stroke-linecap="round" transform="rotate(-90 450 92)"/>
<g class="row" style="animation-delay:.2s">
<text class="sans" x="450" y="106" font-size="44" font-weight="700" fill="#e6edf3" text-anchor="middle">${current}</text>
<text class="sans" x="450" y="170" font-size="13" font-weight="600" fill="#e6edf3" text-anchor="middle">Current streak</text>
<text class="mono" x="450" y="190" font-size="11" fill="#8b949e" text-anchor="middle">${esc(hint)}</text>
</g>
</svg>
`;
})();

const streakAura = (() => {
  const rnd = (seed, i) => { const v = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453; return v - Math.floor(v); };
  const flame = (w, h, spikes, seed) => {
    const pts = [[-w / 2, 0]];
    for (let i = 0; i <= spikes * 2; i++) {
      const x = -w / 2 + (w * i) / (spikes * 2);
      const edge = 1 - (Math.abs(x) / (w / 2)) * 0.55;
      const tip = i % 2 === 1;
      pts.push([+x.toFixed(1), tip ? -+(h * (0.55 + 0.45 * rnd(seed, i)) * edge).toFixed(1) : -+(h * 0.25 * edge).toFixed(1)]);
    }
    pts.push([w / 2, 0]);
    return pts.map((p) => p.join(",")).join(" ");
  };
  const k = 0.55 + 0.45 * frac;
  const layers = [
    [150, 135 * k, 7, 1, "#ff9d00", 0.45, 1.1],
    [112, 108 * k, 6, 2, "#ffd33d", 0.65, 0.9],
    [72, 82 * k, 5, 3, "#fff3a0", 0.85, 0.7],
  ];
  const flames = layers
    .map(([w, h, n, seed, fill, op, dur]) => `<polygon class="fl" points="${flame(w, h, n, seed)}" fill="${fill}" opacity="${op}" style="animation-duration:${dur}s"/>`)
    .join("\n");
  const sparks = Array.from({ length: 10 }, (_, i) => {
    const x = -64 + rnd(7, i) * 128;
    return `<circle class="sp" cx="${x.toFixed(1)}" cy="0" r="${(1.4 + rnd(9, i) * 1.6).toFixed(1)}" fill="#ffd33d" style="animation-duration:${(2.2 + rnd(11, i) * 2).toFixed(1)}s;animation-delay:-${(rnd(13, i) * 4).toFixed(1)}s"/>`;
  }).join("\n");
  const power = current * 1000;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="210" viewBox="0 0 900 210" role="img" aria-label="Contribution streak: ${current} days current, ${longest} days longest, ${contributions} contributions in the past year">
<style>
  .mono{font-family:${MONO}}
  .sans{font-family:${SANS}}
  .row{opacity:0;animation:rise .6s ease-out forwards}
  .fl{transform-box:fill-box;transform-origin:50% 100%;animation:flick 1s ease-in-out infinite alternate}
  .sp{animation:spark 3s linear infinite;opacity:0}
  .bolt{fill:none;stroke:#ffd33d;stroke-width:2.5;stroke-linejoin:round;stroke-linecap:round;opacity:0;animation:zap 4.5s steps(1) infinite}
  .bolt2{animation-delay:-2.1s}
  @keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
  @keyframes flick{0%{transform:scale(1,.88) skewX(-2deg)}100%{transform:scale(1.06,1.08) skewX(2deg)}}
  @keyframes spark{0%{opacity:0;transform:translateY(0)}15%{opacity:1}100%{opacity:0;transform:translateY(-120px)}}
  @keyframes zap{0%,100%{opacity:0}4%{opacity:1}7%{opacity:0}10%{opacity:1}13%{opacity:0}}
  @media (prefers-reduced-motion:reduce){*{animation:none!important;opacity:1!important}.sp,.bolt{display:none}}
</style>
<rect x="1" y="1" width="898" height="208" rx="10" fill="#0d1117" stroke="#5a4a12"/>
${columns()}
<g transform="translate(450,148)">
${flames}
${sparks}
</g>
<polyline class="bolt" points="372,40 362,70 374,70 360,104"/>
<polyline class="bolt bolt2" points="528,34 540,66 527,66 542,100"/>
<g class="row" style="animation-delay:.2s">
<text class="sans" x="450" y="118" font-size="50" font-weight="800" fill="#fff7c2" stroke="#0d1117" stroke-width="7" stroke-linejoin="round" paint-order="stroke" text-anchor="middle">${current}</text>
<text class="sans" x="450" y="172" font-size="13" font-weight="600" fill="#ffd33d" text-anchor="middle">Current streak</text>
<text class="mono" x="450" y="192" font-size="11" fill="#c9a227" text-anchor="middle">POWER LEVEL ${esc(fmtNum(power))}${power > 9000 ? "  /  OVER 9000" : ""}</text>
</g>
</svg>
`;
})();

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "stats.svg"), stats);
writeFileSync(join(outDir, "building.svg"), building);
writeFileSync(join(outDir, "streak-default.svg"), streakDefault);
writeFileSync(join(outDir, "streak-aura.svg"), streakAura);
console.log(
  `stats: ${repos.length} repos${includesPrivate ? " (incl. private)" : ""}, ${top.map((t) => t.name).join("/")}, ${activity.length} activity rows, streak ${current}/${longest}`
);
