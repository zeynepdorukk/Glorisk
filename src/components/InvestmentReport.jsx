import { useMemo, useState } from 'react';
import { Printer, X } from 'lucide-react';

import {
  DEFAULT_INPUTS,
  ENTRY_MODES,
  MAX_TARIFF,
  compareScenarios,
  computeProfit,
  tariffSensitivity,
} from '../lib/profitModel.js';
import { ECONOMIC_INDICATORS, GOVERNANCE_INDICATORS, GRADE_BY_BAND } from '../lib/riskModel.js';
import { SOURCE_CATALOG } from '../lib/sources.js';
import { formatDate, formatDecimal, formatPercentPoints, formatValue } from '../lib/format.js';
import { isEuMemberId } from '../lib/tariffRegimes.js';
import { useI18n } from '../i18n.jsx';
import HsCodePicker from './HsCodePicker.jsx';
import ReportTrajectory from './ReportTrajectory.jsx';
import { ReportContextSources, ReportOutlookTrade } from './ReportContext.jsx';
import { Button } from './ui/button.jsx';
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle } from './ui/dialog.jsx';
import { Input } from './ui/input.jsx';
import { Label } from './ui/label.jsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select.jsx';
import { Slider } from './ui/slider.jsx';

const PAPER = 'mx-auto w-full max-w-3xl bg-white text-neutral-900 print:max-w-none';

function Section({ number, title, children }) {
  return (
    <section className="border-t border-neutral-200 px-6 py-5 sm:px-8 sm:py-6 print:break-inside-avoid">
      <h2 className="flex items-baseline gap-2 text-[11px] font-semibold uppercase tracking-[0.15em] text-neutral-900">
        <span className="font-mono tracking-normal text-neutral-400">{number}</span>
        {title}
      </h2>
      <div className="mt-4 space-y-3 text-[13px] leading-relaxed text-neutral-700">{children}</div>
    </section>
  );
}

function Figure({ label, value, sub, tone = 'text-neutral-900' }) {
  return (
    <div className="border-t border-neutral-200 pt-2">
      <span className="block text-[10px] font-medium uppercase tracking-wider text-neutral-500">{label}</span>
      <span className={`mt-1 block font-mono text-xl leading-tight tracking-tight ${tone}`}>{value}</span>
      {sub && <span className="mt-0.5 block text-[10px] text-neutral-500">{sub}</span>}
    </div>
  );
}

function IndicatorTable({ title, definitions, pillar }) {
  const { indicator, copy, locale } = useI18n();
  const maxAbs = 100;
  return (
    <div>
      <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-neutral-700">{title}</h4>
      <table className="w-full text-left text-[12px]">
        <thead>
          <tr className="border-b border-neutral-200 text-[10px] uppercase tracking-wider text-neutral-500">
            <th className="py-1 font-medium">{copy.report.indicatorColumn}</th>
            <th className="py-1 text-right font-medium">{copy.report.valueColumn}</th>
            <th className="py-1 text-right font-medium">{copy.report.scoreColumn}</th>
          </tr>
        </thead>
        <tbody>
          {definitions.map((definition) => {
            const text = indicator(definition);
            const component = pillar?.components?.[definition.key];
            const score = component?.score ?? null;
            return (
              <tr key={definition.key} className="border-b border-neutral-100">
                <td className="py-1.5 pr-2 text-neutral-700">{text.label}</td>
                <td className="py-1.5 text-right font-mono text-neutral-600">
                  {component?.value === undefined || component?.value === null
                    ? '—'
                    : `${formatValue(component.value, text.unit, locale)} · ${component.year ?? ''}`}
                </td>
                <td className="py-1.5 text-right">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-1 w-14 overflow-hidden rounded-full bg-neutral-200">
                      <span
                        className="block h-full rounded-full bg-neutral-700"
                        style={{ width: `${score === null ? 0 : (score / maxAbs) * 100}%` }}
                      />
                    </span>
                    <span className="w-6 font-mono text-neutral-700">{score === null ? '—' : Math.round(score)}</span>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * A printable cross-border investment report assembled from the published
 * risk dataset and the simulator's unit economics.
 *
 * The rule carried over from the rest of the project: every line is either
 * computed from data the project actually has, or an explicit, attributed gap
 * - never a plausible-looking placeholder.
 */
export default function InvestmentReport({ open, countries = [], selectedId = null, generatedAt, meta = null, onClose }) {
  const { copy, countryName, bandLabel, confidence: confidenceText, indicator, regionLabel, locale } = useI18n();

  const firstId = countries[0]?.id ?? '';
  const [origin, setOrigin] = useState(countries.some((country) => country.id === 'TUR') ? 'TUR' : firstId);
  const [sector, setSector] = useState('');
  const [entryMode, setEntryMode] = useState(ENTRY_MODES[0].id);
  const [hsLine, setHsLine] = useState(null);
  const [form, setForm] = useState({ ...DEFAULT_INPUTS });

  const target = useMemo(
    () => countries.find((country) => country.id === selectedId) ?? countries.find((country) => country.id === 'USA') ?? countries[0],
    [countries, selectedId],
  );
  const targetIsEu = isEuMemberId(target?.id);
  const defaultRegime = targetIsEu ? 'eu' : 'us';
  const [regimeOverride, setRegimeOverride] = useState(null);
  const regime = regimeOverride && regimeOverride.targetIsEu === targetIsEu ? regimeOverride.regime : defaultRegime;
  const activeHsLine = hsLine && (hsLine.regime ?? 'us') === regime ? hsLine : null;
  const originCountry = countries.find((country) => country.id === origin);
  const result = useMemo(() => computeProfit(form), [form]);
  const bars = useMemo(() => tariffSensitivity(form), [form]);
  const scenario = useMemo(
    () =>
      compareScenarios(form, {
        best: { tariff: 0 },
        base: {},
        worst: { tariff: 1 },
      }),
    [form],
  );

  if (!open || !target) return null;

  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const countryItems = countries.map((country) => ({ value: country.id, label: countryName(country) }));
  const duty = Number(form.tariff || 0) * 100;
  const dutyText = formatPercentPoints(duty, locale);
  const targetName = countryName(target);
  const onHsChange = (line) => {
    setHsLine(line);
    const rate = line?.parsed?.adValorem;
    // The model caps duty at 100%; a line above that is shown in the picker
    // but never silently clamped into the slider and arithmetic.
    if (rate !== null && rate !== undefined && rate <= MAX_TARIFF) {
      setForm((previous) => ({ ...previous, tariff: rate }));
    }
  };
  const hsApplied =
    Boolean(activeHsLine) && activeHsLine.parsed.adValorem !== null && activeHsLine.parsed.adValorem !== undefined &&
    Math.abs(Number(form.tariff) - activeHsLine.parsed.adValorem) < 1e-9;
  const onRegimeChange = (nextRegime) => {
    setRegimeOverride({ targetIsEu, regime: nextRegime });
    setHsLine(null);
  };
  const closeReport = () => {
    setHsLine(null);
    onClose();
  };
  const originName = originCountry ? countryName(originCountry) : '';
  const sectorName = sector.trim() || copy.report.noSector;
  const confidence = confidenceText(target.confidence);
  const governanceComponent = (key) => target.governance?.components?.[key];
  const weakest = [
    ...GOVERNANCE_INDICATORS.map((definition) => ({ definition, score: target.governance?.components?.[definition.key]?.score ?? null })),
    ...ECONOMIC_INDICATORS.map((definition) => ({ definition, score: target.economic?.components?.[definition.key]?.score ?? null })),
  ]
    .filter((item) => item.score !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  const grade = target.band ? GRADE_BY_BAND[target.band.id] : null;
  const regionScores = countries
    .filter((country) => country.id !== target.id && country.region === target.region && country.score !== null)
    .map((country) => country.score)
    .sort((a, b) => a - b);
  const peerMedian = regionScores.length === 0
    ? null
    : regionScores.length % 2 === 1
      ? regionScores[(regionScores.length - 1) / 2]
      : (regionScores[regionScores.length / 2 - 1] + regionScores[regionScores.length / 2]) / 2;
  const peerDelta = target.score !== null && peerMedian !== null ? target.score - peerMedian : null;

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) closeReport(); }}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[92vh] w-full max-w-[calc(100%-1.5rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl print:static print:block print:h-auto print:max-h-none print:w-auto print:max-w-none print:translate-x-0 print:translate-y-0 print:overflow-visible print:rounded-none print:border-0 print:bg-white print:p-0 print:shadow-none"
      >
        <DialogHeader className="flex flex-col gap-3 border-b border-border px-5 py-3 print:hidden">
          <div className="flex items-center justify-between gap-2">
            <DialogTitle className="text-base font-semibold">{copy.report.title}</DialogTitle>
            <DialogClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={copy.report.close}
                  className="-mr-1 text-muted-foreground hover:text-foreground"
                />
              }
            >
              <X />
            </DialogClose>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
            <Select value={origin} onValueChange={setOrigin} items={countryItems}>
              <SelectTrigger className="w-full sm:w-40" aria-label={copy.report.origin}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {countryItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              type="text"
              value={sector}
              onChange={(event) => setSector(event.target.value)}
              placeholder={copy.report.sectorLabel}
              aria-label={copy.report.sectorLabel}
              className="w-full sm:w-40"
            />
            <div className="flex items-center gap-2">
              <Label htmlFor="report-duty" className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.report.duty}</Label>
              <Slider
                id="report-duty"
                value={[duty]}
                onValueChange={(next) => setForm((previous) => ({ ...previous, tariff: (Array.isArray(next) ? next[0] : next) / 100 }))}
                min={0}
                max={100}
                step={0.1}
                aria-label={copy.report.duty}
                aria-valuetext={`${dutyText}%`}
                className="w-20"
              />
              <span className="w-9 text-right font-mono text-xs text-foreground/80">{dutyText}%</span>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => window.print()}
              title={copy.report.printHint}
              className="w-full border-border bg-transparent hover:bg-muted/40 dark:bg-transparent dark:hover:bg-muted/40 sm:ml-auto sm:w-auto"
            >
              <Printer className="size-3.5" /> {copy.report.print}
            </Button>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto bg-neutral-950/60 p-4 print:block print:overflow-visible print:bg-white print:p-0 sm:p-6">
          <article id="report-paper" className={PAPER}>
            {/* Cover */}
            <header className="border-b border-neutral-900 px-6 pb-5 pt-6 sm:px-8 sm:pb-6 sm:pt-7">
              <div className="flex items-center justify-between gap-4 text-[10px] font-medium uppercase tracking-[0.15em] text-neutral-500">
                <span lang="en" className="font-semibold tracking-[0.18em] text-neutral-900">Glorisk</span>
                <span className="hidden sm:block">{copy.report.subtitle}</span>
              </div>
              <h1 className="mt-6 max-w-xl text-3xl font-semibold leading-tight tracking-tight text-neutral-900">
                {copy.report.assessment(targetName)}
              </h1>
              <p className="mt-2 text-sm text-neutral-600">{copy.report.prepared(originName, sectorName)}</p>
              <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-neutral-200 pt-3 text-[10px] uppercase tracking-[0.14em] text-neutral-500">
                <span>{copy.report.confidential}</span>
                <span>{formatDate(generatedAt ?? new Date().toISOString(), locale)}</span>
              </div>
            </header>

            {/* 01 Executive summary */}
            <Section number="01" title={copy.report.sections.summary}>
              <div className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
                <Figure label={copy.report.compositeRisk} value={target.score === null ? '—' : `${Math.round(target.score)}/100`} sub={target.band ? bandLabel(target.band) : undefined} />
                <Figure label={copy.report.rankLabel} value={target.rank ? copy.report.rankValue(target.rank, countries.filter((country) => country.score !== null).length) : '—'} />
                <Figure
                  label={copy.report.pretaxProfit}
                  value={money.format(result.pretaxProfit)}
                  tone={result.pretaxProfit >= 0 ? 'text-emerald-700' : 'text-rose-700'}
                />
                <Figure label={copy.report.margin} value={result.margin === null ? '—' : percent.format(result.margin)} />
              </div>
              <p>
                {target.score !== null && grade && target.band && (
                  <>
                    <strong className="font-semibold text-neutral-900">{copy.report.verdict(targetName, bandLabel(target.band), grade)}</strong>{' '}
                  </>
                )}
                {target.score !== null ? copy.report.execRisk(targetName, Math.round(target.score), target.band ? bandLabel(target.band) : '', target.rank, countries.filter((country) => country.score !== null).length) : copy.report.execNoRisk(targetName)}
              </p>
              {peerDelta !== null && (
                <p>{copy.report.peerLine(`${peerDelta > 0 ? '+' : ''}${formatDecimal(peerDelta, locale, 1)}`, regionLabel(target.region))}</p>
              )}
              <p>{copy.report.execFinance(dutyText, money.format(result.pretaxProfit), money.format(result.annualRevenue), result.margin === null ? '—' : percent.format(result.margin))}</p>
              <p className="text-[11px] text-neutral-500">{copy.report.execNote}</p>
              <p className="text-[11px] text-neutral-500">
                {copy.report.trustLine(
                  SOURCE_CATALOG.length,
                  meta?.countryCount ?? countries.filter((country) => country.score !== null).length,
                  meta?.yearRange ? `${meta.yearRange[0]}–${meta.yearRange[1]}` : '—',
                  formatDate(generatedAt ?? new Date().toISOString(), locale),
                )}
              </p>
            </Section>

            {/* 02 Trade & diplomacy */}
            <Section number="02" title={copy.report.sections.trade}>
              <ReportOutlookTrade
                originCountry={originCountry}
                targetCountry={target}
                originName={originName}
                targetName={targetName}
              />
            </Section>

            {/* 03 Tariffs, tax, regulation */}
            <Section number="03" title={copy.report.sections.tariffs}>
              <p>
                {copy.report.dutyUsed}: <strong className="font-mono font-medium">{dutyText}%</strong>. {copy.report.dutyUsedNote}
              </p>
              <div className="grid grid-cols-2 gap-4">
                <Figure
                  label={copy.report.regulatoryQuality}
                  value={governanceComponent('regulation')?.score === undefined || governanceComponent('regulation')?.score === null ? '—' : `${Math.round(governanceComponent('regulation').score)}/100`}
                  sub={copy.report.riskScaleNote}
                />
                <Figure
                  label={copy.report.ruleOfLaw}
                  value={governanceComponent('ruleOfLaw')?.score === undefined || governanceComponent('ruleOfLaw')?.score === null ? '—' : `${Math.round(governanceComponent('ruleOfLaw').score)}/100`}
                  sub={copy.report.riskScaleNote}
                />
              </div>
              <p className="border-l-2 border-amber-500 pl-3 text-[12px] text-neutral-700">
                {copy.report.tariffGap}
              </p>
              <HsCodePicker
                id="report-hs"
                value={activeHsLine}
                onChange={onHsChange}
                applied={hsApplied}
                regime={regime}
                onRegimeChange={onRegimeChange}
                originIso2={originCountry?.iso2 ?? ''}
                destinationIso2={targetIsEu ? target.iso2 ?? '' : ''}
                variant="light"
              />
              <p className="text-[11px] leading-relaxed text-neutral-500">{regime === 'eu' ? copy.report.euRateNote : copy.report.htsNote}</p>
            </Section>

            {/* 04 Sector-specific risk */}
            <Section number="04" title={copy.report.sections.sector}>
              <p>{copy.report.coverageLine(
                Math.round((target.economic?.coverage ?? 0) * 100),
                Math.round((target.governance?.coverage ?? 0) * 100),
                confidence[0],
              )}</p>
              <ReportTrajectory
                points={target.trajectory}
                label={copy.report.trajectory(
                  target.trajectory?.[0]?.[0] ?? '',
                  target.trajectory?.[target.trajectory.length - 1]?.[0] ?? '',
                )}
              />
              <IndicatorTable title={copy.country.economic} definitions={ECONOMIC_INDICATORS} pillar={target.economic} />
              <IndicatorTable title={copy.country.governance} definitions={GOVERNANCE_INDICATORS} pillar={target.governance} />
              {weakest.length > 0 && <p>{copy.report.weakest(weakest.map((item) => indicator(item.definition).label).join(', '))}</p>}
              <p className="text-[11px] leading-relaxed text-neutral-500">{copy.report.sectorSource}</p>
            </Section>

            {/* 05 Financial projections */}
            <Section number="05" title={copy.report.sections.financials}>
              <table className="w-full text-[12px]">
                <tbody>
                  {[
                    ['revenue', money.format(result.annualRevenue)],
                    ['landed', money.format(result.annualLandedCost)],
                    ['operating', money.format(result.inputs.annualOperating)],
                    ['profit', money.format(result.pretaxProfit)],
                    ['margin', result.margin === null ? '—' : percent.format(result.margin)],
                    ['investment', money.format(result.inputs.investment)],
                    ['roi', result.roi === null ? '—' : percent.format(result.roi)],
                    ['payback', result.paybackYears === null ? '—' : copy.report.years(formatDecimal(result.paybackYears, locale, 1))],
                    ['breakEven', result.breakEvenUnits === null ? copy.report.notAvailable : copy.report.units(result.breakEvenUnits)],
                  ].map(([key, value]) => (
                    <tr key={key} className="border-b border-neutral-100">
                      <th className="py-1.5 pr-2 text-left font-normal text-neutral-600">{copy.report.financialRows[key]}</th>
                      <td className="py-1.5 text-right font-mono text-neutral-800">{value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div>
                <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-neutral-700">{copy.report.sensitivityTable}</h4>
                <table className="w-full text-[12px]">
                  <tbody>
                    {bars.map((bar) => (
                      <tr key={bar.tariff} className="border-b border-neutral-100">
                        <td className="w-14 py-1.5 font-mono text-neutral-600">{formatPercentPoints(bar.tariff * 100, locale)}%</td>
                        <td className="py-1.5">
                          <span className="block h-1 rounded-full bg-neutral-200">
                            <span
                              className={`block h-full rounded-full ${bar.pretaxProfit >= 0 ? 'bg-emerald-600' : 'bg-rose-600'}`}
                              style={{ width: `${Math.max(2, (Math.abs(bar.pretaxProfit) / Math.max(...bars.map((item) => Math.abs(item.pretaxProfit)), 1)) * 100)}%` }}
                            />
                          </span>
                        </td>
                        <td className="w-24 py-1.5 text-right font-mono text-neutral-800">{money.format(bar.pretaxProfit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>

            {/* 06 Scenarios */}
            <Section number="06" title={copy.report.sections.scenarios}>
              <div className="grid grid-cols-3 gap-4">
                {['best', 'base', 'worst'].map((name) => (
                  <div key={name} className="border-t border-neutral-200 pt-2">
                    <span className="block text-[10px] font-medium uppercase tracking-wider text-neutral-500">{copy.report[name]}</span>
                    <span className="block text-[11px] text-neutral-500">{copy.report.dutyScenario(formatPercentPoints(scenario[name].inputs.tariff * 100, locale))}</span>
                    <span className={`mt-1.5 block font-mono text-sm ${scenario[name].pretaxProfit >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {money.format(scenario[name].pretaxProfit)}
                    </span>
                    <span className="block text-[10px] text-neutral-500">
                      {scenario[name].margin === null ? '—' : percent.format(scenario[name].margin)}
                    </span>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-neutral-500">{copy.report.scenarioNote}</p>
            </Section>

            {/* 07 Entry strategy */}
            <Section number="07" title={copy.report.sections.strategy}>
              <p>{copy.report.entryModel}: <strong className="font-medium text-neutral-900">{copy.simulator.entryModes[entryMode]}</strong></p>
              <fieldset className="flex flex-wrap gap-1.5 print:hidden">
                {ENTRY_MODES.map((mode) => (
                  <label
                    key={mode.id}
                    className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] transition ${
                      entryMode === mode.id ? 'border-neutral-900 text-neutral-900' : 'border-neutral-200 text-neutral-500 hover:text-neutral-700'
                    }`}
                  >
                    <input
                      type="radio"
                      name="report-entry-mode"
                      value={mode.id}
                      checked={entryMode === mode.id}
                      onChange={() => setEntryMode(mode.id)}
                      className="mr-1 accent-neutral-900"
                    />
                    {copy.simulator.entryModes[mode.id]}
                  </label>
                ))}
              </fieldset>
              <div>
                <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-neutral-700">{copy.report.checklist}</h4>
                <ul className="list-disc space-y-0.5 pl-5 text-[12px]">
                  {copy.report.checklistItems.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            </Section>

            {/* 08 Sources & methodology */}
            <Section number="08" title={copy.report.sections.sources}>
              <ul className="list-disc space-y-0.5 pl-5 text-[12px]">
                <li>{copy.report.sourcesData}</li>
                <ReportContextSources />
                <li>{copy.report.sourcesTariffs}</li>
                <li>{copy.report.sourcesModel}</li>
                <li>{copy.report.sourcesValidation}</li>
              </ul>
              <p className="text-[11px] text-neutral-500">{copy.report.generated(formatDate(generatedAt ?? new Date().toISOString(), locale))}</p>
              <p className="border-t border-neutral-200 pt-3 text-[11px] leading-relaxed text-neutral-500">{copy.report.disclaimer}</p>
            </Section>
          </article>
        </div>
      </DialogContent>
    </Dialog>
  );
}
