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

let contributions = null;
try {
  const from = new Date(Date.now() - 365 * 864e5).toISOString();
  const d = await graphql(
    `{ user(login: "${user}") { contributionsCollection(from: "${from}") { contributionCalendar { totalContributions } } } }`
  );
  contributions = d.user.contributionsCollection.contributionCalendar.totalContributions;
} catch (e) {
  console.warn("contributions unavailable:", e.message);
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
  ["Stars earned", stars],
  ["Contributions, last year", contributions ?? "-"],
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
    const y = 84 + i * 58;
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

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "stats.svg"), stats);
writeFileSync(join(outDir, "building.svg"), building);
console.log(
  `stats: ${repos.length} repos${includesPrivate ? " (incl. private)" : ""}, ${top.map((t) => t.name).join("/")}, ${activity.length} activity rows`
);
