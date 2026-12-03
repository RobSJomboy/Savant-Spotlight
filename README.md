# Savant Spotlight

Baseball Savant graphics for any big leaguer, for Talkin' Baseball. A control page drives a
1920×1080 OBS display, and the graphic sits in the safe area between Trev's and Jake's cams.

- **Control:** `control.html` (pick a player, pick a graphic, put it on air)
- **Display:** `display.html?room=…` (OBS Browser Source; **Copy OBS URL** on the control page builds it)

## Graphics

**Pitchers:** Overview (card + movement) · Percentile card · Arsenal table · Pitch movement
(pitcher's view, arm angle) · Location heat maps per pitch · Velocity ridgelines · Pitch mix by count

**Hitters:** Overview (card + spray) · Percentile card · Spray chart · Hot zones (xwOBA / AVG /
EV / whiff / swing %) · Exit velo × launch angle · Flight paths · Bat tracking

**Both:** Stats — the season line, career totals, or season by season (gold = career best), from
MLB StatsAPI. **Auto-rotate** flips season ↔ career (optionally season by season too) every 10, 12
or 15 seconds, with a gold timer bar; the display keeps the clock, so it rotates even if the control
page is closed.

**Auto-cycle:** tick it to step through the graphics on a timer (10 seconds by default, 3–120). The
"in the loop" checkboxes pick which graphics it walks; the one on air gets a red dot in the control
page. Clicking a graphic while it's cycling jumps the loop there. Like the stats rotation, the display
keeps the clock and preloads every graphic in the loop, so each one lands without a spinner.

**Compare:** tick Compare, then the list fills slot A or B (⇄ swaps). Two headers with a VS badge;
Percentiles/Overview become a mirrored head-to-head card, Stats becomes a tale of the tape (gold =
better), and every other graphic runs side by side. A pitcher vs a hitter works too — each half shows
what fits its player.

Filters where they apply: opponent hand, pitch outcome (all / whiffs / strikeouts / hard-hit),
batted-ball type (all / hits / XBH / HR), zone stat. Season picker back to 2015. **Auto** uses this
season unless the player barely played, in which case it uses last season.

Every row in the header shows season and career stat lines from MLB StatsAPI.

## Teams

The **Players | Teams** switch at the top of the control page flips the whole app. Team graphics:

- **Team card:** Savant-style bars ranked 1–30 on offense, pitching allowed and defense (Outs Above Average).
  In compare, it becomes a mirrored head-to-head, including a team against itself in another season.
- **Luck board:** all 30 teams, wOBA (what happened) against xwOBA (what the contact earned), for offense
  or pitching. Ties share a rank.
- **League map:** every logo placed by offense against pitching allowed, using xwOBA, barrel %,
  hard-hit % or exit velo.
- **Roster board:** the club's top hitters and pitchers by xwOBA, from Savant's player boards filtered to
  that team. Each player's xwOBA is coloured by his percentile among MLB players with 150+ PA.
- **Defense:** OAA in each direction (coming in, going back, toward either line), by position, and vs
  righties and lefties.

**Highlight past season** adds that year as a ghost:
- a dashed ring on the card bars
- the old number on the luck board
- arrows from the old spot to the new one on the league map, for the picked teams or all 30
- an old-xwOBA column on the roster
- dashed ticks on defense

Team data goes back to 2015, and OAA back to 2016. Every team number comes from Savant's team boards:
`statcast?type=batter-team|pitcher-team`, `expected_statistics?type=batter-team|pitcher-team`, and
`outs_above_average?type=Fielding_Team` (with `pos=3..9`). Savant has no team K% or whiff board, so
those aren't shown.

## Data

Nothing ships with the app. Both pages fetch live data:
- **MLB StatsAPI:** every player this season, the free-agent feed, and stat lines
- **Savant leaderboards:** percentiles, custom stats, pitch arsenal, sprint speed, arm, OAA, and
  bat tracking, one set per season
- **Statcast search:** every pitch for the selected player and season (about 1–2MB, ~5s cold,
  cached after that)

Savant's percentile card only ranks qualified players. A part-timer with 100+ PA (or 80+ batters
faced) gets his real number ranked against the qualified pool. Those rows are marked `*`.

The display renders even while off air, so the next player's data is already loaded when he goes up.

## Transport

The Jomboy Cloudflare relay (`/r/<room>`, WebSocket plus a 30s poll) plus BroadcastChannel.
The wire only carries the player id, graphic and options.

## Frame

**Frame → All-JM column** puts every graphic in the same 528×1004 panel as All-JM Team and MLB
Standings (pinned right, top 38px), so it drops into that Browser Source spot unchanged. It turns
the background transparent, slides in from the right, trims the stat lines to six columns, and
stacks compare A over B. The default **Between the host cams** frame and its safe area are unchanged.

## Lineup & rotation (Teams)

Built off **today's 40-man** (StatsAPI), not MLB's depth chart, which lags signings by days. The
lineup is the most latest-season playing time at each spot: each man's own position first, then
anywhere he played 10+ games, then DH. The rotation is the five with the most starts. Anyone who
didn't play for the club last season is badged from the team's transactions (SIGNED / TRADE /
CLAIMED) with his old club. "Out" lists last season's 200+ PA/BF regulars who are gone, with their
new club when known. Compare shows the two clubs spot by spot. Roster data refreshes every 10 minutes.

**Reported deals.** MLB lists a signing only once it's official (after the physical), so a deal
reported last night isn't in the 40-man, transactions, or the free-agent feed yet. With Lineup &
rotation picked, the control page has a *reported deals* box: search a player and he joins the
picked team as **AGREED** (or **RE-SIGNED** if he played there last season). Each one drops off by
itself once he's on that club's official 40-man. Official re-signings are badged **RE-SIGNED**.
Arrivals who don't land in the nine or the five (relievers, bench) are listed under **Also in**.

**Jeff Passan.** When Passan posts that a deal is done, it goes on the graphic as **AGREED** with no
typing. X won't let a web page read posts without a paid API key, so this reads the public Bluesky
mirror of his account (`@jeffpassanbot.bsky.social`: free, no key, posts within minutes of him).
Only the first sentence of each post is parsed ("[player] and the [team] are in agreement…",
"…in agreement on a contract with the [team]", "The [team] are signing…"). Extensions drop out
because the player is already on that club's 40-man. The control page lists his deals for the
picked team with a link to each post and ✕ to hide one; it rechecks every 5 minutes. If the mirror
ever stops, hand-add deals in the same box.

**FanGraphs Depth Charts.** When FanGraphs data has been sent, Lineup & rotation uses FanGraphs'
Depth Charts projections for who plays and how much (lineup by projected PA, rotation by projected
GS), with FanGraphs' next-season PA / wRC+ / WAR and IP / ERA / WAR beside a last-season Savant
pill. FanGraphs sits behind a Cloudflare human check, so no page can fetch it on its own. Instead the
control page has a **⚾ Send to Spotlight** bookmarklet: drag it to the bookmarks bar, open any
fangraphs.com page in a browser that has passed the check, click it. It reads FanGraphs'
projections from that tab and posts a ~50KB copy to the relay room `ss-fangraphs`. Every control
page and OBS display reads it from there, and the control page notices a fresh push within a minute.
Badges (SIGNED / TRADE / AGREED via Passan / RE-SIGNED) still come from MLB and Passan. Turn
FanGraphs off on the control page to go back to last season's playing time.

**Players mode follows the same moves.** A player's header and the control list show where he
stands now: MLB official (SIGNED / RE-SIGNED / traded) first, then an agreed deal (Passan or
hand-added → AGREED / RE-SIGNED), then FanGraphs' club for anyone MLB still lists as a free agent.
The team filter in the player list uses the same answer, so a Padres filter includes last night's
signings. The header never waits more than 2.5s on these feeds: it draws with the last known
moves and redraws when they land.

**Standard stats (players, graphic 9).** The Baseball-Reference line, every season plus career:
hitters G PA AB R H 2B 3B HR RBI SB BB SO AVG OBP SLG OPS; pitchers W L ERA G GS SV IP H R ER HR BB
SO WHIP. Gold = career best, only on stats where more is better. Narrow frames and compare show a
seven-column version.

Passan's posts are read straight off the mirror account's repo (`com.atproto.repo.listRecords`,
about 0.3s); Bluesky's feed API is the fallback, and the last good list is kept in the browser.

## December 2026: lockout photos, FanGraphs FA tracker, today's rosters

**Photos.** MLB replaced every player photo with a home-plate graphic during the lockout. Faces now
come from `photos.js` (by MLBAM id): ESPN first (`e`: ESPN athlete id, shown as ESPN's square face
crop; mapped from ESPN's 30 team rosters plus its player search, about five minutes), then
Baseball-Reference (`p`: headshot path, one page visit per player at robots.txt's 3s crawl-delay)
for the few ESPN lacks. Anyone in neither gets a plain silhouette. All-JM Team loads this same file
from the Spotlight Pages site. To go back to MLB's photos, set `MLB_FACES = true` (ss.js and All-JM).

**FanGraphs free agent tracker.** The ⚾ Send to Spotlight bookmarklet now also reads
fangraphs.com/roster-resource/free-agent-tracker (who signed where, years, dollars). Signing order
everywhere: MLB official > FanGraphs tracker > Jeff Passan > hand-added (hand-added wins). Player
headers show the terms ("SIGNED · PADRES · 5 YRS / $110M"); the tracker also marks who's still unsigned.

**Today's roster** (Teams, current season, on by default; "As it played in 2026" turns it off):
- *Team card*: every club scored on its current roster's 2026 Savant numbers, weighted by FanGraphs
  playing time, ranked 1–30. Hollow ring = the real 2026 club.
- *League map*: dashed arrows from each real 2026 club to its current roster.
- *Roster board*: the 40-man plus signings, minus departures, on 2026 numbers wherever earned.
- *Team ranks* (new): runs, hits, HR, RBI, SB, BB, SO, AVG/OBP/SLG/OPS; ERA, WHIP, K, BB, H, HR,
  SV, K/9, from MLB team stats. In today's-roster mode, every man's 2026 line is added up and scaled
  to the club's real 2026 PA / innings, so a deeper depth chart doesn't win on size.
