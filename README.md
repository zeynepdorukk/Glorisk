<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/logo-wordmark-dark.svg" />
    <img src="public/logo-wordmark.svg" alt="Glorisk" height="56" />
  </picture>
</div>

A world map of country risk, scored from open data. Pick a country and you get
the number, the six economic and six governance indicators behind it, where each
one sits against the rest of the world, and how the whole thing has moved over
the last decade.

**→ [zeynepdorukk.github.io/Glorisk](https://zeynepdorukk.github.io/Glorisk/)**

![The map with Türkiye selected](docs/screenshot-map.png)

## Why this exists

Country risk is mostly something you buy. The indices people actually cite — ICRG,
the EIU's ratings, the big agencies' sovereign work — sit behind subscriptions,
and the part that matters most, how the score is assembled, is usually the part
they keep. You are asked to trust a number whose construction you cannot inspect.

Meanwhile the underlying material is public. The World Bank publishes the macro
series; the Worldwide Governance Indicators, built from dozens of surveys and
expert assessments, are free to download. What is missing is not data but the
assembly: the normalisation, the weighting, the treatment of missing values, and
an honest account of how much those choices change the answer.

That is the whole point of this project. It is not that the composite here is
better than a commercial index — it is that every step is visible, versioned and
reproducible, down to a pipeline that refuses to publish a dataset that fails its
own checks.

The two-pillar split carries the argument. Political risk and economic risk get
spoken about as one thing, and the data says they are not: across 200 countries
the two pillars correlate at **r 0.02**. Russia and Greece land six points apart
on the composite and are near mirror images underneath — Russia 34 economic
against 82 governance, Greece 69 against 36. One number hides that; two do not.
Rather than settle which pillar matters more — a question with no data-driven
answer — the header has a slider, so the weighting is a choice the reader makes
and watches take effect, not an assumption buried in the code.

The site puts that argument in front of the reader rather than in a footnote:
[**Findings**](https://zeynepdorukk.github.io/Glorisk/?view=findings) plots every
country on the two pillars, and if they measured the same thing the cloud would
be a line.

![The findings view: economic risk against governance risk](docs/screenshot-findings.png)

## Beyond the score: outlook, trade and comparison

A risk number alone does not decide a market entry. Two best-in-class open-data
sources sit beside the score, clearly separated from the arithmetic:

- **IMF World Economic Outlook** — latest estimates and the next WEO projections for
  growth, inflation, unemployment, debt, fiscal balance, current account, GDP,
  GDP per capita (PPP) and population. Context only; projections never enter the
  score. The vintage (e.g. October 2026) and retrieval date travel with the data.
- **UN Comtrade** — annual goods trade reported by national statistical
  authorities (HS classification, TOTAL), per reporter's latest available year
  from 2023 to 2025. World totals, balance and top export markets / import
  sources are shown on the country panel; the report, simulator and comparison
  view compute bilateral corridor flows, preferring the reporter's own figure and
  labelling a partner-reported mirror when the direct figure is missing.

Charts are built with **Recharts** and loaded as a separate lazy chunk: the
trajectory line chart has a crosshair and shared tooltip, the profit estimator
is a continuous duty-vs-profit curve with a reference marker at the current
assumption, the findings scatter has hover details and clickable points, and
the comparison view adds a radar profile and grouped goods-trade bars. The
report keeps a print-safe vector trajectory in Section 04. Every chart follows
the same dark theme palette defined in `src/lib/chartTheme.js`.

Charts are also built for keyboard and screen-reader use. Each Recharts surface
is focusable and operable with the left/right arrow keys through its
accessibility layer, carries a localized summary of what it plots, announces
changing tooltips through a live region, and includes a collapsible data table
of the plotted values (used as the keyboard selection path for the scatter).
While a dialog is open, the background country panel is unmounted so hidden
charts never resize to 0×0 and printing the report produces no chart warnings.

The map draws every scored country. Kosovo is joined to its polygon; the 38
countries without a polygon — Singapore, Bahrain, Hong Kong, Andorra, Monaco,
the Channel Islands, Curaçao, Sint Maarten and the Caribbean and Pacific
microstates among them — are drawn as clickable SVG markers. Coordinates come
from World Bank country metadata, with the three territories it leaves blank
(Channel Islands, Curaçao, Sint Maarten) completed from OpenStreetMap /
Nominatim. That takes map coverage from 171 to **210 of 210 scored countries**;
`verify.mjs` requires all scored countries to be locatable and checks coordinate
validity on every run. Markers that would collide at low zoom are fanned apart
in screen space with hairline leaders back to their true coordinates, then
settle onto their exact positions as the map zooms in, so every microstate stays
individually hoverable and clickable on the world view. Every microstate SVG
marker is also a keyboard target: it sits in the tab order with
`tabindex="0"`, `role="button"` and a localized `aria-label`, shows a
high-contrast focus ring, opens its tooltip on focus (`aria-describedby` wired
to the Leaflet tooltip), and selects the country with Enter or Space. Only
markers inside the current map viewport (and above the mobile detail sheet)
sit in the tab order, plus a selected marker only while it holds keyboard
focus during the fly-to transition; offscreen markers (including an unfocused
selected marker panned out of view) get `tabindex="-1"` and
`aria-hidden="true"` and rejoin the order once panned or zoomed back in.
While the map is animating or being dragged only the focused selected marker
stays tabbable, and a container `ResizeObserver` calls Leaflet's
`invalidateSize()` immediately (plus a pre-fly layout refresh) so markers next
to a newly opened desktop detail panel leave the tab order at once instead of
waiting for `moveend`. The viewport/resize wiring and marker focus/tooltip/
activation-key attributes are covered by unit tests
(`src/lib/mapViewport.test.js`, `src/lib/markerA11y.test.js`). Hovering a
country shows its name, score, rank and band; two compact controls at the top
right center the selected country and reset the view to the world. On mobile
the focus flight uses asymmetric bottom padding equal to the measured 68dvh
detail sheet (ResizeObserver on the rendered panel, re-applied on rotation), so
the selected polygon or microstate is centred in the visible strip above the
panel instead of behind it; the country and hydro label layout is clamped to
the same visible strip, so nothing is rendered behind the sheet and hidden
boxes never consume collision slots. With `prefers-reduced-motion: reduce`,
focus and reset jump immediately using Leaflet's `animate: false` (a duration
of 0 would fall back to the default animation;
`src/lib/mapMotion.test.js` covers the motion options). Rotation between
portrait and landscape, mobile sheet close/reopen and dynamic container
resizes re-sync the viewport/inset tab order; those transitions are covered by
unit tests in `src/lib/mapTransitions.test.js`. From the moment a layout
transition starts, a pending state masks every non-focused-selected polygon and
microstate from the Tab order until the map size, sheet inset and any recenter
flight have settled (with a timer fallback so settling also works when frames
are throttled). Country polygons are
rendered as SVG paths in a dedicated renderer so scored countries are
keyboard-focusable buttons with localized ARIA labels, the same focus ring and
focus-open tooltip, and Enter/Space selection; only polygons intersecting the
current viewport (or the focused selected polygon during a flight) sit in the
tab order, and background shapes without country data are `aria-hidden`.

In Turkish the English Esri reference-label tiles are replaced with a
collision-aware layer of **Turkish country labels** generated from the same
localized country-name resolver (`?lang=tr`), and the dark base switches to
Esri's label-free **World Hillshade (Dark)** so no English country or water
labels remain. A small hydrographic layer fills the gap with Turkish water
names (Karadeniz, Akdeniz, Ege Denizi, Marmara Denizi, Hazar Denizi, Kızıldeniz
and the major seas/oceans), placed only in space left free by country labels.
On narrow maps (under 480 px wide) the order is reversed for the core Turkish
seas: Karadeniz, Akdeniz and a compact “Ege” label are reserved first (with the
selected country protected), then country labels fill the remaining space, so
the 390 px world view keeps all three seas visible without overlaps.
The selected country always shows, larger polygons win at low zoom, microstate
labels wait until zoom 5, labels whose box would clip the map edge are skipped,
and label density grows as the map zooms in (53 labels in the full world
layout, 101 at zoom 3, 140 at zoom 4, 195 at zoom 5 on the current dataset,
before viewport-edge culling) without any overlapping boxes.

![Turkish map labels and the localized country panel](docs/screenshot-map-tr.png)

Provenance is a first-class view: **Method & sources** has two tabs, and
`?view=sources` opens the **Source library** directly. Every one of the 12
datasets is documented with publisher, vintage, coverage, access route and
outbound link. The World Bank WDI and WGI cards list all twelve indicator codes
(direct indicator links for WDI), and the header shows live counts — score
indicators, scored countries, IMF WEO economies and UN Comtrade reporters —
filled from the loaded datasets.

![The source library: publisher, vintage, coverage, access and indicator codes](docs/screenshot-sources.png)

Every country now also opens with a **three-line trajectory chart** (composite,
economic, governance) reconstructed from the raw indicator history and the
published reference distributions, a **score-position strip** across the current
quintile bands, an **IMF outlook table**, a **trade profile** with clickable
partners, and direct **Open report** / **Add to compare** actions. Up to three countries
can be compared side by side (risk profile, all twelve indicators, WEO outlook
and UN Comtrade trade) in a URL-shareable comparison view (`?view=compare&cmp=DEU,TUR`).
The map itself switches between composite, economic and governance layers
(`?layer=governance`) with layer-specific quintile bands. On wide desktops the
empty map state opens a **World overview** panel: scored/median/top-fifth stats,
clickable risk distribution, regional averages and the five fastest rising or
improving countries. A language switch (EN/TR) lives in the header, mobile
ranking drawer and methodology footer; the mobile ranking drawer opens with a
compact world overview (scored / median / top-fifth stats and tappable risk
distribution bands) above the ranking and has an explicit close control.

## Does any of it hold up?

A composite can be internally tidy and still measure nothing, so two independent
checks run on every build, against sources this project does not control.
Spearman rank correlations, latest observation per country:

| Convergent — against V-Dem, expert-coded rather than survey-aggregated | ρ |
| --- | ---: |
| Voice and accountability ↔ liberal democracy index | 0.96 |
| Control of corruption ↔ political corruption index | 0.91 |
| Rule of law ↔ rule of law index | 0.89 |
| Governance pillar ↔ rule of law index | 0.88 |

| Criterion — against an outcome: conflict deaths per 100k (UCDP) | ρ |
| --- | ---: |
| Political stability component | 0.63 |
| Composite risk | 0.42 |
| Economic pillar | −0.04 |

The second table is the interesting one. The stability component tracks actual
conflict deaths; the economic pillar has no relationship with them at all. That
is the orthogonality argument again, confirmed against something outside the
model entirely — and a warning that the composite is a worse predictor of
violence than one of its own components, so a single risk number is the wrong
tool for that question.

It also answers the standing objection to the governance inputs. The WGI pool
perception-based sources, and the literature asks whether they measure what they
claim (Thomas 2010) or merely what informed observers believe (Oman & Arndt
2006). Agreement with expert coding at ρ 0.88, and with an outcome nobody had to
form an opinion about, is the answer available to a project built on public data.

## The score

Two pillars, twelve indicators, one number between 0 and 100.

| Economic pillar · World Bank | Governance pillar · WGI |
| --- | --- |
| Inflation | Political stability |
| GDP growth | Rule of law |
| Unemployment | Control of corruption |
| Government debt | Government effectiveness |
| Current account | Voice and accountability |
| Reserves cover | Regulatory quality |

Every observation becomes a **percentile rank** against a reference distribution
pooled over every country and every year in the dataset — roughly two thousand
country-years per indicator. The ranks are averaged into the two pillars, and the
pillars are blended 50/50 into the composite. That last ratio is the one real
judgement call, so it is a slider in the header rather than a constant: drag it
and the map, the ranking and the colour bands all recompute.

The whole model lives in [`src/lib/riskModel.js`](src/lib/riskModel.js), which
both the pipeline and the browser import, so the numbers can never drift apart.

### Percentiles, not hand-picked thresholds

An earlier version normalised each indicator between hand-picked anchors: 2%
inflation scores zero, 50% scores a hundred. That is an opinion dressed as a
measurement, and it behaves badly on skewed data — a handful of hyperinflation
years drags everyone else into the bottom of the scale, and every country above
the upper anchor collapses to the same value.

Percentile ranks ask a question the data can answer on its own: where does this
sit among the two thousand country-years on record? They are robust to outliers,
they need no thresholds, and they put all twelve indicators on the same footing,
which is what makes averaging them defensible in the first place. The reference
distribution is pooled across years rather than recomputed per year, so a
country's trajectory only moves when *it* changes, not when its peers do.

### Equal weights, and the evidence for them

Nothing says political stability deserves 35% and regulatory quality 5%. Where
there is no theoretical or statistical basis for differential weights, the
standard practice for composite indicators is equal weighting published together
with a sensitivity analysis (OECD & JRC 2008) — so the pipeline computes one on
every run and the app shows it:

| Diagnostic | Value | Reading |
| --- | ---: | --- |
| Rank stability under 500 random weightings | ρ 0.98 | Perturbing every weight by ±50% and the blend between 35-65% barely moves the ranking. The weights are not doing the work. |
| Correlation between the two pillars | r 0.02 | The economic and governance pillars carry independent information; both earn their place. |
| Mean pairwise correlation inside the governance pillar | r 0.82 | The six WGI measures largely track one construct — rule of law and control of corruption correlate at 0.95. This is the Langbein & Knack (2010) result, reproduced on current data. Averaging them estimates that construct more reliably, but it is not six independent readings, and the app says so. |
| Mean pairwise correlation inside the economic pillar | r 0.05 | These six really are separate signals. |

### Missing data is the hard part

Statistics are thinnest exactly where risk is highest. Three rules keep that from
quietly corrupting the ranking:

- **Stale observations are dropped.** Anything older than six years counts as
  missing, so a 2018 debt figure cannot drive a 2026 score.
- **The loss is reported, not hidden.** A pillar is the mean of whichever
  indicators exist, and the share that survived is published as *coverage*.
- **A thin pillar is dropped, not the country.** A pillar needs a third of its
  economic indicators, or half of its governance indicators, to count toward the
  headline score. If only one pillar survives, the country is still scored and
  ranked but flagged *limited data* — an amber dot in the ranking and a badge in
  the panel. North Korea and Eritrea are in that group; silently dropping them
  would blank out part of the map's worst quarter.

An earlier version simply excluded any country that failed the gates. It removed
Yemen, Syria, Venezuela, Myanmar and North Korea — which is a strange thing for a
risk map to do.

### Why the colours are quintiles

Composite scores cluster toward the middle: averaging twelve percentile ranks
pulls countries in, and with fixed cut-offs at 20/40/60/80 most of the world came
out one shade. So the five bands are **global quintiles of the current blend** —
each band always holds a fifth of the scored countries, and the legend shows the
score range each one currently spans. Move the pillar slider and the thresholds
move with it.

![Filtering to the riskiest fifth](docs/screenshot-world.png)

## Architecture

There is no server. A Node pipeline pulls the data, does every bit of scoring,
and writes static JSON; the browser fetches those files and never talks to a
third-party API at page load. That is what makes the site fast, offline-friendly
for the CDN, and immune to someone else's rate limit.

```
scripts/etl/
  worldbank.mjs   paginated API client with retries
  build.mjs       scores 210 countries, writes public/data/*
  diagnostics.mjs redundancy and weight-sensitivity analysis
  validation.mjs  external checks against V-Dem and UCDP
  euTariff.mjs    EUR-Lex Combined Nomenclature 2026 (EU conventional rates)
  hts.mjs         USITC HTS export (US tariff lines)
  outlook.mjs     IMF WEO DataMapper projections -> outlook.json
  comtrade.mjs    UN Comtrade public preview -> trade/<ISO3>.json + trade/index.json
  verify.mjs      refuses to publish a broken dataset
scripts/branding/
  build-icons.mjs renders the favicon and PNG icons from public/logo.svg
src/lib/
  riskModel.js    indicators, weights, scoring, bands (shared with the ETL)
  useRiskData.js  loads the data, re-blends on weight change, ranks, bands
  chartTheme.js   shared Recharts colours and cursor tokens
  mapData.js      coordinate checks, microstate markers, collision layout and tooltip text
  mapLabels.js    polygon label anchors, country placement and Turkish hydro labels
  sources.js      catalogue of every external dataset and its role
src/components/
  MapView.jsx         canvas choropleth, SVG microstate markers, map controls
  SourcesPanel.jsx    source cards with live vintages and indicator codes
  TrendChart.jsx      Recharts composite/pillar trajectory with tooltip (lazy)
  PillarScatter.jsx   Recharts economic-vs-governance scatter (lazy)
  ProfitCurve.jsx     Recharts duty sensitivity curve (lazy)
  CompareCharts.jsx   Recharts radar + trade bars for comparison (lazy)
  ReportTrajectory.jsx print-safe vector risk trajectory
public/data/
  countries.json  latest values, pillar scores, trajectory, confidence  (230 kB)
  history/<ISO3>  ten-year series per indicator, fetched only when a country
                  is opened
  world.geo.json  country geometry, kept out of the JS bundle
```

A scheduled Action rebuilds the datasets every morning, runs `verify.mjs`,
commits **only if something actually changed**, and redeploys. `verify.mjs` is
the interesting half: it checks that at least 150 countries scored, that every
score is in range, that no ISO3 code is duplicated, that at least 90% of the map
polygons joined to a record, that coordinates are valid and every scored
country is locatable on the map, and that the indicator definitions in
`meta.json` still match the model. A World Bank outage fails the job instead of
publishing a half-empty map.

The target architecture for the three-product platform (Glo Risk,
Profit AI, Commerce AI on Supabase + Cloudflare, with a TypeScript
modular monolith and a provider-agnostic AI layer) and its phased
roadmap live in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and
[docs/PRODUCT_ROADMAP.md](docs/PRODUCT_ROADMAP.md). The section above
describes the system as built today.

## Interface notes

- Selection, band filter and pillar blend all live in the URL:
  [`?c=TUR&w=70`](https://zeynepdorukk.github.io/Glorisk/?c=TUR&w=70) is a
  shareable view, and so are
  [`?view=findings`](https://zeynepdorukk.github.io/Glorisk/?view=findings) and
  [`?view=sources`](https://zeynepdorukk.github.io/Glorisk/?view=sources) for
  the source library. Dialogs replace rather than push history, so Back leaves
  the site instead of reopening a panel.
- `Ctrl`/`Cmd` + `K` or `/` opens a command palette; prefix matches rank above
  substring matches, so "turk" finds Türkiye before Turkmenistan. The input is
  an ARIA combobox wired to the listbox with `aria-activedescendant`, options
  stay out of the tab order, and a polite live region announces the match count
  and empty state.
- The choropleth sits on Esri's dark-gray canvas basemap with place labels in a **pane above
  the fill**, so country names stay readable at 75% opacity. Microstate markers
  use a separate SVG renderer in their own pane so they stay clickable above
  the canvas without blocking polygon hover.
- Map hover shows score, rank and band on the same two-line tooltip for both
  polygons and microstate markers; clicking a marker selects the country and
  flies to its coordinates.
- The GeoJSON layer is created once and restyled in place. Re-mounting 180
  polygons on every hover, as the first version did, is why it used to stutter.
- Recharts lives behind React.lazy/Suspense boundaries, so the initial map
  bundle stays small and the shared chart engine loads only when a chart appears.
  The country panel, search palette, findings, method/sources, simulator,
  comparison and investment report are also lazy chunks with lightweight
  loading states; the entry bundle is ~647 kB (~211 kB gzip) instead of 761 kB
  (~242 kB gzip), and nothing beyond the map shell is fetched on first paint.
- One layout is mounted at a time, chosen by a media query rather than by
  `hidden lg:block` — otherwise both the desktop panel and the mobile sheet exist
  in the DOM, fetch the same data twice, and hand screen readers two copies of
  every heading.

<img src="docs/screenshot-mobile.png" alt="The mobile layout" width="300" />

## Development

```bash
npm install
npm run dev         # Vite dev server
npm test            # unit tests for the scoring model
npm run lint
npm run build

npm run etl         # rebuild public/data from the World Bank API (~3 min)
npm run etl:hts     # rebuild the US HTS tariff dataset
npm run etl:eu      # rebuild the EU Combined Nomenclature dataset
npm run etl:outlook # rebuild the IMF WEO outlook (~10 s)
npm run etl:trade   # rebuild UN Comtrade goods trade (~10 min, rate-limited public API, cached)
npm run etl:verify  # sanity check every generated dataset
npm run icons       # regenerate favicon.ico and the PNG icons from the logo
```

The tests cover the parts where a silent mistake would be invisible on screen:
percentile placement against a skewed reference, ties resolving to the middle of
a flat stretch rather than to the end of the scale, coverage arithmetic when
indicators are missing, quantile interpolation for the band cut-offs, and the
rank correlation used for validation — where conflict deaths are mostly zero, so
ties dominate and a naive formula would be wrong.

## Brand

Three nested geometric layers — reach, exposure, and the flagged core — in three
colours that carry through the interface.

| | Hex | Used for |
| --- | --- | --- |
| Sky | `#0EA5E9` | Outer layer, economic pillar, links |
| Violet | `#7C3AED` | Middle layer, governance pillar |
| Amber | `#F59E0B` | Core, limited-data flags, warnings |

`public/logo.svg` is the source; `npm run icons` renders `favicon.ico` (16-64),
`icon-192.png`, `icon-512.png` and `apple-touch-icon.png` from it. Icons at 32px
and below drop the middle layer, which turns to mush at that size, and the touch
icon ships on the dark tile because iOS ignores transparency. The wordmark comes
in two files rather than one adaptive file, because GitHub strips `<style>` from
proxied SVGs and a media query would leave the text invisible on one theme.

## Limitations

This is an open-data project, not an investment or travel advisory.

Governance indicators are published once a year and lag reality — the WGI figures
for a country at war can look surprisingly unremarkable. Macro statistics get
revised. Percentile ranks are robust but ordinal: they say a country is in the
worst 5% for inflation, not by how much, so the panel keeps the raw value and its
year next to every score. And averaging the two pillars is fully compensatory —
strong institutions offset a failing economy in the arithmetic, which is the main
reason the components stay visible rather than hidden behind one number.

A live news layer was built on GDELT and then removed. The API refuses shared
addresses, so the scheduled harvest returned almost nothing; it omits CORS headers
on throttled responses, so the in-browser fallback failed opaquely; and its
topical queries returned articles about other countries entirely — Argentina's
panel once listed a concert in Chile. Headlines that look plausible but belong
somewhere else are worse next to a risk score than no headlines at all. What
replaced it is the *In context* block: rank within region, rank within income
group, and the three closest scores worldwide, all derived from data that is
always there.

## Sources

- [World Bank Open Data](https://data.worldbank.org) — macro-economic indicators
- [Worldwide Governance Indicators](https://www.worldbank.org/en/publication/worldwide-governance-indicators) — governance scores, regions, income groups
- [IMF World Economic Outlook](https://www.imf.org/en/Publications/WEO) (via the [IMF DataMapper API](https://www.imf.org/external/datamapper/api/v1)) — estimates and projections, context only, never part of the score
- [UN Comtrade](https://comtradeplus.un.org/) (public preview API) — annual bilateral merchandise trade, goods, current USD; latest available year per reporter
- [USITC Harmonized Tariff Schedule](https://hts.usitc.gov/) — US tariff lines
- [EUR-Lex — Commission Implementing Regulation (EU) 2025/1926](https://eur-lex.europa.eu/eli/reg_impl/2025/1926/oj) — EU Combined Nomenclature 2026 conventional duties; [Access2Markets / TARIC](https://trade.ec.europa.eu/access-to-markets/en/home) for verification
- [V-Dem](https://ourworldindata.org/grapher/rule-of-law-index) and [UCDP](https://ourworldindata.org/grapher/death-rate-in-armed-conflicts), via Our World in Data — external validation only, never part of the score
- Basemap tiles © [Esri](https://www.esri.com) — Esri, HERE, Garmin, OpenStreetMap contributors, and the GIS User Community

## Literature

- Kaufmann, D., Kraay, A. & Mastruzzi, M. (2010). [The Worldwide Governance Indicators: Methodology and Analytical Issues](https://doi.org/10.1596/1813-9450-5430). *World Bank Policy Research Working Paper 5430.* — how the governance inputs are constructed.
- Langbein, L. & Knack, S. (2010). [The Worldwide Governance Indicators: Six, One, or None?](https://doi.org/10.1080/00220380902952399) *Journal of Development Studies* 46(2), 350–370. — the six measures are not empirically distinct; the redundancy diagnostic here reproduces it at r 0.82.
- Thomas, M. A. (2010). [What Do the Worldwide Governance Indicators Measure?](https://doi.org/10.1057/ejdr.2009.32) *The European Journal of Development Research* 22(1), 31–54. — construct validity; the external checks are the response.
- Oman, C. & Arndt, C. (2006). [Uses and Abuses of Governance Indicators](https://doi.org/10.1787/9789264026865-en). *OECD Development Centre Studies.* — perception bias and comparability over time.
- OECD & Joint Research Centre (2008). [Handbook on Constructing Composite Indicators](https://doi.org/10.1787/9789264043466-en). — normalisation, equal weighting, and publishing a sensitivity analysis.

---

A project by **Zeynep Doruk**, International Relations student.
