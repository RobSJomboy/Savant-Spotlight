'use strict';
// ════════════════════════════════════════════════════════════════════════
//  Savant Spotlight — shared engine for control.html + display.html
//  · live data: MLB StatsAPI (roster, free agents, stat lines) + Baseball Savant
//    (league leaderboards per season, every pitch for one player from Statcast search)
//  · view renderers: percentile card, arsenal, movement, locations, velocity, count mix,
//    spray chart, hot zones, launch fan, bat tracking
//  · relay transport (Jomboy Cloudflare relay + BroadcastChannel)
//  Nothing ships with the app — both pages fetch the same tables, so the wire only
//  carries a player id, a view and its options.
// ════════════════════════════════════════════════════════════════════════
const SS = (() => {
  // bump on every deploy, together with the ?v= on ss.js / ss.css in control.html and display.html.
  // The control page sends it; an OBS display holding an older copy reloads itself (OBS caches hard).
  const BUILD = 20261203.1;
  const API = 'https://statsapi.mlb.com/api/v1';
  const SAV = 'https://baseballsavant.mlb.com';
  const HUB_DEFAULT = 'https://jomboy-relay.jomboymedia.workers.dev';
  // through April the new season has barely any Statcast on it
  const SEASON = (() => { const d = new Date(); return d.getMonth() + 1 < 5 ? d.getFullYear() - 1 : d.getFullYear(); })();
  const FIRST_YEAR = 2015;

  // same frame as 5-Tool: host cams cover the left/right of the video window
  const SAFE_DEFAULT = { l: 400, t: 48, r: 1520, b: 895 };
  // "All-JM" frame: the same 528×1004 column, pinned right at top 38, as All-JM Team / MLB Standings,
  // so Spotlight drops into that Browser Source spot without re-aligning anything
  const ALLJM = { l: 1392, t: 38, r: 1920, b: 1042 };
  const CAMS = { top: 230, bottom: 805, video: { l: 165, t: 41, r: 1750, b: 901 } };

  // ── teams ──
  const TEAMS = {
    108:['LAA','#BA0021','Angels'],109:['ARI','#A71930','D-backs'],110:['BAL','#DF4601','Orioles'],111:['BOS','#BD3039','Red Sox'],
    112:['CHC','#0E3386','Cubs'],113:['CIN','#C6011F','Reds'],114:['CLE','#0C2340','Guardians'],115:['COL','#33006F','Rockies'],
    116:['DET','#0C2340','Tigers'],117:['HOU','#002D62','Astros'],118:['KC','#004687','Royals'],119:['LAD','#005A9C','Dodgers'],
    120:['WSH','#AB0003','Nationals'],121:['NYM','#002D72','Mets'],133:['ATH','#003831','Athletics'],134:['PIT','#27251F','Pirates'],
    135:['SD','#2F241D','Padres'],136:['SEA','#0C2C56','Mariners'],137:['SF','#27251F','Giants'],138:['STL','#C41E3A','Cardinals'],
    139:['TB','#092C5C','Rays'],140:['TEX','#003278','Rangers'],141:['TOR','#134A8E','Blue Jays'],142:['MIN','#002B5C','Twins'],
    143:['PHI','#E81828','Phillies'],144:['ATL','#13274F','Braves'],145:['CWS','#27251F','White Sox'],146:['MIA','#00A3E0','Marlins'],
    147:['NYY','#0C2340','Yankees'],158:['MIL','#12284B','Brewers'],
  };
  const team = id => TEAMS[id] ? { id, abbr: TEAMS[id][0], color: TEAMS[id][1], name: TEAMS[id][2] } : null;
  const logo = id => `https://www.mlbstatic.com/team-logos/team-cap-on-dark/${id}.svg`;
  // MLB swapped every player photo for a home-plate graphic during the lockout, so faces come from ESPN and
  // Baseball-Reference (photos.js, keyed by MLBAM id). Anyone in neither gets a plain silhouette rather than the plate.
  const NO_FACE = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 180"><rect width="120" height="180" fill="#c9ced4"/><circle cx="60" cy="66" r="30" fill="#9aa3ad"/><path d="M8 180c4-44 26-66 52-66s48 22 52 66z" fill="#9aa3ad"/></svg>');
  const MLB_FACES = false;   // flip back on when MLB restores player photos
  // ESPN first (transparent cut-outs, like MLB's), Baseball-Reference second (rectangular on grey), then a silhouette.
  const headshot = (id, w = 426) => {
    const P = window.SS_PHOTOS, e = P?.e?.[id];
    // ESPN's resizer crops a centred square (face-first, still transparent): 400px for headers, 200px for thumbnails
    if (e) { const z = w > 200 ? 400 : 200; return `https://a.espncdn.com/combiner/i?img=/i/headshots/mlb/players/full/${e}.png&w=${z}&h=${z}&scale=crop`; }
    const t = P?.p?.[id];
    // short entries share the common req stamp ("0/06c9f502_mlbam"); a full path ("2026…/images/headshots/…jpg") is used as is
    if (t) return t.includes('/images/') ? `https://www.baseball-reference.com/req/${t}` : `https://www.baseball-reference.com/req/${P.req}/images/headshots/${t}.jpg`;
    return MLB_FACES ? `https://img.mlbstatic.com/mlb-photos/image/upload/d_people:generic:headshot:silo:current.png/w_${w},q_auto:best/v1/people/${id}/headshot/silo/current` : NO_FACE;
  };

  // ── fetch helpers ──
  const getJSON = async (url, ms = 15000) => { const r = await fetch(url, { signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error(r.status); return r.json(); };
  async function csv(url, ms = 20000) {
    const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new Error(r.status);
    let text = (await r.text()).replace(/^\uFEFF/, '');
    // Savant's CDN sometimes holds an HTML error page for a CSV url (seen after a burst of requests);
    // one retry past the cache gets the real file, and a page is never parsed as data
    if (/^\s*</.test(text)) {
      const r2 = await fetch(url + (url.includes('?') ? '&' : '?') + '_cb=' + Date.now(), { signal: AbortSignal.timeout(ms), cache: 'no-store' });
      text = r2.ok ? (await r2.text()).replace(/^\uFEFF/, '') : '';
      if (/^\s*</.test(text) || !text) throw new Error('Savant sent a page, not a CSV');
    }
    // quoted fields can hold commas — Savant's first header is literally "last_name, first_name"
    const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    const head = rows.shift() || [];
    return rows.filter(r => r.length > 1).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
  }
  const num = v => v === '' || v == null || isNaN(+v) ? null : +v;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const f0 = v => v == null ? '—' : Math.round(v);
  const f1 = v => v == null ? '—' : (+v).toFixed(1);
  const f3 = v => v == null ? '—' : (+v).toFixed(3).replace(/^0/, '').replace(/^-0/, '-');
  // percentile of v within a list (0–100), the way Savant ranks
  function rankPct(arr, v, lowerIsBetter) {
    if (v == null || !arr || arr.length < 10) return null;
    let below = 0, eq = 0;
    for (const x of arr) { if (x < v) below++; else if (x === v) eq++; }
    const p = (below + eq / 2) / arr.length * 100;
    return Math.round(lowerIsBetter ? 100 - p : p);
  }

  // ── Savant percentile colours (blue = poor, grey = average, red = great) ──
  function pctColor(p) {
    const lo = [50, 98, 175], mid = [190, 190, 190], hi = [214, 41, 57];
    const t = clamp(p, 0, 100) / 100;
    const [A, B, f] = t < .5 ? [lo, mid, t / .5] : [mid, hi, (t - .5) / .5];
    return `rgb(${A.map((c, i) => Math.round(c + (B[i] - c) * f)).join(',')})`;
  }
  // Savant's pitch palette
  const PITCH_COLOR = {
    FF: '#d22d49', SI: '#fe9d00', FC: '#933f2c', SL: '#c3bd0e', ST: '#ddb33a', SV: '#93afd4', CU: '#00d1ed', KC: '#6236cd',
    CS: '#0068ff', CH: '#1dbe3a', FS: '#3bacac', FO: '#55ccab', SC: '#60db33', KN: '#3c44cd', EP: '#888888', FA: '#d22d49',
  };
  const pitchColor = t => PITCH_COLOR[t] || '#9f9f9f';
  const PITCH_SHORT = {
    FF: '4-SEAM', SI: 'SINKER', FC: 'CUTTER', SL: 'SLIDER', ST: 'SWEEPER', SV: 'SLURVE', CU: 'CURVE', KC: 'KNUCKLE CURVE',
    CS: 'SLOW CURVE', CH: 'CHANGEUP', FS: 'SPLITTER', FO: 'FORKBALL', SC: 'SCREWBALL', KN: 'KNUCKLEBALL', EP: 'EEPHUS',
  };

  // ── the card: which rows a Savant percentile card shows, and where the real value lives ──
  const FMT = {
    three: f3, one: f1, int: f0, era: v => v == null ? '—' : (+v).toFixed(2),
    pct1: v => v == null ? '—' : (+v).toFixed(1) + '%', mph: v => v == null ? '—' : (+v).toFixed(1),
    ft: v => v == null ? '—' : (+v).toFixed(1) + ' ft', fts: v => v == null ? '—' : (+v).toFixed(1), rpm: v => v == null ? '—' : Math.round(v),
  };
  const BAT_ROWS = [
    { k: 'xwoba', lab: 'xwOBA', val: 'xwoba', f: 'three' },
    { k: 'xba', lab: 'xBA', val: 'xba', f: 'three' },
    { k: 'xslg', lab: 'xSLG', val: 'xslg', f: 'three' },
    { k: 'exit_velocity', lab: 'Avg Exit Velo', val: 'exit_velocity_avg', f: 'mph' },
    { k: 'brl_percent', lab: 'Barrel %', val: 'barrel_batted_rate', f: 'pct1' },
    { k: 'hard_hit_percent', lab: 'Hard-Hit %', val: 'hard_hit_percent', f: 'pct1' },
    { k: 'bat_speed', lab: 'Bat Speed', val: 'avg_swing_speed', f: 'mph' },
    { k: 'squared_up_rate', lab: 'Squared-Up %', val: 'squared_up_contact', f: 'pct1' },
    { k: 'chase_percent', lab: 'Chase %', val: 'oz_swing_percent', f: 'pct1' },
    { k: 'whiff_percent', lab: 'Whiff %', val: 'whiff_percent', f: 'pct1' },
    { k: 'k_percent', lab: 'K %', val: 'k_percent', f: 'pct1' },
    { k: 'bb_percent', lab: 'BB %', val: 'bb_percent', f: 'pct1' },
    { k: 'sprint_speed', lab: 'Sprint Speed', val: 'sprint_speed', f: 'fts' },
    { k: 'oaa', lab: 'Outs Above Avg', val: 'oaa_val', f: 'int' },
    { k: 'arm_strength', lab: 'Arm Strength', val: 'arm_val', f: 'mph' },
    { k: 'swing_length', lab: 'Swing Length', val: 'avg_swing_length', f: 'ft' },
  ];
  const PIT_ROWS = [
    { k: 'xera', lab: 'xERA', val: 'xera', f: 'era' },
    { k: 'xwoba', lab: 'xwOBA', val: 'xwoba', f: 'three' },
    { k: 'xba', lab: 'xBA', val: 'xba', f: 'three' },
    { k: 'xslg', lab: 'xSLG', val: 'xslg', f: 'three' },
    { k: 'fb_velocity', lab: 'Fastball Velo', val: 'fastball_avg_speed', f: 'mph' },
    { k: 'fb_spin', lab: 'Fastball Spin', val: 'fastball_avg_spin', f: 'rpm' },
    { k: 'curve_spin', lab: 'Curve Spin', val: null, f: 'rpm' },
    { k: 'k_percent', lab: 'K %', val: 'k_percent', f: 'pct1' },
    { k: 'bb_percent', lab: 'BB %', val: 'bb_percent', f: 'pct1' },
    { k: 'whiff_percent', lab: 'Whiff %', val: 'whiff_percent', f: 'pct1' },
    { k: 'chase_percent', lab: 'Chase %', val: 'oz_swing_percent', f: 'pct1' },
    { k: 'exit_velocity', lab: 'Avg Exit Velo', val: 'exit_velocity_avg', f: 'mph' },
    { k: 'brl_percent', lab: 'Barrel %', val: 'barrel_batted_rate', f: 'pct1' },
    { k: 'hard_hit_percent', lab: 'Hard-Hit %', val: 'hard_hit_percent', f: 'pct1' },
  ];
  const ROWS = { bat: BAT_ROWS, pit: PIT_ROWS };

  // ════════════════════════════════════════════════════════════════════
  //  LEAGUE TABLES — one set per season, shared by every view
  // ════════════════════════════════════════════════════════════════════
  const BAT_SEL = 'pa,ab,woba,batting_avg,on_base_percent,slg_percent,home_run,xba,xslg,xwoba,exit_velocity_avg,launch_angle_avg,sweet_spot_percent,' +
    'barrel_batted_rate,hard_hit_percent,k_percent,bb_percent,whiff_percent,oz_swing_percent,avg_swing_speed,avg_swing_length,squared_up_contact,' +
    'blasts_contact,fast_swing_rate,attack_angle,pull_percent,straightaway_percent,opposite_percent';
  const PIT_SEL = 'p_formatted_ip,p_era,p_game,pa,xba,xslg,woba,xwoba,xera,k_percent,bb_percent,whiff_percent,oz_swing_percent,barrel_batted_rate,' +
    'exit_velocity_avg,hard_hit_percent,fastball_avg_speed,fastball_avg_spin,arm_angle,groundballs_percent';
  const LG = {};
  function league(y) {
    if (LG[y]) return LG[y];
    const job = (async () => {
      const u = [
        `/leaderboard/percentile-rankings?type=batter&year=${y}&min=q&csv=true`,
        `/leaderboard/percentile-rankings?type=pitcher&year=${y}&min=q&csv=true`,
        `/leaderboard/custom?year=${y}&type=batter&min=1&selections=${BAT_SEL}&csv=true`,
        `/leaderboard/custom?year=${y}&type=pitcher&min=1&selections=${PIT_SEL}&csv=true`,
        `/leaderboard/pitch-arsenal-stats?type=pitcher&pitchType=&year=${y}&team=&min=10&csv=true`,
        `/leaderboard/sprint_speed?year=${y}&position=&team=&min=5&csv=true`,
        `/leaderboard/arm-strength?type=player&year=${y}&minThrows=25&pos=&team=&csv=true`,
        `/leaderboard/outs_above_average?type=Fielder&startYear=${y}&endYear=${y}&split=no&team=&range=year&min=1&pos=&roles=&viz=hide&csv=true`,
        `/leaderboard/bat-tracking/swing-path-attack-angle?type=batter&year=${y}&min=q&csv=true`,
      ];
      const [pb, pp, vb, vp, ars, spd, arm, oaa, sw] = await Promise.all(u.map(x => csv(SAV + x, 25000).catch(() => [])));
      const L = { y, bat: {}, pit: {}, ars: {}, dist: {}, swingAll: {} };
      const seed = (t, id) => L[t][id] || (L[t][id] = { pct: {}, val: {}, swing: null });
      const pctInto = (rows, t) => rows.forEach(r => {
        const id = +r.player_id; if (!id) return;
        const o = seed(t, id);
        for (const k in r) if (!['player_name', 'player_id', 'year'].includes(k)) { const v = num(r[k]); if (v != null) o.pct[k] = v; }
      });
      pctInto(pb, 'bat'); pctInto(pp, 'pit');
      const valInto = (rows, t) => rows.forEach(r => {
        const id = +r.player_id; if (!id) return;
        const o = seed(t, id);
        for (const k in r) if (!['last_name, first_name', 'player_id', 'year'].includes(k)) o.val[k] = num(r[k]) ?? (r[k] || null);
      });
      valInto(vb, 'bat'); valInto(vp, 'pit');
      spd.forEach(r => { const o = L.bat[+r.player_id]; if (o) o.val.sprint_speed = num(r.sprint_speed); });
      arm.forEach(r => { const o = L.bat[+r.player_id]; if (o) o.val.arm_val = num(r.arm_overall); });
      oaa.forEach(r => { const o = L.bat[+r.player_id]; if (o) o.val.oaa_val = num(r.outs_above_average); });
      sw.forEach(r => {
        const o = L.bat[+r.id]; if (!o) return;
        o.swing = { aa: num(r.attack_angle), dir: num(r.attack_direction), tilt: num(r.swing_tilt), ideal: num(r.ideal_attack_angle_rate),
          speed: num(r.avg_bat_speed), side: r.side };
      });
      // league spreads for the numbers Savant doesn't rank for us
      const spread = (t, key) => Object.values(L[t]).map(o => o.val[key]).filter(v => typeof v === 'number');
      L.spread = {
        blasts: spread('bat', 'blasts_contact'), fast: spread('bat', 'fast_swing_rate'), aa: Object.values(L.bat).map(o => o.swing?.aa).filter(v => v != null),
        ideal: Object.values(L.bat).map(o => o.swing?.ideal).filter(v => v != null),
      };
      // pitch-by-pitch arsenal results, plus each pitch type's league spread so a whiff rate can be ranked
      for (const r of ars) {
        const id = +r.player_id; if (!id) continue;
        const a = { pt: r.pitch_type, name: r.pitch_name, n: num(r.pitches), usage: num(r.pitch_usage), whiff: num(r.whiff_percent), putaway: num(r.put_away),
          xwoba: num(r.est_woba), rv100: num(r.run_value_per_100), rv: num(r.run_value), k: num(r.k_percent), hh: num(r.hard_hit_percent) };
        (L.ars[id] = L.ars[id] || []).push(a);
        if ((a.n || 0) >= 150) {
          const d = L.dist[a.pt] = L.dist[a.pt] || { whiff: [], putaway: [], xwoba: [], rv100: [] };
          for (const k of ['whiff', 'putaway', 'xwoba', 'rv100']) if (a[k] != null) d[k].push(a[k]);
        }
      }
      return L;
    })();
    LG[y] = job;
    // don't cache an outage for the rest of the show
    job.then(L => { if (!Object.keys(L.bat).length && !Object.keys(L.pit).length) delete LG[y]; }, () => delete LG[y]);
    return job;
  }
  const leagueRec = (L, role, id) => (L && L[role][id]) || { pct: {}, val: {}, swing: null };
  // Savant's card only ranks qualified players, so a part-timer (Judge at 285 PA) gets two bars.
  // His real numbers are on the custom leaderboard: rank those against the qualified pool, and flag it.
  const MIN_SAMPLE = { bat: 100, pit: 80 };   // PA / batters faced
  function qualPool(L, role, r) {
    const Q = L.qual = L.qual || {}, key = role + r.k;
    if (Q[key]) return Q[key];
    const pairs = Object.values(L[role]).filter(o => o.pct[r.k] != null && typeof o.val[r.val] === 'number').map(o => [o.val[r.val], o.pct[r.k]]);
    pairs.sort((a, b) => a[0] - b[0]);
    const h = pairs.length >> 1, lo = mean(pairs.slice(0, h).map(x => x[1])), hi = mean(pairs.slice(h).map(x => x[1]));
    return Q[key] = { vals: pairs.map(x => x[0]), lowerIsBetter: lo > hi };
  }
  function cardRows(L, role, id) {
    const me = leagueRec(L, role, id), big = (me.val.pa || 0) >= MIN_SAMPLE[role];
    return ROWS[role].map(r => {
      if (me.pct[r.k] != null) return { r, p: Math.round(me.pct[r.k]) };
      if (!big || !r.val || typeof me.val[r.val] !== 'number') return null;
      const q = qualPool(L, role, r), p = rankPct(q.vals, me.val[r.val], q.lowerIsBetter);
      return p == null ? null : { r, p, est: true };
    }).filter(Boolean);
  }
  const cardCount = (L, role, id) => L ? cardRows(L, role, id).length : 0;

  // ════════════════════════════════════════════════════════════════════
  //  PLAYERS — every big leaguer this season, plus the free-agent feed
  // ════════════════════════════════════════════════════════════════════
  const DB = { season: SEASON, players: {}, ready: null };
  const isPitcherPos = pos => ['P', 'SP', 'RP'].includes(pos);
  function addPerson(p) {
    const pos = p.primaryPosition?.abbreviation || '';
    const old = DB.players[p.id] || {};
    const rec = Object.assign(old, {
      id: p.id, name: (p.fullName || old.name || '').replace(/ (Sr|Jr)\.$/, m => m === ' Jr.' ? m : ''), pos: pos || old.pos || '',
      age: p.currentAge ?? old.age, bats: p.batSide?.code || old.bats, throws: p.pitchHand?.code || old.throws, num: p.primaryNumber || old.num,
      teamId: p.currentTeam?.id ?? old.teamId ?? null,
    });
    rec.two = rec.pos === 'TWP';
    rec.role = isPitcherPos(rec.pos) || p.primaryPosition?.type === 'Pitcher' ? 'pit' : 'bat';
    DB.players[p.id] = rec;
    return rec;
  }
  function load(onStatus = () => {}) {
    DB.ready = (async () => {
      onStatus('Loading players…');
      const fields = 'people,id,fullName,currentTeam,primaryPosition,abbreviation,type,batSide,code,pitchHand,currentAge,primaryNumber';
      const [pl, fa] = await Promise.all([
        getJSON(`${API}/sports/1/players?season=${SEASON}&fields=${fields}`).catch(() => ({ people: [] })),
        getJSON(`${API}/people/freeAgents?season=${SEASON}`).catch(() => ({ freeAgents: [] })),
        league(SEASON).catch(() => null),
      ]);
      (pl.people || []).forEach(addPerson);
      for (const f of fa.freeAgents || []) {
        if (/minor/i.test(f.notes || '')) continue;
        let rec = DB.players[f.player.id];
        if (!rec) rec = addPerson({ id: f.player.id, fullName: f.player.fullName, primaryPosition: f.position });
        rec.fa = { from: f.originalTeam?.id || null, to: f.newTeam?.id || null, declared: f.dateDeclared || null };
        if (isPitcherPos(f.position?.abbreviation)) rec.role = 'pit';
      }
      onStatus('');
      return DB;
    })();
    return DB.ready;
  }
  const people = {};
  async function ensure(id) {
    if (DB.players[id]?.age != null || DB.players[id]?.full) return DB.players[id];
    if (!people[id]) people[id] = getJSON(`${API}/people/${id}?hydrate=currentTeam`).then(d => {
      const p = d.people?.[0]; if (!p) return DB.players[id] || null;
      const r = addPerson(p); r.full = true; return r;
    }).catch(() => { delete people[id]; return DB.players[id] || null; });
    return people[id];
  }
  async function search(q) {
    const d = await getJSON(`${API}/people/search?names=${encodeURIComponent(q)}&sportIds=1`).catch(() => ({ people: [] }));
    return (d.people || []).slice(0, 15).map(addPerson);
  }

  // ── stat lines (StatsAPI), season + career ──
  const LINES = {};
  const pickSplit = s => s && s.splits && (s.splits.find(x => !x.team) || s.splits[0]);
  function lines(id, role, y) {
    const k = `${id}|${role}|${y}`;
    if (!LINES[k]) LINES[k] = getJSON(`${API}/people/${id}?hydrate=stats(group=[${role === 'pit' ? 'pitching' : 'hitting'}],type=[season,career,sabermetrics],season=${y})`)
      .then(d => {
        const out = {};
        for (const s of d.people?.[0]?.stats || []) out[s.type.displayName] = pickSplit(s)?.stat || null;
        return out;
      }).catch(() => { delete LINES[k]; return {}; });
    return LINES[k];
  }
  const LINE_COLS = {
    pit: [['W-L', s => s.wins != null ? `${s.wins}-${s.losses}` : null], ['ERA', 'era'], ['G', 'gamesPlayed'], ['GS', 'gamesStarted'], ['IP', 'inningsPitched'],
      ['SO', 'strikeOuts'], ['BB', 'baseOnBalls'], ['WHIP', 'whip'], ['SV', 'saves'], ['FIP', (s, x) => x?.fip != null ? x.fip.toFixed(2) : null, 1], ['WAR', (s, x) => x?.war != null ? x.war.toFixed(1) : null, 1]],
    bat: [['G', 'gamesPlayed'], ['PA', 'plateAppearances'], ['AVG', 'avg'], ['OBP', 'obp'], ['SLG', 'slg'], ['OPS', 'ops'], ['HR', 'homeRuns'], ['RBI', 'rbi'], ['SB', 'stolenBases'],
      ['wRC+', (s, x) => x?.wRcPlus != null ? Math.round(x.wRcPlus) : null, 1], ['WAR', (s, x) => x?.war != null ? x.war.toFixed(1) : null, 1]],
  };
  // the 528px column can't carry eleven columns; keep the six that say the most
  const LINE_SLIM = { pit: ['ERA', 'IP', 'SO', 'WHIP', 'FIP', 'WAR'], bat: ['AVG', 'OBP', 'SLG', 'HR', 'wRC+', 'WAR'] };
  function linesHTML(L, role, y, slim) {
    const cols = slim ? LINE_COLS[role].filter(c => LINE_SLIM[role].includes(c[0])) : LINE_COLS[role];
    const cell = (s, x, c, saberOnly) => {
      if (!s) return '<td class="dim">—</td>';
      if (saberOnly && !x) return '<td class="dim">—</td>';
      const v = typeof c[1] === 'function' ? c[1](s, x) : s[c[1]];
      return v == null || v === '' ? '<td class="dim">—</td>' : `<td>${esc(v)}</td>`;
    };
    const row = (label, s, x) => `<tr><td class="rl">${label}</td>${cols.map(c => cell(s, x, c, c[2])).join('')}</tr>`;
    if (!L.season && !L.career) return `<div class="none">No ${y} MLB stats</div>`;
    return `<table><tr><th class="rl"></th>${cols.map(c => `<th>${c[0]}</th>`).join('')}</tr>` +
      row(String(y), L.season, L.sabermetrics) + row('CAREER', L.career, null) + '</table>';
  }

  // ── season by season + career (StatsAPI). WAR only comes one season per call, so career WAR is their sum ──
  const CAREER = {};
  function careerData(id, role) {
    const k = id + '|' + role;
    if (CAREER[k]) return CAREER[k];
    const g = role === 'pit' ? 'pitching' : 'hitting';
    CAREER[k] = (async () => {
      const d = await getJSON(`${API}/people/${id}?hydrate=stats(group=[${g}],type=[yearByYear,career])`);
      const by = {}; let total = null;
      for (const s of d.people?.[0]?.stats || []) {
        if (s.type.displayName === 'career') total = pickSplit(s)?.stat || null;
        if (s.type.displayName !== 'yearByYear') continue;
        for (const sp of s.splits) {
          const y = +sp.season, cur = by[y];
          // a traded season has one row per club plus a combined row with no team — the combined row wins
          const ab = sp.team ? team(sp.team.id)?.abbr || sp.team.abbreviation || '' : null;
          const tms = cur ? cur.tms : [];
          if (ab && !tms.includes(ab)) tms.push(ab);
          if (!sp.team || !cur) by[y] = Object.assign(cur || {}, { y, st: !sp.team || !cur ? sp.stat : cur.st, combined: !sp.team || cur?.combined, tms });
          by[y].tm = tms.length > 2 ? `${tms.length} TEAMS` : tms.join('/') || `${sp.numTeams || 2} TEAMS`;
        }
      }
      const years = Object.values(by).sort((a, b) => a.y - b.y);
      await Promise.all(years.map(r => getJSON(`${API}/people/${id}/stats?stats=sabermetrics&group=${g}&season=${r.y}`)
        .then(x => { const st = pickSplit(x.stats?.[0])?.stat; r.war = st?.war ?? null; r.fip = st?.fip ?? null; r.wrc = st?.wRcPlus ?? null; }).catch(() => {})));
      const wars = years.map(r => r.war).filter(v => v != null);
      return { years, total, war: wars.length ? wars.reduce((a, b) => a + b, 0) : null };
    })().catch(e => { delete CAREER[k]; throw e; });
    return CAREER[k];
  }
  // every stat the Stats graphic, the year table and the tale of the tape can show
  const ipNum = v => { const n = num(v); if (n == null) return null; const w = Math.trunc(n); return w + Math.round((n - w) * 10) / 3; };
  const ipFmt = v => { const w = Math.trunc(v + 1e-9); return `${w}.${Math.round((v - w) * 3)}`; };
  const STAT = {
    wl:   { lab: 'W-L', get: s => s.wins != null ? `${s.wins}-${s.losses}` : null },
    era:  { lab: 'ERA', get: s => num(s.era), fmt: v => v.toFixed(2), dir: -1, rate: 1 },
    g:    { lab: 'G', get: s => s.gamesPlayed },
    gs:   { lab: 'GS', get: s => s.gamesStarted },
    ip:   { lab: 'IP', get: s => ipNum(s.inningsPitched), fmt: ipFmt, dir: 1 },
    so:   { lab: 'SO', get: s => s.strikeOuts, dir: 1 },
    bbp:  { lab: 'BB', get: s => s.baseOnBalls },
    whip: { lab: 'WHIP', get: s => num(s.whip), fmt: v => v.toFixed(2), dir: -1, rate: 1 },
    k9:   { lab: 'K/9', get: s => num(s.strikeoutsPer9Inn), fmt: v => v.toFixed(1), dir: 1, rate: 1 },
    bb9:  { lab: 'BB/9', get: s => num(s.walksPer9Inn), fmt: v => v.toFixed(1), dir: -1, rate: 1 },
    sv:   { lab: 'SV', get: s => s.saves, dir: 1 },
    pa:   { lab: 'PA', get: s => s.plateAppearances },
    avg:  { lab: 'AVG', get: s => num(s.avg), fmt: f3, dir: 1, rate: 1 },
    obp:  { lab: 'OBP', get: s => num(s.obp), fmt: f3, dir: 1, rate: 1 },
    slg:  { lab: 'SLG', get: s => num(s.slg), fmt: f3, dir: 1, rate: 1 },
    ops:  { lab: 'OPS', get: s => num(s.ops), fmt: f3, dir: 1, rate: 1 },
    h:    { lab: 'H', get: s => s.hits, dir: 1 },
    hr:   { lab: 'HR', get: s => s.homeRuns, dir: 1 },
    rbi:  { lab: 'RBI', get: s => s.rbi, dir: 1 },
    sb:   { lab: 'SB', get: s => s.stolenBases, dir: 1 },
    war:  { lab: 'WAR', war: 1, fmt: v => v.toFixed(1), dir: 1 },
    // standard-table extras (no dir = never a "career best": nobody brags about hits allowed)
    ab:   { lab: 'AB', get: s => s.atBats },
    r:    { lab: 'R', get: s => s.runs },
    d2:   { lab: '2B', get: s => s.doubles, dir: 1 },
    d3:   { lab: '3B', get: s => s.triples, dir: 1 },
    bb:   { lab: 'BB', get: s => s.baseOnBalls, dir: 1 },
    kb:   { lab: 'SO', get: s => s.strikeOuts },
    w:    { lab: 'W', get: s => s.wins, dir: 1 },
    l:    { lab: 'L', get: s => s.losses },
    er:   { lab: 'ER', get: s => s.earnedRuns },
    ha:   { lab: 'H', get: s => s.hits },
    hra:  { lab: 'HR', get: s => s.homeRuns },
  };
  const statVal = (k, st, war) => { if (STAT[k].war) return war ?? null; if (!st) return null; const v = STAT[k].get(st); return v === undefined ? null : v; };
  const statFmt = (k, v) => v == null ? '—' : STAT[k].fmt ? STAT[k].fmt(v) : String(v);
  const closer = CD => (num(CD?.total?.saves) || 0) >= 20;
  const TILE_KEYS = (role, CD) => role === 'pit' ? ['wl', 'era', 'g', closer(CD) ? 'sv' : 'gs', 'ip', 'so', 'whip', 'k9', 'bb9', 'war'] : ['g', 'avg', 'obp', 'slg', 'ops', 'h', 'hr', 'rbi', 'sb', 'war'];
  const YEAR_KEYS = { pit: ['wl', 'era', 'g', 'gs', 'ip', 'so', 'bbp', 'whip', 'war'], bat: ['g', 'pa', 'avg', 'obp', 'slg', 'ops', 'hr', 'rbi', 'sb', 'war'] };
  const YEAR_KEYS_NARROW = { pit: ['era', 'ip', 'so', 'whip', 'war'], bat: ['avg', 'ops', 'hr', 'sb', 'war'] };
  // rate stats only count toward a career best in a real season
  const fullSeason = (role, st) => role === 'pit' ? (ipNum(st?.inningsPitched) || 0) >= 40 : (st?.plateAppearances || 0) >= 200;
  function careerBest(role, CD, k) {
    const S = STAT[k]; if (!S.dir || !CD || CD.years.length < 3) return null;
    let best = null;
    for (const r of CD.years) {
      if (S.rate && !fullSeason(role, r.st)) continue;
      const v = statVal(k, r.st, r.war); if (v == null) continue;
      if (best == null || (S.dir > 0 ? v > best : v < best)) best = v;
    }
    return best;
  }

  // ════════════════════════════════════════════════════════════════════
  //  EVERY PITCH — Statcast search for one player and season (~1–2MB, cached)
  // ════════════════════════════════════════════════════════════════════
  const PITCHES = {};
  function pitches(id, role, y) {
    const k = `${id}|${role}|${y}`;
    if (PITCHES[k]) return PITCHES[k];
    const who = role === 'pit' ? 'pitcher' : 'batter';
    const url = `${SAV}/statcast_search/csv?hfGT=R%7C&hfSea=${y}%7C&player_type=${who}&${who}s_lookup%5B%5D=${id}&type=details&all=true`;
    PITCHES[k] = csv(url, 60000).then(rows => rows.filter(r => r.pitch_type && r.pitch_type !== 'PO').map(r => ({
      pt: r.pitch_type, pn: r.pitch_name, v: num(r.release_speed), hb: num(r.pfx_x), ivb: num(r.pfx_z), px: num(r.plate_x), pz: num(r.plate_z),
      top: num(r.sz_top), bot: num(r.sz_bot), d: r.description, ev: r.events, st: r.stand, th: r.p_throws, b: +r.balls, s: +r.strikes,
      spin: num(r.release_spin_rate), arm: num(r.arm_angle), ext: num(r.release_extension), ls: num(r.launch_speed), la: num(r.launch_angle),
      hx: num(r.hc_x), hy: num(r.hc_y), bb: r.bb_type, xw: num(r.estimated_woba_using_speedangle), wv: num(r.woba_value), wd: num(r.woba_denom),
      z: num(r.zone), lsa: num(r.launch_speed_angle), dist: num(r.hit_distance_sc),
    }))).catch(e => { delete PITCHES[k]; throw e; });
    return PITCHES[k];
  }
  const SWINGS = new Set(['swinging_strike', 'swinging_strike_blocked', 'foul', 'foul_tip', 'hit_into_play', 'foul_bunt', 'missed_bunt', 'bunt_foul_tip']);
  const WHIFFS = new Set(['swinging_strike', 'swinging_strike_blocked', 'missed_bunt']);
  const HITS = new Set(['single', 'double', 'triple', 'home_run']);
  const NON_AB = new Set(['walk', 'intent_walk', 'hit_by_pitch', 'sac_fly', 'sac_bunt', 'sac_fly_double_play', 'catcher_interf', 'truncated_pa']);
  // the opponent-hand filter: batter side for a pitcher, pitcher hand for a hitter
  const sideFilter = (P, role, side) => !side || side === 'all' ? P : P.filter(q => (role === 'pit' ? q.st : q.th) === side);
  const sideText = (role, side) => !side || side === 'all' ? '' : role === 'pit' ? `VS ${side}HB` : `VS ${side}HP`;

  // one row per pitch type, most-used first
  function mix(P, minShare = 0.01) {
    const by = {};
    for (const q of P) (by[q.pt] = by[q.pt] || []).push(q);
    return Object.entries(by).map(([pt, a]) => {
      const sw = a.filter(q => SWINGS.has(q.d)).length, wh = a.filter(q => WHIFFS.has(q.d)).length;
      const vs = a.map(q => q.v).filter(v => v != null);
      return { pt, name: a[0].pn || pt, n: a.length, share: a.length / P.length, list: a,
        v: mean(vs), vmax: vs.length ? Math.max(...vs) : null, spin: mean(a.map(q => q.spin).filter(v => v != null)),
        hb: mean(a.map(q => q.hb).filter(v => v != null)), ivb: mean(a.map(q => q.ivb).filter(v => v != null)),
        whiff: sw ? wh / sw * 100 : null };
    }).filter(m => m.share >= minShare).sort((a, b) => b.n - a.n);
  }

  // ════════════════════════════════════════════════════════════════════
  //  VIEW RENDERERS — each returns markup sized to the body box (W×H px)
  // ════════════════════════════════════════════════════════════════════
  let uid = 0;
  const empty = (msg, small) => `<div class="empty">${esc(msg)}${small ? `<small>${esc(small)}</small>` : ''}</div>`;
  const svgOpen = (W, H, x = 0) => `<svg class="chart" style="left:${x}px" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;
  const txt = (x, y, s, cls, anchor = 'middle', extra = '') => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" class="${cls}" text-anchor="${anchor}" ${extra}>${s}</text>`;
  const delay = (i, step, cap = 1400) => `style="animation-delay:${Math.min(cap, i * step)}ms"`;

  // ── percentile card ──
  function vCard(c) {
    const rows = cardRows(c.L, c.role, c.p.id);
    if (!rows.length) return empty(`No ${c.y} percentile card`, 'Savant only ranks qualified players — try another season.');
    const limit = c.limit || rows.length;
    const show = rows.slice(0, limit);
    const cols = c.W > 860 && show.length > 8 ? 2 : 1;
    const per = Math.ceil(show.length / cols);
    const hasEst = show.some(x => x.est);
    const rh = (c.H - 32 - (hasEst ? 18 : 0)) / Math.max(per, 6);
    const fs = clamp(rh * .44, 17, 26), bd = clamp(rh * .74, 30, 46);
    const lw = cols === 2 ? 190 : clamp(c.W * .34, 150, 210);
    return `<div class="pc" style="${hasEst ? 'bottom:34px;' : ''}grid-template-rows:repeat(${per}, ${rh.toFixed(1)}px);grid-template-columns:repeat(${cols},1fr);--fs:${fs.toFixed(1)}px;--bd:${bd.toFixed(0)}px;--lw:${lw}px;--vw:${cols === 2 ? 88 : 80}px">` +
      show.map(({ r, p, est }, i) => {
        const w = clamp(p, 1, 100), col = pctColor(p);
        const v = r.val ? FMT[r.f](c.me.val[r.val] ?? null) : '';
        return `<div class="pr${est ? ' est' : ''}" style="--i:${i}"><div class="pl">${esc(r.lab)}${est ? '<sup>*</sup>' : ''}</div><div class="pt"><i class="pf" style="width:${w}%;background:${col}"></i>` +
          `<b class="pb" style="left:${w}%;background:${col}">${p}</b></div><div class="pv">${esc(v === '—' ? '' : v)}</div></div>`;
      }).join('') + '</div>' +
      (hasEst ? `<div class="estnote">* below Savant's qualifier — his number ranked against qualified ${c.role === 'pit' ? 'pitchers' : 'hitters'}</div>` : '');
  }

  // ── pitch arsenal table ──
  function vArsenal(c) {
    const M = mix(c.P, 0.015);
    if (!M.length) return empty(`No ${c.y} pitches on record`);
    const ars = {}; for (const a of c.L.ars[c.p.id] || []) ars[a.pt] = a;
    const hand = c.P[0]?.th === 'L' ? 1 : -1;      // pfx_x is catcher's view; this turns it into arm side +
    const rh = clamp((c.H - 60) / M.length, 54, c.W < 800 ? 150 : 92);
    const pill = (v, pt, key, fmt, lowerBetter) => {
      if (v == null) return '<div>—</div>';
      const p = rankPct(c.L.dist[pt]?.[key], v, lowerBetter);
      return `<div><span class="pill" style="background:${p == null ? '#8996a3' : pctColor(p)}">${fmt(v)}</span></div>`;
    };
    // half width (compare) keeps the five columns that matter most
    const narrow = c.W < 800;
    const head = narrow ? ['PITCH', 'USAGE', 'MPH', 'WHIFF %', 'RV /100'] : ['PITCH', 'USAGE', 'MPH', 'SPIN', 'IVB', 'ARM-SIDE HB', 'WHIFF %', 'PUT AWAY %', 'xwOBA', 'RUN VALUE /100'];
    // All-JM column (~520px) squeezes the pitch name and stat columns once more
    const cols = c.slim ? '150px 1fr repeat(3, 64px)' : '200px 1fr repeat(3, 78px)';
    let h = `<div class="ars${c.slim ? ' slim' : ''}" style="grid-auto-rows:${rh.toFixed(1)}px;grid-template-rows:38px${narrow ? `;grid-template-columns:${cols};inset:14px 12px;align-content:center` : ''}">` +
      head.map((t, i) => `<div class="h${i < 2 ? ' l' : ''}">${t}</div>`).join('');
    const umax = Math.max(...M.map(m => m.share));
    M.forEach((m, i) => {
      const a = ars[m.pt] || {}, col = pitchColor(m.pt);
      const hbArm = m.hb == null ? null : m.hb * 12 * hand;
      h += `<div class="pn"><i style="background:${col}"></i><div>${esc(PITCH_SHORT[m.pt] || m.name)}<small>${m.n.toLocaleString()} PITCHES</small></div></div>` +
        `<div class="use" style="--i:${i}"><em style="width:${(m.share / umax * 100 * .72).toFixed(1)}%;background:${col}"></em><b>${(m.share * 100).toFixed(1)}%</b></div>` +
        `<div>${f1(m.v)}</div>` + (narrow ? '' : `<div>${m.spin == null ? '—' : Math.round(m.spin).toLocaleString()}</div>` +
        `<div>${m.ivb == null ? '—' : (m.ivb * 12).toFixed(1) + '"'}</div><div>${hbArm == null ? '—' : hbArm.toFixed(1) + '"'}</div>`) +
        pill(a.whiff, m.pt, 'whiff', f1) + (narrow ? '' : pill(a.putaway, m.pt, 'putaway', f1) + pill(a.xwoba, m.pt, 'xwoba', f3, true)) +
        pill(a.rv100, m.pt, 'rv100', v => (v > 0 ? '+' : '') + v.toFixed(1));
    });
    return h + '</div>';
  }

  // ── movement chart (pitcher's view: arm side is the side his arm is on) ──
  function vMovement(c) {
    const P = sideFilter(c.P, 'pit', c.o.side).filter(q => q.hb != null && q.ivb != null);
    if (!P.length) return empty('No movement data');
    const M = mix(P, 0.015);
    const lefty = P[0].th === 'L';
    const wide = c.W - c.H > 260;
    const S = Math.min(c.H - (wide ? 30 : 64), c.W - (wide ? 340 : 30));
    const x0 = wide ? 22 : (c.W - S) / 2, y0 = 16;
    let R = 24;
    for (const m of M) R = Math.max(R, Math.abs(m.hb * 12) + 5, Math.abs(m.ivb * 12) + 5);
    R = Math.min(30, Math.ceil(R / 6) * 6);
    const cx = x0 + S / 2, cy = y0 + S / 2, k = S / 2 / R;
    const X = hb => cx - hb * 12 * k, Y = ivb => cy - ivb * 12 * k;   // pitcher's view = mirror of catcher's
    let s = svgOpen(c.W, c.H);
    s += `<clipPath id="mv${++uid}"><rect x="${x0}" y="${y0}" width="${S}" height="${S}"/></clipPath>`;
    for (let r = 6; r <= R; r += 6) s += `<circle class="grid-d" cx="${cx}" cy="${cy}" r="${r * k}"/>` + txt(cx + r * k * (lefty ? 1 : -1), cy + 20, `${r}"`, 't-ax');
    s += `<line class="axis-l" x1="${x0}" y1="${cy}" x2="${x0 + S}" y2="${cy}"/><line class="axis-l" x1="${cx}" y1="${y0}" x2="${cx}" y2="${y0 + S}"/>`;
    // arm angle, drawn from the centre toward his arm side
    const arm = mean(P.map(q => q.arm).filter(v => v != null));
    if (arm != null) {
      const dir = lefty ? -1 : 1, a = arm * Math.PI / 180, L = S / 2 * .96;
      const ex = cx + Math.cos(a) * L * dir, ey = cy - Math.sin(a) * L;
      s += `<line x1="${cx}" y1="${cy}" x2="${ex}" y2="${ey}" stroke="var(--ink)" stroke-width="3" stroke-dasharray="10 7" class="fadein"/>`;
      // label sits in the top corner on the glove side, where the line never goes
      s += txt(lefty ? x0 + S - 8 : x0 + 8, y0 + 20, `ARM ANGLE ${arm.toFixed(0)}°`, 't-axb', lefty ? 'end' : 'start', 'style="fill:var(--ink)"');
    }
    s += `<g clip-path="url(#mv${uid})" class="fadein">`;
    for (const q of P) s += `<circle cx="${X(q.hb).toFixed(1)}" cy="${Y(q.ivb).toFixed(1)}" r="3.6" fill="${pitchColor(q.pt)}" fill-opacity=".3"/>`;
    s += '</g>';
    M.forEach((m, i) => {
      const r = clamp(12 + m.share * 40, 15, 26);
      s += `<g class="pop" ${delay(i, 120)}><circle cx="${X(m.hb)}" cy="${Y(m.ivb)}" r="${r}" fill="${pitchColor(m.pt)}" stroke="var(--ink)" stroke-width="3"/>` +
        txt(X(m.hb), Y(m.ivb) + 5, m.pt, 't-code') + '</g>';
    });
    s += txt(x0 + 8, y0 + S - 10, lefty ? 'ARM SIDE ←' : '← GLOVE SIDE', 't-axb', 'start');
    s += txt(x0 + S - 8, y0 + S - 10, lefty ? '→ GLOVE SIDE' : 'ARM SIDE →', 't-axb', 'end');
    s += txt(cx + 8, y0 + 18, 'MORE RISE', 't-axb', 'start') + txt(cx + 8, y0 + S - 34, 'MORE DROP', 't-axb', 'start');
    s += '</svg>';
    if (wide) {
      s += `<div class="side" style="left:${x0 + S + 24}px">` + M.slice(0, 7).map(m => {
        const hbArm = m.hb * 12 * (lefty ? 1 : -1);
        return `<div class="leg"><i style="background:${pitchColor(m.pt)}"></i><b>${esc(PITCH_SHORT[m.pt] || m.name)}</b><span>${(m.share * 100).toFixed(0)}%</span>` +
          `<small>${f1(m.v)} MPH · ${(m.ivb * 12).toFixed(1)}" IVB · ${Math.abs(hbArm).toFixed(1)}" ${hbArm >= 0 ? 'ARM' : 'GLOVE'}</small></div>`;
      }).join('') + '</div>';
    } else s += chipsHTML(M);
    return s;
  }
  const chipsHTML = M => `<div class="chips">${M.slice(0, 6).map(m => `<span><i style="background:${pitchColor(m.pt)}"></i>${m.pt} ${(m.share * 100).toFixed(0)}%</span>`).join('')}</div>`;

  // ── heat map tile (catcher's view), used by Locations ──
  const HEAT = [[0, [63, 116, 181, 0]], [.12, [63, 116, 181, .35]], [.4, [240, 222, 170, .85]], [.7, [240, 138, 75, .92]], [1, [200, 16, 46, 1]]];
  function heatColor(t) {
    let a = HEAT[0], b = HEAT[1];
    for (let i = 0; i < HEAT.length - 1; i++) if (t >= HEAT[i][0]) { a = HEAT[i]; b = HEAT[i + 1]; }
    const u = clamp((t - a[0]) / ((b[0] - a[0]) || 1), 0, 1);
    const c = a[1].map((x, i) => x + (b[1][i] - x) * u);
    return [`rgb(${c.slice(0, 3).map(Math.round).join(',')})`, c[3].toFixed(2)];
  }
  function zoneTile(P, x, y, w, h, opts = {}) {
    // plot window: 2 ft either side of the middle of the plate, ground to 5 ft
    const XR = 2, ZT = 4.6, ZB = 0.4;
    const fx = v => x + (v + XR) / (2 * XR) * w, fz = v => y + (ZT - v) / (ZT - ZB) * h;
    const pts = P.filter(q => q.px != null && q.pz != null);
    const id = ++uid;
    let s = `<clipPath id="zt${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}"/></clipPath><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fff" stroke="var(--rule)" stroke-width="2"/>`;
    if (pts.length > 40 && !opts.dots) {
      const G = 26, GZ = Math.round(G * (ZT - ZB) / (2 * XR)), grid = new Float32Array(G * GZ), sig = 1.5;
      for (const q of pts) {
        const gx = (q.px + XR) / (2 * XR) * G, gz = (ZT - q.pz) / (ZT - ZB) * GZ, r = Math.ceil(sig * 2.5);
        for (let i = Math.max(0, Math.floor(gx - r)); i < Math.min(G, gx + r); i++)
          for (let j = Math.max(0, Math.floor(gz - r)); j < Math.min(GZ, gz + r); j++)
            grid[j * G + i] += Math.exp(-((i + .5 - gx) ** 2 + (j + .5 - gz) ** 2) / (2 * sig * sig));
      }
      let mx = 0; for (const v of grid) mx = Math.max(mx, v);
      const cw = w / G, ch = h / GZ;
      s += `<filter id="hb${id}" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="${(cw * .55).toFixed(1)}"/></filter><g clip-path="url(#zt${id})"><g filter="url(#hb${id})" class="fadein">`;
      for (let j = 0; j < GZ; j++) for (let i = 0; i < G; i++) {
        const t = mx ? grid[j * G + i] / mx : 0; if (t < .06) continue;
        const [col, a] = heatColor(t);
        s += `<rect x="${(x + i * cw).toFixed(1)}" y="${(y + j * ch).toFixed(1)}" width="${(cw + .6).toFixed(1)}" height="${(ch + .6).toFixed(1)}" fill="${col}" fill-opacity="${a}"/>`;
      }
      s += '</g></g>';
    } else {
      s += `<g clip-path="url(#zt${id})">` + pts.map((q, i) => `<circle class="pop" ${delay(i, 12)} cx="${fx(q.px).toFixed(1)}" cy="${fz(q.pz).toFixed(1)}" r="${clamp(w / 30, 5, 9).toFixed(1)}" fill="${pitchColor(q.pt)}" stroke="var(--ink)" stroke-width="1.5" fill-opacity=".9"/>`).join('') + '</g>';
    }
    const top = mean(pts.map(q => q.top).filter(Boolean)) || 3.4, bot = mean(pts.map(q => q.bot).filter(Boolean)) || 1.6, HP = 0.708;
    s += `<rect x="${fx(-HP)}" y="${fz(top)}" width="${fx(HP) - fx(-HP)}" height="${fz(bot) - fz(top)}" fill="none" stroke="var(--ink)" stroke-width="3"/>`;
    for (let i = 1; i < 3; i++) {
      const gx = fx(-HP + i * 2 * HP / 3), gz = fz(top - i * (top - bot) / 3);
      s += `<line x1="${gx}" y1="${fz(top)}" x2="${gx}" y2="${fz(bot)}" stroke="rgba(19,41,75,.35)" stroke-width="1.5"/><line x1="${fx(-HP)}" y1="${gz}" x2="${fx(HP)}" y2="${gz}" stroke="rgba(19,41,75,.35)" stroke-width="1.5"/>`;
    }
    const py = fz(0.62);
    s += `<path d="M${fx(-HP)},${py} L${fx(HP)},${py} L${fx(HP)},${py + 7} L${fx(0)},${py + 16} L${fx(-HP)},${py + 7} Z" fill="#fff" stroke="var(--ink)" stroke-width="2"/>`;
    return s;
  }
  const LOC_FILTER = {
    all: { lab: 'ALL PITCHES', f: () => true },
    whiff: { lab: 'SWINGS & MISSES', f: q => WHIFFS.has(q.d) },
    k: { lab: 'STRIKEOUT PITCHES', f: q => /strikeout/.test(q.ev || '') },
    hard: { lab: 'HARD-HIT (95+ MPH)', f: q => (q.ls || 0) >= 95 },
  };
  function vLocations(c) {
    const lf = LOC_FILTER[c.o.loc] || LOC_FILTER.all;
    const base = sideFilter(c.P, 'pit', c.o.side);
    const M = mix(base, 0.03).slice(0, c.W > 900 ? 5 : 4);
    if (!M.length) return empty('No pitch locations');
    // pick the rows × columns that give the biggest tiles: four in a row at half width is mostly empty space
    const n = M.length, pad = 22, gap = 18, HEAD = 50, FOOT = 36, BOT = 26;
    let best = null;
    for (let r = 1; r <= n; r++) {
      const cols = Math.ceil(n / r);
      const tw = Math.min((c.W - pad * 2 - gap * (cols - 1)) / cols, ((c.H - BOT - (r - 1) * gap) / r - HEAD - FOOT) / 1.05);
      if (!best || tw > best.tw) best = { r, cols, tw };
    }
    const { r: nr, cols, tw } = best, th = tw * 1.05, cellH = HEAD + th + FOOT;
    const gy0 = Math.max(0, (c.H - BOT - (nr * cellH + (nr - 1) * gap)) / 2);
    let s = svgOpen(c.W, c.H);
    M.forEach((m, i) => {
      const row = Math.floor(i / cols), inRow = Math.min(cols, n - row * cols), col = i - row * cols;
      const rx0 = (c.W - (tw * inRow + gap * (inRow - 1))) / 2;
      const x = rx0 + col * (tw + gap), y0 = gy0 + row * (cellH + gap) + HEAD, pts = m.list.filter(lf.f);
      s += `<rect x="${x}" y="${y0 - 46}" width="${tw}" height="8" fill="${pitchColor(m.pt)}"/>` +
        txt(x, y0 - 14, esc(PITCH_SHORT[m.pt] || m.name), 't-head', 'start') + txt(x + tw, y0 - 14, `${(m.share * 100).toFixed(0)}%`, 't-num', 'end');
      s += zoneTile(pts, x, y0, tw, th);
      s += txt(x + tw / 2, y0 + th + 24, `${pts.length.toLocaleString()} ${c.o.loc && c.o.loc !== 'all' ? 'OF ' + m.n.toLocaleString() : 'PITCHES'}`, 't-axb');
    });
    s += txt(c.W - pad, c.H - 12, lf.lab, 't-axb', 'end') + txt(pad, c.H - 12, "CATCHER'S VIEW", 't-axb', 'start');
    return s + '</svg>';
  }

  // ── velocity ridgelines ──
  function vVelo(c) {
    const base = sideFilter(c.P, 'pit', c.o.side).filter(q => q.v != null);
    const M = mix(base, 0.02).filter(m => m.v != null).sort((a, b) => b.v - a.v);
    if (!M.length) return empty('No velocity data');
    const all = base.map(q => q.v).sort((a, b) => a - b);
    const lo = Math.floor(all[Math.floor(all.length * .005)] - 1.5), hi = Math.ceil(all[Math.ceil(all.length * .995) - 1] + 1.5);
    // half width (compare): slimmer name and number columns so the curves keep their room
    const narrow = c.W < 800, L = narrow ? 128 : 230, Rm = narrow ? 104 : 210, x0 = L, x1 = c.W - Rm, top = 26, bot = c.H - 52;
    const rh = (bot - top) / M.length, X = v => x0 + (v - lo) / (hi - lo) * (x1 - x0);
    const step = (x1 - x0) / (hi - lo) < 24 ? 4 : 2;
    let s = svgOpen(c.W, c.H);
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      s += `<line class="grid-l" x1="${X(v)}" y1="${top}" x2="${X(v)}" y2="${bot}"/>` + txt(X(v), bot + 26, v, 't-ax');
    }
    s += txt((x0 + x1) / 2, c.H - 4, 'RELEASE SPEED (MPH)', 't-axb');
    M.forEach((m, i) => {
      const vs = m.list.map(q => q.v).filter(v => v != null), bw = .55, N = 120, pts = [];
      let mx = 0;
      for (let j = 0; j <= N; j++) {
        const v = lo + (hi - lo) * j / N;
        let d = 0; for (const x of vs) d += Math.exp(-((v - x) ** 2) / (2 * bw * bw));
        pts.push([v, d]); mx = Math.max(mx, d);
      }
      const base_y = top + rh * (i + 1) - 6, amp = rh * 1.25;
      const path = `M${X(lo)},${base_y} ` + pts.map(([v, d]) => `L${X(v).toFixed(1)},${(base_y - d / mx * amp).toFixed(1)}`).join(' ') + ` L${X(hi)},${base_y} Z`;
      s += `<g class="wipe" ${delay(i, 140)}><path d="${path}" fill="${pitchColor(m.pt)}" fill-opacity=".8" stroke="var(--ink)" stroke-width="2.5"/></g>`;
      s += `<line x1="${X(m.v)}" y1="${base_y}" x2="${X(m.v)}" y2="${base_y - amp * .95}" stroke="var(--ink)" stroke-width="2" stroke-dasharray="4 4"/>`;
      const nm = esc(PITCH_SHORT[m.pt] || m.name);
      s += `<rect x="${narrow ? 12 : 16}" y="${base_y - 30}" width="${narrow ? 8 : 10}" height="28" fill="${pitchColor(m.pt)}"/>` +
        txt(narrow ? 26 : 34, base_y - 8, nm, 't-head', 'start', narrow ? `style="font-size:${nm.length > 9 ? 15 : 19}px"` : '');
      if (narrow) s += txt(x1 + 12, base_y - 22, `${m.v.toFixed(1)}`, 't-big', 'start', 'style="font-size:32px"') + txt(x1 + 12, base_y - 2, `TOP ${m.vmax.toFixed(1)}`, 't-axb', 'start');
      else s += txt(x1 + 18, base_y - 8, `${m.v.toFixed(1)}`, 't-big', 'start', 'style="font-size:36px"') + txt(x1 + 102, base_y - 9, `TOP ${m.vmax.toFixed(1)}`, 't-axb', 'start');
    });
    return s + '</svg>';
  }

  // ── pitch mix by count ──
  function vCounts(c) {
    const P = c.P;
    if (!P.length) return empty('No pitches on record');
    const order = mix(P, 0.015).map(m => m.pt);
    const groups = [
      ['ALL PITCHES', () => true], ['VS LEFTIES', q => q.st === 'L'], ['VS RIGHTIES', q => q.st === 'R'],
      ['FIRST PITCH', q => q.b === 0 && q.s === 0], ['AHEAD', q => q.s > q.b], ['EVEN', q => q.b === q.s && q.b + q.s > 0],
      ['BEHIND', q => q.b > q.s], ['TWO STRIKES', q => q.s === 2],
    ];
    // half width (compare) gets a tighter label column, and the legend wraps instead of running into the other half
    const narrow = c.W < 800, L = narrow ? 150 : 200, x0 = L, x1 = c.W - (narrow ? 64 : 90), gap = narrow ? 8 : 10, lfs = narrow ? 19 : 22;
    let leg = '', lx = narrow ? 18 : x0, ly = 28;
    order.forEach(pt => {
      const name = PITCH_SHORT[pt] || pt, w = 34 + name.length * 9.5;
      if (lx + w > c.W - 14 && lx > (narrow ? 18 : x0)) { lx = narrow ? 18 : x0; ly += 28; }
      leg += `<circle cx="${lx + 8}" cy="${ly}" r="9" fill="${pitchColor(pt)}" stroke="var(--ink)" stroke-width="2"/>` + txt(lx + 24, ly + 7, name, 't-axb', 'start');
      lx += w;
    });
    const top = ly + 34;
    const rh = (c.H - top - 16 - gap * (groups.length - 1)) / groups.length;
    let s = svgOpen(c.W, c.H) + leg;
    groups.forEach(([lab, f], i) => {
      const g = P.filter(f), y = top + i * (rh + gap);
      s += txt(L - 14, y + rh / 2 + 7, lab, 't-head', 'end', `style="font-size:${lfs}px"`);
      if (!g.length) return;
      let x = x0;
      s += `<g class="growx" ${delay(i, 90)}>`;
      for (const pt of order) {
        const share = g.filter(q => q.pt === pt).length / g.length, w = share * (x1 - x0);
        if (w <= 0) continue;
        s += `<rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${rh}" fill="${pitchColor(pt)}" stroke="var(--card)" stroke-width="2"/>`;
        if (w > (narrow ? 46 : 58)) s += txt(x + w / 2, y + rh / 2 + 9, `${Math.round(share * 100)}%`, 't-num', 'middle', `style="font-size:${clamp(rh * .5, 18, 28)}px;fill:#fff;paint-order:stroke;stroke:rgba(0,0,0,.35);stroke-width:3px"`);
        x += w;
      }
      s += '</g>' + txt(x1 + 10, y + rh / 2 + 7, g.length.toLocaleString(), 't-axb', 'start');
    });
    return s + '</svg>';
  }

  // ── spray chart ──
  const sprayXY = q => ({ x: (q.hx - 125.42) * 2.5, y: (198.27 - q.hy) * 2.5 });
  const HIT_COLOR = { home_run: '#c8102e', triple: '#e0a100', double: '#e8772e', single: '#1d7f45', out: '#7d8a99' };
  const hitClass = ev => ev === 'home_run' || ev === 'triple' || ev === 'double' || ev === 'single' ? ev : 'out';
  function mark(cls, X, Y, r, i) {
    const col = HIT_COLOR[cls], d = delay(i, 3, 1200);
    if (cls === 'home_run') return `<circle class="pop" ${d} cx="${X}" cy="${Y}" r="${r * 1.35}" fill="${col}" stroke="#fff" stroke-width="2.5"/>`;
    if (cls === 'triple') return `<path class="pop" ${d} d="M${X},${Y - r * 1.3} L${X + r * 1.15},${Y + r * .7} L${X - r * 1.15},${Y + r * .7} Z" fill="${col}" stroke="var(--ink)" stroke-width="1.2"/>`;
    if (cls === 'double') return `<path class="pop" ${d} d="M${X},${Y - r * 1.2} L${X + r * 1.2},${Y} L${X},${Y + r * 1.2} L${X - r * 1.2},${Y} Z" fill="${col}" stroke="var(--ink)" stroke-width="1.2"/>`;
    if (cls === 'single') return `<circle class="pop" ${d} cx="${X}" cy="${Y}" r="${r}" fill="${col}" stroke="var(--ink)" stroke-width="1.2"/>`;
    return `<circle class="pop" ${d} cx="${X}" cy="${Y}" r="${r * .78}" fill="none" stroke="${col}" stroke-width="2" opacity=".75"/>`;
  }
  const SPRAY_FILTER = {
    all: { lab: 'ALL BATTED BALLS', f: () => true }, hits: { lab: 'HITS', f: q => HITS.has(q.ev) },
    xbh: { lab: 'EXTRA-BASE HITS', f: q => ['double', 'triple', 'home_run'].includes(q.ev) }, hr: { lab: 'HOME RUNS', f: q => q.ev === 'home_run' },
  };
  function sprayDir(q) {
    const { x, y } = sprayXY(q), a = Math.atan2(x, y) * 180 / Math.PI;
    if (Math.abs(a) <= 15) return 'c';
    return (q.st === 'R' ? a < 0 : a > 0) ? 'pull' : 'oppo';
  }
  function vSpray(c) {
    const sf = SPRAY_FILTER[c.o.spray] || SPRAY_FILTER.all;
    const bip = sideFilter(c.P, 'bat', c.o.side).filter(q => q.hx != null && q.hy != null && q.bb);
    const pts = bip.filter(sf.f);
    if (!bip.length) return empty(`No ${c.y} batted balls`);
    const wide = c.W - c.H > 300;
    // narrow (overview) puts the numbers in a strip on top and the legend below
    const pw = wide ? c.W - 300 : c.W, top = wide ? 10 : 40, ph = c.H - (wide ? 0 : 76);
    // feet window: ±330 across, 40 behind the plate to 470 out
    const s0 = Math.min((pw - 30) / 660, (ph - 20) / 510), ox = (wide ? 16 : 0) + pw / 2, oy = top + 470 * s0 + (ph - 20 - 510 * s0) / 2;
    const r1 = v => Math.round(v * 10) / 10;
    const P = (x, y) => [r1(ox + x * s0), r1(oy - y * s0)];
    let s = svgOpen(c.W, c.H);
    const fence = []; for (let a = -45; a <= 45; a += 1.5) { const r = 330 + 70 * Math.cos(a * Math.PI / 90), rad = a * Math.PI / 180; fence.push(P(Math.sin(rad) * r, Math.cos(rad) * r)); }
    s += `<path d="M${P(0, 0)} ${fence.map(p => 'L' + p).join(' ')} Z" fill="#dfe6c8" stroke="rgba(19,41,75,.35)" stroke-width="2.5"/>`;
    s += `<path d="M${P(0, 0)} L${P(67, 67)} L${P(0, 134)} L${P(-67, 67)} Z" fill="#ead5ae" stroke="rgba(19,41,75,.3)" stroke-width="2"/>`;
    s += `<line x1="${P(0, 0)[0]}" y1="${P(0, 0)[1]}" x2="${P(-235, 235)[0]}" y2="${P(-235, 235)[1]}" stroke="#fff" stroke-width="2.5"/><line x1="${P(0, 0)[0]}" y1="${P(0, 0)[1]}" x2="${P(235, 235)[0]}" y2="${P(235, 235)[1]}" stroke="#fff" stroke-width="2.5"/>`;
    [[63.6, 63.6], [0, 127.3], [-63.6, 63.6], [0, 0]].forEach(b => { const [bx, by] = P(...b); s += `<rect x="${bx - 5}" y="${by - 5}" width="10" height="10" fill="#fff" stroke="var(--ink)" stroke-width="1.5" transform="rotate(45 ${bx} ${by})"/>`; });
    const order = ['out', 'single', 'double', 'triple', 'home_run'];
    const r = clamp(s0 * 11, 4.5, 8);
    pts.slice().sort((a, b) => order.indexOf(hitClass(a.ev)) - order.indexOf(hitClass(b.ev))).forEach((q, i) => {
      const { x, y } = sprayXY(q), [X, Y] = P(x, y); s += mark(hitClass(q.ev), X, Y, r, i);
    });
    const leg = [['home_run', 'HR'], ['triple', '3B'], ['double', '2B'], ['single', '1B'], ['out', 'OUT']];
    let lx = (wide ? 22 : 12);
    leg.forEach(([cls, lab]) => { s += mark(cls, lx + 8, c.H - (wide ? 20 : 22), 6, 0).replace('class="pop"', '') + txt(lx + 22, c.H - (wide ? 14 : 16), lab, 't-axb', 'start'); lx += 70; });
    s += '</svg>';
    // the numbers
    const dir = { pull: 0, c: 0, oppo: 0 }; bip.forEach(q => dir[sprayDir(q)]++);
    const hr = bip.filter(q => q.ev === 'home_run'), evs = bip.map(q => q.ls).filter(v => v != null);
    const maxEV = evs.length ? Math.max(...evs) : null, longest = hr.length ? Math.max(...hr.map(q => q.dist || 0)) : null;
    const pc = k => bip.length ? Math.round(dir[k] / bip.length * 100) : 0;
    if (wide) {
      s += `<div class="side" style="width:290px">` +
        `<div class="kpi"><span>${esc(sf.lab)}</span><b>${pts.length}</b></div>` +
        `<div class="kpi"><span>Home runs</span><b>${hr.length}</b></div>` +
        `<div class="kpi"><span>Pull / Center / Oppo</span><b style="font-size:30px">${pc('pull')}<small>/</small>${pc('c')}<small>/</small>${pc('oppo')}<small>%</small></b></div>` +
        `<div class="kpi"><span>Max exit velo</span><b>${f1(maxEV)}<small>MPH</small></b></div>` +
        `<div class="kpi"><span>Longest HR</span><b>${longest ? Math.round(longest) : '—'}<small>FT</small></b></div>` +
        `<div class="kpi"><span>Avg exit velo</span><b>${f1(mean(evs))}<small>MPH</small></b></div></div>`;
    } else {
      s += `<div class="chips" style="bottom:auto;top:10px"><span>${hr.length} HR</span><span>PULL ${pc('pull')}%</span><span>CENTER ${pc('c')}%</span><span>OPPO ${pc('oppo')}%</span><span>MAX EV ${f1(maxEV)}</span></div>`;
    }
    return s;
  }

  // ── hot zones (catcher's view, Statcast zones 1–9 + the four chase quadrants) ──
  const ZONE_METRIC = {
    xwoba: { lab: 'xwOBA', fmt: f3, lo: .220, mid: .320, hi: .440, note: 'Expected wOBA on plate appearances ending in that zone' },
    avg: { lab: 'BATTING AVG', fmt: f3, lo: .180, mid: .250, hi: .340, note: 'Hits per at-bat ending in that zone' },
    ev: { lab: 'EXIT VELO', fmt: f1, lo: 84, mid: 89, hi: 95, note: 'Average exit velocity on balls in play' },
    whiff: { lab: 'WHIFF %', fmt: v => Math.round(v) + '%', lo: 40, mid: 24, hi: 10, note: 'Swings and misses per swing — red is good contact' },
    swing: { lab: 'SWING %', fmt: v => Math.round(v) + '%', lo: null, note: 'How often he swings at pitches there' },
  };
  function zoneValue(list, key) {
    if (key === 'xwoba') { const pa = list.filter(q => q.wd === 1); return pa.length ? { v: mean(pa.map(q => (q.bb && q.xw != null) ? q.xw : (q.wv ?? 0))), n: pa.length } : null; }
    if (key === 'avg') { const ab = list.filter(q => q.ev && !NON_AB.has(q.ev)); return ab.length ? { v: ab.filter(q => HITS.has(q.ev)).length / ab.length, n: ab.length } : null; }
    if (key === 'ev') { const b = list.filter(q => q.bb && q.ls != null); return b.length ? { v: mean(b.map(q => q.ls)), n: b.length } : null; }
    const sw = list.filter(q => SWINGS.has(q.d));
    if (key === 'whiff') return sw.length ? { v: sw.filter(q => WHIFFS.has(q.d)).length / sw.length * 100, n: sw.length } : null;
    return list.length ? { v: sw.length / list.length * 100, n: list.length } : null;
  }
  function metricPct(m, v) {
    if (m.lo == null) return clamp(v, 0, 100);
    const t = (m.hi > m.lo) ? (v < m.mid ? (v - m.lo) / (m.mid - m.lo) * 50 : 50 + (v - m.mid) / (m.hi - m.mid) * 50)
      : (v > m.mid ? (m.lo - v) / (m.lo - m.mid) * 50 : 50 + (m.mid - v) / (m.mid - m.hi) * 50);
    return clamp(t, 0, 100);
  }
  function vZones(c) {
    const key = ZONE_METRIC[c.o.zm] ? c.o.zm : 'xwoba', m = ZONE_METRIC[key];
    const P = sideFilter(c.P, 'bat', c.o.side).filter(q => q.z != null);
    if (!P.length) return empty(`No ${c.y} pitches on record`);
    const by = {}; for (const q of P) (by[q.z] = by[q.z] || []).push(q);
    const side = c.W > c.H + 260;
    const total = Math.min(c.H - 36, (side ? c.W - 330 : c.W) - 40);
    const cell = total / 4.5, mg = cell * .75, ox = side ? 40 : (c.W - total) / 2, oy = (c.H - total) / 2;
    const ix = ox + mg, iy = oy + mg, midX = ix + cell * 1.5, midY = iy + cell * 1.5, OX = ox + total, OY = oy + total;
    const color = r => r ? pctColor(metricPct(m, r.v)) : '#e6e1d4';
    const label = (r, X, Y, big) => {
      if (!r) return txt(X, Y + 8, '—', 't-cell', 'middle', 'fill="#a3acb6"');
      const p = metricPct(m, r.v), ink = p > 30 && p < 70 ? 'var(--ink)' : '#fff';
      return txt(X, Y + (big ? 10 : 8), m.fmt(r.v), 't-cell', 'middle', `fill="${ink}" style="font-size:${big ? clamp(cell * .27, 22, 38) : clamp(cell * .22, 18, 30)}px"`) +
        txt(X, Y + (big ? 36 : 30), `${r.n}`, 't-n', 'middle', `fill="${ink}" opacity=".75"`);
    };
    let s = svgOpen(c.W, c.H);
    const quads = { 11: [[ox, oy], [midX, oy], [midX, iy], [ix, iy], [ix, midY], [ox, midY]], 12: [[OX, oy], [midX, oy], [midX, iy], [ix + cell * 3, iy], [ix + cell * 3, midY], [OX, midY]],
      13: [[ox, OY], [midX, OY], [midX, iy + cell * 3], [ix, iy + cell * 3], [ix, midY], [ox, midY]], 14: [[OX, OY], [midX, OY], [midX, iy + cell * 3], [ix + cell * 3, iy + cell * 3], [ix + cell * 3, midY], [OX, midY]] };
    const qlab = { 11: [ox + mg / 2 + 6, oy + mg / 2], 12: [OX - mg / 2 - 6, oy + mg / 2], 13: [ox + mg / 2 + 6, OY - mg / 2 - 8], 14: [OX - mg / 2 - 6, OY - mg / 2 - 8] };
    let i = 0;
    for (const z of [11, 12, 13, 14]) {
      const r = zoneValue(by[z] || [], key);
      s += `<g class="fadein" ${delay(i++, 60)}><path d="M${quads[z].map(p => p.join(',')).join(' L')} Z" fill="${color(r)}" stroke="var(--card)" stroke-width="4"/>${label(r, ...qlab[z], false)}</g>`;
    }
    for (let z = 1; z <= 9; z++) {
      const col = (z - 1) % 3, row = Math.floor((z - 1) / 3), r = zoneValue(by[z] || [], key);
      const X = ix + col * cell, Y = iy + row * cell;
      s += `<g class="pop" ${delay(i++, 60)}><rect x="${X}" y="${Y}" width="${cell}" height="${cell}" fill="${color(r)}" stroke="var(--card)" stroke-width="4"/>${label(r, X + cell / 2, Y + cell / 2 - 10, true)}</g>`;
    }
    s += `<rect x="${ix}" y="${iy}" width="${cell * 3}" height="${cell * 3}" fill="none" stroke="var(--ink)" stroke-width="4"/>`;
    // he stands on the 3B side of the plate (catcher's left) if he bats right-handed
    const bats = c.p.bats === 'S' ? null : (c.p.bats || P[0].st);
    if (bats) s += txt(bats === 'R' ? ox - 14 : OX + 14, midY, `${bats}HB`, 't-axb', 'middle', `transform="rotate(-90 ${bats === 'R' ? ox - 14 : OX + 14} ${midY})"`);
    s += '</svg>';
    if (side) {
      const all = zoneValue(P, key);
      const inner = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(z => [z, zoneValue(by[z] || [], key)]).filter(x => x[1] && x[1].n >= 8);
      const better = key === 'whiff' ? (a, b) => a - b : (a, b) => b - a;
      inner.sort((a, b) => better(a[1].v, b[1].v));
      const where = z => ['UP & IN', 'UP', 'UP & AWAY', 'MIDDLE-IN', 'MIDDLE', 'MIDDLE-AWAY', 'DOWN & IN', 'DOWN', 'DOWN & AWAY'][z - 1];
      // "in" is toward the hitter: zones 1/4/7 are the catcher's left, which is inside to a righty
      const flip = z => bats === 'L' ? where(z).replace('IN', '§').replace('AWAY', 'IN').replace('§', 'AWAY') : where(z);
      s += `<div class="side" style="width:300px">` +
        `<div class="kpi"><span>${esc(m.lab)} · overall</span><b>${all ? m.fmt(all.v) : '—'}</b></div>` +
        (inner.length ? `<div class="kpi"><span>Hot zone</span><b style="font-size:28px">${flip(inner[0][0])}</b></div><div class="kpi"><span>Cold zone</span><b style="font-size:28px">${flip(inner[inner.length - 1][0])}</b></div>` : '') +
        `<div class="note" style="margin-top:auto">${esc(m.note)}. Small number = sample. Catcher's view.</div></div>`;
    }
    return s;
  }

  // ── exit velo × launch angle, Savant's classic batted-ball chart ──
  function barrelBand(ev) {
    if (ev < 98) return null;
    const e = Math.min(ev, 116);
    return [26 - (e - 98), 30 + (e - 98) * 20 / 18];
  }
  const pctOf = (c, k) => { const r = cardRows(c.L, c.role, c.p.id).find(x => x.r.k === k); return r ? r.p : (c.me.pct[k] != null ? Math.round(c.me.pct[k]) : null); };
  function battedSide(c, B) {
    const evs = B.map(q => q.ls), brl = B.filter(q => q.lsa === 6).length, hh = B.filter(q => q.ls >= 95).length, sw = B.filter(q => q.la >= 8 && q.la <= 32).length;
    const chip = k => { const p = pctOf(c, k); return p != null ? `<em style="background:${pctColor(p)}">${p}</em>` : ''; };
    return `<div class="side" style="width:300px">` +
      `<div class="kpi"><span>Avg exit velo</span><b>${f1(mean(evs))}${chip('exit_velocity')}</b></div>` +
      `<div class="kpi"><span>Max exit velo</span><b>${f1(Math.max(...evs))}${chip('max_ev')}</b></div>` +
      `<div class="kpi"><span>Barrel %</span><b>${(brl / B.length * 100).toFixed(1)}${chip('brl_percent')}</b></div>` +
      `<div class="kpi"><span>Hard-hit %</span><b>${(hh / B.length * 100).toFixed(1)}${chip('hard_hit_percent')}</b></div>` +
      `<div class="kpi"><span>Sweet spot % (8–32°)</span><b>${(sw / B.length * 100).toFixed(1)}</b></div>` +
      `<div class="kpi"><span>Avg launch angle</span><b>${f1(mean(B.map(q => q.la)))}°</b></div></div>`;
  }
  const ORDER = ['out', 'single', 'double', 'triple', 'home_run'];
  function vLaunch(c) {
    const B = sideFilter(c.P, 'bat', c.o.side).filter(q => q.bb && q.ls != null && q.la != null);
    if (!B.length) return empty(`No ${c.y} batted balls`);
    const wide = c.W - c.H > 200, pw = wide ? c.W - 310 : c.W;
    const x0 = 70, x1 = pw - 20, y0 = 20, y1 = c.H - 58, E0 = 40, E1 = 120, A0 = -60, A1 = 80;
    const X = ev => x0 + (clamp(ev, E0, E1) - E0) / (E1 - E0) * (x1 - x0), Y = la => y1 - (clamp(la, A0, A1) - A0) / (A1 - A0) * (y1 - y0);
    let s = svgOpen(c.W, c.H);
    s += `<rect x="${x0}" y="${Y(32)}" width="${x1 - x0}" height="${Y(8) - Y(32)}" fill="rgba(29,127,69,.09)"/>` + txt(x0 + 8, Y(32) + 20, 'SWEET SPOT 8–32°', 't-axb', 'start', 'style="fill:var(--green)"');
    const bp = []; for (let e = 98; e <= E1; e++) bp.push([X(e), Y(barrelBand(e)[1])]);
    for (let e = E1; e >= 98; e--) bp.push([X(e), Y(barrelBand(e)[0])]);
    s += `<path d="M${bp.map(p => p.map(v => v.toFixed(1)).join(',')).join(' L')} Z" fill="rgba(233,185,73,.42)" stroke="var(--gold-dk)" stroke-width="2.5"/>`;
    s += txt(X(104), Y(barrelBand(104)[1]) - 10, 'BARREL', 't-axb', 'middle', 'style="fill:var(--gold-dk)"');
    for (let e = 50; e <= E1; e += 10) s += `<line class="grid-l" x1="${X(e)}" y1="${y0}" x2="${X(e)}" y2="${y1}"/>` + txt(X(e), y1 + 24, e, 't-ax');
    for (let la = -60; la <= 80; la += 20) s += `<line class="${la === 0 ? 'axis-l' : 'grid-l'}" x1="${x0}" y1="${Y(la)}" x2="${x1}" y2="${Y(la)}"/>` + txt(x0 - 10, Y(la) + 6, `${la}°`, 't-ax', 'end');
    B.slice().sort((a, b) => ORDER.indexOf(hitClass(a.ev)) - ORDER.indexOf(hitClass(b.ev))).forEach((q, i) => { s += mark(hitClass(q.ev), +X(q.ls).toFixed(1), +Y(q.la).toFixed(1), 5.5, i); });
    s += txt((x0 + x1) / 2, c.H - 8, 'EXIT VELOCITY (MPH)', 't-axb') + txt(18, (y0 + y1) / 2, 'LAUNCH ANGLE', 't-axb', 'middle', `transform="rotate(-90 18 ${(y0 + y1) / 2})"`);
    s += '</svg>';
    return wide ? s + battedSide(c, B) : s;
  }

  // ── flight paths: every ball in the air, side view, drawn out to where Statcast says it landed ──
  function vFlight(c) {
    const sf = SPRAY_FILTER[c.o.spray] || SPRAY_FILTER.all;
    const B = sideFilter(c.P, 'bat', c.o.side).filter(q => q.bb && q.la != null && q.dist != null && q.la > 0 && sf.f(q));
    if (!B.length) return empty(`No ${c.y} balls in the air`);
    const wide = c.W - c.H > 200, pw = wide ? c.W - 310 : c.W;
    const x0 = 60, x1 = pw - 24, gy = c.H - 56, D = Math.max(450, Math.ceil(Math.max(...B.map(q => q.dist)) / 50) * 50);
    // a parabola through contact and the landing point, peaking where the launch angle says it should;
    // real flights are lopsided by drag, so this is the shape of each ball, not its exact path
    const apex = q => Math.min(q.dist * Math.tan(clamp(q.la, 0, 70) * Math.PI / 180) / 4, 230);
    // height gets its own scale (a 400-ft homer only peaks ~100 ft up, which would draw as a flat line)
    const H = Math.max(120, ...B.map(apex)) * 1.06, kx = (x1 - x0) / D, ky = (gy - 64) / H;
    const X = d => x0 + d * kx, Y = h => gy - h * ky;
    let s = svgOpen(c.W, c.H);
    s += `<rect x="0" y="${gy}" width="${pw}" height="${c.H - gy}" fill="#dfe6c8"/><line class="axis-l" x1="0" y1="${gy}" x2="${pw}" y2="${gy}"/>`;
    for (let d = 100; d <= D; d += 100) s += `<line class="grid-d" x1="${X(d)}" y1="${gy}" x2="${X(d)}" y2="48"/>` + txt(X(d), gy + 32, `${d} FT`, 't-ax');
    // the wall, somewhere between the lines and centre
    s += `<rect x="${X(330)}" y="${gy - 34}" width="${X(400) - X(330)}" height="34" fill="rgba(19,41,75,.22)"/>` + txt(X(365), gy - 12, 'WALL 330–400', 't-axb', 'middle', 'style="fill:var(--paper)"');
    B.slice().sort((a, b) => ORDER.indexOf(hitClass(a.ev)) - ORDER.indexOf(hitClass(b.ev))).forEach((q, i) => {
      const cls = hitClass(q.ev), h = apex(q), col = HIT_COLOR[cls], hr = cls === 'home_run';
      s += `<path class="draw" style="animation-delay:${Math.min(1600, i * 6)}ms" pathLength="1" d="M${X(0)},${gy} Q${X(q.dist / 2).toFixed(1)},${Y(h * 2).toFixed(1)} ${X(q.dist).toFixed(1)},${gy}" fill="none" stroke="${col}" ` +
        `stroke-width="${hr ? 3.2 : cls === 'out' ? 1.4 : 2.2}" stroke-opacity="${hr ? .95 : cls === 'out' ? .35 : .75}"/>`;
    });
    const leg = [['home_run', 'HR'], ['triple', '3B'], ['double', '2B'], ['single', '1B'], ['out', 'OUT']];
    const tight = pw < 800, sp = tight ? 66 : 84;
    let lx = 20; leg.forEach(([cls, lab]) => { s += `<line x1="${lx}" y1="26" x2="${lx + 22}" y2="26" stroke="${HIT_COLOR[cls]}" stroke-width="4"/>` + txt(lx + 28, 32, lab, 't-axb', 'start'); lx += sp; });
    // at half width the caption drops under the legend instead of running into it
    s += tight ? txt(20, 56, `${sf.lab} · HEIGHT NOT TO SCALE`, 't-axb', 'start', 'style="font-size:13px"') : txt(pw - 20, 32, `${sf.lab} · HEIGHT NOT TO SCALE`, 't-axb', 'end');
    s += '</svg>';
    if (!wide) return s;
    const hr = B.filter(q => q.ev === 'home_run'), far = B.slice().sort((a, b) => b.dist - a.dist)[0];
    return s + `<div class="side" style="width:300px">` +
      `<div class="kpi"><span>Balls in the air</span><b>${B.length}</b></div>` +
      `<div class="kpi"><span>Home runs</span><b>${hr.length}</b></div>` +
      `<div class="kpi"><span>Longest</span><b>${Math.round(far.dist)}<small>FT</small></b></div>` +
      `<div class="kpi"><span>Avg HR distance</span><b>${hr.length ? Math.round(mean(hr.map(q => q.dist))) : '—'}<small>FT</small></b></div>` +
      `<div class="kpi"><span>Avg HR exit velo</span><b>${hr.length ? f1(mean(hr.map(q => q.ls).filter(v => v != null))) : '—'}<small>MPH</small></b></div>` +
      `<div class="kpi"><span>Avg HR launch angle</span><b>${hr.length ? f1(mean(hr.map(q => q.la))) + '°' : '—'}</b></div></div>`;
  }

  // ── bat tracking ──
  function dial(cx, cy, r, pct, value, unit, label) {
    const a0 = Math.PI, a1 = Math.PI * (1 - clamp(pct ?? 0, 0, 100) / 100), col = pct == null ? '#a3acb6' : pctColor(pct);
    const pt = a => `${(cx + Math.cos(a) * r).toFixed(1)},${(cy - Math.sin(a) * r).toFixed(1)}`;
    let s = `<path d="M${pt(a0)} A${r},${r} 0 0 1 ${pt(0)}" fill="none" stroke="#e3ddcf" stroke-width="${r * .2}"/>`;
    if (pct != null) s += `<path class="fadein" d="M${pt(a0)} A${r},${r} 0 0 1 ${pt(a1)}" fill="none" stroke="${col}" stroke-width="${r * .2}"/>` +
      `<line class="fadein" x1="${cx}" y1="${cy}" x2="${(cx + Math.cos(a1) * r * .78).toFixed(1)}" y2="${(cy - Math.sin(a1) * r * .78).toFixed(1)}" stroke="var(--ink)" stroke-width="5" stroke-linecap="round"/>`;
    s += `<circle cx="${cx}" cy="${cy}" r="9" fill="var(--ink)"/>`;
    s += txt(cx, cy + 46, value, 't-big', 'middle', `style="font-size:${clamp(r * .32, 30, 48)}px"`) + txt(cx, cy + 70, unit, 't-axb');
    s += txt(cx, cy - r - r * .2 - 6, label, 't-head', 'middle', 'style="font-size:22px"');
    if (pct != null) s += `<rect x="${cx + r * .55}" y="${cy + 14}" width="52" height="30" fill="${col}"/>` + txt(cx + r * .55 + 26, cy + 37, `${Math.round(pct)}`, 't-num', 'middle', 'style="fill:#fff;font-size:22px"');
    return s;
  }
  function vSwing(c) {
    const v = c.me.val, sw = c.me.swing, sp = c.L.spread;
    if (v.avg_swing_speed == null && !sw) return empty(`No ${c.y} bat tracking`, 'Bat tracking starts in 2024 and needs a swing sample.');
    let s = svgOpen(c.W, c.H);
    // half width (compare) stacks it: dials, then the four numbers, then the attack-angle drawing across the full width
    const narrow = c.W < 800;
    const r = narrow ? Math.min(c.W / 6 - 12, c.H * .13) : Math.min(c.W / 6 - 34, (c.H - 60) * .25);
    const row1 = 46 + r * 1.2;
    [[c.W / 6, pctOf(c, 'bat_speed'), f1(v.avg_swing_speed), 'MPH', 'BAT SPEED'], [c.W / 2, pctOf(c, 'swing_length'), f1(v.avg_swing_length), 'FEET', 'SWING LENGTH'],
      [c.W * 5 / 6, pctOf(c, 'squared_up_rate'), v.squared_up_contact != null ? v.squared_up_contact.toFixed(1) + '%' : '—', 'OF CONTACT', 'SQUARED-UP']]
      .forEach(([x, p, val, u, l]) => { s += dial(x, row1, r, p, val, u, l); });
    // attack angle, side view: the bat path rising through the ideal 5–20° window
    const aa = sw?.aa ?? (typeof v.attack_angle === 'number' ? v.attack_angle : null);
    const tilesH = narrow ? 148 : 0, y2 = row1 + 96 + tilesH, h2 = c.H - y2 - 16, ax = 30, aw = narrow ? c.W - 60 : c.W * .5, gy = y2 + h2 - 12;
    const len = Math.min(aw - 40, (h2 - 50) / Math.sin(26 * Math.PI / 180));
    const at = deg => [ax + Math.cos(deg * Math.PI / 180) * len, gy - Math.sin(deg * Math.PI / 180) * len];
    s += `<line class="axis-l" x1="${ax}" y1="${gy}" x2="${ax + aw}" y2="${gy}"/>`;
    s += `<path d="M${ax},${gy} L${at(5).join(',')} L${at(20).join(',')} Z" fill="rgba(29,127,69,.14)" stroke="rgba(29,127,69,.5)" stroke-width="2"/>`;
    s += txt(at(20)[0] - 6, at(20)[1] - 8, 'IDEAL 5–20°', 't-axb', 'end', 'style="fill:var(--green)"');
    const med = sp.aa.length ? sp.aa.slice().sort((a, b) => a - b)[sp.aa.length >> 1] : null;
    if (med != null) s += `<line x1="${ax}" y1="${gy}" x2="${at(med)[0]}" y2="${at(med)[1]}" stroke="var(--slate)" stroke-width="3" stroke-dasharray="8 6"/>` + txt(at(med)[0] + 8, at(med)[1] + 6, `MLB ${med.toFixed(0)}°`, 't-axb', 'start');
    if (aa != null) {
      s += `<line class="fadein" x1="${ax}" y1="${gy}" x2="${at(aa)[0]}" y2="${at(aa)[1]}" stroke="var(--red)" stroke-width="10" stroke-linecap="round"/>` + `<circle cx="${ax}" cy="${gy}" r="11" fill="#fff" stroke="var(--ink)" stroke-width="3"/>`;
      s += txt(ax, y2 + 14, `ATTACK ANGLE  ${aa.toFixed(1)}°`, 't-head', 'start', 'style="font-size:28px"');
    }
    // the four smaller numbers, 2 × 2
    const tx = narrow ? 24 : ax + aw + 50, tw = (c.W - tx - (narrow ? 4 : 26)) / 2, th = narrow ? tilesH / 2 : h2 / 2, ty = narrow ? row1 + 92 : y2;
    const tiles = [
      ['BLAST %', v.blasts_contact != null ? v.blasts_contact.toFixed(1) + '%' : '—', rankPct(sp.blasts, v.blasts_contact)],
      ['IDEAL ATTACK ANGLE', sw?.ideal != null ? Math.round(sw.ideal * 100) + '%' : '—', rankPct(sp.ideal, sw?.ideal)],
      ['ATTACK DIRECTION', sw?.dir != null ? `${Math.abs(sw.dir).toFixed(1)}° ${sw.dir < 0 ? 'PULL' : 'OPPO'}` : '—', null],
      ['SWING PATH TILT', sw?.tilt != null ? sw.tilt.toFixed(0) + '°' : '—', null],
    ];
    tiles.forEach(([l, val, p], i) => {
      const x = tx + (i % 2) * tw, y = ty + Math.floor(i / 2) * th, vy = narrow ? y + 60 : y + 70;
      s += `<line class="grid-l" x1="${x}" y1="${y}" x2="${x + tw - 20}" y2="${y}"/>` + txt(x, y + 24, narrow ? l.replace('IDEAL ATTACK ANGLE', 'IDEAL AA %') : l, 't-axb', 'start') +
        txt(x, vy, val, 't-num', 'start', `style="font-size:${narrow ? 30 : 36}px"`);
      if (p != null) s += `<rect x="${x + tw - 72}" y="${vy - 26}" width="52" height="30" fill="${pctColor(p)}"/>` + txt(x + tw - 46, vy - 4, p, 't-num', 'middle', 'style="fill:#fff;font-size:22px"');
    });
    return s + '</svg>';
  }

  // ── overview: card on the left, the signature chart on the right ──
  function vOverview(c) {
    // narrow column (All-JM frame): top of the card over the chart instead of beside it
    if (c.W < 600) {
      const th = Math.round(c.H * .47);
      const card = vCard(Object.assign({}, c, { H: th, limit: 6 }));
      const sub = Object.assign({}, c, { H: c.H - th });
      const low = c.role === 'pit' ? vMovement(sub) : vSpray(sub);
      return `<div class="sub" style="left:0;right:0;top:0;bottom:auto;height:${th}px">${card}</div>` +
        `<div class="sub" style="left:0;right:0;top:${th}px;bottom:auto;height:${c.H - th}px;border-top:2px solid var(--rule)">${low}</div>`;
    }
    const lw = Math.round(c.W * .47);
    const card = vCard(Object.assign({}, c, { W: lw, H: c.H, limit: 11 }));
    const right = c.role === 'pit' ? vMovement(Object.assign({}, c, { W: c.W - lw, H: c.H })) : vSpray(Object.assign({}, c, { W: c.W - lw, H: c.H }));
    return `<div class="sub" style="left:0;width:${lw}px">${card}</div><div class="sub" style="left:${lw}px;width:${c.W - lw}px;border-left:2px solid var(--rule)">${right}</div>`;
  }

  // ── stats: one season, the career, or every season ──
  const STAT_MODES = { season: 'Season', career: 'Career', years: 'Season by season' };
  function rotBar(c) {
    if (!c.rot) return '';
    return `<div class="rotbar"><i style="animation-duration:${c.rot.ms}ms;animation-delay:-${c.rot.at}ms"></i></div>`;
  }
  function statBanner(c, mode, CD) {
    if (mode === 'career') {
      const ys = CD.years.map(r => r.y);
      return `<div class="sbn"><b>CAREER</b><span>${ys.length ? `${ys[0]}–${ys[ys.length - 1]} · ${ys.length} SEASON${ys.length === 1 ? '' : 'S'}` : ''}</span></div>`;
    }
    const r = CD.years.find(x => x.y === c.y);
    return `<div class="sbn"><b>${c.y} SEASON</b><span>${r ? esc(r.tm) : ''}</span></div>`;
  }
  function vStats(c) {
    const CD = c.CD, mode = c.mode || 'season';
    if (!CD || (!CD.years.length && !CD.total)) return empty('No MLB stats on record');
    if (mode === 'years') return yearTable(c, CD) + rotBar(c);
    const row = CD.years.find(x => x.y === c.y);
    const st = mode === 'career' ? CD.total : row?.st, war = mode === 'career' ? CD.war : row?.war;
    if (!st) return empty(`No ${c.y} MLB stats`, 'Pick another season, or switch to career.');
    const keys = TILE_KEYS(c.role, CD), cols = c.W > 800 ? 5 : 3, rows = Math.ceil(keys.length / cols);
    const th = (c.H - 96 - (rows - 1) * 12) / rows, fs = clamp(th * .5, 34, 84);
    return statBanner(c, mode, CD) + `<div class="tiles" style="grid-template-columns:repeat(${cols},1fr);grid-template-rows:repeat(${rows},${th.toFixed(0)}px)">` +
      keys.map((k, i) => {
        const v = statVal(k, st, war), best = mode === 'season' && (!STAT[k].rate || fullSeason(c.role, st)) ? careerBest(c.role, CD, k) : null;
        const top = best != null && v != null && v === best;
        return `<div class="tile${top ? ' top' : ''}" style="--i:${i}"><span>${STAT[k].lab}</span><b style="font-size:${fs.toFixed(0)}px">${statFmt(k, v)}</b>${top ? '<em>CAREER BEST</em>' : ''}</div>`;
      }).join('') + '</div>' + rotBar(c);
  }
  // ── standard stats: the Baseball-Reference line, every season plus career ──
  const STD_KEYS = { bat: ['g', 'pa', 'ab', 'r', 'h', 'd2', 'd3', 'hr', 'rbi', 'sb', 'bb', 'kb', 'avg', 'obp', 'slg', 'ops'],
    pit: ['w', 'l', 'era', 'g', 'gs', 'sv', 'ip', 'ha', 'r', 'er', 'hra', 'bbp', 'so', 'whip'] };
  const STD_NARROW = { bat: ['h', 'hr', 'rbi', 'bb', 'kb', 'avg', 'ops'], pit: ['wl', 'era', 'ip', 'ha', 'bbp', 'so', 'whip'] };
  function vStd(c) {
    const CD = c.CD;
    if (!CD || (!CD.years.length && !CD.total)) return empty('No MLB stats on record');
    return yearTable(c, CD, (c.W < 800 ? STD_NARROW : STD_KEYS)[c.role], true);
  }
  function yearTable(c, CD, narrowKeys, std) {
    const keys = narrowKeys || (c.W < 800 ? YEAR_KEYS_NARROW : YEAR_KEYS)[c.role];
    // rows draw 40px (38 + rule); keep the header, the career row and the footnote clear of the bottom
    const rh = 40, fit = Math.max(3, Math.floor((c.H - 12 - 32 - rh - 34) / rh));
    const years = CD.years.slice(-fit), cut = CD.years.length - years.length;
    const bests = Object.fromEntries(keys.map(k => [k, careerBest(c.role, CD, k)]));
    const cell = (k, r) => {
      const v = statVal(k, r.st, r.war), b = bests[k], ok = !STAT[k].rate || fullSeason(c.role, r.st);
      return `<td${b != null && ok && v === b ? ' class="best"' : ''}>${statFmt(k, v)}</td>`;
    };
    return `<table class="yrs${std ? ' std' : ''}${std && keys.length > 12 ? ' dense' : ''}${std && c.W < 800 ? ' thin' : ''}"><tr><th class="yr">YEAR</th><th class="tm">TEAM</th>${keys.map(k => `<th>${STAT[k].lab}</th>`).join('')}</tr>` +
      years.map((r, i) => `<tr style="--i:${i}"${r.y === c.y ? ' class="cur"' : ''}><td class="yr">${r.y}</td><td class="tm">${esc(r.tm)}</td>${keys.map(k => cell(k, r)).join('')}</tr>`).join('') +
      `<tr class="car"><td class="yr">CAREER</td><td class="tm">${cut ? `+${cut} YRS` : ''}</td>${keys.map(k => `<td>${statFmt(k, statVal(k, CD.total, CD.war))}</td>`).join('')}</tr></table>` +
      `<div class="estnote" style="bottom:8px">Gold = career best${c.role === 'pit' ? ' (rates need 40+ IP)' : ' (rates need 200+ PA)'}</div>`;
  }

  // ── compare: the tale of the tape ──
  function vTape(a, b, mode) {
    const pick = c => mode === 'career' ? [c.CD.total, c.CD.war] : (r => [r?.st, r?.war])(c.CD.years.find(x => x.y === c.y));
    const [sa, wa] = pick(a), [sb, wb] = pick(b);
    if (!sa && !sb) return empty('No stats to compare');
    const keys = TILE_KEYS(a.role, a.CD).map(k => k === 'gs' && closer(b.CD) ? 'sv' : k);
    const lab = c => esc(c.p.name.replace(/ (Jr\.|Sr\.|II|III|IV)$/, '').split(' ').slice(-1)[0].toUpperCase()) + (mode !== 'career' && a.y !== b.y ? ` <small>${c.y}</small>` : '');
    const rh = (a.H - 80) / keys.length, fs = clamp(rh * .62, 22, 40);
    return `<div class="tape-hd"><b>${lab(a)}</b><span>${mode === 'career' ? 'CAREER' : a.y === b.y ? a.y + ' SEASON' : 'SEASON'}</span><b>${lab(b)}</b></div>` +
      `<div class="tape" style="grid-template-rows:repeat(${keys.length},${rh.toFixed(1)}px);--fs:${fs.toFixed(0)}px">` + keys.map((k, i) => {
        const va = statVal(k, sa, wa), vb = statVal(k, sb, wb), d = STAT[k].dir;
        // counting stats only crown a winner when both have a number; equal is a push
        const win = d && va != null && vb != null && va !== vb ? ((va > vb) === (d > 0) ? 'a' : 'b') : '';
        return `<div class="tv${win === 'a' ? ' win' : ''}" style="--i:${i}">${statFmt(k, va)}</div><div class="tl">${STAT[k].lab}</div><div class="tv r${win === 'b' ? ' win' : ''}" style="--i:${i}">${statFmt(k, vb)}</div>`;
      }).join('') + '</div>';
  }
  // ── compare: Savant's card mirrored, one player each way ──
  function vH2H(a, b) {
    const ma = Object.fromEntries(cardRows(a.L, a.role, a.p.id).map(x => [x.r.k, x])), mb = Object.fromEntries(cardRows(b.L, b.role, b.p.id).map(x => [x.r.k, x]));
    const rows = ROWS[a.role].filter(r => ma[r.k] || mb[r.k]);
    if (!rows.length) return empty('No percentile cards to compare');
    const rh = clamp((a.H - 40) / rows.length, 26, 58), fs = clamp(rh * .46, 16, 25), bd = clamp(rh * .74, 26, 44);
    const side = (x, c, r, s, win) => {
      if (!x) return `<div class="ht ${s}"></div>`;
      const w = clamp(x.p, 1, 100), col = pctColor(x.p);
      return `<div class="ht ${s}${win ? ' win' : ''}"><i style="width:${w}%;background:${col}"></i><b style="${s === 'l' ? 'right' : 'left'}:${w}%;background:${col}">${x.p}</b></div>`;
    };
    const val = (x, c, r) => x && r.val ? FMT[r.f](c.me.val[r.val] ?? null) : '';
    return `<div class="h2h" style="grid-template-rows:repeat(${rows.length},${rh.toFixed(1)}px);--fs:${fs.toFixed(1)}px;--bd:${bd.toFixed(0)}px">` + rows.map((r, i) => {
      const A = ma[r.k], B = mb[r.k], wa = A && B && A.p > B.p, wb = A && B && B.p > A.p;
      return `<div class="hv" style="--i:${i}">${esc(val(A, a, r))}</div>${side(A, a, r, 'l', wa)}<div class="hl">${esc(r.lab)}${(A?.est || B?.est) ? '<sup>*</sup>' : ''}</div>${side(B, b, r, 'r', wb)}<div class="hv r">${esc(val(B, b, r))}</div>`;
    }).join('') + '</div>';
  }
  function halves(a, b, fa, fb) {
    // the All-JM column is too narrow to split side by side, so compare stacks A over B
    if (a.slim) {
      const h = Math.floor(a.H / 2);
      return `<div class="sub" style="left:0;right:0;top:0;bottom:auto;height:${h}px">${fa(Object.assign({}, a, { H: h }))}</div>` +
        `<div class="sub" style="left:0;right:0;top:${h}px;bottom:auto;height:${a.H - h}px;border-top:3px solid var(--ink)">${fb(Object.assign({}, b, { H: a.H - h }))}</div>`;
    }
    const w = Math.floor(a.W / 2);
    return `<div class="sub" style="left:0;width:${w}px">${fa(Object.assign({}, a, { W: w }))}</div>` +
      `<div class="sub" style="left:${w}px;width:${a.W - w}px;border-left:3px solid var(--ink)">${fb(Object.assign({}, b, { W: a.W - w }))}</div>`;
  }

  const VIEWS = {
    pit: [
      { key: 'overview', name: 'Overview', title: 'Savant snapshot', pitches: true, fn: vOverview },
      { key: 'card', name: 'Percentiles', title: 'Percentile rankings', fn: vCard },
      { key: 'arsenal', name: 'Arsenal', title: 'Pitch arsenal', pitches: true, fn: vArsenal },
      { key: 'movement', name: 'Movement', title: 'Pitch movement', pitches: true, fn: vMovement, sub: "Pitcher's view", side: 1 },
      { key: 'locations', name: 'Locations', title: 'Pitch locations', pitches: true, fn: vLocations, side: 1, loc: 1 },
      { key: 'velo', name: 'Velocity', title: 'Velocity by pitch', pitches: true, fn: vVelo, side: 1 },
      { key: 'counts', name: 'Mix by count', title: 'Pitch mix by count', pitches: true, fn: vCounts },
      { key: 'stats', name: 'Stats', title: 'The numbers', career: true, fn: vStats },
      { key: 'std', name: 'Standard stats', title: 'Standard stats', career: true, std: 1, fn: vStd },
    ],
    bat: [
      { key: 'overview', name: 'Overview', title: 'Savant snapshot', pitches: true, fn: vOverview },
      { key: 'card', name: 'Percentiles', title: 'Percentile rankings', fn: vCard },
      { key: 'spray', name: 'Spray chart', title: 'Spray chart', pitches: true, fn: vSpray, side: 1, spray: 1 },
      { key: 'zones', name: 'Hot zones', title: 'Hot zones', pitches: true, fn: vZones, side: 1, zm: 1 },
      { key: 'launch', name: 'EV & launch', title: 'Exit velo & launch angle', pitches: true, fn: vLaunch, side: 1 },
      { key: 'flight', name: 'Flight paths', title: 'Every ball in the air', pitches: true, fn: vFlight, side: 1, spray: 1 },
      { key: 'swing', name: 'Bat tracking', title: 'Bat tracking', fn: vSwing },
      { key: 'stats', name: 'Stats', title: 'The numbers', career: true, fn: vStats },
      { key: 'std', name: 'Standard stats', title: 'Standard stats', career: true, std: 1, fn: vStd },
    ],
  };
  const viewOf = (role, key) => VIEWS[role].find(v => v.key === key) || VIEWS[role][0];

  // ════════════════════════════════════════════════════════════════════
  //  TEAMS — every number below comes off one of Savant's team boards:
  //   /leaderboard/statcast?type=batter-team|pitcher-team      batted-ball quality
  //   /leaderboard/expected_statistics?type=batter-team|...    wOBA vs xwOBA, xBA, xSLG
  //   /leaderboard/outs_above_average?type=Fielding_Team       OAA (+ direction, + pos=3..9)
  //   player boards with team=<id>                              roster boards
  //  Savant has no team K% / whiff board, so those aren't shown rather than estimated.
  // ════════════════════════════════════════════════════════════════════
  const TEAM_FIRST = 2015, OAA_FIRST = 2016;
  // Savant's team boards key teams by its own abbreviations
  const SAV_ABBR = { AZ: 109, ARI: 109, ATH: 133, OAK: 133, CWS: 145, CHW: 145, WSH: 120, WAS: 120, KC: 118, KCR: 118, SD: 135, SDP: 135, SF: 137, SFG: 137, TB: 139, TBR: 139 };
  const teamIdOf = ab => SAV_ABBR[ab] || +(Object.keys(TEAMS).find(id => TEAMS[id][0] === ab) || 0) || null;
  const TEAM_FULL = { 108: 'Los Angeles Angels', 109: 'Arizona Diamondbacks', 110: 'Baltimore Orioles', 111: 'Boston Red Sox', 112: 'Chicago Cubs', 113: 'Cincinnati Reds',
    114: 'Cleveland Guardians', 115: 'Colorado Rockies', 116: 'Detroit Tigers', 117: 'Houston Astros', 118: 'Kansas City Royals', 119: 'Los Angeles Dodgers', 120: 'Washington Nationals',
    121: 'New York Mets', 133: 'Athletics', 134: 'Pittsburgh Pirates', 135: 'San Diego Padres', 136: 'Seattle Mariners', 137: 'San Francisco Giants', 138: 'St. Louis Cardinals',
    139: 'Tampa Bay Rays', 140: 'Texas Rangers', 141: 'Toronto Blue Jays', 142: 'Minnesota Twins', 143: 'Philadelphia Phillies', 144: 'Atlanta Braves', 145: 'Chicago White Sox',
    146: 'Miami Marlins', 147: 'New York Yankees', 158: 'Milwaukee Brewers' };
  // the name the club had that season
  const teamName = (id, y) => id === 114 && y < 2022 ? 'Cleveland Indians' : id === 133 && y < 2025 ? 'Oakland Athletics' : (TEAM_FULL[id] || TEAMS[id]?.[2] || '');
  const DIVS = { 'AL East': [110, 111, 139, 141, 147], 'AL Central': [114, 116, 118, 142, 145], 'AL West': [108, 117, 133, 136, 140],
    'NL East': [120, 121, 143, 144, 146], 'NL Central': [112, 113, 134, 138, 158], 'NL West': [109, 115, 119, 135, 137] };
  const divOf = id => Object.keys(DIVS).find(d => DIVS[d].includes(+id)) || '';
  const logoLight = id => `https://www.mlbstatic.com/team-logos/team-cap-on-light/${id}.svg`;
  const ord = n => n == null ? '—' : n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');

  const TLG = {};
  function teamLeague(y) {
    if (TLG[y]) return TLG[y];
    const job = (async () => {
      const u = [
        `/leaderboard/statcast?type=batter-team&year=${y}&position=&team=&min=0&csv=true`,
        `/leaderboard/statcast?type=pitcher-team&year=${y}&position=&team=&min=0&csv=true`,
        `/leaderboard/expected_statistics?type=batter-team&year=${y}&position=&team=&filterType=bip&min=0&csv=true`,
        `/leaderboard/expected_statistics?type=pitcher-team&year=${y}&position=&team=&filterType=bip&min=0&csv=true`,
        y >= OAA_FIRST ? `/leaderboard/outs_above_average?type=Fielding_Team&startYear=${y}&endYear=${y}&split=no&team=&range=year&min=1&pos=&roles=&viz=hide&csv=true` : null,
      ];
      const [sb, sp, xb, xp, oaa] = await Promise.all(u.map(x => x ? csv(SAV + x, 25000).catch(() => []) : []));
      const T = {};
      const seed = id => T[id] || (T[id] = { id, off: {}, pit: {}, def: null });
      const sc = (rows, side) => rows.forEach(r => {
        const id = teamIdOf(r.team_id); if (!id) return;
        Object.assign(seed(id)[side], { ev: num(r.avg_hit_speed), maxev: num(r.max_hit_speed), brl: num(r.brl_percent), hh: num(r.ev95percent), ss: num(r.anglesweetspotpercent),
          hrd: num(r.avg_hr_distance), la: num(r.avg_hit_angle), bbe: num(r.attempts), barrels: num(r.barrels) });
      });
      const xs = (rows, side) => rows.forEach(r => {
        const id = teamIdOf(r.team_id); if (!id) return;
        Object.assign(seed(id)[side], { xwoba: num(r.est_woba), woba: num(r.woba), xba: num(r.est_ba), ba: num(r.ba), xslg: num(r.est_slg), slg: num(r.slg), pa: num(r.pa) });
      });
      sc(sb, 'off'); sc(sp, 'pit'); xs(xb, 'off'); xs(xp, 'pit');
      oaa.forEach(r => {
        const id = +r.team_id; if (!TEAMS[id]) return;
        seed(id).def = { oaa: num(r.outs_above_average), front: num(r.outs_above_average_infront), behind: num(r.outs_above_average_behind),
          l3b: num(r.outs_above_average_lateral_toward3bline), l1b: num(r.outs_above_average_lateral_toward1bline),
          rhh: num(r.outs_above_average_rhh), lhh: num(r.outs_above_average_lhh), sr: num(String(r.diff_success_rate_formatted || '').replace('%', '')) };
      });
      return { y, T, ids: Object.keys(T).map(Number) };
    })();
    TLG[y] = job;
    job.then(L => { if (L.ids.length < 20) delete TLG[y]; }, () => delete TLG[y]);
    return job;
  }
  // ── "today's roster": every club as it stands now (FanGraphs' depth charts, signings in, departures out), scored on
  // each man's 2026 Savant numbers, weighted by the playing time FanGraphs gives him. Same shape as teamLeague, so the
  // team card, head-to-head and ranks all read it; the real 2026 club rides along as the ghost. ──
  const NOW_KEYS = { off: [['xwoba', 'xwoba'], ['woba', 'woba'], ['xba', 'xba'], ['xslg', 'xslg'], ['ev', 'exit_velocity_avg'], ['brl', 'barrel_batted_rate'], ['hh', 'hard_hit_percent'], ['ss', 'sweet_spot_percent']],
    pit: [['xwoba', 'xwoba'], ['woba', 'woba'], ['xslg', 'xslg'], ['ev', 'exit_velocity_avg'], ['brl', 'barrel_batted_rate'], ['hh', 'hard_hit_percent']] };
  async function rosterLeague(S) {
    const [fg, PL, A] = await Promise.all([fgFor(S), league(SEASON), teamLeague(SEASON)]);
    if (!fg) return null;
    const T = {};
    for (const id of Object.keys(fg.teams).map(Number)) {
      const F = fg.teams[id], t = T[id] = { id, off: {}, pit: {}, def: A?.T[id]?.def || null, n: { off: 0, pit: 0 } };
      const mix = (rows, side, w, src) => {
        for (const [k, key] of NOW_KEYS[side]) {
          let sw = 0, sv = 0;
          for (const r of rows) { const v = src[r[0]]?.val?.[key]; if (typeof v === 'number' && w(r) > 0) { sw += w(r); sv += v * w(r); } }
          t[side][k] = sw ? sv / sw : null;
        }
        t.n[side] = rows.filter(r => src[r[0]]).length;
      };
      mix(F.b, 'off', r => r[3], PL.bat);
      mix(F.p, 'pit', r => r[3], PL.pit);
    }
    return { y: SEASON, now: true, T, ids: Object.keys(T).map(Number), fgT: fg.t };
  }
  // standard team stats (MLB): the real 2026 club, or today's roster added up from every man's 2026 line
  const STD_T = {
    hit: [['r', 'Runs', f0, 1], ['h', 'Hits', f0, 1], ['hr', 'Home runs', f0, 1], ['rbi', 'RBI', f0, 1], ['sb', 'Stolen bases', f0, 1], ['bb', 'Walks', f0, 1],
      ['so', 'Strikeouts', f0, -1], ['avg', 'AVG', f3, 1], ['obp', 'OBP', f3, 1], ['slg', 'SLG', f3, 1], ['ops', 'OPS', f3, 1]],
    pitc: [['era', 'ERA', v => v.toFixed(2), -1], ['whip', 'WHIP', v => v.toFixed(2), -1], ['so', 'Strikeouts', f0, 1], ['bb', 'Walks', f0, -1], ['h', 'Hits allowed', f0, -1],
      ['hr', 'HR allowed', f0, -1], ['sv', 'Saves', f0, 1], ['k9', 'K/9', v => v.toFixed(1), 1]],
  };
  const hitLine = a => {
    const ab = a.atBats || 0, h = a.hits || 0, bb = a.baseOnBalls || 0, hbp = a.hitByPitch || 0, sf = a.sacFlies || 0, tb = a.totalBases || 0;
    const obp = ab + bb + hbp + sf ? (h + bb + hbp) / (ab + bb + hbp + sf) : null, slg = ab ? tb / ab : null;
    return { r: a.runs || 0, h, hr: a.homeRuns || 0, rbi: a.rbi || 0, sb: a.stolenBases || 0, bb, so: a.strikeOuts || 0, avg: ab ? h / ab : null, obp, slg, ops: obp != null && slg != null ? obp + slg : null, pa: a.plateAppearances || 0 };
  };
  const pitLine = a => {
    const ip = a.outs != null ? a.outs / 3 : ipNum(a.inningsPitched) || 0;
    return { era: ip ? (a.earnedRuns || 0) * 9 / ip : null, whip: ip ? ((a.baseOnBalls || 0) + (a.hits || 0)) / ip : null, so: a.strikeOuts || 0, bb: a.baseOnBalls || 0,
      h: a.hits || 0, hr: a.homeRuns || 0, sv: a.saves || 0, k9: ip ? (a.strikeOuts || 0) * 9 / ip : null, ip };
  };
  const TSTD = {};
  function teamStd(y) {
    if (TSTD[y]) return TSTD[y];
    TSTD[y] = Promise.all(['hitting', 'pitching'].map(g => getJSON(`${API}/teams/stats?season=${y}&group=${g}&stats=season&sportIds=1`))).then(([hd, pd]) => {
      const T = {};
      const seed = id => T[id] || (T[id] = { id, hit: {}, pitc: {} });
      (hd.stats?.[0]?.splits || []).forEach(x => { if (TEAMS[x.team?.id]) seed(x.team.id).hit = hitLine(x.stat); });
      (pd.stats?.[0]?.splits || []).forEach(x => { if (TEAMS[x.team?.id]) { const st = Object.assign({}, x.stat, { outs: x.stat.outs ?? Math.round((ipNum(x.stat.inningsPitched) || 0) * 3) }); seed(x.team.id).pitc = pitLine(st); } });
      return { y, T, ids: Object.keys(T).map(Number) };
    }).catch(e => { delete TSTD[y]; throw e; });
    return TSTD[y];
  }
  const PSTD = {};
  function playerStd(y) {
    if (PSTD[y]) return PSTD[y];
    PSTD[y] = Promise.all(['hitting', 'pitching'].map(g => getJSON(`${API}/stats?stats=season&group=${g}&season=${y}&sportIds=1&playerPool=ALL&limit=4000`, 25000))).then(([hd, pd]) => {
      // a traded man has a row per club: add them up
      const add = (rows) => { const o = {}; for (const x of rows) { const id = x.player?.id; if (!id) continue; const a = o[id] || (o[id] = {}); for (const k in x.stat) if (typeof x.stat[k] === 'number') a[k] = (a[k] || 0) + x.stat[k]; if (x.stat.inningsPitched && typeof x.stat.outs !== 'number') a.outs = (a.outs || 0) + Math.round((ipNum(x.stat.inningsPitched) || 0) * 3); } return o; };
      return { hit: add(hd.stats?.[0]?.splits || []), pit: add(pd.stats?.[0]?.splits || []) };
    }).catch(e => { delete PSTD[y]; throw e; });
    return PSTD[y];
  }
  // Counting totals are scaled to the club's real 2026 workload (its PA and innings), so a deeper depth chart doesn't win
  // on roster size alone: "today's roster over a full season of 2026 production". Rates need no scaling.
  async function rosterStd(S) {
    const [fg, P, A] = await Promise.all([fgFor(S), playerStd(SEASON), teamStd(SEASON)]);
    if (!fg) return null;
    const T = {};
    for (const id of Object.keys(fg.teams).map(Number)) {
      const F = fg.teams[id], sum = (rows, src) => { const a = {}; for (const r of rows) { const st = src[r[0]]; if (!st) continue; for (const k in st) a[k] = (a[k] || 0) + st[k]; } return a; };
      const hit = hitLine(sum(F.b, P.hit)), pitc = pitLine(sum(F.p, P.pit)), real = A?.T[id];
      const fh = real?.hit?.pa && hit.pa ? real.hit.pa / hit.pa : 1, fp = real?.pitc?.ip && pitc.ip ? real.pitc.ip / pitc.ip : 1;
      for (const k of ['r', 'h', 'hr', 'rbi', 'sb', 'bb', 'so']) hit[k] = Math.round(hit[k] * fh);
      for (const k of ['so', 'bb', 'h', 'hr', 'sv']) pitc[k] = Math.round(pitc[k] * fp);
      T[id] = { id, hit, pitc };
    }
    return { y: SEASON, now: true, T, ids: Object.keys(T).map(Number) };
  }

  // OAA by position: the same team board, once per position (1B … RF)
  const POS = [[3, '1B'], [4, '2B'], [5, '3B'], [6, 'SS'], [7, 'LF'], [8, 'CF'], [9, 'RF']];
  const TPOS = {};
  function teamPosOAA(y) {
    if (y < OAA_FIRST) return Promise.resolve(null);
    if (TPOS[y]) return TPOS[y];
    // one position at a time: fired together, Savant drops most of them
    TPOS[y] = (async () => {
      const by = {};
      for (const [p, lab] of POS) {
        const url = `${SAV}/leaderboard/outs_above_average?type=Fielding_Team&startYear=${y}&endYear=${y}&split=no&team=&range=year&min=1&pos=${p}&roles=&viz=hide&csv=true`;
        let rows = await csv(url, 25000).catch(() => []);
        if (!rows.length) rows = await csv(url, 25000).catch(() => []);
        if (!rows.length) throw new Error('pos ' + p);
        rows.forEach(r => { const id = +r.team_id; (by[id] = by[id] || {})[lab] = num(r.outs_above_average); });
      }
      return by;
    })().catch(e => { delete TPOS[y]; throw e; });
    return TPOS[y];
  }
  // a team's own players: Savant's player boards filtered to that club
  // ── today's 40-man (StatsAPI), each man's latest-season line by team and position, and how the new ones got here ──
  // The official depth chart lags signings by days (Skubal wasn't on the Mets' a week after he signed); the 40-man doesn't.
  const TDEP = {};
  const ipOuts = v => { if (v == null) return 0; const [a, b] = String(v).split('.'); return (+a || 0) * 3 + (+b || 0); };
  const ARRIVE = { SFA: 'SIGNED', TR: 'TRADE', CLW: 'CLAIMED', R5: 'RULE 5', PUR: 'BOUGHT', SGN: 'SIGNED' };
  function teamDepth(id) {
    // a page left open all show still picks up a signing within 10 minutes
    if (TDEP[id] && Date.now() - TDEP[id].t < 600000) return TDEP[id];
    const y = SEASON, today = new Date().toISOString().slice(0, 10);
    TDEP[id] = Promise.all([
      getJSON(`${API}/teams/${id}/roster?rosterType=40Man&hydrate=person(stats(type=season,season=${y},group=[hitting,pitching,fielding]))`, 20000),
      getJSON(`${API}/transactions?teamId=${id}&startDate=${y}-08-01&endDate=${today}`).catch(() => ({ transactions: [] })),
    ]).then(([r, tx]) => {
      const T = (tx.transactions || []).slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''));
      const men = (r.roster || []).map(e => {
        const m = manOf(e.person, e.position);
        m.played = Object.keys(m.teams).length > 0;
        const arr = T.filter(t => t.person?.id === m.id && t.toTeam?.id === id && ARRIVE[t.typeCode]).pop();
        // new = never played for this club last season; a free-agent deal with a man who did is a re-signing
        if (m.played ? !m.teams[id] : !!arr) {
          m.how = arr ? ARRIVE[arr.typeCode] : 'NEW';
          const prev = Object.entries(m.teams).sort((a, b) => b[1] - a[1])[0];
          m.from = arr?.fromTeam?.id && TEAMS[arr.fromTeam.id] ? arr.fromTeam.id : prev ? +prev[0] : null;
        } else if (arr && arr.typeCode === 'SFA') { m.how = 'RE-SIGNED'; m.re = true; }
        return m;
      });
      return { men, T, asOf: today };
    }).catch(e => { delete TDEP[id]; throw e; });
    TDEP[id].t = Date.now();
    return TDEP[id];
  }
  // a man's latest-season line, by team and position, out of a StatsAPI person hydrated with stats
  function manOf(p, position) {
    const ps = position || p.primaryPosition || {};
    const m = { id: p.id, name: p.fullName, pos: ps.abbreviation || '', pit: ps.type === 'Pitcher' || ['P', 'SP', 'RP'].includes(ps.abbreviation),
      pa: 0, gs: 0, outs: 0, fld: {}, teams: {}, played: false };
    {
        for (const st of p.stats || []) {
          const g = st.group?.displayName, sp = st.splits || [];
          const tot = sp.find(x => !x.team) || (sp.length === 1 ? sp[0] : null);
          sp.forEach(x => { if (x.team) { const t = m.teams[x.team.id] || (m.teams[x.team.id] = 0); m.teams[x.team.id] = t + (+x.stat?.plateAppearances || 0) + ipOuts(x.stat?.inningsPitched) + (+x.stat?.games || 0); } });
          if (g === 'hitting') m.pa = tot ? +tot.stat.plateAppearances || 0 : sp.reduce((n, x) => n + (+x.stat.plateAppearances || 0), 0);
          if (g === 'pitching') {
            m.gs = tot ? +tot.stat.gamesStarted || 0 : sp.reduce((n, x) => n + (+x.stat.gamesStarted || 0), 0);
            m.outs = tot ? ipOuts(tot.stat.inningsPitched) : sp.reduce((n, x) => n + ipOuts(x.stat.inningsPitched), 0);
          }
          if (g === 'fielding') sp.forEach(x => { const a = x.position?.abbreviation; if (a && x.team) m.fld[a] = (m.fld[a] || 0) + (+x.stat.games || 0); });
        }
    }
    m.played = Object.keys(m.teams).length > 0;
    return m;
  }
  // Reported deals: agreed but not official, so MLB's roster, transactions and FA feed don't have him yet.
  // The control page adds them by hand ({id, team}); once he's on the club's 40-man the official row wins.
  const PMAN = {};
  function reportedMan(pid, team) {
    const k = pid;
    if (!PMAN[k]) PMAN[k] = getJSON(`${API}/people/${pid}?hydrate=stats(type=season,season=${SEASON},group=[hitting,pitching,fielding])`)
      .then(d => d.people?.[0] ? manOf(d.people[0]) : null).catch(() => { delete PMAN[k]; return null; });
    return PMAN[k].then(m0 => {
      if (!m0) return null;
      const m = Object.assign({}, m0, { rep: true });
      if (m.teams[team]) { m.how = 'RE-SIGNED'; m.re = true; }
      else { m.how = 'AGREED'; const prev = Object.entries(m.teams).sort((a, b) => b[1] - a[1])[0]; m.from = prev ? +prev[0] : null; }
      return m;
    });
  }
  // ── Jeff Passan's reports: when he says a deal is done, it's done. X won't let a page read posts without a paid key,
  // so this reads the public Bluesky mirror of his account (free, CORS-open, posts within minutes of him) ──
  const PASSAN = 'jeffpassanbot.bsky.social', PASSAN_SINCE = `${SEASON}-10-20`;
  // the account's permanent id: its posts are read straight off its repo (≈0.3s). Bluesky's feed API (AppView) is the
  // fallback; on 2026-11-30 it was taking 47s a request while the repo answered instantly
  const PASSAN_DID = 'did:plc:bq33sua7he6espk4na227xhq', PASSAN_KEEP = 'ss-passan-v1';
  async function passanPosts() {
    const posts = [];
    try {
      let cur = '';
      for (let i = 0; i < 8; i++) {
        const d = await getJSON(`https://bsky.social/xrpc/com.atproto.repo.listRecords?repo=${PASSAN_DID}&collection=app.bsky.feed.post&limit=100${cur ? '&cursor=' + encodeURIComponent(cur) : ''}`, 10000);
        for (const r of d.records || []) { const v = r.value; if (v?.text && !v.reply) posts.push({ text: v.text, date: v.createdAt || '', uri: r.uri }); }
        cur = d.cursor;
        if (!cur || !(d.records || []).length || (posts.length && posts[posts.length - 1].date < PASSAN_SINCE)) break;
      }
      return posts;
    } catch (e) {
      let cur = '';
      for (let i = 0; i < 8; i++) {
        const d = await getJSON(`https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${PASSAN}&limit=100&filter=posts_no_replies${cur ? '&cursor=' + encodeURIComponent(cur) : ''}`, 30000);
        for (const it of d.feed || []) {
          const r = it.post?.record;
          if (r?.text && it.post.author?.handle === PASSAN && !it.reason) posts.push({ text: r.text, date: r.createdAt || '', uri: it.post.uri });
        }
        cur = d.cursor;
        if (!cur || !posts.length || posts[posts.length - 1].date < PASSAN_SINCE) break;
      }
      return posts;
    }
  }
  const deacc = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const reEsc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let NAMEIX = null, TEAMIX = null;
  function nameIndex() {
    if (NAMEIX) return NAMEIX;
    const by = {};
    for (const p of Object.values(DB.players)) { if (!p.name || p.name.split(' ').length < 2) continue; const k = deacc(p.name).toLowerCase(); (by[k] = by[k] || []).push(p); }
    NAMEIX = Object.entries(by).sort((a, b) => b[0].length - a[0].length);
    return NAMEIX;
  }
  function teamIndex() {
    if (TEAMIX) return TEAMIX;
    const al = [];
    for (const id in TEAMS) {
      const n = +id, full = TEAM_FULL[n], nick = TEAMS[n][2];
      if (full) al.push([full, n]);
      if (nick) al.push([nick, n]);
    }
    al.push(['Diamondbacks', 109], ["A's", 133], ['Athletics', 133], ['Indians', 114]);
    TEAMIX = al.sort((a, b) => b[0].length - a[0].length).map(([t, n]) => [new RegExp(`\\b${reEsc(deacc(t))}\\b`, 'i'), n]);
    return TEAMIX;
  }
  const DEAL_RE = /\b(in agreement|agreed to|agree to|are signing|is signing|re-signing|have signed|has signed)\b/i;
  const PIT_WORDS = /hander|pitcher|reliever|starter|closer|\bRHP\b|\bLHP\b|righty|lefty/i;
  // one post → {name, team} or null. Only the first sentence counts: the rest is colour ("nontendered by the Yankees")
  function parsePassan(text) {
    const t = deacc(text).replace(/^(BREAKING|NEWS|It continues)\s*:\s*/i, '');
    const first = t.split(/(?<=[a-z0-9)%])\.\s+(?=[A-Z@])/)[0];
    if (!DEAL_RE.test(first) || /\b(manager|general manager|GM|coach|Cashman|MLBPA|proposed)\b/.test(first)) return null;
    // team: the club named with "and the" / "with the" / "The X are", else the first one named
    const hits = [];
    for (const [re, id] of teamIndex()) { const m = first.match(re); if (m && !hits.some(h => h.at <= m.index && m.index < h.end)) hits.push({ id, at: m.index, end: m.index + m[0].length }); }
    if (!hits.length) return null;
    hits.sort((a, b) => a.at - b.at);
    const lead = hits.find(h => /(and|with) the\s*$/i.test(first.slice(Math.max(0, h.at - 10), h.at)) || /^the$/i.test(first.slice(0, h.at).trim())) || hits[0];
    // player: the earliest known name in the sentence that isn't inside a club name
    const low = first.toLowerCase(); let best = null;
    for (const [k, ps] of nameIndex()) {
      let i = low.indexOf(k);
      while (i >= 0 && hits.some(h => i >= h.at && i < h.end)) i = low.indexOf(k, i + 1);
      if (i < 0) continue;
      const ok = /[^a-z]/.test(low[i - 1] || ' ') && /[^a-z]/.test(low[i + k.length] || ' ');
      if (ok && (!best || i < best.at)) best = { at: i, ps, k };
    }
    let p = null;
    if (best) { const pit = PIT_WORDS.test(first); p = best.ps.find(x => (x.role === 'pit') === pit) || best.ps[0]; }
    else {
      // someone MLB's player list doesn't have yet (NPB/KBO signings): take the capitalised name before "and the" / "is in agreement"
      const m = first.match(/([A-Z][\w'.-]+(?:\s+[A-Z][\w'.-]+){1,2})\s+(?:and the|is in agreement|has agreed)/);
      if (m) return { name: m[1], team: lead.id, unknown: true };
      return null;
    }
    return { id: p.id, name: p.name, team: lead.id };
  }
  let PD = null;
  function passanDeals() {
    if (PD && Date.now() - PD.t < 300000) return PD.p;
    const job = (async () => {
      await DB.ready;
      let posts;
      try { posts = await passanPosts(); }
      catch (e) {
        // Bluesky down: keep showing the last deals this browser saw rather than dropping them off the graphic
        try { const k = JSON.parse(localStorage.getItem(PASSAN_KEEP) || 'null'); if (k?.deals) return k.deals; } catch {}
        throw e;
      }
      const out = {};
      // oldest first, so a later report on the same man wins
      for (const ps of posts.filter(x => x.date >= PASSAN_SINCE).reverse()) {
        const d = parsePassan(ps.text); if (!d) continue;
        if (d.unknown) {
          const r = await search(d.name).catch(() => []);
          const hit = r.find(x => deacc(x.name).toLowerCase() === deacc(d.name).toLowerCase());
          if (!hit) continue;
          d.id = hit.id; d.name = hit.name;
        }
        const slug = ps.uri.split('/').pop();
        out[d.id] = { id: d.id, name: d.name, team: d.team, date: ps.date, src: 'passan', url: `https://bsky.app/profile/${PASSAN}/post/${slug}`, text: ps.text };
      }
      const deals = Object.values(out);
      try { localStorage.setItem(PASSAN_KEEP, JSON.stringify({ t: Date.now(), deals })); } catch {}
      return deals;
    })();
    PD = { t: Date.now(), p: job };
    job.catch(() => { PD = null; });
    return job;
  }
  // everything the graphic should treat as agreed: Passan's reports (minus any the operator hid) plus hand-added deals, which win
  // every deal the graphics should know about, best source first: hand-added > FanGraphs' FA tracker > Jeff Passan
  async function dealList(S) {
    const hand = (S.adds || []).map(a => Object.assign({ src: 'hand' }, a));
    const [auto, fg] = await Promise.all([S.passan === false ? [] : passanDeals().catch(() => []), fgFor(S).catch(() => null)]);
    const track = (fg?.fa || []).filter(f => f.to).map(f => ({ id: f.id, name: f.name, team: f.to, src: 'fgfa', yrs: f.yrs, tot: f.tot }));
    const hide = new Set(S.hide || []), seen = new Set(hand.map(a => a.id));
    const out = [...hand];
    for (const d of track) if (!seen.has(d.id)) { seen.add(d.id); out.push(d); }
    for (const d of auto) if (!hide.has(d.id) && !seen.has(d.id)) { seen.add(d.id); out.push(d); }
    return out;
  }

  // ── FanGraphs Depth Charts projections. FanGraphs sits behind a Cloudflare human check, so no page can fetch it;
  // the "Send to Spotlight" bookmarklet runs on fangraphs.com in a browser that passed the check and posts a
  // compact copy to the relay room ss-fangraphs, which every control page and display reads back. ──
  const FG_ROOM = 'ss-fangraphs';
  const FG_TEAM = { ARI: 109, ATH: 133, ATL: 144, BAL: 110, BOS: 111, CHC: 112, CHW: 145, CIN: 113, CLE: 114, COL: 115, DET: 116, HOU: 117, KCR: 118, LAA: 108,
    LAD: 119, MIA: 146, MIL: 158, MIN: 142, NYM: 121, NYY: 147, PHI: 143, PIT: 134, SDP: 135, SEA: 136, SFG: 137, STL: 138, TBR: 139, TEX: 140, TOR: 141, WSN: 120 };
  let FGD = null;
  function fgDepth(force) {
    if (FGD && !force && Date.now() - FGD.t < 300000) return FGD.p;
    const p = getJSON(`${HUB_DEFAULT}/r/${FG_ROOM}`).then(d => {
      if (!d || d.app !== 'ss-fg' || !d.teams) return null;
      const teams = {};
      for (const k in d.teams) if (FG_TEAM[k]) teams[FG_TEAM[k]] = d.teams[k];
      // FanGraphs' free agent tracker: [mlbam|null, name, prevAbbr, newAbbr, years, total$]; a null id is matched by name
      const fa = (d.fa || []).map(([id, name, prev, nw, yrs, tot]) => {
        let pid = id;
        if (!pid) { const k = deacc(name || '').toLowerCase(); const hit = Object.values(DB.players).find(p => p.name && deacc(p.name).toLowerCase() === k); pid = hit ? hit.id : null; }
        return pid ? { id: pid, name, from: FG_TEAM[prev] || null, to: FG_TEAM[nw] || null, yrs: yrs || null, tot: tot || null } : null;
      }).filter(Boolean);
      return { t: d.t, type: d.type, teams, fa, faT: d.faT || null };
    }).catch(() => null);
    FGD = { t: Date.now(), p };
    return p;
  }
  // the bookmarklet, as source: run on fangraphs.com, posts {app:'ss-fg', t, teams:{SDP:{b:[[mlbam,name,pos,PA,wRC+,WAR]], p:[[mlbam,name,GS,IP,ERA,WAR,SV]]}}}
  const FG_BOOKMARKLET = `(async()=>{try{if(!/fangraphs\\.com$/.test(location.hostname))throw new Error('open any fangraphs.com page first');` +
    `const g=s=>fetch('/api/projections?pos=all&stats='+s+'&type=fangraphsdc&team=0&lg=all&players=0').then(r=>{if(!r.ok)throw new Error('FanGraphs said '+r.status+' (reload fangraphs.com and pass the check)');return r.json()});` +
    `const [b,p]=await Promise.all([g('bat'),g('pit')]);const T={},t=x=>T[x]||(T[x]={b:[],p:[]}),n=(v,d)=>+(+v||0).toFixed(d);` +
    `const fa=await fetch('/roster-resource/free-agent-tracker').then(r=>r.ok?r.text():'').then(h=>{const m=h.match(/<script id="__NEXT_DATA__"[^>]*>([\\s\\S]*?)<\\/script>/);if(!m)return[];const q=JSON.parse(m[1]).props.pageProps.dehydratedState.queries.find(x=>/free-agent-tracker/.test(JSON.stringify(x.queryKey)));return q&&Array.isArray(q.state.data)?q.state.data:[]}).catch(()=>[]);` +
    `const I={};b.concat(p).forEach(r=>{const f=r.playerid||r.playerids;if(f&&r.xMLBAMID)I[f]=r.xMLBAMID});` +
    `const F=fa.map(x=>[I[x.playerId]||null,x.playerName,x.team_prev||'',x.team_new||'',x.YearsTotal||null,x.ContractTotal||null]);` +
    `b.forEach(r=>{if(r.Team&&r.xMLBAMID&&r.PA>=20)t(r.Team).b.push([r.xMLBAMID,r.PlayerName,r.minpos||'',Math.round(r.PA),Math.round(r['wRC+']||0),n(r.WAR,1)])});` +
    `p.forEach(r=>{if(r.Team&&r.xMLBAMID&&r.IP>=5)t(r.Team).p.push([r.xMLBAMID,r.PlayerName,n(r.GS,1),Math.round(r.IP),n(r.ERA,2),n(r.WAR,1),Math.round(r.SV||0)])});` +
    `const body=JSON.stringify({app:'ss-fg',t:Date.now(),type:'fangraphsdc',teams:T,fa:F,faT:F.length?Date.now():null});` +
    `const r=await fetch('${HUB_DEFAULT}/r/${FG_ROOM}',{method:'POST',body});if(!r.ok)throw new Error('relay said '+r.status);` +
    `alert('Sent to Savant Spotlight: FanGraphs Depth Charts ('+b.length+' hitters, '+p.length+' pitchers) and the free agent tracker ('+F.filter(x=>x[3]).length+' signed of '+F.length+').')}catch(e){alert('Savant Spotlight: '+e.message)}})()`;

  // the control page stamps S.fgT when a new push lands, so the display re-reads instead of waiting out its cache
  function fgFor(S) {
    if (S.fg === false) return Promise.resolve(null);
    return fgDepth().then(d => d && S.fgT && d.t < S.fgT ? fgDepth(true) : d);
  }
  // ── where a player stands right now, for Players mode too:
  //    MLB official (signed / traded) > an agreed deal (hand-added or Passan) > FanGraphs' club for a man MLB still lists as a free agent ──
  async function movesFor(S) {
    const [dl, fg] = await Promise.all([dealList(S).catch(() => []), fgFor(S).catch(() => null)]);
    const M = {};
    if (fg) for (const t in fg.teams) { const T = fg.teams[t]; T.b.forEach(r => { M[r[0]] = M[r[0]] || { to: +t, src: 'fg' }; }); T.p.forEach(r => { M[r[0]] = M[r[0]] || { to: +t, src: 'fg' }; }); }
    // the tracker also says who is still unsigned (MLB's own FA list misses some, e.g. Abreu)
    for (const f of fg?.fa || []) if (!f.to) M[f.id] = { to: null, src: 'fgfa', from: f.from };
    for (const d of dl) M[d.id] = { to: d.team, src: d.src, yrs: d.yrs, tot: d.tot };
    for (const f of fg?.fa || []) if (f.to && M[f.id]?.src === 'fgfa') Object.assign(M[f.id], { from: f.from });
    return M;
  }
  const money = v => !v ? '' : v >= 1e6 ? `$${+(v / 1e6).toFixed(v % 1e6 ? 1 : 0)}M` : `$${Math.round(v / 1e3)}K`;
  const dealText = m => m && m.yrs ? `${m.yrs} YR${m.yrs > 1 ? 'S' : ''}${m.tot ? ' / ' + money(m.tot) : ''}` : '';
  // the header never waits more than 2.5s on Passan's feed / the relay: it draws with the last known moves and redraws when they land
  let LASTMV = {};
  function movesQuick(S, onLate) {
    let late = false;
    const full = movesFor(S).then(m => { LASTMV = m; if (late && onLate) onLate(); return m; });
    return Promise.race([full, new Promise(r => setTimeout(() => { late = true; r(LASTMV); }, 2500))]);
  }
  function moveOf(p, M) {
    if (!p) return null;
    const fa = p.fa, m = M?.[p.id], deal = m && m.yrs ? { yrs: m.yrs, tot: m.tot } : {};
    if (fa?.to) return Object.assign({ to: fa.to, how: fa.to === fa.from ? 'RE-SIGNED' : 'SIGNED', from: fa.from, official: true }, m?.to === fa.to ? deal : {});
    const signedWord = (src, back) => back ? 'RE-SIGNED' : src === 'fgfa' || src === 'hand' ? 'SIGNED' : 'AGREED';
    if (fa) return m && m.to ? Object.assign({ to: m.to, how: signedWord(m.src, m.to === fa.from), from: fa.from, src: m.src }, deal) : { to: null, how: 'FREE AGENT', from: fa.from };
    if (m && m.src === 'fgfa' && !m.to) return { to: null, how: 'FREE AGENT', from: m.from || p.teamId, src: 'fgfa' };
    // FanGraphs' tracker has him signed with the club MLB already lists: show the deal (and whether he came back)
    if (m && m.src === 'fgfa' && m.to && m.to === p.teamId) return Object.assign({ to: m.to, how: m.from && m.from === m.to ? 'RE-SIGNED' : 'SIGNED', from: m.from || null, src: 'fgfa' }, deal);
    // on a roster: MLB's club stands unless a reported deal (not FanGraphs projections) puts him elsewhere
    if (m && m.src !== 'fg' && m.to && p.teamId && m.to !== p.teamId) return Object.assign({ to: m.to, how: signedWord(m.src, false), from: p.teamId, src: m.src }, deal);
    return null;
  }

  async function depthWithDeals(id, adds, fg) {
    const D = await teamDepth(id);
    const on = new Set(D.men.map(m => m.id));
    const mine = (adds || []).filter(a => a.team === id && !on.has(a.id));
    const extra = (await Promise.all(mine.map(a => reportedMan(a.id, id).then(m => m && Object.assign(m, { src: a.src, yrs: a.yrs, tot: a.tot },
      a.src === 'fgfa' && m.how === 'AGREED' ? { how: 'SIGNED' } : {}))))).filter(Boolean);
    const base = Object.assign({}, D, { men: [...D.men, ...extra], adds: adds || [] });
    const F = fg?.teams?.[id];
    if (!F) return base;
    // FanGraphs decides who plays and how much; the 40-man / deals still say who's new and how he got here
    const known = {}; base.men.forEach(m => { known[m.id] = m; });
    const ensureMan = async (pid, want) => {
      if (known[pid]) return known[pid];
      if (!want) return null;
      const m = await reportedMan(pid, id).catch(() => null); if (!m) return null;
      // not on the 40-man and no deal on file: he's new only if he played somewhere else last season
      const m2 = Object.assign({}, m, { how: null, re: false, rep: false, src: null, from: null });
      const fa = DB.players[pid]?.fa;
      if (m2.teams[id]) { if (fa && fa.from === id) { m2.how = 'RE-SIGNED'; m2.re = true; } }
      else if (m2.played) { const prev = Object.entries(m2.teams).sort((a, b) => b[1] - a[1])[0]; m2.how = 'NEW'; m2.from = prev ? +prev[0] : null; }
      return m2;
    };
    const bats = await Promise.all(F.b.map(async ([pid, name, pos, pa, wrc, war]) => {
      const m = await ensureMan(pid, pa >= 100);
      return Object.assign({}, m || { id: pid, name, pos: '', fld: {}, teams: {}, played: false }, { pit: false, pa, gs: 0, outs: 0, pos: m?.pos && !m.pit ? m.pos : pos, fg: { pa, wrc, war } });
    }));
    const arms = await Promise.all(F.p.map(async ([pid, name, gs, ip, era, war, sv]) => {
      const m = await ensureMan(pid, gs >= 3 || sv >= 5);
      return Object.assign({}, m || { id: pid, name, pos: 'P', fld: {}, teams: {}, played: false }, { pit: true, pa: 0, gs, outs: ip * 3, fg: { ip, era, war, sv } });
    }));
    return Object.assign({}, base, { men: [...bats, ...arms], fgT: fg.t, fgIds: new Set([...F.b, ...F.p].map(r => r[0])) });
  }
  // starters by position: most playing time first, each into his own spot, then any spot he played 10+ games, then DH
  const LINEUP = ['C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF', 'DH'];
  function projectLineup(men) {
    const bats = men.filter(m => !m.pit && m.pa > 0).sort((a, b) => b.pa - a.pa), slot = {}, used = new Set();
    const prefs = m => {
      const own = LINEUP.includes(m.pos) ? [m.pos] : [];
      const most = Object.entries(m.fld).filter(([a]) => LINEUP.includes(a)).sort((a, b) => b[1] - a[1]);
      return [...own, ...most.filter(([a, g]) => g >= 10).map(([a]) => a)];
    };
    for (const m of bats) {
      const at = prefs(m).find(a => !slot[a]) || (!slot.DH ? 'DH' : null);
      if (at) { slot[at] = m; used.add(m.id); }
      if (Object.keys(slot).length === LINEUP.length) break;
    }
    // a hole nobody claimed: whoever played there at all, then anyone left
    for (const a of LINEUP) if (!slot[a]) {
      const m = bats.find(x => !used.has(x.id) && x.fld[a]) || bats.find(x => !used.has(x.id));
      if (m) { slot[a] = m; used.add(m.id); }
    }
    return LINEUP.map(a => ({ at: a, m: slot[a] || null }));
  }
  function projectRotation(men) {
    return men.filter(m => m.pit && (m.gs > 0 || m.outs > 0)).sort((a, b) => b.gs - a.gs || b.outs - a.outs).slice(0, 5);
  }
  const TROS = {};
  function teamRoster(id, y) {
    const k = id + '|' + y;
    if (TROS[k]) return TROS[k];
    const q = (path, type) => csv(`${SAV}${path}?type=${type}&year=${y}&position=&team=${id}&filterType=bip&min=1&csv=true`, 25000).catch(() => []);
    TROS[k] = Promise.all([q('/leaderboard/expected_statistics', 'batter'), q('/leaderboard/statcast', 'batter'), q('/leaderboard/expected_statistics', 'pitcher'), q('/leaderboard/statcast', 'pitcher')])
      .then(([xb, sb, xp, sp]) => {
        const join = (xr, sr) => {
          const s = {}; sr.forEach(r => s[+r.player_id] = r);
          return xr.map(r => { const t = s[+r.player_id] || {};
            return { id: +r.player_id, name: splitName(r['last_name, first_name'] || ''), pa: num(r.pa), xwoba: num(r.est_woba), woba: num(r.woba), xba: num(r.est_ba), xslg: num(r.est_slg),
              era: num(r.era), xera: num(r.xera), brl: num(t.brl_percent), ev: num(t.avg_hit_speed), maxev: num(t.max_hit_speed), hh: num(t.ev95percent) }; });
        };
        return { bat: join(xb, sb), pit: join(xp, sp) };
      }).catch(e => { delete TROS[k]; throw e; });
    return TROS[k];
  }
  const splitName = s => { const i = s.indexOf(','); return i < 0 ? s.trim() : `${s.slice(i + 1).trim()} ${s.slice(0, i).trim()}`; };

  // rank among the 30 clubs; dir 1 = higher is better, -1 = lower is better (anything a pitching staff allows)
  function tRank(L, side, key, id, dir) {
    if (!L) return null;
    const v = L.T[id]?.[side]?.[key]; if (v == null) return null;
    const vals = L.ids.map(i => L.T[i]?.[side]?.[key]).filter(x => x != null);
    const better = vals.filter(x => dir > 0 ? x > v : x < v).length;
    return { v, rank: better + 1, n: vals.length, pct: vals.length > 1 ? (vals.length - 1 - better) / (vals.length - 1) * 100 : 50 };
  }
  const sgn = (v, d = 0) => v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(d);
  const pc1 = v => v == null ? '—' : v.toFixed(1) + '%';
  const T_ROWS = [
    { sec: 'OFFENSE', side: 'off', rows: [['xwoba', 'xwOBA', f3, 1], ['woba', 'wOBA', f3, 1], ['xba', 'xBA', f3, 1], ['xslg', 'xSLG', f3, 1], ['ev', 'Avg Exit Velo', f1, 1],
      ['brl', 'Barrel %', pc1, 1], ['hh', 'Hard-Hit %', pc1, 1], ['ss', 'Sweet-Spot %', pc1, 1]] },
    { sec: 'PITCHING · ALLOWED', side: 'pit', rows: [['xwoba', 'xwOBA', f3, -1], ['woba', 'wOBA', f3, -1], ['xslg', 'xSLG', f3, -1], ['ev', 'Avg Exit Velo', f1, -1],
      ['brl', 'Barrel %', pc1, -1], ['hh', 'Hard-Hit %', pc1, -1]] },
    { sec: 'DEFENSE', side: 'def', rows: [['oaa', 'Outs Above Avg', v => sgn(v), 1], ['sr', 'Success Rate +/-', v => v == null ? '—' : sgn(v) + '%', 1]] },
  ];

  // ── team card: Savant-style bars, ranked 1–30, with last season as a ghost ──
  function vTeamCard(c, sections, note) {
    const id = c.team, L = c.L, G = c.G;
    if (!L || !L.T[id]) return empty(`No ${c.y} ${sections ? 'MLB' : 'Savant'} data for this team`);
    const row = (r, side, i) => {
      const [k, lab, fmt, dir] = r, x = tRank(L, side, k, id, dir);
      if (!x) return `<div class="pr" style="--i:${i}"><div class="pl">${lab}</div><div class="pt"></div><div class="pv">—</div></div>`;
      const w = clamp(x.pct, 2, 100), col = pctColor(x.pct), g = tRank(G, side, k, id, dir);
      const ghost = g ? `<span class="gh" style="left:${clamp(g.pct, 2, 100)}%"></span>` : '';
      return `<div class="pr" style="--i:${i}"><div class="pl">${lab}</div><div class="pt">${ghost}<i class="pf" style="width:${w}%;background:${col}"></i>` +
        `<b class="pb" style="left:${w}%;background:${col}">${x.rank}</b></div><div class="pv">${fmt(x.v)}${g ? `<small>${L.now && G.y === L.y ? 'REAL' : "'" + String(G.y).slice(2)} ${fmt(g.v)}</small>` : ''}</div></div>`;
    };
    const secs = sections || [T_ROWS[0], T_ROWS[1], ...(L.T[id].def ? [T_ROWS[2]] : [])];
    const cols = c.W < 600 ? [secs] : [[secs[0]], secs.slice(1)];
    const lines = Math.max(...cols.map(cs => cs.reduce((n, s) => n + s.rows.length, 0)));
    const heads = Math.max(...cols.map(cs => cs.length));
    // the one-column (All-JM) card wraps its footnote onto two lines
    const rh = clamp((c.H - 40 - (c.W < 600 ? 22 : 0) - heads * 34) / lines, 28, 58), fs = clamp(rh * .44, 16, 24), bd = clamp(rh * .76, 26, 44);
    let i = 0;
    return `<div class="tcard${c.W < 600 ? ' one' : ''}" style="--fs:${fs.toFixed(1)}px;--bd:${bd.toFixed(0)}px;--rh:${rh.toFixed(1)}px">` + cols.map(cs => `<div class="tcol">` +
      cs.map(s => `<div class="tsec">${s.sec}</div>` + s.rows.map(r => row(r, s.side, i++)).join('')).join('') + '</div>').join('') + '</div>' +
      `<div class="estnote">${note || `Bubble = rank among 30 teams${G ? (L.now ? ` · hollow ring = the real ${G.y} club` : ` · hollow ring = ${G.y}`) : ''}${L.now ? ` · today’s roster on ${SEASON} Savant, weighted by FanGraphs playing time` : ' · Savant team leaderboards'}`}</div>`;
  }
  // ── team ranks: the standard numbers (runs, hits, homers … ERA, WHIP), 1–30 ──
  function vTeamRanks(c) {
    const secs = [{ sec: 'HITTING', side: 'hit', rows: STD_T.hit }, { sec: 'PITCHING', side: 'pitc', rows: STD_T.pitc }];
    return vTeamCard(c, secs, `Bubble = rank among 30 teams${c.L?.now ? ` · today’s roster = every man’s ${SEASON} MLB line, scaled to a full season${c.G ? ' · hollow ring = the real ' + c.G.y + ' club' : ''}` : ` · ${c.y} MLB team stats`}`);
  }
  // ── two teams, mirrored ──
  function vTeamH2H(a, b) {
    const sections = T_ROWS.filter(s => s.side !== 'def' || (a.L.T[a.team]?.def && b.L.T[b.team]?.def));
    const n = sections.reduce((t, s) => t + s.rows.length, 0);
    const rh = clamp((a.H - 30 - sections.length * 30) / n, 24, 52), fs = clamp(rh * .5, 15, 23), bd = clamp(rh * .82, 24, 42);
    const side = (x, s, win, G) => {
      if (!x) return `<div class="ht ${s}"></div>`;
      const w = clamp(x.pct, 2, 100), col = pctColor(x.pct);
      const gh = G ? `<span class="gh" style="${s === 'l' ? 'right' : 'left'}:${clamp(G.pct, 2, 100)}%"></span>` : '';
      return `<div class="ht ${s}${win ? ' win' : ''}">${gh}<i style="width:${w}%;background:${col}"></i><b style="${s === 'l' ? 'right' : 'left'}:${w}%;background:${col}">${x.rank}</b></div>`;
    };
    let h = `<div class="h2h tm" style="grid-template-rows:${sections.map(s => `30px repeat(${s.rows.length},${rh.toFixed(1)}px)`).join(' ')};--fs:${fs.toFixed(1)}px;--bd:${bd.toFixed(0)}px">`;
    let i = 0;
    for (const s of sections) {
      h += `<div class="hsec">${s.sec}</div>`;
      for (const [k, lab, fmt, dir] of s.rows) {
        const A = tRank(a.L, s.side, k, a.team, dir), B = tRank(b.L, s.side, k, b.team, dir);
        const win = A && B && A.v !== B.v ? ((A.v > B.v) === (dir > 0) ? 'a' : 'b') : '';
        h += `<div class="hv" style="--i:${i}">${A ? fmt(A.v) : '—'}</div>${side(A, 'l', win === 'a', tRank(a.G, s.side, k, a.team, dir))}<div class="hl">${lab}</div>` +
          `${side(B, 'r', win === 'b', tRank(b.G, s.side, k, b.team, dir))}<div class="hv r">${B ? fmt(B.v) : '—'}</div>`;
        i++;
      }
    }
    return h + '</div>';
  }

  // ── the luck board: what happened (wOBA) against what the contact earned (xwOBA) ──
  function vLuck(c) {
    const side = c.o.luck === 'pit' ? 'pit' : 'off', L = c.L, G = c.G;
    // positive = results beat the contact: hitters wOBA above xwOBA, pitchers wOBA allowed below xwOBA allowed
    const luck = (T, id) => { const t = T?.[id]?.[side]; return t && t.woba != null && t.xwoba != null ? (side === 'off' ? t.woba - t.xwoba : t.xwoba - t.woba) : null; };
    // gaps are compared at Savant's own precision (3 places), and equal gaps share a rank
    const rows = L.ids.map(id => ({ id, t: L.T[id][side], d: luck(L.T, id) })).filter(r => r.d != null).map(r => Object.assign(r, { d: Math.round(r.d * 1000) / 1000 }))
      .sort((a, b) => b.d - a.d || TEAMS[a.id][0].localeCompare(TEAMS[b.id][0]));
    rows.forEach(r => { r.rk = 1 + rows.filter(x => x.d > r.d).length; });
    if (!rows.length) return empty(`No ${c.y} expected stats`);
    const vals = rows.flatMap(r => [r.t.woba, r.t.xwoba]), lo = Math.min(...vals) - .004, hi = Math.max(...vals) + .004;
    // narrow (All-JM column): legend drops to its own line, bars get the room the ghost-year text would take
    const nw = c.W < 600, top = nw ? 100 : 74;
    const half = Math.ceil(rows.length / 2), colW = (c.W - 60) / 2, rh = (c.H - top - 18) / half, sel = [c.team, c.team2].filter(Boolean);
    const tx0 = nw ? 104 : 150, tx1 = colW - (nw ? 72 : G ? 176 : 110), X = v => tx0 + (v - lo) / (hi - lo) * (tx1 - tx0);
    let s = svgOpen(c.W, c.H);
    s += txt(24, 30, side === 'off' ? 'OFFENSE · wOBA VS xwOBA' : nw ? 'PITCHING · wOBA VS xwOBA ALLOWED' : 'PITCHING · wOBA ALLOWED VS xwOBA ALLOWED', 't-head', 'start', 'style="font-size:22px"');
    const ly = nw ? 58 : 23;
    s += `<circle cx="${c.W - 456}" cy="${ly}" r="8" fill="var(--ink)"/>` + txt(c.W - 442, ly + 7, 'wOBA = WHAT HAPPENED', 't-axb', 'start') +
      `<circle cx="${c.W - 232}" cy="${ly}" r="8" fill="none" stroke="var(--ink)" stroke-width="3"/>` + txt(c.W - 24, ly + 7, 'xwOBA = WHAT IT EARNED', 't-axb', 'end');
    s += txt(24, top - 16, side === 'off' ? '↑ BEAT THEIR CONTACT (LUCKY)' : nw ? '↑ LUCKY' : '↑ ALLOWED LESS THAN THE CONTACT EARNED (LUCKY)', 't-axb', 'start', 'style="fill:var(--green)"') +
      txt(c.W - 24, top - 16, 'UNLUCKY ↓', 't-axb', 'end', 'style="fill:var(--red)"');
    rows.forEach((r, i) => {
      const col = i < half ? 0 : 1, j = i % half, x0 = 30 + col * (colW + 0), y = top + j * rh, cy = y + rh / 2, me = sel.includes(r.id);
      const good = r.d >= 0, lc = good ? 'var(--green)' : 'var(--red)';
      if (me) s += `<rect x="${x0 - 6}" y="${y + 1}" width="${colW - 4}" height="${rh - 2}" fill="rgba(233,185,73,.35)"/>`;
      s += `<g class="fadein" ${delay(i, 30)}>` + txt(x0 + 22, cy + 7, r.rk, 't-num', 'end', 'style="font-size:19px;fill:var(--slate)"') +
        `<image href="${logoLight(r.id)}" x="${x0 + 30}" y="${cy - rh * .4}" width="${rh * .8}" height="${rh * .8}"/>` +
        txt(x0 + 34 + rh * .8, cy + 7, TEAMS[r.id][0], 't-head', 'start', 'style="font-size:20px"') +
        `<line x1="${x0 + X(r.t.xwoba)}" y1="${cy}" x2="${x0 + X(r.t.woba)}" y2="${cy}" stroke="${lc}" stroke-width="6"/>` +
        `<circle cx="${x0 + X(r.t.xwoba)}" cy="${cy}" r="7" fill="var(--card)" stroke="var(--ink)" stroke-width="3"/><circle cx="${x0 + X(r.t.woba)}" cy="${cy}" r="7" fill="var(--ink)"/>` +
        txt(x0 + tx1 + 66, cy + 7, sgn(r.d * 1000, 0).replace(/(\d+)/, m => '.' + m.padStart(3, '0')), 't-num', 'end', `style="font-size:21px;fill:${lc}"`);
      const g = luck(G?.T, r.id);
      if (g != null && !nw) s += txt(x0 + tx1 + 150, cy + 6, `'${String(G.y).slice(2)} ${sgn(g * 1000, 0).replace(/(\d+)/, m => '.' + m.padStart(3, '0'))}`, 't-axb', 'end', 'style="font-size:14px"');
      s += '</g>';
    });
    return s + '</svg>';
  }

  // ── league quadrant: offense on one axis, what the pitching allows on the other (up = better) ──
  const QM = { xwoba: ['xwOBA', f3], brl: ['Barrel %', pc1], hh: ['Hard-Hit %', pc1], ev: ['Avg Exit Velo', f1] };
  function vQuad(c) {
    const m = QM[c.o.qm] ? c.o.qm : 'xwoba', L = c.L, G = c.G, sel = [c.team, c.team2].filter(Boolean), trail = c.o.trail || 'sel';
    const pts = L.ids.map(id => ({ id, x: L.T[id].off[m], y: L.T[id].pit[m] })).filter(p => p.x != null && p.y != null);
    if (!pts.length) return empty(`No ${c.y} team data`);
    const gp = G ? pts.map(p => ({ id: p.id, x: G.T[p.id]?.off?.[m], y: G.T[p.id]?.pit?.[m] })).filter(p => p.x != null && p.y != null) : [];
    const showG = gp.filter(p => trail === 'all' || (trail === 'sel' && sel.includes(p.id)));
    const xs = pts.map(p => p.x).concat(showG.map(p => p.x)), ys = pts.map(p => p.y).concat(showG.map(p => p.y));
    const pad = (a, b) => (b - a) * .08 || .01;
    const x0v = Math.min(...xs) - pad(Math.min(...xs), Math.max(...xs)), x1v = Math.max(...xs) + pad(Math.min(...xs), Math.max(...xs));
    const y0v = Math.min(...ys) - pad(Math.min(...ys), Math.max(...ys)), y1v = Math.max(...ys) + pad(Math.min(...ys), Math.max(...ys));
    const l = 86, r = c.W - 26, t = 22, b = c.H - 60;
    const X = v => l + (v - x0v) / (x1v - x0v) * (r - l), Y = v => t + (v - y0v) / (y1v - y0v) * (b - t);   // low allowed = top
    const mx = mean(pts.map(p => p.x)), my = mean(pts.map(p => p.y));
    let s = svgOpen(c.W, c.H) + `<defs><marker id="qa${++uid}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 Z" fill="var(--slate)"/></marker></defs>`;
    s += `<rect x="${X(mx)}" y="${t}" width="${r - X(mx)}" height="${Y(my) - t}" fill="rgba(29,127,69,.07)"/><rect x="${l}" y="${Y(my)}" width="${X(mx) - l}" height="${b - Y(my)}" fill="rgba(200,16,46,.06)"/>`;
    s += `<line class="axis-l" x1="${X(mx)}" y1="${t}" x2="${X(mx)}" y2="${b}" stroke-dasharray="8 6"/><line class="axis-l" x1="${l}" y1="${Y(my)}" x2="${r}" y2="${Y(my)}" stroke-dasharray="8 6"/>`;
    s += txt(r - 10, t + 24, 'GOOD BATS · GOOD ARMS', 't-axb', 'end', 'style="fill:var(--green)"') + txt(l + 10, t + 24, 'PITCHING CARRIES IT', 't-axb', 'start') +
      txt(r - 10, b - 12, 'HITTING CARRIES IT', 't-axb', 'end') + txt(l + 10, b - 12, 'TROUBLE ON BOTH SIDES', 't-axb', 'start', 'style="fill:var(--red)"');
    const fm = QM[m][1];
    for (let k = 0; k <= 4; k++) { const vx = x0v + (x1v - x0v) * k / 4, vy = y0v + (y1v - y0v) * k / 4; s += txt(X(vx), b + 24, fm(vx), 't-ax') + txt(l - 10, Y(vy) + 6, fm(vy), 't-ax', 'end'); }
    s += txt((l + r) / 2, c.H - 8, `OFFENSE ${QM[m][0].toUpperCase()} →`, 't-axb') + txt(20, (t + b) / 2, `PITCHING ${QM[m][0].toUpperCase()} ALLOWED (BETTER ↑)`, 't-axb', 'middle', `transform="rotate(-90 20 ${(t + b) / 2})"`);
    const lg = 44, big = 74;
    showG.forEach(g => {
      const p = pts.find(q => q.id === g.id); if (!p) return;
      s += `<line x1="${X(g.x)}" y1="${Y(g.y)}" x2="${X(p.x)}" y2="${Y(p.y)}" stroke="var(--slate)" stroke-width="2.5" stroke-dasharray="6 5" marker-end="url(#qa${uid})" class="fadein"/>` +
        `<image href="${logoLight(g.id)}" x="${X(g.x) - 13}" y="${Y(g.y) - 13}" width="26" height="26" opacity=".45"/>`;
    });
    pts.slice().sort((a, b) => sel.includes(a.id) - sel.includes(b.id)).forEach((p, i) => {
      const me = sel.includes(p.id), sz = me ? big : lg;
      s += `<g class="pop" ${delay(i, 25)}>` + (me ? `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="${sz * .62}" fill="#fff" stroke="var(--gold)" stroke-width="6"/>` : '') +
        `<image href="${logoLight(p.id)}" x="${X(p.x) - sz / 2}" y="${Y(p.y) - sz / 2}" width="${sz}" height="${sz}"${sel.length && !me ? ' opacity=".75"' : ''}/></g>`;
    });
    if (showG.length) s += txt(r - 10, b + 44, L.now ? `DASHED ARROW = FROM THE REAL ${G.y} CLUB TO TODAY’S ROSTER` : `DASHED ARROW = MOVE FROM ${G.y}`, 't-axb', 'end', 'style="font-size:13px"');
    return s + '</svg>';
  }

  // ── roster: the club's own hitters / pitchers off Savant's player boards ──
  function vRoster(c) {
    // today's roster: the 40-man plus signings, minus whoever left, each on his 2026 numbers (wherever he played them)
    let R = c.R;
    if (c.now && c.Dn && c.PL) {
      const pick = (m, kind) => { const v = c.PL[kind][m.id]?.val; if (!v) return null;
        return { id: m.id, name: m.name, how: m.how, re: m.re, rep: m.rep, pa: v.pa, xwoba: v.xwoba, woba: v.woba, brl: v.barrel_batted_rate, ev: v.exit_velocity_avg, xera: v.xera }; };
      R = { bat: c.Dn.men.filter(m => !m.pit).map(m => pick(m, 'bat')).filter(Boolean), pit: c.Dn.men.filter(m => m.pit).map(m => pick(m, 'pit')).filter(Boolean) };
    }
    if (!R) return empty('Roster didn’t load');
    const which = c.o.rost === 'pit' ? ['pit'] : c.o.rost === 'bat' ? ['bat'] : c.W < 800 ? ['bat'] : ['bat', 'pit'];
    const PL = c.PL, GP = c.GPL;
    const block = (kind, W, x0) => {
      const list0 = R[kind].filter(p => p.xwoba != null);
      let need = 150; while (need > 25 && list0.filter(p => (p.pa || 0) >= need).length < 8) need -= 25;
      const list = list0.filter(p => (p.pa || 0) >= need).sort((a, b) => kind === 'bat' ? b.xwoba - a.xwoba : a.xwoba - b.xwoba).slice(0, 9);
      if (!list.length) return `<div class="sub" style="left:${x0}px;width:${W}px">${empty('No players on Savant’s board')}</div>`;
      const pool = PL ? Object.values(PL[kind]).map(o => o.val).filter(v => (v.pa || 0) >= 150 && typeof v.xwoba === 'number').map(v => v.xwoba) : [];
      const rh = clamp((c.H - 96) / list.length, 40, 62);
      const cols = kind === 'bat' ? [['PA', p => f0(p.pa)], ['wOBA', p => f3(p.woba)], ['BRL%', p => pc1(p.brl)], ['EV', p => f1(p.ev)]]
        : [['BF', p => f0(p.pa)], ['wOBA', p => f3(p.woba)], ['xERA', p => p.xera == null ? '—' : p.xera.toFixed(2)], ['BRL%', p => pc1(p.brl)]];
      const gcol = GP ? (p => { const g = GP[kind]?.[p.id]?.val?.xwoba; return typeof g === 'number' ? f3(g) : '—'; }) : null;
      const head = ['', kind === 'bat' ? `TOP HITTERS · ${need}+ PA` : `TOP PITCHERS · ${need}+ BF`, 'xwOBA', ...cols.map(x => x[0]), ...(gcol ? [`'${String(c.G?.y || c.y - 1).slice(2)} xwOBA`] : [])];
      const tmpl = `44px minmax(120px, 1fr) 84px ${cols.map(() => '58px').join(' ')}${gcol ? ' 66px' : ''}`;
      let h = `<div class="sub" style="left:${x0}px;width:${W}px"><div class="rost" style="grid-template-columns:${tmpl};grid-auto-rows:${rh.toFixed(1)}px">` +
        head.map((t, i) => `<div class="h${i === 1 ? ' l' : ''}">${t}</div>`).join('');
      list.forEach((p, i) => {
        const pct = rankPct(pool, p.xwoba, kind === 'pit');
        const tag = p.how ? `<em class="nb${p.re ? ' re' : p.how === 'AGREED' ? ' rep' : ''}">${p.how}</em>` : '';
        h += `<div class="ph" style="--i:${i}"><img src="${headshot(p.id, 90)}" alt=""></div><div class="pn2${p.how ? ' nw' : ''}${p.how && W < 760 ? ' stack' : ''}"><span>${esc(W < 760 ? p.name.replace(/^(\S)\S*\s+/, '$1. ') : p.name)}</span>${tag}</div>` +
          `<div><span class="pill" style="background:${pct == null ? '#8996a3' : pctColor(pct)}">${f3(p.xwoba)}</span></div>` + cols.map(x => `<div>${x[1](p)}</div>`).join('') + (gcol ? `<div class="dim">${gcol(p)}</div>` : '');
      });
      return h + '</div></div>';
    };
    const w = Math.floor(c.W / which.length);
    return which.map((k, i) => block(k, i ? c.W - w : w, i * w)).join('') +
      `<div class="estnote">${c.now && c.Dn ? `Today’s roster · ${c.y} numbers wherever he played them · xwOBA colour = MLB percentile` : c.W < 800 ? `xwOBA colour = ${c.y} MLB percentile (150+ PA)` : `xwOBA colour = percentile among ${c.y} MLB players with 150+ PA · Savant player boards, team filter`}</div>`;
  }

  // ── lineup & rotation: today's 40-man, with the winter's arrivals marked ──
  function vDepth(c) {
    const D = c.D; if (!D) return empty('Roster didn’t load');
    const PL = c.PL, R = c.R, narrow = c.W < 800, id = c.team;
    const LU = projectLineup(D.men), RO = projectRotation(D.men);
    const poolB = PL ? Object.values(PL.bat).map(o => o.val).filter(v => (v.pa || 0) >= 150 && typeof v.xwoba === 'number').map(v => v.xwoba) : [];
    const poolP = PL ? Object.values(PL.pit).map(o => o.val).filter(v => (v.pa || 0) >= 150 && typeof v.xera === 'number').map(v => v.xera) : [];
    // who left: last year's regulars on this club who aren't on the 40-man now
    const on = new Set(D.men.map(m => m.id));
    const outTag = pid => {
      const ad = (D.adds || []).find(a => a.id === pid && a.team !== id);
      if (ad && TEAMS[ad.team]) return TEAMS[ad.team][0] + '*';
      const tr = D.T.filter(t => t.person?.id === pid && t.fromTeam?.id === id && t.toTeam?.id && t.toTeam.id !== id && TEAMS[t.toTeam.id]).pop();
      if (tr) return TEAMS[tr.toTeam.id][0];
      const fa = DB.players[pid]?.fa;
      if (fa && fa.from === id) return fa.to ? TEAMS[fa.to]?.[0] || 'FA' : 'FA';
      return '';
    };
    const gone = R ? [...R.bat.map(p => ({ ...p, k: 'bat' })), ...R.pit.map(p => ({ ...p, k: 'pit' }))]
      .filter(p => !on.has(p.id) && !(D.fgIds && D.fgIds.has(p.id)) && (p.pa || 0) >= 200).sort((a, b) => b.pa - a.pa).slice(0, narrow ? 3 : 6) : [];
    const nb = m => m?.how ? `<small><em class="nb${m.re ? ' re' : m.rep ? ' rep' : ''}">${m.how}</em>${m.from ? `<img class="was" src="${logo(m.from)}" alt="">${TEAMS[m.from] ? `FROM ${TEAMS[m.from][0]}` : ''}` : ''}</small>` : '';
    const nm = (m, short) => esc(short ? m.name.replace(/^(\S)\S*\s+/, '$1. ') : m.name);
    const pill = (v, pool, low, fmt) => { const p = v == null ? null : rankPct(pool, v, low); return `<span class="pill" style="background:${p == null ? '#8996a3' : pctColor(p)}">${v == null ? '—' : fmt(v)}</span>`; };
    const bv = m => PL?.bat[m.id]?.val || {}, pv = m => PL?.pit[m.id]?.val || {};
    const ops = v => v.on_base_percent != null && v.slg_percent != null ? f3(v.on_base_percent + v.slg_percent) : '—';
    const block = (title, head, rows, tmpl, rh) => `<div class="dep${rh < 44 ? ' tight' : ''}" style="grid-template-columns:${tmpl};grid-template-rows:30px;grid-auto-rows:${rh.toFixed(1)}px">` +
      `<div class="h l" style="grid-column:1 / 4">${title}</div>` + head.map(t => `<div class="h">${t}</div>`).join('') + rows + '</div>';
    const statW = narrow ? 56 : 66;
    const bTmpl = `40px 44px minmax(0, 1fr) 80px repeat(3, ${statW}px)`, pTmpl = bTmpl;
    // rows: 9 + 5 (+ headers); side by side when there's room, stacked in a column
    const nIn = D.men.filter(m => m.how).length > 0;
    const outH = (gone.length ? 34 : 0) + (nIn ? 34 : 0);
    const rhB = narrow ? clamp((c.H - 8 - 2 * 30 - 14 - outH - 10) / 14, 26, 52) : clamp((c.H - 8 - 30 - 30) / 9, 30, 62);
    const rhP = narrow ? rhB : clamp((c.H - 8 - 30 - 30 - outH - 40) / 5, 30, 62);
    const row = (i, lab, m, cells, short) => m ? `<div class="pos${m.how ? ' nw' : ''}" style="--i:${i}">${lab}</div><div class="ph${m.how ? ' nw' : ''}" style="--i:${i}"><img src="${headshot(m.id, 90)}" alt=""></div>` +
      `<div class="pn2${m.how ? ' nw' : ''}"><span>${nm(m, short ?? c.W < 700)}</span>${nb(m)}</div>` + cells.map((x, j) => `<div class="${m.how ? 'nw' : ''}${j ? ' dim' : ''}">${x}</div>`).join('')
      : `<div class="pos">${lab}</div><div></div><div class="pn2 dim">OPEN</div><div></div>${'<div></div>'.repeat(3)}`;
    const FG = !!D.fgT, yy = `'${String(SEASON).slice(2)}`, py = `'${String(SEASON + 1).slice(2)}`;
    const bRows = LU.map((s, i) => { const v = s.m ? bv(s.m) : {}, g = s.m?.fg;
      return row(i, s.at, s.m, FG ? [pill(v.xwoba, poolB, false, f3), g ? f0(g.pa) : '—', g ? g.wrc : '—', g ? g.war.toFixed(1) : '—'] : [pill(v.xwoba, poolB, false, f3), f0(v.pa ?? s.m?.pa), v.home_run ?? '—', ops(v)]); }).join('');
    const pRows = RO.map((m, i) => { const v = pv(m), g = m.fg;
      return row(i + 9, 'SP' + (i + 1), m, FG ? [pill(v.xera, poolP, true, x => x.toFixed(2)), g ? f0(g.ip) : '—', g ? g.era.toFixed(2) : '—', g ? g.war.toFixed(1) : '—']
        : [pill(v.xera, poolP, true, x => x.toFixed(2)), v.p_formatted_ip ?? f1(m.outs / 3), v.p_era != null ? (+v.p_era).toFixed(2) : '—', v.k_percent != null ? f1(v.k_percent) + '%' : '—'], true); }).join('');
    const bHead = FG ? [`${yy} xwOBA`, `${py} PA`, `${py} wRC+`, `${py} WAR`] : ['xwOBA', 'PA', 'HR', 'OPS'];
    const pHead = FG ? [`${yy} xERA`, `${py} IP`, `${py} ERA`, `${py} WAR`] : ['xERA', 'IP', 'ERA', 'K%'];
    const lu = block(FG ? 'FANGRAPHS PROJECTED LINEUP' : 'PROJECTED LINEUP', bHead, bRows, bTmpl.replace('80px repeat(3', '80px repeat(3'), rhB);
    const ro = block(FG ? 'PROJECTED ROTATION' : 'ROTATION', pHead, pRows, pTmpl, rhP);
    const shown = new Set([...LU.map(s => s.m?.id), ...RO.map(m => m.id)]);
    const extraIn = D.men.filter(m => m.how && !shown.has(m.id)).sort((a, b) => (b.pa + b.outs) - (a.pa + a.outs)).slice(0, narrow ? 2 : 5);
    const ins = extraIn.length ? `<div class="gone in"><b>ALSO IN</b>${extraIn.map(m => `<span>${esc(m.name.replace(/^(\S)\S*\s+/, '$1. '))}<i>${esc(m.pit ? (m.pos === 'P' ? 'RP' : m.pos) : m.pos)} · ${m.how}</i></span>`).join('')}</div>` : '';
    const outs = gone.length ? `<div class="gone"><b>OUT</b>${gone.map(p => `<span>${esc(p.name.replace(/^(\S)\S*\s+/, '$1. '))}${outTag(p.id) ? `<i>→ ${outTag(p.id)}</i>` : ''}</span>`).join('')}</div>` : '';
    const anyRep = D.men.some(m => m.rep);
    const anyP = D.men.some(m => m.src === 'passan');
    const fgWhen = FG ? new Date(D.fgT) : null;
    const note = FG ? `<div class="estnote">Playing time: FanGraphs Depth Charts ${fgWhen.getMonth() + 1}/${fgWhen.getDate()}${anyRep ? (anyP ? ' · agreed = per Jeff Passan' : ' · agreed = reported') : ''} · pill = ${SEASON} Savant xwOBA / xERA, MLB percentile</div>`
      : `<div class="estnote">40-man as of ${D.asOf.slice(5).replace('-', '/')}${anyRep ? (anyP ? ' · agreed = per Jeff Passan, not official yet' : ' · agreed = reported, not official yet') : ''} · ${SEASON} stats · lineup = most ${SEASON} playing time at each spot</div>`;
    if (narrow) {
      const hB = 30 + 9 * rhB, hP = 30 + 5 * rhP;
      return `<div class="sub" style="left:0;right:0;top:0;bottom:auto;height:${hB + 8}px">${lu}</div>` +
        `<div class="sub" style="left:0;right:0;top:${hB + 14}px;bottom:auto;height:${hP + 8}px">${ro}</div>` + ins.replace('class="gone in"', `class="gone in" style="top:${hB + hP + 26}px"`) +
        outs.replace('class="gone"', `class="gone" style="top:${hB + hP + 26 + (ins ? 34 : 0)}px"`);
    }
    const lw = Math.round(c.W * .54);
    return `<div class="sub" style="left:0;width:${lw}px">${lu}</div><div class="sub" style="left:${lw}px;width:${c.W - lw}px;border-left:2px solid var(--rule)">${ro}<div class="strips" style="top:${(8 + 30 + 5 * rhP + 22).toFixed(0)}px">${ins}${outs}</div></div>` + note;
  }

  // ── two clubs, spot by spot: position down the middle, each side's man and his number ──
  function vDepthH2H(a, b) {
    if (!a.D || !b.D) return empty('Roster didn’t load');
    const PL = a.PL, poolB = PL ? Object.values(PL.bat).map(o => o.val).filter(v => (v.pa || 0) >= 150 && typeof v.xwoba === 'number').map(v => v.xwoba) : [];
    const poolP = PL ? Object.values(PL.pit).map(o => o.val).filter(v => (v.pa || 0) >= 150 && typeof v.xera === 'number').map(v => v.xera) : [];
    const LA = projectLineup(a.D.men), LB = projectLineup(b.D.men), RA = projectRotation(a.D.men), RB = projectRotation(b.D.men);
    const rh = clamp((a.H - 16 - 2 * 30) / 14, 30, 56), two = rh >= 44, wide = a.W >= 800;
    const nm = m => esc(wide ? m.name : m.name.replace(/^(\S)\S*\s+/, '$1. '));
    const tag = m => m?.how ? `<small><em class="nb${m.re ? ' re' : m.rep ? ' rep' : ''}">${m.how}</em>${two && m.from && TEAMS[m.from] ? `FROM ${TEAMS[m.from][0]}` : ''}</small>` : '';
    const pill = (v, pool, low, fmt) => { const p = v == null ? null : rankPct(pool, v, low); return `<span class="pill" style="background:${p == null ? '#8996a3' : pctColor(p)}">${v == null ? '—' : fmt(v)}</span>`; };
    const val = (m, pit) => pit ? pill(PL?.pit[m.id]?.val?.xera ?? null, poolP, true, x => x.toFixed(2)) : pill(PL?.bat[m.id]?.val?.xwoba ?? null, poolB, false, f3);
    const side = (m, pit, r, i) => {
      if (!m) return r ? `<div class="dv"></div><div class="dn r dim">OPEN</div><div></div>` : `<div></div><div class="dn dim">OPEN</div><div class="dv"></div>`;
      const nw = m.how ? ' nw' : '', ph = `<div class="ph${nw}" style="--i:${i}"><img src="${headshot(m.id, 90)}" alt=""></div>`;
      const n = `<div class="dn${r ? ' r' : ''}${nw}${two ? '' : ' one'}"><span>${nm(m)}</span>${tag(m)}</div>`, v = `<div class="dv${nw}">${val(m, pit)}</div>`;
      return r ? v + n + ph : ph + n + v;
    };
    let h = `<div class="dep2${two ? '' : ' tight'}" style="grid-template-rows:30px repeat(9,${rh.toFixed(1)}px) 30px repeat(5,${rh.toFixed(1)}px)">`;
    h += `<div class="hs">PROJECTED LINEUP · xwOBA</div>`;
    LA.forEach((s, i) => { h += side(s.m, false, false, i) + `<div class="dp">${s.at}</div>` + side(LB[i].m, false, true, i); });
    h += `<div class="hs">ROTATION · xERA</div>`;
    for (let i = 0; i < 5; i++) h += side(RA[i], true, false, i + 9) + `<div class="dp">SP${i + 1}</div>` + side(RB[i], true, true, i + 9);
    return h + '</div>';
  }

  // ── defense: where the club gains and loses outs ──
  function vDefense(c) {
    const d = c.L.T[c.team]?.def;
    if (c.y < OAA_FIRST) return empty('Outs Above Average starts in 2016');
    if (!d) return empty(`No ${c.y} OAA for this team`);
    const P = c.POS?.[c.team] || {}, GP = c.GPOS?.[c.team] || null, gd = c.G?.T?.[c.team]?.def;
    const narrow = c.W < 800, fw = narrow ? c.W : Math.round(c.W * .46);
    const rk = (k, side = 'def') => tRank(c.L, side, k, c.team, 1);
    const colr = v => v == null ? '#a3acb6' : v > 0 ? 'var(--green)' : v < 0 ? 'var(--red)' : 'var(--slate)';
    let s = svgOpen(c.W, c.H);
    // total
    const tot = rk('oaa');
    s += txt(26, 52, sgn(d.oaa), 't-big', 'start', `style="font-size:58px;fill:${colr(d.oaa)}"`) + txt(26, 82, `OUTS ABOVE AVERAGE · ${ord(tot?.rank)} OF ${tot?.n || 30}`, 't-axb', 'start');
    if (gd) s += txt(26, 104, `${c.G.y}: ${sgn(gd.oaa)} (${ord(tRank(c.G, 'def', 'oaa', c.team, 1)?.rank)})`, 't-axb', 'start', 'style="font-size:14px"');
    // direction diagram: a fielder in the middle, outs gained/lost going in, back, and to either side
    const cx = fw / 2, cy = narrow ? 130 + (c.H - 130) / 2 : (c.H + 70) / 2, R = narrow ? Math.min(fw * .28, (c.H - 130) / 2 - 80) : Math.min(fw * .3, c.H * .27);
    const dir = [['behind', 'GOING BACK', 0, -1], ['front', 'COMING IN', 0, 1], ['l3b', 'TOWARD 3B LINE', -1, 0], ['l1b', 'TOWARD 1B LINE', 1, 0]];
    s += `<circle cx="${cx}" cy="${cy}" r="${R * .32}" fill="#fff" stroke="var(--ink)" stroke-width="3"/>` + txt(cx, cy + 8, 'GLOVE', 't-axb');
    dir.forEach(([k, lab, dx, dy], i) => {
      const v = d[k], x2 = cx + dx * R, y2 = cy + dy * R, r2 = rk(k);
      s += `<g class="fadein" ${delay(i, 90)}><line x1="${cx + dx * R * .36}" y1="${cy + dy * R * .36}" x2="${x2}" y2="${y2}" stroke="${colr(v)}" stroke-width="${8 + Math.min(10, Math.abs(v || 0) * .8)}" stroke-linecap="round"/>` +
        // number and label stack on the arrow's own axis, so neither runs off the panel
        txt(x2, dy < 0 ? y2 - 16 : dy > 0 ? y2 + 44 : y2 - 18, sgn(v), 't-big', 'middle', `style="font-size:36px;fill:${colr(v)}"`) +
        txt(x2, dy < 0 ? y2 - 58 : dy > 0 ? y2 + 68 : y2 + 34, `${lab} · ${ord(r2?.rank)}`, 't-axb', 'middle', 'style="font-size:13px"') + '</g>';
    });
    if (!narrow) {
      // by position, diverging from zero
      const x0 = fw + 40, x1 = c.W - 30, mid = (x0 + 70 + x1 - 70) / 2, rows = POS.map(p => p[1]), rh = (c.H - 170) / (rows.length + 2);
      const all = Object.values(c.POS || {}).flatMap(o => Object.values(o)).filter(v => v != null), mxv = Math.max(8, ...all.map(Math.abs));
      const sc = (x1 - x0 - 140) / 2 / mxv;
      s += txt(x0, 52, 'BY POSITION', 't-head', 'start', 'style="font-size:22px"');
      if (!c.POS) s += txt(x0, 90, 'Position split didn’t load — pick Defense again to retry', 't-axb', 'start');
      s += `<line class="axis-l" x1="${mid}" y1="72" x2="${mid}" y2="${72 + rh * rows.length}"/>`;
      rows.forEach((pos, i) => {
        const v = P[pos], y = 72 + i * rh, cy2 = y + rh / 2, w = (v || 0) * sc;
        const prk = v == null ? null : Object.values(c.POS).map(o => o[pos]).filter(x => x != null).filter(x => x > v).length + 1;
        s += txt(x0, cy2 + 8, pos, 't-head', 'start', 'style="font-size:24px"');
        s += `<rect class="growx" ${delay(i, 70)} x="${Math.min(mid, mid + w)}" y="${cy2 - rh * .32}" width="${Math.abs(w)}" height="${rh * .64}" fill="${colr(v)}"/>`;
        const gv = GP?.[pos]; if (gv != null) s += `<line x1="${mid + gv * sc}" y1="${cy2 - rh * .42}" x2="${mid + gv * sc}" y2="${cy2 + rh * .42}" stroke="var(--ink)" stroke-width="3" stroke-dasharray="4 3"/>`;
        s += txt(v >= 0 ? mid + w + 10 : mid + w - 10, cy2 + 8, `${sgn(v)}`, 't-num', v >= 0 ? 'start' : 'end', 'style="font-size:24px"') + txt(x1, cy2 + 7, ord(prk), 't-axb', 'end');
      });
      // vs hand
      const yh = 72 + rows.length * rh + 26;
      s += txt(x0, yh + 6, 'VS RIGHTIES', 't-axb', 'start') + txt(x0 + 150, yh + 8, sgn(d.rhh), 't-num', 'start', `style="font-size:26px;fill:${colr(d.rhh)}"`) +
        txt(x0 + 260, yh + 6, 'VS LEFTIES', 't-axb', 'start') + txt(x0 + 400, yh + 8, sgn(d.lhh), 't-num', 'start', `style="font-size:26px;fill:${colr(d.lhh)}"`);
      if (GP) s += txt(x1, yh + 40, `DASHED TICK = ${c.G.y}`, 't-axb', 'end', 'style="font-size:13px"');
    }
    return s + '</svg>';
  }

  VIEWS.team = [
    { key: 'tcard', name: 'Team card', title: 'Team Savant card', fn: c => vTeamCard(c), needTeam: 1, now: 1 },
    { key: 'ranks', name: 'Team ranks', title: 'Where they rank', fn: vTeamRanks, needTeam: 1, now: 1, std: 1 },
    { key: 'luck', name: 'Luck board', title: 'The luck board', fn: vLuck, luck: 1 },
    { key: 'quad', name: 'League map', title: 'Where every team stands', fn: vQuad, qm: 1, trail: 1, now: 1 },
    { key: 'depth', name: 'Lineup & rotation', title: 'Lineup & rotation', fn: vDepth, needTeam: 1, depth: 1, roster: 1 },
    { key: 'roster', name: 'Roster board', title: 'Roster board', fn: vRoster, needTeam: 1, rost: 1, roster: 1, now: 1 },
    { key: 'defense', name: 'Defense', title: 'Team defense', fn: vDefense, needTeam: 1, pos: 1 },
  ];

  // auto-cycle: which graphic is up right now, from the shared clock
  function cycleInfo(S, role) {
    const C = S.cycle; if (!C || !C.on) return null;
    const all = VIEWS[role].map(v => v.key), keys = (C.views?.[role] || all).filter(k => all.includes(k));
    if (keys.length < 2) return null;
    const ms = clamp(+C.secs || 10, 3, 300) * 1000, n = keys.length, span = ms * n;
    const t = ((Date.now() - (C.t0 || 0)) % span + span) % span, i = Math.floor(t / ms);
    return { key: keys[i], i, keys, ms, next: ms - (t - i * ms) };
  }

  // ════════════════════════════════════════════════════════════════════
  //  STAGE — header + stat lines + one view, inside the safe area
  // ════════════════════════════════════════════════════════════════════
  function createStage(host) {
    const el = document.createElement('div');
    el.className = 'stage off';
    el.innerHTML = '<div class="backdrop"></div><div class="panel"><div class="hd"></div><div class="lines"></div><div class="vt"></div><div class="body"></div></div>';
    host.appendChild(el);
    const $ = s => el.querySelector(s);
    const panel = $('.panel'), hd = $('.hd'), ln = $('.lines'), vt = $('.vt'), body = $('.body');
    let token = 0, bodyTok = 0, hdKey = '', lnKey = '', bodyKey = '';

    function half(p, role, duo) {
      const mv = p.move, now = mv ? mv.to : p.teamId;
      const t = team(now), was = mv?.from ? team(mv.from) : null;
      const pos = role === 'pit' ? (p.throws ? `${p.throws}HP` : 'P') : (p.pos || '');
      const kick = mv ? (mv.to ? `<span class="fa${mv.official || mv.how !== 'AGREED' ? '' : ' ag'}">${mv.how}</span>${esc(t?.name || '')}${dealText(mv) ? ` · ${dealText(mv)}` : ''}` : `<span class="fa">FREE AGENT</span>${was ? 'LAST: ' + esc(was.name) : ''}`)
        : esc(t ? t.name : 'MLB');
      const tc = (mv && !mv.to ? was : t)?.color || '#2a3b4c';
      const lg = mv ? (mv.to || mv.from) : p.teamId;
      const meta = [pos, p.age ? `AGE ${p.age}` : '', p.bats ? `B/T ${p.bats}/${p.throws}` : '', p.num ? `#${p.num}` : ''].filter(Boolean).join(' · ');
      return `<div class="half" style="--tc:${tc}"><div class="shot"><img src="${headshot(p.id)}" alt=""></div><div class="pid"><div class="kick">${kick}</div>` +
        `<div class="nm${!duo && p.name.length > 19 ? ' long' : ''}"${el.classList.contains('slim') ? ` style="font-size:${Math.min(duo ? 34 : 42, Math.floor((duo ? 330 : 300) / (p.name.length * .5)))}px"` : duo ? ` style="font-size:${Math.min(44, Math.floor(300 / (p.name.length * .55)))}px"` : ''}>${esc(p.name)}</div><div class="meta">${esc(meta)}</div></div>` +
        (lg ? `<img class="logo${mv && !mv.to ? ' was' : ''}" src="${logo(lg)}" alt="">` : '') + '</div>';
    }
    function header(p, role, p2, role2) {
      hd.classList.toggle('duo', !!p2);
      hd.innerHTML = half(p, role, !!p2) + (p2 ? half(p2, role2, true) + '<div class="vs">VS</div>' : '');
      hd.classList.remove('in'); void hd.offsetWidth; hd.classList.add('in');
    }
    // Auto-cycle walks the chosen graphics on a clock both screens share (S.cycle.t0)
    // Stats can flip between season / career (/ every season) on a clock both screens share (S.rot.t0)
    function statMode(S, view) {
      const R = S.rot, o = S.opts || {};
      if (view.key !== 'stats' || !R || !R.on) return { mode: STAT_MODES[o.stat] ? o.stat : 'season' };
      const modes = R.years ? ['season', 'career', 'years'] : ['season', 'career'], ms = clamp(+R.secs || 12, 5, 60) * 1000;
      const el_ = ((Date.now() - (R.t0 || 0)) % (ms * modes.length) + ms * modes.length) % (ms * modes.length);
      const i = Math.floor(el_ / ms), at = el_ - i * ms;
      return { mode: modes[i], rot: { ms, at, next: ms - at } };
    }
    let last = null, rotT = 0, warmed = '';

    async function render(S) {
      last = S; clearTimeout(rotT);
      el.classList.toggle('off', !S.on);
      el.classList.toggle('clear', S.bg === 'clear');
      el.classList.toggle('nolines', S.lines === false);
      const slim = S.frame === 'alljm';
      el.classList.toggle('slim', slim);
      const sf = slim ? ALLJM : Object.assign({}, SAFE_DEFAULT, S.safe || {});
      Object.assign(panel.style, { left: sf.l + 'px', top: sf.t + 'px', width: (sf.r - sf.l) + 'px', height: (sf.b - sf.t) + 'px' });
      const my = ++token;
      el.classList.toggle('tm', S.mode === 'teams');
      if (S.mode === 'teams') return renderTeams(S, my, sf);
      if (!S.id) {
        hd.innerHTML = ''; ln.innerHTML = ''; vt.innerHTML = ''; hdKey = lnKey = '';
        if (bodyKey !== 'none') { bodyKey = 'none'; body.innerHTML = empty('Pick a player'); }
        return;
      }
      const cmp = !!(S.compare && S.id2 && S.id2 !== S.id);
      const [p0, p20, MV] = await Promise.all([ensure(S.id), cmp ? ensure(S.id2) : null, movesQuick(S, () => { if (last === S) render(S); }).catch(() => ({}))]);
      if (my !== token || !p0) return;
      // a copy carrying where he stands now (signed / agreed / FanGraphs), so the header says the club he's headed to
      const p = Object.assign({}, p0, { move: moveOf(p0, MV) }), p2 = p20 && Object.assign({}, p20, { move: moveOf(p20, MV) });
      const two = !!(cmp && p2);
      const role = S.role || p.role, y = S.year || SEASON, o = S.opts || {};
      const cyc = cycleInfo(S, role), view = viewOf(role, cyc ? cyc.key : S.view);
      const role2 = two ? (S.role2 || p2.role) : null, y2 = two ? (S.year2 || y) : null;
      // the second player shows the same graphic if his role has it, his card if not
      const view2 = two ? (VIEWS[role2].find(v => v.key === view.key) || viewOf(role2, 'card')) : null;
      el.classList.toggle('duo', two);
      const { mode, rot } = statMode(S, view);
      const next = [rot?.next, cyc?.next].filter(v => v != null);
      if (next.length) rotT = setTimeout(() => last && render(last), Math.min(...next) + 40);
      // cycling: pull everything the loop will need now, so each graphic lands without a spinner
      const wk = cyc ? JSON.stringify([p.id, role, y, two ? [p2.id, role2, y2] : 0, cyc.keys]) : '';
      if (cyc && wk !== warmed) {
        warmed = wk;
        const warm = (id, r, yy) => cyc.keys.map(k => VIEWS[r].find(v => v.key === k)).filter(Boolean).forEach(v => {
          (v.career ? careerData(id, r) : league(yy)).catch(() => {});
          if (v.pitches) pitches(id, r, yy).catch(() => {});
        });
        warm(p.id, role, y); if (two) warm(p2.id, role2, y2);
      }
      const mk = q => q.move ? `${q.move.how}>${q.move.to}>${q.move.yrs || ''}` : '';
      const hk = `${slim ? 'S' : ''}${p.id}|${role}|${p.name}|${mk(p)}|${two ? `${p2.id}|${role2}|${mk(p2)}` : ''}`;
      if (hk !== hdKey) { hdKey = hk; header(p, role, two ? p2 : null, role2); }
      const lk = two ? 'duo' : `${p.id}|${role}|${y}|${slim ? 1 : 0}`;
      if (lk !== lnKey) {
        lnKey = lk; ln.innerHTML = '';
        if (!two) lines(p.id, role, y).then(L => { if (lnKey === lk) ln.innerHTML = linesHTML(L, role, y, slim); });
      }
      const yrs = two && y2 !== y ? `${y} vs ${y2}` : String(y);
      const extras = view.std ? ['SEASON BY SEASON'] : view.career ? [STAT_MODES[mode].toUpperCase(), rot ? 'AUTO' : ''].filter(Boolean)
        : [view.side && sideText(role, o.side), view.loc && o.loc && o.loc !== 'all' && LOC_FILTER[o.loc]?.lab,
          view.spray && o.spray && o.spray !== 'all' && SPRAY_FILTER[o.spray]?.lab, view.zm && ZONE_METRIC[o.zm || 'xwoba'].lab, view.sub].filter(Boolean);
      const src = view.career ? 'MLB STATS' : 'BASEBALL SAVANT';
      const yTag = view.std || (view.career && mode !== 'season') ? '' : (y !== SEASON ? `<i>${yrs} SEASON</i>` : yrs) + ' · ';
      vt.innerHTML = `<b>${esc(two && !view.career && (view.key === 'card' || view.key === 'overview') && role === role2 ? 'Head to head' : view.title)}</b>` +
        `<span>${extras.map(esc).join(' · ')}${extras.length ? ' · ' : ''}${yTag}${src}</span>`;
      const bk = JSON.stringify([p.id, role, y, view.key, mode, view.side ? o.side : 0, view.loc ? o.loc : 0, view.spray ? o.spray : 0, view.zm ? o.zm : 0, sf, S.lines !== false,
        two ? [p2.id, role2, y2] : 0]);
      // the same state can land three times (relay socket, poll, BroadcastChannel); only a change of body redraws
      if (bk === bodyKey) return;
      bodyKey = bk;
      const mb = ++bodyTok;
      const needP = v => v.pitches && !(two && (v.key === 'overview' || v.key === 'card') && role === role2);
      const slow = setTimeout(() => { if (mb === bodyTok) body.innerHTML = `<div class="loading"><i></i>${view.career ? 'LOADING STATS' : needP(view) ? 'PULLING EVERY PITCH FROM STATCAST' : 'LOADING SAVANT'}</div>`; }, 120);
      let L = null, P = null, CD = null, L2 = null, P2 = null, CD2 = null, err = null;
      try {
        [L, P, CD, L2, P2, CD2] = await Promise.all([
          view.career ? null : league(y), !view.career && needP(view) ? pitches(p.id, role, y) : null, view.career ? careerData(p.id, role) : null,
          two && !view2.career ? league(y2) : null, two && !view2.career && needP(view2) ? pitches(p2.id, role2, y2) : null, two && view2.career ? careerData(p2.id, role2) : null,
        ]);
      } catch (e) { err = e; }
      clearTimeout(slow);
      if (mb !== bodyTok) return;
      if (err || (!view.career && !L)) { body.innerHTML = empty(view.career ? 'Stats didn’t load' : 'Savant didn’t answer', 'Pick the view again to retry.'); bodyKey = ''; return; }
      const W = body.clientWidth, H = body.clientHeight;
      const c = { p, role, y, L, me: leagueRec(L, role, p.id), P, CD, o, mode, rot, W, H, slim };
      let html;
      if (!two) html = view.fn(c);
      else {
        const c2 = { p: p2, role: role2, y: y2, L: L2, me: leagueRec(L2, role2, p2.id), P: P2, CD: CD2, o, mode, rot, W, H, slim };
        if (view.std) html = halves(c, c2, vStd, view2.std ? vStd : view2.fn);
        else if (view.career && role === role2 && mode !== 'years') html = vTape(c, c2, mode) + rotBar(c);
        else if (view.career) html = halves(Object.assign({}, c, { rot: null }), Object.assign({}, c2, { rot: null }), x => mode === 'years' ? yearTable(x, x.CD, YEAR_KEYS_NARROW[x.role]) : vStats(x), x => mode === 'years' ? yearTable(x, x.CD, YEAR_KEYS_NARROW[x.role]) : vStats(x)) + rotBar(c);
        else if ((view.key === 'card' || view.key === 'overview') && role === role2) html = vH2H(c, c2);
        else html = halves(c, c2, view.key === 'overview' ? vCard : view.fn, view2.key === 'overview' ? vCard : view2.fn);
      }
      body.innerHTML = `<div class="vw in">${html}</div>`;
    }
    // ── teams ──
    function teamHalf(id, y, L, duo) {
      const t = team(id), tt = L?.T?.[id], nm = teamName(id, y);
      const meta = [divOf(id).toUpperCase(), tt?.off?.pa ? `${tt.off.pa.toLocaleString()} PA` : '', tt?.off?.bbe ? `${tt.off.bbe.toLocaleString()} BATTED BALLS` : ''].filter(Boolean).join(' · ');
      const fs = el.classList.contains('slim') ? Math.min(duo ? 34 : 42, Math.floor((duo ? 360 : 380) / (nm.length * .5)))
        : duo ? Math.min(44, Math.floor(300 / (nm.length * .55))) : Math.min(66, Math.floor(820 / (nm.length * .55)));
      return `<div class="half" style="--tc:${t?.color || '#2a3b4c'}"><div class="shot tlogo"><img src="${logo(id)}" alt=""></div><div class="pid"><div class="kick">${y} SEASON</div>` +
        `<div class="nm" style="font-size:${fs}px">${esc(nm.toUpperCase())}</div><div class="meta">${esc(meta)}</div></div></div>`;
    }
    async function renderTeams(S, my, sf) {
      const o = S.topts || {}, y = S.tyear || SEASON, two = !!(S.compare && S.team && S.team2 && (S.team2 !== S.team || (S.tyear2 && S.tyear2 !== y)));
      const y2 = two ? (S.tyear2 || y) : null, gy = S.tprev && S.tprev < y ? S.tprev : null, gy2 = two && S.tprev && S.tprev < y2 ? S.tprev : null;
      const cyc = cycleInfo(S, 'team'), view = viewOf('team', cyc ? cyc.key : S.view);
      if (cyc) rotT = setTimeout(() => last && render(last), cyc.next + 40);
      el.classList.toggle('duo', two);
      ln.innerHTML = ''; lnKey = '';
      const [L, L2] = await Promise.all([teamLeague(y).catch(() => null), two ? teamLeague(y2).catch(() => null) : null]);
      if (my !== token) return;
      const hk = `T|${el.classList.contains('slim') ? 'S' : ''}${S.team}|${y}|${two ? S.team2 + '|' + y2 : ''}|${L ? 1 : 0}`;
      if (hk !== hdKey) {
        hdKey = hk;
        if (S.team) {
          hd.classList.toggle('duo', two);
          hd.innerHTML = teamHalf(S.team, y, L, two) + (two ? teamHalf(S.team2, y2, L2, true) + '<div class="vs">VS</div>' : '');
        } else { hd.classList.remove('duo'); hd.innerHTML = `<div class="half"><div class="pid"><div class="kick">${y} SEASON</div><div class="nm">ALL 30 TEAMS</div><div class="meta">BASEBALL SAVANT TEAM LEADERBOARDS</div></div></div>`; }
        hd.classList.remove('in'); void hd.offsetWidth; hd.classList.add('in');
      }
      // today's roster: only for the current season, and on unless the operator picked "as it played"
      const now = !!(view.now && o.now !== 'y' && y === SEASON && (!two || y2 === SEASON));
      const extras = [now ? 'TODAY’S ROSTER' : '', view.luck && (o.luck === 'pit' ? 'PITCHING' : 'OFFENSE'), view.qm && QM[o.qm || 'xwoba'][0].toUpperCase(), gy ? `GHOST = ${gy}` : ''].filter(Boolean);
      if (view.depth) vt.innerHTML = `<b>${esc(view.title)}</b><span>${S.fg === false || !S.fgT ? `TODAY’S 40-MAN · ${SEASON} STATS · MLB + SAVANT` : `FANGRAPHS DEPTH CHARTS · ${SEASON + 1} PROJECTIONS`}</span>`;
      else vt.innerHTML = `<b>${esc(two && view.key === 'tcard' ? 'Head to head' : view.title)}</b><span>${extras.map(esc).join(' · ')}${extras.length ? ' · ' : ''}` +
        `${y !== SEASON ? `<i>${two && y2 !== y ? `${y} vs ${y2}` : y} SEASON</i>` : two && y2 !== y ? `${y} vs ${y2}` : y} · ${view.std ? 'MLB STATS' : 'BASEBALL SAVANT'}</span>`;
      const bk = JSON.stringify(['T', S.team, y, view.key, gy, view.luck ? o.luck : 0, view.qm ? [o.qm, o.trail] : 0, view.rost ? o.rost : 0, sf, two ? [S.team2, y2] : 0, S.compare ? S.team2 : 0, view.depth || now ? [S.adds || [], S.hide || [], S.passan !== false, PD ? PD.t : 0, S.fg !== false, S.fgT || 0] : 0, now]);
      if (bk === bodyKey) return;
      bodyKey = bk;
      const mb = ++bodyTok;
      if (view.needTeam && !S.team) { body.innerHTML = empty('Pick a team', 'Or switch to the Luck board or League map — those show all 30.'); return; }
      const slow = setTimeout(() => { if (mb === bodyTok) body.innerHTML = '<div class="loading"><i></i>LOADING SAVANT TEAM BOARDS</div>'; }, 120);
      let G = null, G2 = null, R = null, R2 = null, PL = null, GPL = null, POSd = null, GPOS = null, Dp = null, Dp2 = null, NL = null, STDL = null, Dn = null, Dn2 = null, err = null;
      try {
        [G, G2, R, R2, PL, GPL, POSd, GPOS, Dp, Dp2, NL, STDL, Dn, Dn2] = await Promise.all([
          gy ? teamLeague(gy) : null, gy2 ? teamLeague(gy2) : null,
          // lineup & rotation is always today's roster on the latest season's numbers, whatever year is picked
          view.roster && S.team ? teamRoster(S.team, view.depth ? SEASON : y) : null, view.roster && two ? teamRoster(S.team2, view.depth ? SEASON : y2) : null,
          view.roster ? league(view.depth ? SEASON : y) : null, view.roster && gy && !view.depth ? league(gy) : null,
          view.pos ? teamPosOAA(y).catch(() => null) : null, view.pos && gy ? teamPosOAA(gy).catch(() => null) : null,
          view.depth && S.team ? Promise.all([dealList(S), fgFor(S)]).then(([dl, fg]) => depthWithDeals(S.team, dl, fg)).catch(() => null) : null,
          view.depth && two ? Promise.all([dealList(S), fgFor(S)]).then(([dl, fg]) => depthWithDeals(S.team2, dl, fg)).catch(() => null) : null,
          // today's roster for the team card / ranks (all 30 clubs, so ranks mean something)
          now && (view.key === 'tcard' || view.key === 'quad') ? rosterLeague(S).catch(() => null) : now && view.std ? rosterStd(S).catch(() => null) : null,
          view.std ? teamStd(y).catch(() => null) : null,
          now && view.rost && S.team ? dealList(S).then(dl => depthWithDeals(S.team, dl, null)).catch(() => null) : null,
          now && view.rost && two ? dealList(S).then(dl => depthWithDeals(S.team2, dl, null)).catch(() => null) : null,
        ]);
      } catch (e) { err = e; }
      clearTimeout(slow);
      if (mb !== bodyTok) return;
      if (err || !L) { body.innerHTML = empty('Savant didn’t answer', 'Pick the graphic again to retry.'); bodyKey = ''; return; }
      const W = body.clientWidth, H = body.clientHeight;
      const slim = el.classList.contains('slim');
      // what the card scores: today's roster (ghost = the real club) or the club as it played; ranks use MLB's standard stats
      let cL = L, cG = G;
      if (view.std) { cL = now && NL ? NL : STDL; cG = now && NL ? STDL : null; }
      else if (now && NL) { cL = NL; cG = L; }
      const c = { team: S.team, team2: two ? S.team2 : null, y, L: cL, G: cG, R, PL, GPL, POS: POSd, GPOS, D: Dp, Dn, now, o, W, H, slim };
      let html;
      if (!two || !view.needTeam) html = view.fn(c);
      else {
        const [P2, G2POS] = view.pos ? await Promise.all([teamPosOAA(y2), gy2 ? teamPosOAA(gy2) : null]) : [null, null];
        const PL2 = view.roster ? await league(view.depth ? SEASON : y2) : null, GPL2 = view.roster && gy2 ? await league(gy2) : null;
        if (mb !== bodyTok) return;
        let c2L = L2, c2G = G2;
        if (view.std) { c2L = now && NL ? NL : STDL; c2G = now && NL ? STDL : null; }
        else if (now && NL) { c2L = NL; c2G = L2; }
        const c2 = { team: S.team2, y: y2, L: c2L, G: c2G, R: R2, PL: PL2, GPL: GPL2, POS: P2, GPOS: G2POS, D: Dp2, Dn: Dn2, now, o, W, H, slim };
        html = view.key === 'tcard' ? vTeamH2H(c, c2) : view.depth ? vDepthH2H(c, c2) : halves(c, c2, view.fn, view.fn);
      }
      body.innerHTML = `<div class="vw in">${html}</div>`;
    }
    return { el, render };
  }

  // ════════════════════════════════════════════════════════════════════
  //  TRANSPORT
  // ════════════════════════════════════════════════════════════════════
  function hubOf(params) { return (params.get('hub') || HUB_DEFAULT).replace(/\/$/, ''); }
  function publisher(hub, getRoom, onStatus) {
    let bc = null, bcRoom = null, inflight = 0;
    return async payload => {
      const room = getRoom();
      if (bcRoom !== room) { try { bc && bc.close(); bc = new BroadcastChannel('ss-' + room); bcRoom = room; } catch { bc = null; } }
      try { bc && bc.postMessage(payload); } catch {}
      const my = ++inflight;
      onStatus('sending…', '');
      try {
        const r = await fetch(`${hub}/r/${encodeURIComponent(room)}`, { method: 'POST', body: JSON.stringify(payload), signal: AbortSignal.timeout(6000) });
        const j = await r.json().catch(() => ({}));
        if (my !== inflight) return;
        if (!r.ok) throw new Error('HTTP ' + r.status);
        onStatus(`sent · ${j.sent ?? 0} screen${j.sent === 1 ? '' : 's'} connected`, 'ok');
      } catch {
        if (my === inflight) onStatus('relay unreachable — OBS will not update', 'bad');
      }
    };
  }
  function subscribe(hub, room, apply) {
    try { new BroadcastChannel('ss-' + room).onmessage = e => apply(e.data); } catch {}
    const url = `${hub}/r/${encodeURIComponent(room)}`;
    let backoff = 2000;
    const open = () => {
      try {
        const ws = new WebSocket(url.replace(/^http/, 'ws'));
        ws.onopen = () => { backoff = 2000; };
        ws.onmessage = ev => { try { apply(JSON.parse(ev.data)); } catch {} };
        ws.onclose = () => { setTimeout(open, backoff); backoff = Math.min(backoff * 2, 30000); };
      } catch { setTimeout(open, backoff); }
    };
    open();
    // slow safety net for networks that eat the WebSocket upgrade; seq makes repeats harmless
    const poll = async () => {
      try {
        const r = await fetch(url + '?t=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(6000) });
        const t = await r.text();
        if (t && t !== 'null') apply(JSON.parse(t));
      } catch {}
    };
    poll();
    setInterval(poll, 30000);
  }

  // does this copy know the graphic the control page asked for?
  const hasView = s => { const r = s.mode === 'teams' ? 'team' : (s.role || 'pit'); return !s.view || !!VIEWS[r]?.some(v => v.key === s.view); };
  return { BUILD, hasView, SEASON, FIRST_YEAR, SAFE_DEFAULT, ALLJM, CAMS, teamDepth, passanDeals, parsePassan, dealList, fgDepth, FG_BOOKMARKLET, movesFor, moveOf, DB, TEAMS, team, headshot, logo, load, ensure, search, league, leagueRec, cardCount, lines, pitches,
    VIEWS, viewOf, cycleInfo, teamLeague, teamName, TEAM_FIRST, QM, logoLight, LOC_FILTER, SPRAY_FILTER, ZONE_METRIC, createStage, pctColor, esc, hubOf, publisher, subscribe };
})();
