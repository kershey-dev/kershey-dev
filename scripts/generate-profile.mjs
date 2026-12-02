// Generates stats.svg and building.svg from public GitHub data.
// Usage: GITHUB_TOKEN=... GH_USER=name node scripts/generate-profile.mjs <outDir>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cropView, stackViews } from "./mobile.mjs";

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

// ---------- shared aura helpers (used by the streak card, player card and header) ----------
const AURA_FORMS = [
  { min: 0, name: "BASE", c: ["#30363d", "#6e7681", "#c9d1d9"], accent: "#c9d1d9", k: 0.3, sp: 0.6, bolts: 0 },
  { min: 3, name: "GOLD", c: ["#ff9d00", "#ffd33d", "#fff3a0"], accent: "#ffd33d", k: 0.65, sp: 1.0, bolts: 0 },
  { min: 7, name: "LONG", c: ["#d1861a", "#ffb02e", "#fff0b3"], accent: "#ffb02e", k: 0.95, sp: 1.6, bolts: 1 },
  { min: 30, name: "CRIMSON", c: ["#8e1519", "#e5534b", "#ffb3ae"], accent: "#ff7b72", k: 0.9, sp: 0.8, bolts: 2 },
  { min: 60, name: "VIOLET", c: ["#6e40c9", "#a371f7", "#e2d1ff"], accent: "#d2a8ff", k: 0.95, sp: 0.9, bolts: 3 },
  { min: 100, name: "BLUE", c: ["#1f6feb", "#58a6ff", "#e6f6ff"], accent: "#79c0ff", k: 1.0, sp: 1.1, bolts: 4, extra: 1 },
  { min: 200, name: "SILVER", c: ["#6e7681", "#c9d1d9", "#ffffff"], accent: "#e6edf3", k: 1.0, sp: 1.3, bolts: 4, extra: 2 },
  { min: 365, name: "PRISM", c: ["#f778ba", "#58a6ff", "#7ee787"], accent: "#ffffff", k: 1.0, sp: 1.4, bolts: 4, extra: 3, ring: ["#f778ba", "#58a6ff", "#7ee787"] },
];
const formIndexFor = (n) => {
  let i = 0;
  AURA_FORMS.forEach((f, k) => { if (n >= f.min) i = k; });
  return i;
};
const rndT = (seed, i) => { const v = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453; return v - Math.floor(v); };
// Flame burst polygon around a circle at (cx, cy) with radius R.
const radialBurst = (cx, cy, R, len, spikes, seed) => {
  const pts = [];
  const n = spikes * 2;
  for (let i = 0; i < n; i++) {
    const th = (i / n) * Math.PI * 2 - Math.PI / 2;
    const up = 0.7 + 0.3 * Math.max(0, -Math.sin(th));
    const tip = i % 2 === 0;
    const rad = R - 2 + (tip ? len * (0.55 + 0.45 * rndT(seed, i)) * up : len * 0.12 * up);
    pts.push(`${(cx + rad * Math.cos(th)).toFixed(1)},${(cy + rad * Math.sin(th)).toFixed(1)}`);
  }
  return pts.join(" ");
};

// ---------- streak cards ----------
if (process.env.STREAK_OVERRIDE) current = Number(process.env.STREAK_OVERRIDE); // preview only
const fmtDate = (iso) =>
  iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "";
const fmtNum = (n) => Number(n).toLocaleString("en-US");
const tier = current >= 30 ? "#ffd33d" : current >= 7 ? "#f0883e" : current >= 3 ? "#3fb950" : "#58a6ff";
const nextLevel = [3, 7, 30, 100].find((m) => m > current);
const hint = nextLevel ? `next level at ${nextLevel} days` : "max level";
const frac = Math.min(current, 30) / 30;
const longestRange = longest ? `${fmtDate(longestStart)} - ${fmtDate(longestEnd)}` : "";

function columns(numColor = "#e6edf3") {
  return `<g class="row" style="animation-delay:.1s">
<text class="sans nm" x="150" y="100" font-size="38" font-weight="700" fill="${numColor}" text-anchor="middle">${esc(fmtNum(contributions ?? "-"))}</text>
<text class="sans" x="150" y="128" font-size="13" fill="#e6edf3" text-anchor="middle">Total contributions</text>
<text class="mono" x="150" y="148" font-size="11" fill="#8b949e" text-anchor="middle">past year</text>
</g>
<g class="row" style="animation-delay:.3s">
<text class="sans nm" x="750" y="100" font-size="38" font-weight="700" fill="${numColor}" text-anchor="middle">${esc(fmtNum(longest))}</text>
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
<circle cx="450" cy="98" r="${r}" fill="none" stroke="#21262d" stroke-width="8"/>
${current >= 3 ? `<circle class="halo" cx="450" cy="98" r="${r}"/>` : ""}
<circle class="arc" cx="450" cy="98" r="${r}" fill="none" stroke="${tier}" stroke-width="8" stroke-linecap="round" transform="rotate(-90 450 98)"/>
<g class="row" style="animation-delay:.2s">
<text class="sans" x="450" y="106" font-size="44" font-weight="700" fill="#e6edf3" text-anchor="middle">${current}</text>
<text class="sans" x="450" y="170" font-size="13" font-weight="600" fill="#e6edf3" text-anchor="middle">Current streak</text>
<text class="mono" x="450" y="190" font-size="11" fill="#8b949e" text-anchor="middle">${esc(hint)}</text>
</g>
</svg>
`;
})();

const streakAura = (() => {
  // Aura forms. The card plays a power-up through the forms, ending on the current one.
  const forms = AURA_FORMS;
  let fi = 0;
  forms.forEach((f, i) => { if (current >= f.min) fi = i; });
  const final = forms[fi];
  const next = forms[fi + 1];
  const progress = next ? (current - final.min) / (next.min - final.min) : 1;
  const hintAura = next ? `next form: ${next.name} at ${next.min} days` : "max form reached";

  // Timeline: each form shows for STEP seconds, cross-fading; the last one stays.
  const STEP = 1.5, START = 0, FADE = 0.3, HOLD = 8;
  // One loop: climb through the forms, hold the current one, then start again.
  const CLIMB = +(START + (fi + 1) * STEP).toFixed(2);
  const D = +(CLIMB + HOLD).toFixed(2);
  const pct = (t) => +((t / D) * 100).toFixed(2);

  const rnd = (seed, i) => { const v = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453; return v - Math.floor(v); };
  const CX = 450, CY = 98, R = 56;
  const burst = (len, spikes, seed) => {
    const pts = [];
    const n = spikes * 2;
    for (let i = 0; i < n; i++) {
      const th = (i / n) * Math.PI * 2 - Math.PI / 2;
      // longer to the sides, shorter on top (card edge), shortest at the bottom
      const up = 0.35 + 0.25 * Math.max(0, -Math.sin(th)) + 0.4 * Math.abs(Math.cos(th));
      const tip = i % 2 === 0;
      const rad = R - 2 + (tip ? len * (0.55 + 0.45 * rnd(seed, i)) * up : len * 0.12 * up);
      pts.push(`${(CX + rad * Math.cos(th)).toFixed(1)},${(CY + rad * Math.sin(th)).toFixed(1)}`);
    }
    return pts.join(" ");
  };
  const boltPts = [
    "372,42 360,72 373,72 357,108",
    "528,36 541,68 527,68 543,104",
    "326,64 316,90 327,90 313,118",
    "574,60 585,88 573,88 587,116",
  ];

  const r = R, C = +(2 * Math.PI * r).toFixed(1);
  const to = +(C * (1 - Math.max(progress, current ? 0.04 : 0))).toFixed(1);
  const power = current * 1000;
  const powerOf = (f, last) => (last ? power : Math.max(f.min, 1) * 1000);
  const lineOf = (f, last) => {
    const pw = powerOf(f, last);
    return `${f.name} FORM  /  POWER ${fmtNum(pw)}${pw > 9000 ? "  /  OVER 9000" : ""}`;
  };

  // one group per form that is passed through
  let groups = "";
  let texts = "";
  let kf = "";
  for (let j = 0; j <= fi; j++) {
    const f = forms[j];
    const last = j === fi;
    const tin = START + j * STEP;
    const tout = tin + STEP;
    kf += last
      ? (fi === 0
          ? `@keyframes fg0{from{opacity:1}to{opacity:1}}\n`
          : `@keyframes fg${j}{0%{opacity:0}${pct(tin)}%{opacity:0}${pct(tin + FADE)}%{opacity:1}${pct(D - FADE)}%{opacity:1}100%{opacity:0}}\n`)
      : `@keyframes fg${j}{0%{opacity:0}${pct(tin)}%{opacity:0}${pct(tin + FADE)}%{opacity:1}${pct(tout)}%{opacity:1}${pct(tout + FADE)}%{opacity:0}100%{opacity:0}}\n`;

    const L = 64 * f.k;
    const layers = [
      [L, Math.round(22 * f.sp), 1, f.c[0], 0.6, 1.25],
      [L * 0.78, Math.round(18 * f.sp), 2, f.c[1], 0.7, 0.95],
      [L * 0.5, Math.round(14 * f.sp), 3, f.c[2], 0.8, 0.75],
    ];
    const flames = layers
      .map(([len, n, seed, fill, op, dur]) => `<polygon class="fl" points="${burst(len, n, seed)}" fill="${fill}" opacity="${op}" style="animation-duration:${dur}s"/>`)
      .join("\n");
    const sparkCount = 6 + j * 3;
    const sparks = Array.from({ length: sparkCount }, (_, i) => {
      const x = -90 + rnd(7, i) * 180;
      return `<circle class="sp" cx="${x.toFixed(1)}" cy="0" r="${(1.3 + rnd(9, i) * 1.6).toFixed(1)}" fill="${f.c[1]}" style="animation-duration:${(2.2 + rnd(11, i) * 2).toFixed(1)}s;animation-delay:-${(rnd(13, i) * 4).toFixed(1)}s"/>`;
    }).join("\n");
    const bolts = boltPts
      .slice(0, f.bolts)
      .map((pts, i) => `<polyline class="bolt" stroke="${f.accent}" points="${pts}" style="animation-delay:-${(i * 1.15).toFixed(2)}s"/>`)
      .join("\n");
    const ex = f.extra || 0;
    let extras = "";
    if (ex >= 1) extras += `<circle class="wave" stroke="${f.accent}" cx="${CX}" cy="${CY}" r="${R}"/>`;
    if (ex === 1 || ex === 2) extras += `<g clip-path="url(#top)"><circle class="rot" cx="${CX}" cy="${CY}" r="${R + 40}" fill="none" stroke="${f.accent}" stroke-width="2" stroke-dasharray="4 12" opacity=".6"/></g>`;
    if (ex === 2) extras += `<g clip-path="url(#top)"><circle class="rot2" cx="${CX}" cy="${CY}" r="${R + 52}" fill="none" stroke="${f.accent}" stroke-width="1.5" stroke-dasharray="2 10" opacity=".5"/></g>`;
    if (ex === 3) f.ring.forEach((col, k) => { extras += `<g clip-path="url(#top)"><circle class="${k % 2 ? "rot2" : "rot"}" cx="${CX}" cy="${CY}" r="${R + 38 + k * 7}" fill="none" stroke="${col}" stroke-width="2" stroke-dasharray="10 24" stroke-dashoffset="${k * 11}" opacity=".85"/></g>`; });
    groups += `<g class="fg${last ? " last" : ""}" style="animation-name:fg${j}">
${extras}
${flames}
<g transform="translate(450,56)">
${sparks}
</g>
${bolts}
</g>
`;
    texts += `<text class="mono tx${last ? " last" : ""}" style="animation-name:fg${j}" x="450" y="207" font-size="11" letter-spacing="1" fill="${f.accent}" text-anchor="middle">${esc(lineOf(f, last))}</text>\n`;
  }

  // color changes for the ring, the side numbers and the card border
  const colorKf = (name, prop, pick) => {
    let s = `@keyframes ${name}{0%{${prop}:${pick(forms[0])}}`;
    for (let j = 1; j <= fi; j++) {
      const t = START + j * STEP;
      s += `${pct(t)}%{${prop}:${pick(forms[j - 1])}}${pct(t + FADE)}%{${prop}:${pick(forms[j])}}`;
    }
    return s + `${pct(D - FADE)}%{${prop}:${pick(final)}}100%{${prop}:${pick(forms[0])}}}\n`;
  };
  kf += colorKf("accS", "stroke", (f) => f.accent);
  kf += colorKf("accF", "fill", (f) => f.accent);
  kf += colorKf("bdS", "stroke", (f) => f.c[0]);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="230" viewBox="0 0 900 230" role="img" aria-label="Contribution streak: ${current} days current (${final.name} form), ${longest} days longest, ${contributions} contributions in the past year">
<style>
  .mono{font-family:${MONO}}
  .sans{font-family:${SANS}}
  .row{opacity:0;animation:rise .6s ease-out forwards}
  .hint{opacity:0;animation:rise .6s ease-out ${CLIMB}s forwards}
  .fg,.tx{opacity:0;animation-duration:${D}s;animation-timing-function:linear;animation-iteration-count:infinite}
  .fl{transform-box:view-box;transform-origin:450px 98px;animation:flick 1s ease-in-out infinite alternate}
  .sp{animation:spark 3s linear infinite;opacity:0}
  .bolt{fill:none;stroke-width:2.5;stroke-linejoin:round;stroke-linecap:round;opacity:0;animation:zap 4.6s steps(1) infinite}
  .arc{stroke-dasharray:${C};stroke-dashoffset:${C};animation:draw ${CLIMB}s ease-out forwards,accS ${D}s linear infinite}
  .bd{animation:bdS ${D}s linear infinite}
  .nm{animation:accF ${D}s linear infinite}
  .rot{transform-box:fill-box;transform-origin:center;animation:spin 14s linear infinite}
  .rot2{transform-box:fill-box;transform-origin:center;animation:spin 20s linear infinite reverse}
  .wave{fill:none;stroke-width:2;transform-box:fill-box;transform-origin:center;animation:wave 2.6s ease-out infinite}
  @keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
  @keyframes flick{0%{transform:scale(.95,.9)}100%{transform:scale(1.05,1.08)}}
  @keyframes spark{0%{opacity:0;transform:translateY(0)}15%{opacity:1}100%{opacity:0;transform:translateY(-130px)}}
  @keyframes zap{0%,100%{opacity:0}4%{opacity:1}7%{opacity:0}10%{opacity:1}13%{opacity:0}}
  @keyframes draw{to{stroke-dashoffset:${to}}}
  @keyframes spin{to{transform:rotate(360deg)}}
  @keyframes wave{0%{opacity:.7;transform:scale(1)}100%{opacity:0;transform:scale(1.9)}}
${kf}  @media (prefers-reduced-motion:reduce){*{animation:none!important}.fg,.tx,.hint,.row{opacity:1!important}.fg:not(.last),.tx:not(.last){display:none}.sp,.bolt,.wave{display:none}.arc{stroke-dashoffset:${to}!important}}
</style>
<defs><pattern id="g" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="#161b22"/></pattern><clipPath id="top"><rect x="0" y="0" width="900" height="150"/></clipPath></defs>
<rect class="bd" x="1" y="1" width="898" height="228" rx="10" fill="#0d1117" stroke="${final.c[0]}"/>
<rect x="1" y="1" width="898" height="228" rx="10" fill="url(#g)"/>
${columns(final.accent)}
${groups}
<circle cx="450" cy="98" r="${r}" fill="#0d1117"/>
<circle cx="450" cy="98" r="${r}" fill="none" stroke="#21262d" stroke-width="8"/>
<circle class="arc" cx="450" cy="98" r="${r}" fill="none" stroke="${final.accent}" stroke-width="8" stroke-linecap="round" transform="rotate(-90 450 98)"/>
<g class="row" style="animation-delay:.2s">
<text class="sans" x="450" y="110" font-size="44" font-weight="800" fill="#ffffff" text-anchor="middle">${current}</text>
<text class="mono" x="450" y="130" font-size="10" letter-spacing="2" fill="#8b949e" text-anchor="middle">${current === 1 ? "DAY" : "DAYS"}</text>
<text class="sans" x="450" y="190" font-size="13" font-weight="600" fill="#e6edf3" text-anchor="middle">Current streak</text>
</g>
${texts}<text class="mono hint" x="450" y="223" font-size="10" fill="#6e7681" text-anchor="middle">${esc(hintAura)}</text>
</svg>
`;
})();

// ---------- player card ----------
const xp = contributions ?? 0;
const level = Math.max(1, Math.floor(Math.sqrt(xp / 20)));
const xpFloor = 20 * level * level;
const xpNext = 20 * (level + 1) * (level + 1);
const xpPct = Math.min(1, Math.max(0, (xp - xpFloor) / (xpNext - xpFloor)));
const TITLES = [[0, "NOVICE"], [5, "APPRENTICE"], [10, "BUILDER"], [15, "VETERAN"], [20, "MASTER"]];
const title = TITLES.filter(([m]) => level >= m).pop()[1];
const pForm = AURA_FORMS[formIndexFor(current)];

const badgeDefs = [
  { label: "30-day streak", have: Math.max(longest, current), need: 30, icon: "flame" },
  { label: "100-day streak", have: Math.max(longest, current), need: 100, icon: "flame" },
  { label: "365-day streak", have: Math.max(longest, current), need: 365, icon: "flame" },
  { label: "2,000 contributions", have: xp, need: 2000, icon: "bars" },
  { label: "3,000 contributions", have: xp, need: 3000, icon: "bars" },
  { label: "10 repositories", have: repos.length, need: 10, icon: "stack" },
];
const iconSvg = (kind, color) => {
  if (kind === "flame")
    return `<polygon points="11,1 4,11 9,11 8,19 16,8 11,8" fill="${color}" stroke="${color}" stroke-width="1" stroke-linejoin="round" transform="translate(-10,-10)"/>`;
  if (kind === "bars")
    return `<g transform="translate(-10,-10)" fill="${color}"><rect x="2" y="10" width="4" height="8" rx="1"/><rect x="8" y="5" width="4" height="13" rx="1"/><rect x="14" y="1" width="4" height="17" rx="1"/></g>`;
  return `<g transform="translate(-10,-10)" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"><polygon points="10,2 18,6 10,10 2,6"/><polyline points="2,10 10,14 18,10"/><polyline points="2,14 10,18 18,14"/></g>`;
};
const tiles = badgeDefs
  .map((b, i) => {
    const col = i % 3, row = Math.floor(i / 3);
    const x = 520 + col * 124, y = 30 + row * 84;
    const got = b.have >= b.need;
    const color = got ? pForm.accent : "#6e7681";
    const frac = Math.min(1, b.have / b.need);
    const sub = got ? "unlocked" : `${fmtNum(Math.min(b.have, b.need))} / ${fmtNum(b.need)}`;
    return `<g class="pop" style="animation-delay:${0.4 + i * 0.12}s">
<rect x="${x}" y="${y}" width="112" height="72" rx="8" fill="#161b22" stroke="${got ? pForm.accent : "#30363d"}" stroke-opacity="${got ? 0.7 : 1}"/>
<g transform="translate(${x + 20},${y + 24})">${iconSvg(b.icon, color)}</g>
<text class="sans" x="${x + 40}" y="${y + 22}" font-size="11" font-weight="600" fill="${got ? "#e6edf3" : "#8b949e"}">${esc(b.label.split(" ")[0])}</text>
<text class="sans" x="${x + 40}" y="${y + 36}" font-size="10" fill="#8b949e">${esc(b.label.split(" ").slice(1).join(" "))}</text>
<text class="mono" x="${x + 10}" y="${y + 56}" font-size="10" fill="${got ? pForm.accent : "#6e7681"}">${esc(sub)}</text>
${got ? "" : `<rect x="${x + 10}" y="${y + 62}" width="92" height="3" rx="1.5" fill="#21262d"/><rect x="${x + 10}" y="${y + 62}" width="${(92 * frac).toFixed(1)}" height="3" rx="1.5" fill="#6e7681"/>`}
</g>`;
  })
  .join("\n");

const player = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="200" viewBox="0 0 900 200" role="img" aria-label="Player card: level ${level} ${title}, ${fmtNum(xp)} XP, ${current} day streak">
<style>
  .mono{font-family:${MONO}}
  .sans{font-family:${SANS}}
  .pop{opacity:0;animation:pop .5s ease-out forwards}
  .row{opacity:0;animation:rise .6s ease-out forwards}
  .bar{transform-box:fill-box;transform-origin:left center;transform:scaleX(0);animation:grow 1.4s ease-out .5s forwards}
  .halo{fill:none;stroke:${pForm.accent};stroke-width:2;transform-box:fill-box;transform-origin:center;animation:ping 2.6s ease-out infinite}
  @keyframes pop{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
  @keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
  @keyframes grow{to{transform:scaleX(1)}}
  @keyframes ping{0%{opacity:.6;transform:scale(1)}100%{opacity:0;transform:scale(1.35)}}
  @media (prefers-reduced-motion:reduce){*{animation:none!important;opacity:1!important}.bar{transform:none!important}.halo{display:none}}
</style>
<rect x="1" y="1" width="898" height="198" rx="10" fill="#161b22" stroke="#30363d"/>
<polygon class="halo" points="110,40 162,70 162,130 110,160 58,130 58,70"/>
<polygon points="110,40 162,70 162,130 110,160 58,130 58,70" fill="#0d1117" stroke="${pForm.accent}" stroke-width="4" stroke-linejoin="round"/>
<g class="row" style="animation-delay:.1s">
<text class="mono" x="110" y="86" font-size="10" letter-spacing="2" fill="#8b949e" text-anchor="middle">LEVEL</text>
<text class="sans" x="110" y="128" font-size="44" font-weight="800" fill="#ffffff" text-anchor="middle">${level}</text>
</g>
<g class="row" style="animation-delay:.2s">
<text class="sans" x="214" y="62" font-size="26" font-weight="700" fill="#e6edf3">Kershey</text>
<text class="mono" x="214" y="86" font-size="12" letter-spacing="2" fill="${pForm.accent}">${title}  /  ${pForm.name} FORM</text>
</g>
<rect x="214" y="106" width="270" height="12" rx="6" fill="#21262d"/>
<rect class="bar" x="214" y="106" width="${Math.max(6, Math.round(270 * xpPct))}" height="12" rx="6" fill="${pForm.accent}"/>
<g class="row" style="animation-delay:.5s">
<text class="mono" x="214" y="140" font-size="11" fill="#e6edf3">${fmtNum(xp)} / ${fmtNum(xpNext)} XP</text>
<text class="mono" x="214" y="158" font-size="10" fill="#8b949e">${fmtNum(xpNext - xp)} XP to level ${level + 1}  (XP = contributions, past year)</text>
</g>
${tiles}
</svg>
`;

// ---------- header (reacts to the streak form) ----------
const HROLES = ["Web Developer", "Builder", "BSIT Student", "UI/UX + Automation"];
const HTOKENS = [
  ["{ }", 400, 70, 9, 0], ["</>", 470, 250, 11, 3], ["=>", 540, 120, 8, 5],
  ["();", 430, 180, 10, 1], ["const", 520, 40, 12, 6], ["[ ]", 570, 220, 9, 2],
  ["&&", 372, 222, 10, 7], ["git", 600, 275, 11, 4], ["npm", 410, 280, 12, 8],
  ["0x1F", 590, 60, 9, 9], ["async", 880, 40, 10, 2], ["< />", 870, 270, 12, 5],
  ["fn()", 330, 40, 9, 6], ["#", 340, 270, 8, 1],
];
const hf = pForm;
const hcx = 740, hcy = 150, hR = 34;
const hcirc = (rr) => `M${hcx + rr},${hcy} a${rr},${rr} 0 1,1 ${-2 * rr},0 a${rr},${rr} 0 1,1 ${2 * rr},0`;
const hL = 26 * hf.k;
const hLayers = [
  [hL, Math.round(16 * hf.sp), 1, hf.c[0], 0.6, 1.25],
  [hL * 0.78, Math.round(13 * hf.sp), 2, hf.c[1], 0.7, 0.95],
  [hL * 0.5, Math.round(10 * hf.sp), 3, hf.c[2], 0.8, 0.75],
];
const hFlames = hLayers
  .map(([len, n, seed, fill, op, dur]) => `<polygon class="fl" points="${radialBurst(hcx, hcy, hR, len, Math.max(5, n), seed)}" fill="${fill}" opacity="${op}" style="animation-duration:${dur}s"/>`)
  .join("\n");
const statLine = `Philippines &#183; always a student${current > 0 ? ` &#183; ${current}-day streak` : ""}`;
const header = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300" viewBox="0 0 900 300" role="img" aria-label="Kershey - Web Developer, Builder, BSIT Student">
<style>
  .mono{font-family:${MONO}}
  .sans{font-family:${SANS}}
  .prompt{fill:#8b949e;font-size:14px;opacity:0;animation:in .6s ease-out .1s forwards}
  .name{fill:#e6edf3;font-size:78px;font-weight:700;opacity:0;animation:up .8s ease-out .4s forwards}
  .role{fill:${hf.accent};font-size:26px;opacity:0;animation:cycle 12s infinite}
  .loop{fill:#8b949e;font-size:13px;opacity:0;animation:in .8s ease-out 1.2s forwards}
  .stat{fill:#8b949e;font-size:13px;opacity:0;animation:in .8s ease-out 1.6s forwards}
  .dot{fill:#3fb950;animation:pulse 2s ease-in-out infinite}
  .tk{fill:#8b949e;font-size:15px;opacity:0;animation:float 10s ease-in-out infinite}
  .spin{transform-box:view-box;transform-origin:${hcx}px ${hcy}px;animation:spin 30s linear infinite}
  .spin2{transform-box:view-box;transform-origin:${hcx}px ${hcy}px;animation:spin 46s linear infinite reverse}
  .core{animation:breathe 3s ease-in-out infinite;transform-box:view-box;transform-origin:${hcx}px ${hcy}px}
  .fl{transform-box:view-box;transform-origin:${hcx}px ${hcy}px;animation:flick 1s ease-in-out infinite alternate}
  .wave{fill:none;stroke:${hf.accent};stroke-width:2;transform-box:fill-box;transform-origin:center;animation:wave 2.6s ease-out infinite}
  .scan{animation:scan 7s linear infinite}
  @keyframes in{to{opacity:1}}
  @keyframes up{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}
  @keyframes cycle{0%{opacity:0;transform:translateY(8px)}4%{opacity:1;transform:none}22%{opacity:1;transform:none}26%{opacity:0;transform:translateY(-8px)}100%{opacity:0}}
  @keyframes pulse{0%,100%{opacity:1}50%{opacity:.3}}
  @keyframes float{0%{opacity:0;transform:translateY(34px)}20%{opacity:.45}80%{opacity:.45}100%{opacity:0;transform:translateY(-40px)}}
  @keyframes spin{to{transform:rotate(360deg)}}
  @keyframes breathe{0%,100%{transform:scale(1)}50%{transform:scale(1.06)}}
  @keyframes flick{0%{transform:scale(.95,.92)}100%{transform:scale(1.05,1.07)}}
  @keyframes wave{0%{opacity:.7;transform:scale(1)}100%{opacity:0;transform:scale(2.1)}}
  @keyframes scan{0%{transform:translateY(-10px);opacity:0}8%{opacity:.5}92%{opacity:.5}100%{transform:translateY(310px);opacity:0}}
  @media (prefers-reduced-motion:reduce){*{animation:none!important}.prompt,.name,.loop,.stat,.role{opacity:1!important}.role:not(.r0){display:none}.tk{opacity:.3!important}.wave{display:none}}
</style>
<defs>
  <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="#21262d"/></pattern>
  <clipPath id="clip"><rect width="900" height="300" rx="10"/></clipPath>
</defs>
<g clip-path="url(#clip)">
<rect width="900" height="300" fill="#0d1117"/>
<rect width="900" height="300" fill="url(#grid)"/>
<rect class="scan" x="0" y="0" width="900" height="2" fill="${hf.accent}"/>
${HTOKENS.map(([t, x, y, d, delay]) => `<text class="mono tk" x="${x}" y="${y}" style="animation-duration:${d}s;animation-delay:-${delay}s">${esc(t)}</text>`).join("\n")}
<g>
  <circle cx="${hcx}" cy="${hcy}" r="62" fill="none" stroke="#30363d" stroke-width="1.5"/>
  <g class="spin"><circle cx="${hcx}" cy="${hcy}" r="92" fill="none" stroke="#30363d" stroke-width="1.5" stroke-dasharray="3 9"/></g>
  <g class="spin2"><circle cx="${hcx}" cy="${hcy}" r="124" fill="none" stroke="#30363d" stroke-width="1.5" stroke-dasharray="14 10"/></g>
  <circle r="5" fill="#58a6ff"><animateMotion dur="8s" repeatCount="indefinite" path="${hcirc(62)}"/></circle>
  <circle r="5" fill="#d2a8ff"><animateMotion dur="14s" repeatCount="indefinite" path="${hcirc(92)}"/></circle>
  <circle r="5" fill="#3fb950"><animateMotion dur="14s" begin="-7s" repeatCount="indefinite" path="${hcirc(92)}"/></circle>
  <circle r="6" fill="#f0883e"><animateMotion dur="22s" repeatCount="indefinite" path="${hcirc(124)}"/></circle>
  <circle r="4" fill="#e6edf3"><animateMotion dur="22s" begin="-11s" repeatCount="indefinite" path="${hcirc(124)}"/></circle>
  ${(hf.extra || 0) >= 1 ? `<circle class="wave" cx="${hcx}" cy="${hcy}" r="${hR}"/>` : ""}
  ${hFlames}
  <g class="core">
    <circle cx="${hcx}" cy="${hcy}" r="${hR}" fill="#161b22" stroke="${hf.accent}" stroke-width="2"/>
    <text class="mono" x="${hcx}" y="${hcy + 12}" font-size="34" font-weight="700" fill="#e6edf3" text-anchor="middle">K</text>
  </g>
</g>
<text class="mono prompt" x="40" y="52">~/kershey-dev $ whoami</text>
<text class="sans name" x="38" y="144">Kershey</text>
${HROLES.map((r, i) => `<text class="mono role r${i}" x="42" y="192" style="animation-delay:${i * 3}s">${esc(r)}</text>`).join("\n")}
<text class="mono loop" x="42" y="232">build &#8594; learn &#8594; improve &#8594; repeat</text>
<circle class="dot" cx="46" cy="264" r="4"/>
<text class="mono stat" x="58" y="268">${statLine}</text>
</g>
</svg>
`;

// ---------- phone-width versions ----------
// streak: keep the center column (ring, form label), which is the part worth reading on a phone
const streakAuraMobile = cropView(
  streakAura.replaceAll('x="1" y="1" width="898"', 'x="271" y="1" width="358"'),
  [270, 0, 360, 230]
);
// player: level and XP on top, badges underneath
const playerMobile = stackViews(player, 400, [[40, 24, 478, 152], [510, 20, 380, 176]], { background: "#161b22" });
// stats: languages on top, numbers underneath
const statsMobile = stackViews(stats, 360, [[14, 14, 440, 222], [506, 14, 300, 190]], { background: "#161b22" });

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "stats.svg"), stats);
writeFileSync(join(outDir, "building.svg"), building);
writeFileSync(join(outDir, "streak-default.svg"), streakDefault);
writeFileSync(join(outDir, "streak-aura.svg"), streakAura);
writeFileSync(join(outDir, "player.svg"), player);
writeFileSync(join(outDir, "header.svg"), header);
writeFileSync(join(outDir, "streak-aura-mobile.svg"), streakAuraMobile);
writeFileSync(join(outDir, "player-mobile.svg"), playerMobile);
writeFileSync(join(outDir, "stats-mobile.svg"), statsMobile);
console.log(
  `stats: ${repos.length} repos${includesPrivate ? " (incl. private)" : ""}, ${top.map((t) => t.name).join("/")}, ${activity.length} activity rows, streak ${current}/${longest}`
);
