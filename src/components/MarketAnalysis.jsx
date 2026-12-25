import { useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';

import { DEFAULT_INPUTS, ENTRY_MODES, MAX_TARIFF, computeProfit } from '../lib/profitModel.js';
import { incomeAssessment, priceScenarios } from '../lib/marketAnalysis.js';
import { buildWorkbook } from '../lib/excelReport.js';
import { formatCompactUsd, formatDecimal, formatPercentPoints } from '../lib/format.js';
import { outlookIndicator, outlookLatest, formatOutlookValue } from '../lib/outlook.js';
import { topPartners, worldTrade } from '../lib/tradeFlows.js';
import { GRADE_BY_BAND } from '../lib/riskModel.js';
import { isEuMemberId } from '../lib/tariffRegimes.js';
import { useCountryTrade, useOutlook } from '../lib/useMarketData.js';
import { useI18n } from '../i18n.jsx';
import HsCodePicker from './HsCodePicker.jsx';
import { Button } from './ui/button.jsx';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog.jsx';
import { Input } from './ui/input.jsx';
import { Label } from './ui/label.jsx';
import { RadioGroup, RadioGroupItem } from './ui/radio-group.jsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select.jsx';
import { Slider } from './ui/slider.jsx';

function Field({ id, label, children }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </Label>
      {children}
    </div>
  );
}

function SectionTitle({ children }) {
  return <h3 className="text-[13px] font-semibold text-foreground">{children}</h3>;
}

function StatFigure({ label, value, sub }) {
  return (
    <div className="border-t border-border pt-2.5">
      <span className="block text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{label}</span>
      <span className="mt-1 block font-mono text-lg leading-tight text-foreground">{value}</span>
      {sub && <span className="mt-0.5 block text-[10px] text-muted-foreground">{sub}</span>}
    </div>
  );
}

/**
 * Market analysis for a company entering a target market: the user
 * describes the product, its type and its buyers; Glorisk answers
 * with the market's income level (IMF WEO), its largest regional
 * markets, the suppliers already serving it (UN Comtrade TOTAL
 * imports), and cost-plus price scenarios from the shared profit
 * model. The whole analysis downloads as an Excel workbook.
 */
export default function MarketAnalysis({ open, countries = [], defaultTargetId = null, generatedAt = null, onOpenReport, onClose }) {
  const { copy, countryName, bandLabel, regionLabel, locale } = useI18n();
  const { status: outlookStatus, data: outlook } = useOutlook();

  const firstId = countries[0]?.id ?? '';
  const [origin, setOrigin] = useState(countries.some((country) => country.id === 'TUR') ? 'TUR' : firstId);
  const [target, setTarget] = useState(defaultTargetId ?? (countries.some((country) => country.id === 'USA') ? 'USA' : firstId));
  const [productName, setProductName] = useState('');
  const [productType, setProductType] = useState('');
  const [audience, setAudience] = useState('');
  const [segment, setSegment] = useState('mainstream');
  const [entryMode, setEntryMode] = useState(ENTRY_MODES[0].id);
  const [hsLine, setHsLine] = useState(null);
  const [regimeOverride, setRegimeOverride] = useState(null);
  const [form, setForm] = useState({ ...DEFAULT_INPUTS });

  const { status: tradeStatus, data: trade } = useCountryTrade(target);
  const targetCountry = countries.find((country) => country.id === target);
  const originCountry = countries.find((country) => country.id === origin);
  const targetIsEu = isEuMemberId(target);
  const defaultRegime = targetIsEu ? 'eu' : 'us';
  const regime = regimeOverride && regimeOverride.targetIsEu === targetIsEu ? regimeOverride.regime : defaultRegime;
  const activeHsLine = hsLine && (hsLine.regime ?? 'us') === regime ? hsLine : null;

  const countryItems = [...countries]
    .sort((a, b) => countryName(a).localeCompare(countryName(b), locale))
    .map((country) => ({ value: country.id, label: countryName(country) }));

  // Derived on every render: the outlook lookups are a few hundred
  // short series, cheaper than fighting memo-dependency identity.
  let income = { regionalMedian: null, worldMedian: null, ratioToWorld: null, tier: null };
  let marketFigures = null;
  if (outlook && targetCountry) {
    const latestGdpPerCapita = (iso3) => outlookLatest(outlook, iso3, 'gdpPerCapitaPpp')?.value ?? null;
    const regionCountries = countries.filter((country) => country.region === targetCountry.region);
    income = incomeAssessment(
      latestGdpPerCapita(target),
      regionCountries.map((country) => latestGdpPerCapita(country.id)),
      countries.map((country) => latestGdpPerCapita(country.id)),
    );
    const populationOf = (iso3) => outlookLatest(outlook, iso3, 'population')?.value ?? null;
    const regionalPopulation = regionCountries.reduce((sum, country) => sum + (populationOf(country.id) ?? 0), 0);
    const targetPopulation = populationOf(target);
    marketFigures = {
      gdp: outlookLatest(outlook, target, 'gdp'),
      gdpPerCapita: outlookLatest(outlook, target, 'gdpPerCapitaPpp'),
      population: outlookLatest(outlook, target, 'population'),
      populationSharePct: targetPopulation !== null && regionalPopulation > 0 ? (targetPopulation / regionalPopulation) * 100 : null,
      largestMarkets: regionCountries
        .map((country) => ({ country, gdp: outlookLatest(outlook, country.id, 'gdp')?.value ?? null }))
        .filter((entry) => entry.gdp !== null)
        .sort((a, b) => b.gdp - a.gdp)
        .slice(0, 5),
    };
  }

  const pricing = priceScenarios(form, { ratioToWorld: income.ratioToWorld, segment });

  const competitors =
    tradeStatus === 'ready' && trade
      ? { suppliers: topPartners(trade, 'imports', 6), world: worldTrade(trade) }
      : { suppliers: [], world: null };

  const byId = new Map(countries.map((country) => [country.id, country]));
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const money2 = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });

  const setField = (key) => (event) => setForm((previous) => ({ ...previous, [key]: event.target.value }));
  const duty = Number(form.tariff || 0) * 100;
  const dutyText = formatPercentPoints(duty, locale);

  const onHsChange = (line) => {
    setHsLine(line);
    const rate = line?.parsed?.adValorem;
    if (rate !== null && rate !== undefined && rate <= MAX_TARIFF) {
      setForm((previous) => ({ ...previous, tariff: rate }));
    }
  };
  const hsApplied =
    Boolean(activeHsLine) && activeHsLine.parsed.adValorem !== null && activeHsLine.parsed.adValorem !== undefined &&
    Math.abs(Number(form.tariff) - activeHsLine.parsed.adValorem) < 1e-9;
  const onTargetChange = (nextTarget) => {
    if (isEuMemberId(nextTarget) !== targetIsEu) {
      setRegimeOverride(null);
      setHsLine(null);
    }
    setTarget(nextTarget);
  };
  const onRegimeChange = (nextRegime) => {
    setRegimeOverride({ targetIsEu, regime: nextRegime });
    setHsLine(null);
  };

  const gdpUnit = outlookIndicator(outlook, 'gdp')?.unit;
  const gdpPerCapitaUnit = outlookIndicator(outlook, 'gdpPerCapitaPpp')?.unit;
  const populationUnit = outlookIndicator(outlook, 'population')?.unit;
  const grade = targetCountry?.band ? GRADE_BY_BAND[targetCountry.band.id] : null;
  const regionText = targetCountry ? regionLabel(targetCountry.region) : '';

  const downloadExcel = () => {
    const inputs = computeProfit(form).inputs;
    const shareOf = (value) => (competitors.world?.imports ? (value / competitors.world.imports) * 100 : null);
    const sheets = [
      {
        name: 'Inputs',
        rows: [
          [copy.market.productName, productName || '—'],
          [copy.market.productType, productType || '—'],
          [copy.market.origin, originCountry ? countryName(originCountry) : origin],
          [copy.market.target, targetCountry ? countryName(targetCountry) : target],
          [copy.market.entryModel, copy.simulator.entryModes[entryMode] ?? entryMode],
          [copy.market.audience, audience || '—'],
          [copy.market.segment, copy.market.segments[segment]],
          ['HS', activeHsLine ? `${activeHsLine.code} — ${activeHsLine.description}` : '—'],
          [copy.simulator.tariff, dutyText],
          [copy.simulator.productCost, inputs.productCost],
          [copy.simulator.unitLogistics, inputs.unitLogistics],
          [copy.simulator.annualOperating, inputs.annualOperating],
          [copy.simulator.annualUnits, inputs.annualUnits],
          [copy.simulator.budget, inputs.investment],
        ],
        boldRows: [0],
      },
      {
        name: 'Market & Income',
        rows: [
          [copy.market.marketSection, targetCountry ? countryName(targetCountry) : target, ''],
          [copy.market.gdp, marketFigures?.gdp?.value ?? null, marketFigures?.gdp?.year ?? ''],
          [copy.market.gdpPerCapita, marketFigures?.gdpPerCapita?.value ?? null, marketFigures?.gdpPerCapita?.year ?? ''],
          [copy.market.population, marketFigures?.population?.value ?? null, marketFigures?.population?.year ?? ''],
          [copy.market.regionalMedian, income.regionalMedian],
          [copy.market.worldMedian, income.worldMedian],
          [copy.market.incomeTierLabel, income.tier ? copy.market.incomeTiers[income.tier] : '—'],
          [copy.market.populationShareLabel, marketFigures?.populationSharePct],
          [copy.country.composite, targetCountry?.score ?? null],
          [copy.country.grade, grade ?? '—'],
          [],
          [copy.market.topMarkets, '', ''],
          ...marketFigures.largestMarkets.map((entry) => [countryName(entry.country), entry.gdp]),
        ],
        boldRows: [0, 11],
      },
      {
        name: 'Competitors',
        rows: [
          [copy.market.competitors, trade?.year ?? ''],
          ['Supplier country', 'Share of imports %', 'Imports (USD)'],
          ...competitors.suppliers.map((supplier) => [
            byId.get(supplier.id) ? countryName(byId.get(supplier.id)) : supplier.id,
            shareOf(supplier.value),
            supplier.value,
          ]),
          [],
          [copy.market.competitorNote],
        ],
        boldRows: [0, 1],
      },
      {
        name: 'Pricing & Costs',
        rows: [
          [copy.market.costFloor, pricing.costFloor],
          [copy.simulator.entryUnitCost, computeProfit(form).entryUnitCost],
          [],
          ['Scenario', 'Price (USD)', copy.market.unitProfit, copy.simulator.margin, copy.simulator.pretaxProfit, copy.simulator.breakEven, copy.market.recommended],
          ...pricing.scenarios.map((scenario) => [
            copy.market.segments[scenario.id] ?? scenario.id,
            scenario.price,
            scenario.unitProfit,
            scenario.margin,
            scenario.pretaxProfit,
            scenario.breakEvenUnits,
            scenario.recommended ? 'Yes' : '',
          ]),
        ],
        boldRows: [0, 3],
      },
      {
        name: 'Assumptions & Sources',
        rows: [
          ['Assumptions & sources'],
          [copy.market.pricingNote],
          [copy.market.competitorNote],
          [copy.market.incomeNote(regionText)],
          [copy.simulator.disclaimer],
          [`IMF WEO · ${outlook?.source?.edition ?? ''}`],
          ['UN Comtrade (TOTAL goods, latest year per reporter)'],
          [`https://zeynepdorukk.github.io/Glorisk/ · ${generatedAt ?? ''}`],
        ],
        boldRows: [0],
      },
    ];
    const bytes = buildWorkbook(sheets);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `glorisk-market-analysis-${target.toLowerCase()}.xlsx`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent closeLabel={copy.market.close} className="flex max-h-[92vh] w-full max-w-[calc(100%-1.5rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
        <DialogHeader className="border-b border-border px-5 py-4 pr-12">
          <DialogTitle className="text-lg font-semibold">{copy.market.title}</DialogTitle>
          <p className="text-[12px] text-muted-foreground">{copy.market.subtitle}</p>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
          <div className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            {/* Left: your inputs */}
            <div className="space-y-6">
              <section className="space-y-3">
                <SectionTitle>{copy.market.productSection}</SectionTitle>
                <Field id="market-product-name" label={copy.market.productName}>
                  <Input id="market-product-name" type="text" value={productName} onChange={(event) => setProductName(event.target.value)} placeholder={copy.market.productNamePlaceholder} />
                </Field>
                <Field id="market-product-type" label={copy.market.productType}>
                  <Input id="market-product-type" type="text" value={productType} onChange={(event) => setProductType(event.target.value)} placeholder={copy.market.productTypePlaceholder} />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.market.origin}</Label>
                    <Select value={origin} onValueChange={setOrigin} items={countryItems}>
                      <SelectTrigger className="w-full" aria-label={copy.market.origin}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {countryItems.map((item) => (
                          <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.market.target}</Label>
                    <Select value={target} onValueChange={onTargetChange} items={countryItems}>
                      <SelectTrigger className="w-full" aria-label={copy.market.target}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {countryItems.map((item) => (
                          <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <HsCodePicker
                  id="market-hs"
                  value={activeHsLine}
                  onChange={onHsChange}
                  applied={hsApplied}
                  regime={regime}
                  onRegimeChange={onRegimeChange}
                  originIso2={originCountry?.iso2 ?? ''}
                  destinationIso2={targetIsEu ? targetCountry?.iso2 ?? '' : ''}
                />
                <fieldset>
                  <legend className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.market.entryModel}</legend>
                  <RadioGroup value={entryMode} onValueChange={setEntryMode} className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {ENTRY_MODES.map((mode) => (
                      <Label
                        key={mode.id}
                        htmlFor={`market-entry-${mode.id}`}
                        className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-normal transition ${
                          entryMode === mode.id
                            ? 'border-foreground/40 bg-muted/60 text-foreground'
                            : 'border-border text-muted-foreground hover:border-foreground/20 hover:text-foreground'
                        }`}
                      >
                        <RadioGroupItem id={`market-entry-${mode.id}`} value={mode.id} />
                        {copy.simulator.entryModes[mode.id]}
                      </Label>
                    ))}
                  </RadioGroup>
                </fieldset>
              </section>

              <section className="space-y-3 border-t border-border pt-5">
                <SectionTitle>{copy.market.audienceSection}</SectionTitle>
                <Field id="market-audience" label={copy.market.audience}>
                  <Input id="market-audience" type="text" value={audience} onChange={(event) => setAudience(event.target.value)} placeholder={copy.market.audiencePlaceholder} />
                </Field>
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.market.segment}</Label>
                  <Select value={segment} onValueChange={setSegment} items={Object.entries(copy.market.segments).map(([value, label]) => ({ value, label }))}>
                    <SelectTrigger className="w-full" aria-label={copy.market.segment}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(copy.market.segments).map(([value, label]) => (
                        <SelectItem key={value} value={value}>{label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </section>

              <section className="space-y-3 border-t border-border pt-5">
                <SectionTitle>{copy.market.costsSection}</SectionTitle>
                <div className="grid grid-cols-2 gap-3">
                  <Field id="market-product-cost" label={copy.simulator.productCost}>
                    <Input id="market-product-cost" type="number" min="0" step="0.5" value={form.productCost} onChange={setField('productCost')} />
                  </Field>
                  <Field id="market-unit-logistics" label={copy.simulator.unitLogistics}>
                    <Input id="market-unit-logistics" type="number" min="0" step="0.5" value={form.unitLogistics} onChange={setField('unitLogistics')} />
                  </Field>
                  <Field id="market-annual-units" label={copy.simulator.annualUnits}>
                    <Input id="market-annual-units" type="number" min="0" step="100" value={form.annualUnits} onChange={setField('annualUnits')} />
                  </Field>
                  <Field id="market-investment" label={copy.simulator.budget}>
                    <Input id="market-investment" type="number" min="0" step="1000" value={form.investment} onChange={setField('investment')} />
                  </Field>
                </div>
                <Field id="market-annual-operating" label={copy.simulator.annualOperating}>
                  <Input id="market-annual-operating" type="number" min="0" step="1000" value={form.annualOperating} onChange={setField('annualOperating')} />
                </Field>
                <div>
                  <div className="mb-2 flex items-baseline justify-between">
                    <Label htmlFor="market-tariff" className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                      {copy.simulator.tariff}
                    </Label>
                    <span className="font-mono text-xs text-foreground/80">{dutyText}%</span>
                  </div>
                  <Slider
                    id="market-tariff"
                    value={[duty]}
                    onValueChange={(next) => setForm((previous) => ({ ...previous, tariff: (Array.isArray(next) ? next[0] : next) / 100 }))}
                    min={0}
                    max={100}
                    step={0.1}
                    aria-label={copy.simulator.tariff}
                    aria-valuetext={`${dutyText}%`}
                  />
                </div>
              </section>
            </div>

            {/* Right: the analysis */}
            <div className="space-y-7">
              <section className="space-y-3">
                <SectionTitle>{copy.market.marketSection}</SectionTitle>
                {targetCountry && typeof targetCountry.score === 'number' && grade && targetCountry.band && (
                  <p className="text-[12px] leading-relaxed text-muted-foreground">
                    <strong className="font-semibold text-foreground">{copy.report.verdict(countryName(targetCountry), bandLabel(targetCountry.band), grade)}</strong>
                  </p>
                )}
                {outlookStatus === 'loading' && <p className="text-[11px] text-muted-foreground">{copy.market.loadingData}</p>}
                {outlookStatus !== 'loading' && marketFigures && marketFigures.gdpPerCapita && (
                  <>
                    <div className="grid grid-cols-3 gap-3">
                      <StatFigure label={copy.market.gdp} value={formatOutlookValue(marketFigures.gdp?.value, gdpUnit, locale)} sub={marketFigures.gdp?.year} />
                      <StatFigure label={copy.market.gdpPerCapita} value={formatOutlookValue(marketFigures.gdpPerCapita.value, gdpPerCapitaUnit, locale)} sub={marketFigures.gdpPerCapita.year} />
                      <StatFigure label={copy.market.population} value={formatOutlookValue(marketFigures.population?.value, populationUnit, locale)} sub={marketFigures.population?.year} />
                    </div>
                    <dl className="space-y-1.5 text-[12px]">
                      <div className="flex items-baseline justify-between gap-3">
                        <dt className="text-muted-foreground">{copy.market.regionalMedian}</dt>
                        <dd className="font-mono tabular-nums text-foreground">{formatOutlookValue(income.regionalMedian, gdpPerCapitaUnit, locale)}</dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-3">
                        <dt className="text-muted-foreground">{copy.market.worldMedian}</dt>
                        <dd className="font-mono tabular-nums text-foreground">{formatOutlookValue(income.worldMedian, gdpPerCapitaUnit, locale)}</dd>
                      </div>
                      {income.tier && (
                        <div className="flex items-baseline justify-between gap-3">
                          <dt className="text-muted-foreground">{copy.market.segment}</dt>
                          <dd>
                            <span className="inline-block rounded-md bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-foreground">
                              {copy.market.incomeTiers[income.tier]}
                            </span>
                          </dd>
                        </div>
                      )}
                    </dl>
                    <p className="text-[11px] leading-relaxed text-muted-foreground">{copy.market.incomeNote(regionText)}</p>
                    {marketFigures.populationSharePct !== null && (
                      <p className="text-[12px] text-foreground/85">
                        {copy.market.populationShare(formatDecimal(marketFigures.populationSharePct, locale, 1), regionText)}
                      </p>
                    )}
                    {marketFigures.largestMarkets.length > 0 && (
                      <div>
                        <h4 className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.market.topMarkets}</h4>
                        <ul className="mt-2 space-y-1">
                          {marketFigures.largestMarkets.map((entry) => (
                            <li key={entry.country.id} className="flex items-baseline justify-between gap-3 text-[12px]">
                              <span className="min-w-0 truncate text-foreground/90">{countryName(entry.country)}</span>
                              <span className="shrink-0 font-mono tabular-nums text-muted-foreground">{formatOutlookValue(entry.gdp, gdpUnit, locale)}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                )}
                {outlookStatus !== 'loading' && (!marketFigures || !marketFigures.gdpPerCapita) && (
                  <p className="text-[11px] leading-relaxed text-muted-foreground">{copy.market.noIncomeData}</p>
                )}
              </section>

              <section className="space-y-3 border-t border-border pt-5">
                <SectionTitle>{copy.market.competitors}</SectionTitle>
                {tradeStatus === 'loading' && <p className="text-[11px] text-muted-foreground">{copy.market.loadingData}</p>}
                {tradeStatus === 'ready' && competitors.suppliers.length > 0 && (
                  <ul className="space-y-1">
                    {competitors.suppliers.map((supplier) => {
                      const supplierCountry = byId.get(supplier.id);
                      const share = competitors.world?.imports ? (supplier.value / competitors.world.imports) * 100 : null;
                      return (
                        <li key={supplier.id} className="flex items-baseline justify-between gap-3 text-[12px]">
                          <span className="min-w-0 truncate text-foreground/90">{supplierCountry ? countryName(supplierCountry) : supplier.id}</span>
                          <span className="flex shrink-0 items-baseline gap-2">
                            {share !== null && <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{formatPercentPoints(share, locale, 1)}%</span>}
                            <span className="font-mono tabular-nums text-foreground">{formatCompactUsd(supplier.value, locale)}</span>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {(tradeStatus === 'missing' || tradeStatus === 'error' || (tradeStatus === 'ready' && competitors.suppliers.length === 0)) && (
                  <p className="text-[11px] leading-relaxed text-muted-foreground">{copy.market.noCompetitorData}</p>
                )}
                <p className="text-[11px] leading-relaxed text-muted-foreground">{copy.market.competitorNote}</p>
              </section>

              <section className="space-y-3 border-t border-border pt-5">
                <SectionTitle>{copy.market.pricingSection}</SectionTitle>
                <div className="grid grid-cols-2 gap-3">
                  <StatFigure label={copy.market.costFloor} value={money2.format(pricing.costFloor)} />
                  <StatFigure label={copy.simulator.entryUnitCost} value={money2.format(computeProfit(form).entryUnitCost)} />
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[520px] text-[12px]">
                    <thead>
                      <tr className="border-b border-border text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                        <th className="py-1.5 pr-2 font-medium">{copy.market.pricingSection}</th>
                        <th className="py-1.5 pr-2 text-right font-medium">{copy.simulator.salePrice}</th>
                        <th className="py-1.5 pr-2 text-right font-medium">{copy.market.unitProfit}</th>
                        <th className="py-1.5 pr-2 text-right font-medium">{copy.simulator.margin}</th>
                        <th className="py-1.5 pr-2 text-right font-medium">{copy.simulator.pretaxProfit}</th>
                        <th className="py-1.5 text-right font-medium">{copy.simulator.breakEven}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pricing.scenarios.map((scenario) => (
                        <tr key={scenario.id} className={`border-b border-border/60 ${scenario.recommended ? 'bg-muted/40' : ''}`}>
                          <td className="py-2 pr-2 text-foreground">
                            {copy.market.segments[scenario.id]}
                            {scenario.recommended && (
                              <span className="ml-2 inline-block rounded bg-foreground px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-background">
                                {copy.market.recommended}
                              </span>
                            )}
                            {scenario.floored && <span className="ml-2 text-[10px] text-amber-400">{copy.market.floored}</span>}
                          </td>
                          <td className="py-2 pr-2 text-right font-mono tabular-nums">{money2.format(scenario.price)}</td>
                          <td className="py-2 pr-2 text-right font-mono tabular-nums">{money2.format(scenario.unitProfit)}</td>
                          <td className="py-2 pr-2 text-right font-mono tabular-nums">{scenario.margin === null ? '—' : percent.format(scenario.margin)}</td>
                          <td className="py-2 pr-2 text-right font-mono tabular-nums">{money.format(scenario.pretaxProfit)}</td>
                          <td className="py-2 text-right font-mono tabular-nums">{scenario.breakEvenUnits === null ? '—' : scenario.breakEvenUnits.toLocaleString(locale)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-[11px] leading-relaxed text-muted-foreground">{copy.market.pricingNote}</p>
              </section>

              <section className="rounded-xl border border-border bg-muted/25 p-4">
                <Button onClick={downloadExcel} className="w-full gap-2 sm:w-auto">
                  <FileSpreadsheet className="size-4" aria-hidden="true" />
                  {copy.market.downloadExcel}
                </Button>
                <p className="mt-2.5 text-[11px] leading-relaxed text-muted-foreground">{copy.market.excelNote}</p>
                {onOpenReport && (
                  <Button
                    variant="outline"
                    onClick={onOpenReport}
                    className="mt-3 w-full border-border bg-transparent hover:bg-muted/40 dark:bg-transparent dark:hover:bg-muted/40 sm:w-auto"
                  >
                    {copy.simulator.openReport}
                  </Button>
                )}
              </section>

              <p className="border-l-2 border-amber-500/60 pl-3 text-[11px] leading-relaxed text-muted-foreground">
                {copy.simulator.disclaimer}
              </p>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
