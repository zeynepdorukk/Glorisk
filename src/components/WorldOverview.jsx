import { useMemo, useState } from 'react';
import { BarChart3, Calculator, FileText } from 'lucide-react';

import { formatDecimal } from '../lib/format.js';
import { Button } from './ui/button.jsx';
import { RISK_BANDS, bandFor } from '../lib/riskModel.js';
import { useI18n } from '../i18n.jsx';

function Distribution({ distribution, scoredCount, bandFilter, onSelectBand, bandLabel, copy }) {
  return (
    <>
      <div className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        {distribution.map(({ band, count }) => (
          <span
            key={band.id}
            className="block h-full"
            style={{ width: `${(count / scoredCount) * 100}%`, backgroundColor: band.color }}
          />
        ))}
      </div>
      <div className="mt-2 grid grid-cols-5 gap-1" role="group" aria-label={copy.overview.distribution}>
        {distribution.map(({ band, count }) => {
          const active = bandFilter === band.id;
          const share = Math.round((count / scoredCount) * 100);
          return (
            <button
              key={band.id}
              type="button"
              aria-pressed={active}
              aria-label={`${bandLabel(band)} · ${count} (${share}%)`}
              onClick={() => onSelectBand?.(active ? 'all' : band.id)}
              title={`${bandLabel(band)} · ${count} (${share}%)`}
              className={`flex min-w-0 flex-col gap-1 rounded-md px-1 pb-1 pt-0.5 text-left transition ${
                active ? 'bg-muted' : 'hover:bg-muted/50'
              }`}
            >
              <span className="block h-0.5 w-full rounded-full" style={{ backgroundColor: band.color }} />
              <span className="truncate text-[9px] leading-none text-muted-foreground">{copy.legend.shortBands[band.id]}</span>
              <span className="font-mono text-[11px] leading-none text-foreground/85">{count}</span>
            </button>
          );
        })}
      </div>
    </>
  );
}

function Stat({ label, value, suffix, compact = false }) {
  return (
    <div className={`min-w-0 border-t border-border ${compact ? 'pt-2' : 'pt-2.5'}`}>
      <span className="block truncate text-[9px] font-medium uppercase tracking-wider text-muted-foreground">{label}</span>
      <span className={`mt-1 block font-mono leading-none text-foreground ${compact ? 'text-sm' : 'text-lg'}`}>
        {value}
        {suffix && <span className="text-[10px] text-muted-foreground">{suffix}</span>}
      </span>
    </div>
  );
}

/**
 * Landing view for the wide desktop layout when no country is selected:
 * distribution, regional averages, weight-sensitive ranks and the fastest
 * movers of the active map layer, all clickable/selectable.
 */
export default function WorldOverview({
  countries,
  thresholds,
  metric = 'composite',
  bandFilter = 'all',
  onSelectCountry,
  onSelectBand,
  onOpenMethod,
  onOpenMarket,
  onOpenSimulator,
  onOpenReport,
  compact = false,
}) {
  const { copy, countryName, regionLabel, bandLabel, locale } = useI18n();
  const [moverMode, setMoverMode] = useState('rising');

  const scored = useMemo(() => countries.filter((country) => country.score !== null), [countries]);
  const median = useMemo(() => {
    if (scored.length === 0) return null;
    const values = scored.map((country) => country.score).sort((a, b) => a - b);
    const middle = Math.floor(values.length / 2);
    return values.length % 2 === 0 ? (values[middle - 1] + values[middle]) / 2 : values[middle];
  }, [scored]);

  const topBand = RISK_BANDS[RISK_BANDS.length - 1];
  const topFifthCount = useMemo(() => scored.filter((country) => country.band?.id === topBand.id).length, [scored, topBand.id]);

  const distribution = useMemo(
    () =>
      RISK_BANDS.map((band) => ({
        band,
        count: scored.filter((country) => country.band?.id === band.id).length,
      })),
    [scored],
  );

  const regions = useMemo(() => {
    const map = new Map();
    for (const country of scored) {
      if (!country.region) continue;
      const current = map.get(country.region) ?? { region: country.region, sum: 0, count: 0 };
      current.sum += country.score;
      current.count += 1;
      map.set(country.region, current);
    }
    return [...map.values()]
      .map((entry) => {
        const average = entry.sum / entry.count;
        return { region: entry.region, count: entry.count, average, band: bandFor(average, thresholds) };
      })
      .sort((a, b) => b.average - a.average);
  }, [scored, thresholds]);

  const movers = useMemo(
    () =>
      scored
        .map((country) => {
          const trajectory = country.trajectory;
          if (!trajectory || trajectory.length < 2) return null;
          return {
            country,
            fromYear: trajectory[0][0],
            delta: trajectory[trajectory.length - 1][1] - trajectory[0][1],
          };
        })
        .filter(Boolean),
    [scored],
  );
  const rising = useMemo(() => movers.filter((entry) => entry.delta > 0).sort((a, b) => b.delta - a.delta).slice(0, 5), [movers]);
  const improving = useMemo(() => movers.filter((entry) => entry.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, 5), [movers]);
  const moverList = moverMode === 'rising' ? rising : improving;

  if (compact) {
    return (
      <section className="border-b border-border px-4 py-3" aria-label={copy.overview.title}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.overview.title}</h3>
          {onOpenMethod && (
            <button
              type="button"
              onClick={onOpenMethod}
              className="text-[10px] text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground"
            >
              {copy.overview.method}
            </button>
          )}
        </div>
        {scored.length === 0 ? (
          <p className="mt-2 text-[11px] text-muted-foreground">{copy.overview.empty}</p>
        ) : (
          <>
            <div className="mt-2 grid grid-cols-3 gap-2">
              <Stat compact label={copy.overview.countries} value={scored.length} suffix={`/${countries.length}`} />
              <Stat compact label={copy.overview.median} value={median === null ? '—' : formatDecimal(median, locale, 1)} suffix="/100" />
              <Stat compact label={copy.overview.topFifth} value={topFifthCount} />
            </div>
            <Distribution
              distribution={distribution}
              scoredCount={scored.length}
              bandFilter={bandFilter}
              onSelectBand={onSelectBand}
              bandLabel={bandLabel}
              copy={copy}
            />
            {onOpenMarket && (
              <Button onClick={onOpenMarket} className="mt-3 w-full gap-2">
                <BarChart3 className="size-4" aria-hidden="true" />
                {copy.overview.heroMarket}
              </Button>
            )}
          </>
        )}
      </section>
    );
  }

  return (
    <aside className="flex h-full flex-col bg-background" aria-label={copy.overview.title}>
      <header className="border-b border-border px-5 py-5">
        <p className="text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground">{copy.overview.heroEyebrow}</p>
        <h2 className="mt-2 text-lg font-semibold leading-snug tracking-tight text-foreground">{copy.overview.heroTitle}</h2>
        <p className="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">{copy.overview.heroSub}</p>
        <div className="mt-4 space-y-2">
          {onOpenMarket && (
            <Button onClick={onOpenMarket} className="w-full gap-2">
              <BarChart3 className="size-4" aria-hidden="true" />
              {copy.overview.heroMarket}
            </Button>
          )}
          <div className="grid grid-cols-2 gap-2">
            {onOpenSimulator && (
              <Button variant="outline" onClick={onOpenSimulator} className="gap-1.5 border-border bg-transparent hover:bg-muted/40 dark:bg-transparent dark:hover:bg-muted/40">
                <Calculator className="size-3.5" aria-hidden="true" />
                {copy.overview.heroSimulator}
              </Button>
            )}
            {onOpenReport && (
              <Button variant="outline" onClick={onOpenReport} className="gap-1.5 border-border bg-transparent hover:bg-muted/40 dark:bg-transparent dark:hover:bg-muted/40">
                <FileText className="size-3.5" aria-hidden="true" />
                {copy.overview.heroReport}
              </Button>
            )}
          </div>
        </div>
        <div className="mt-5">
          <h3 className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.overview.stepsTitle}</h3>
          <ol className="mt-2 space-y-1.5">
            {copy.overview.steps.map((step, index) => (
              <li key={step} className="flex items-baseline gap-2.5 text-[12px] leading-snug text-foreground/85">
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">0{index + 1}</span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        </div>
        <p className="mt-4 text-[10px] leading-snug text-muted-foreground">
          {copy.overview.subtitle(copy.overview.layers[metric] ?? metric)}
        </p>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {scored.length === 0 ? (
          <p className="p-4 text-[12px] text-muted-foreground">{copy.overview.empty}</p>
        ) : (
          <>
            <section className="border-b border-border px-5 py-4">
              <div className="grid grid-cols-3 gap-3">
                <Stat label={copy.overview.countries} value={scored.length} suffix={`/${countries.length}`} />
                <Stat label={copy.overview.median} value={median === null ? '—' : formatDecimal(median, locale, 1)} suffix="/100" />
                <Stat label={copy.overview.topFifth} value={topFifthCount} />
              </div>
            </section>

            <section className="border-b border-border px-5 py-4">
              <h3 className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.overview.distribution}</h3>
              <Distribution
                distribution={distribution}
                scoredCount={scored.length}
                bandFilter={bandFilter}
                onSelectBand={onSelectBand}
                bandLabel={bandLabel}
                copy={copy}
              />
            </section>

            <section className="border-b border-border px-5 py-4">
              <h3 className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.overview.regions}</h3>
              <ul className="mt-2.5 space-y-2">
                {regions.map((entry) => (
                  <li key={entry.region}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 flex-1 truncate text-[11px] text-foreground/85">{regionLabel(entry.region)}</span>
                      <span className="font-mono text-[11px] text-foreground/80">{formatDecimal(entry.average, locale, 1)}</span>
                    </div>
                    <span className="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
                      <span
                        className="block h-full rounded-full"
                        style={{ width: `${Math.max(2, Math.min(100, entry.average))}%`, backgroundColor: entry.band?.color ?? '#71717a' }}
                      />
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            {metric === 'composite' && (
              <section className="border-b border-border px-5 py-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.overview.movers}</h3>
                  <div role="group" aria-label={copy.overview.movers} className="inline-flex rounded-md border border-border p-0.5">
                    {['rising', 'improving'].map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={moverMode === mode}
                        onClick={() => setMoverMode(mode)}
                        className={`rounded px-1.5 py-0.5 text-[9px] font-medium transition ${
                          moverMode === mode ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        {copy.overview[mode]}
                      </button>
                    ))}
                  </div>
                </div>
                {moverList.length === 0 ? (
                  <p className="mt-2 text-[11px] text-muted-foreground">—</p>
                ) : (
                  <ul className="mt-2 space-y-0.5">
                    {moverList.map(({ country, delta, fromYear }) => (
                      <li key={country.id}>
                        <button
                          type="button"
                          onClick={() => onSelectCountry?.(country.id)}
                          aria-label={copy.overview.selectCountry(countryName(country))}
                          className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition hover:bg-muted/40"
                        >
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: country.band?.color ?? '#71717a' }}
                          />
                          <span className="min-w-0 flex-1 truncate text-[12px] text-foreground/90">{countryName(country)}</span>
                          <span className="shrink-0 text-[9px] text-muted-foreground">{copy.overview.since(fromYear)}</span>
                          <span className={`w-16 shrink-0 text-right font-mono text-[10px] ${delta > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                            {delta > 0 ? '+' : ''}
                            {formatDecimal(delta, locale, 1)} {copy.country.points}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            <div className="px-4 py-4">
              <button
                type="button"
                onClick={onOpenMethod}
                className="text-[11px] text-muted-foreground underline decoration-border underline-offset-4 transition hover:text-foreground"
              >
                {copy.overview.method} ↗
              </button>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
