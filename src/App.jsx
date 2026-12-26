import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, Calculator, Info, Languages, Layers, Lightbulb, List, Loader2, Search, TriangleAlert, User, X } from 'lucide-react';

import ErrorBoundary from './components/ErrorBoundary.jsx';
import Legend from './components/Legend.jsx';
import Logo from './components/Logo.jsx';
import MapView from './components/MapView.jsx';
import RankingPanel from './components/RankingPanel.jsx';
import WeightControl from './components/WeightControl.jsx';
import WorldOverview from './components/WorldOverview.jsx';
import { Button } from './components/ui/button.jsx';
import { useRiskData } from './lib/useRiskData.js';
import { buildMetricView } from './lib/metricView.js';
import { useUrlState } from './lib/useUrlState.js';
import { useMediaQuery } from './lib/useMediaQuery.js';
import { formatDate } from './lib/format.js';
import { switchLanguage } from './lib/locale.js';
import { useAuth } from './auth/useAuth.js';
import { useI18n } from './i18n.jsx';

// Dialogs and the country detail load on demand so the first map paint only
// ships the shell, the map and the data needed to colour it.
const CompareModal = lazy(() => import('./components/CompareModal.jsx'));
const CountryPanel = lazy(() => import('./components/CountryPanel.jsx'));
const FindingsModal = lazy(() => import('./components/FindingsModal.jsx'));
const InvestmentReport = lazy(() => import('./components/InvestmentReport.jsx'));
const MarketAnalysis = lazy(() => import('./components/MarketAnalysis.jsx'));
const AuthModal = lazy(() => import('./components/auth/AuthModal.jsx'));
const ProtectedApp = lazy(() => import('./components/auth/ProtectedApp.jsx'));
const MethodologyModal = lazy(() => import('./components/MethodologyModal.jsx'));
const SearchPalette = lazy(() => import('./components/SearchPalette.jsx'));
const SimulatorModal = lazy(() => import('./components/SimulatorModal.jsx'));

function LoadingScreen() {
  const { copy } = useI18n();
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-background text-muted-foreground">
      <Loader2 className="animate-spin text-sky-400" size={28} />
      <p className="text-sm">{copy.app.loading}</p>
    </div>
  );
}

function ModalLoading() {
  const { copy } = useI18n();
  return (
    <div className="fixed inset-0 z-[3000] flex items-center justify-center bg-black/50" role="status" aria-live="polite">
      <Loader2 className="animate-spin text-muted-foreground" size={20} />
      <span className="sr-only">{copy.app.loading}</span>
    </div>
  );
}

function PanelLoading() {
  const { copy } = useI18n();
  return (
    <div className="flex h-full flex-col gap-4 p-4" role="status" aria-live="polite">
      <div className="h-4 w-2/5 animate-pulse rounded bg-muted" />
      <div className="h-3 w-3/5 animate-pulse rounded bg-muted/70" />
      <div className="mt-4 h-24 w-full animate-pulse rounded-lg bg-muted/40" />
      <span className="sr-only">{copy.app.loading}</span>
    </div>
  );
}

function ErrorScreen({ error }) {
  const { copy } = useI18n();
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-background p-6 text-center">
      <TriangleAlert className="text-rose-400" size={28} />
      <p className="text-sm text-foreground">{copy.app.loadError}</p>
      <p className="max-w-md font-mono text-xs text-muted-foreground">{error?.message}</p>
      <Button variant="outline" className="mt-2" onClick={() => window.location.reload()}>
        {copy.app.reload}
      </Button>
    </div>
  );
}

export default function App() {
  const { copy, locale, language, countryName } = useI18n();
  const { user } = useAuth();
  const [urlState, setUrlState] = useUrlState();
  const [searchOpen, setSearchOpen] = useState(false);
  const [rankingOpen, setRankingOpen] = useState(false);
  const [showGuide, setShowGuide] = useState(() => {
    try {
      return window.localStorage.getItem('glorisk-guide-dismissed') !== '1';
    } catch {
      return true;
    }
  });
  const dismissGuide = useCallback(() => {
    setShowGuide(false);
    try {
      window.localStorage.setItem('glorisk-guide-dismissed', '1');
    } catch {
      // Storage unavailable (private mode); the banner simply returns next visit.
    }
  }, []);
  const [basemap, setBasemap] = useState('dark');
  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const isWide = useMediaQuery('(min-width: 1280px)');
  const sheetRef = useRef(null);
  const [sheetHeight, setSheetHeight] = useState(0);

  const methodologyOpen = urlState.view === 'method';
  const sourcesOpen = urlState.view === 'sources';
  const findingsOpen = urlState.view === 'findings';
  const simulatorOpen = urlState.view === 'simulator';
  const reportOpen = urlState.view === 'report';
  const compareOpen = urlState.view === 'compare';
  const marketOpen = urlState.view === 'market';
  const loginOpen = urlState.view === 'login' || urlState.view === 'register' || urlState.view === 'recover';
  const appOpen = urlState.view === 'app' || urlState.view === 'onboarding' || urlState.view === 'account';
  // A dialog covers the map; keep background panels unmounted while open so
  // hidden charts never resize to 0x0 (especially during print emulation).
  const modalOpen = methodologyOpen || sourcesOpen || findingsOpen || simulatorOpen || reportOpen || compareOpen || marketOpen || loginOpen || searchOpen;
  // Addressable so a view can be linked, but replaced rather than pushed: Back
  // should leave the site, not reopen a dialog.
  const openView = useCallback((view) => setUrlState({ view }, { replace: true }), [setUrlState]);
  const closeView = useCallback(() => setUrlState({ view: null }, { replace: true }), [setUrlState]);

  const weights = useMemo(
    () => ({ economic: urlState.economicWeight / 100, governance: 1 - urlState.economicWeight / 100 }),
    [urlState.economicWeight],
  );

  const { status, countries, byId, geometry, meta, generatedAt, error, thresholds } = useRiskData(weights);
  const mapMetric = urlState.metric ?? 'composite';
  const metricView = useMemo(() => buildMetricView(countries, mapMetric), [countries, mapMetric]);
  const mapById = useMemo(() => new Map(metricView.countries.map((country) => [country.id, country])), [metricView]);
  const selected = urlState.countryId ? byId.get(urlState.countryId) : null;
  const compareIds = useMemo(
    () => (urlState.compare ?? []).filter((id) => byId.has(id)).slice(0, 3),
    [urlState.compare, byId],
  );
  const compareCountries = useMemo(
    () => compareIds.map((id) => byId.get(id)).filter(Boolean),
    [compareIds, byId],
  );
  // Measure the rendered mobile detail sheet (68dvh, rounded corner, border)
  // with a ResizeObserver so the map inset follows the real pixel height on
  // rotation and browser-chrome changes instead of an estimate.
  const mobileSheetOpen = !isDesktop && Boolean(selected) && !modalOpen;
  useLayoutEffect(() => {
    const node = sheetRef.current;
    if (!node) return undefined;
    const apply = () => {
      const next = Math.round(node.getBoundingClientRect().height);
      setSheetHeight((current) => (current === next ? current : next));
    };
    // observe() delivers the initial size too, before the map's focus effect
    // is allowed to fly (it waits for a positive inset while the sheet is open).
    const observer = new ResizeObserver(apply);
    observer.observe(node);
    return () => {
      observer.disconnect();
      setSheetHeight(0);
    };
  }, [mobileSheetOpen]);
  const mobileBottomInset = mobileSheetOpen ? sheetHeight : 0;

  const selectCountry = useCallback(
    (id) => {
      setUrlState({ countryId: id, view: null });
      setRankingOpen(false);
    },
    [setUrlState],
  );

  const clearSelection = useCallback(() => setUrlState({ countryId: null }), [setUrlState]);

  const toggleCompare = useCallback(
    (id) => {
      const current = urlState.compare ?? [];
      if (current.includes(id)) setUrlState({ compare: current.filter((item) => item !== id) });
      else if (current.length < 3) setUrlState({ compare: [...current, id] });
    },
    [setUrlState, urlState.compare],
  );
  const removeCompare = useCallback(
    (id) => setUrlState({ compare: (urlState.compare ?? []).filter((item) => item !== id) }),
    [setUrlState, urlState.compare],
  );

  useEffect(() => {
    const onKeyDown = (event) => {
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName);
      if ((event.key === 'k' && (event.metaKey || event.ctrlKey)) || (event.key === '/' && !typing)) {
        event.preventDefault();
        setSearchOpen(true);
      } else if (event.key === 'Escape' && !searchOpen && !methodologyOpen && !sourcesOpen && !findingsOpen && !simulatorOpen && !reportOpen && !compareOpen && !marketOpen && !loginOpen) {
        if (rankingOpen) setRankingOpen(false);
        else if (urlState.countryId) clearSelection();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [searchOpen, methodologyOpen, sourcesOpen, findingsOpen, simulatorOpen, reportOpen, compareOpen, marketOpen, loginOpen, rankingOpen, urlState.countryId, clearSelection]);

  if (appOpen) {
    return (
      <Suspense fallback={<LoadingScreen />}>
        <ProtectedApp
          onClose={closeView}
          onSignIn={() => openView('login')}
          onOpenMarket={() => openView('market')}
          onOpenSimulator={() => openView('simulator')}
          onOpenReport={() => openView('report')}
        />
      </Suspense>
    );
  }

  if (status === 'loading') return <LoadingScreen />;
  if (status === 'error') return <ErrorScreen error={error} />;

  const ranking = (
    <RankingPanel
      countries={metricView.countries}
      selectedId={urlState.countryId}
      bandFilter={urlState.band}
      onSelect={selectCountry}
      onOpenSearch={() => setSearchOpen(true)}
      onOpenFindings={() => openView('findings')}
      pillarCorrelation={meta?.diagnostics?.betweenPillars}
    />
  );

  const detail = selected && !modalOpen && (
    <ErrorBoundary>
      <Suspense fallback={<PanelLoading />}>
        <CountryPanel
          key={selected.id}
          country={selected}
          countries={countries}
          meta={meta}
          weights={weights}
          thresholds={thresholds}
          onSelect={selectCountry}
          onClose={clearSelection}
          onOpenReport={() => openView('report')}
          onOpenMarket={() => openView('market')}
          inCompare={compareIds.includes(selected.id)}
          compareDisabled={compareIds.length >= 3}
          onToggleCompare={toggleCompare}
        />
      </Suspense>
    </ErrorBoundary>
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <header className="z-[1500] flex h-14 shrink-0 items-center gap-4 border-b border-border bg-background px-4 sm:px-5">
        <div className="flex items-center gap-2.5">
          <Logo size={22} className="text-foreground" />
          <span className="text-base font-semibold tracking-tight text-foreground">Glorisk</span>
          <span className="hidden text-xs text-muted-foreground lg:block">{copy.app.tagline}</span>
        </div>

        <div className="ml-auto flex items-center gap-0.5 sm:gap-1">
          <div className="mr-2 hidden w-48 lg:block">
            <WeightControl
              value={urlState.economicWeight}
              onChange={(value) => setUrlState({ economicWeight: value }, { replace: true })}
            />
          </div>

          <Button variant="ghost" size="sm" className="px-2 sm:px-2.5" onClick={() => openView('market')} aria-label={copy.app.marketAnalysis} title={copy.app.marketAnalysis}>
            <BarChart3 className="size-3.5" />
            <span className="hidden sm:inline">{copy.app.marketAnalysis}</span>
          </Button>
          <Button variant="ghost" size="sm" className="px-2 sm:px-2.5" onClick={() => openView('findings')} aria-label={copy.app.findings} title={copy.app.findings}>
            <Lightbulb className="size-3.5" />
            <span className="hidden sm:inline">{copy.app.findings}</span>
          </Button>
          <Button variant="ghost" size="sm" className="px-2 sm:px-2.5" onClick={() => openView('simulator')} aria-label={copy.simulator.short} title={copy.simulator.short}>
            <Calculator className="size-3.5" />
            <span className="hidden sm:inline">{copy.simulator.short}</span>
          </Button>
          <span className="mx-1 hidden h-5 w-px bg-border sm:block" aria-hidden="true" />
          <Button variant="ghost" size="icon" onClick={() => setSearchOpen(true)} aria-label={copy.app.searchCountries} title={copy.app.searchCountries}>
            <Search />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setBasemap((current) => (current === 'dark' ? 'satellite' : 'dark'))}
            aria-label={copy.app.switchBasemap(basemap === 'dark' ? copy.app.satellite : copy.app.dark)}
            title={copy.app.basemap(basemap === 'dark' ? copy.app.dark : copy.app.satellite)}
          >
            <Layers />
          </Button>
          <Button variant="ghost" size="icon" onClick={() => setRankingOpen(true)} aria-label={copy.app.openRanking} title={copy.app.openRanking} className="lg:hidden">
            <List />
          </Button>
          <Button variant="ghost" size="icon" onClick={() => openView('method')} aria-label={copy.app.methodology} title={copy.app.methodology}>
            <Info />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="px-2 sm:px-2.5"
            onClick={() => openView(user ? 'app' : 'login')}
            aria-label={copy.app.account}
            title={copy.app.account}
          >
            <User className="size-3.5" />
            <span className="hidden sm:inline">{user ? copy.app.account : copy.app.signIn}</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={switchLanguage}
            aria-label={copy.app.switchLanguage}
            title={copy.app.switchLanguage}
            className="hidden px-2 font-mono text-[11px] sm:inline-flex"
          >
            <Languages className="size-3.5" />
            {language === 'tr' ? 'EN' : 'TR'}
          </Button>
        </div>
      </header>

      {showGuide && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-muted/30 px-4 py-2.5 sm:px-5">
          <p className="text-[12px] font-semibold text-foreground">{copy.overview.stepsTitle}</p>
          <ol className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {copy.overview.steps.map((step, index) => (
              <li key={step} className="flex items-baseline gap-1.5 text-[12px] text-muted-foreground">
                <span className="font-mono text-[11px]">0{index + 1}</span>
                {step}
              </li>
            ))}
          </ol>
          <div className="ml-auto flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setSearchOpen(true)} className="border-border bg-transparent hover:bg-muted/40 dark:bg-transparent dark:hover:bg-muted/40">
              {copy.app.guideFind}
            </Button>
            <Button size="sm" onClick={() => openView('market')} className="gap-1.5">
              <BarChart3 className="size-3.5" aria-hidden="true" />
              {copy.app.marketAnalysis}
            </Button>
            <Button variant="ghost" size="icon-sm" onClick={dismissGuide} aria-label={copy.app.guideDismiss} title={copy.app.guideDismiss} className="text-muted-foreground hover:text-foreground">
              <X />
            </Button>
          </div>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
        {isDesktop && (
          <aside className="w-72 shrink-0 border-r border-border bg-background xl:w-80">
            <ErrorBoundary>{ranking}</ErrorBoundary>
          </aside>
        )}

        <main className="@container relative min-w-0 flex-1">
          <MapView
            geometry={geometry}
            byId={mapById}
            selectedId={urlState.countryId}
            bandFilter={urlState.band}
            basemap={basemap}
            bottomInset={mobileBottomInset}
            bottomSheetOpen={mobileSheetOpen}
            sheetRef={sheetRef}
            onSelect={selectCountry}
          />
          <div className="pointer-events-none absolute bottom-4 left-3 right-12 z-[900] sm:left-4 sm:right-14">
            <Legend
              activeBand={urlState.band}
              thresholds={metricView.thresholds}
              onSelect={(band) => setUrlState({ band }, { replace: true })}
              scoredCount={metricView.scoredCount}
              totalCount={metricView.countries.length}
              metric={mapMetric}
              onMetricChange={(metric) => setUrlState({ metric, band: 'all' }, { replace: true })}
            />
          </div>
          {compareCountries.length > 0 && (
            <div className="pointer-events-none absolute left-3 top-3 z-[900] max-w-[calc(100%-1.5rem)] sm:left-4 sm:top-4">
              <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-background/90 p-1.5 backdrop-blur-md">
                {compareCountries.map((country) => (
                  <span key={country.id} className="inline-flex items-center gap-0.5 rounded-md bg-muted/70 py-0.5 pl-2 pr-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => selectCountry(country.id)}
                      className="max-w-28 truncate hover:underline"
                    >
                      {countryName(country)}
                    </button>
                    <button
                      type="button"
                      onClick={() => removeCompare(country.id)}
                      aria-label={copy.compare.removeCountry(countryName(country))}
                      className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => openView('compare')}
                  disabled={compareIds.length < 2}
                  title={compareIds.length < 2 ? copy.compare.needTwo : undefined}
                  className="border-border bg-transparent dark:bg-transparent"
                >
                  {copy.compare.tray(compareIds.length)}
                </Button>
              </div>
            </div>
          )}
        </main>

        {isDesktop && (
          detail ? (
            <div className="w-[21rem] shrink-0 border-l border-border xl:w-[26rem]">{detail}</div>
          ) : !selected && isWide ? (
            <div className="w-[22rem] shrink-0 border-l border-border xl:w-[24rem]">
              <WorldOverview
                countries={metricView.countries}
                thresholds={metricView.thresholds}
                metric={mapMetric}
                bandFilter={urlState.band}
                onSelectCountry={selectCountry}
                onSelectBand={(band) => setUrlState({ band }, { replace: true })}
                onOpenMethod={() => openView('method')}
                onOpenMarket={() => openView('market')}
                onOpenSimulator={() => openView('simulator')}
                onOpenReport={() => openView('report')}
              />
            </div>
          ) : null
        )}
      </div>

      {!isDesktop && detail && (
        <div ref={sheetRef} className="fixed inset-x-0 bottom-0 z-[2000] h-[68dvh] overflow-hidden rounded-t-xl border-t border-border bg-background shadow-2xl">
          {detail}
        </div>
      )}

      {rankingOpen && !isDesktop && (
        <div className="fixed inset-0 z-[2500] flex" onMouseDown={() => setRankingOpen(false)}>
          <div className="absolute inset-0 bg-black/55" />
          <div
            className="relative flex h-full w-80 max-w-[85vw] flex-col border-r border-border bg-background"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="border-b border-border p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{copy.weight.blend}</p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={switchLanguage}
                    aria-label={copy.app.switchLanguage}
                    className="inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground hover:text-foreground sm:hidden"
                  >
                    <Languages className="size-3" />
                    {language === 'tr' ? 'EN' : 'TR'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setRankingOpen(false)}
                    aria-label={copy.app.closeRanking}
                    title={copy.app.closeRanking}
                    className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              </div>
              <WeightControl
                value={urlState.economicWeight}
                onChange={(value) => setUrlState({ economicWeight: value }, { replace: true })}
              />
            </div>
            <WorldOverview
              compact
              countries={metricView.countries}
              thresholds={metricView.thresholds}
              metric={mapMetric}
              bandFilter={urlState.band}
              onSelectCountry={selectCountry}
              onSelectBand={(band) => setUrlState({ band }, { replace: true })}
              onOpenMethod={() => {
                setRankingOpen(false);
                openView('method');
              }}
              onOpenMarket={() => {
                setRankingOpen(false);
                openView('market');
              }}
            />
            <div className="min-h-0 flex-1 overflow-hidden">
              <ErrorBoundary>{ranking}</ErrorBoundary>
            </div>
          </div>
        </div>
      )}

      {searchOpen && (
        <Suspense fallback={<ModalLoading />}>
          <SearchPalette countries={countries} onSelect={selectCountry} onClose={() => setSearchOpen(false)} />
        </Suspense>
      )}
      {(methodologyOpen || sourcesOpen) && (
        <Suspense fallback={<ModalLoading />}>
          <MethodologyModal
            open
            tab={sourcesOpen ? 'sources' : 'method'}
            meta={meta}
            generatedAt={generatedAt}
            thresholds={thresholds}
            onTabChange={(tab) => setUrlState({ view: tab === 'sources' ? 'sources' : 'method' }, { replace: true })}
            onClose={closeView}
          />
        </Suspense>
      )}
      {findingsOpen && (
        <Suspense fallback={<ModalLoading />}>
          <FindingsModal
            open
            countries={countries}
            meta={meta}
            selectedId={urlState.countryId}
            onSelect={selectCountry}
            onClose={closeView}
          />
        </Suspense>
      )}
      {simulatorOpen && (
        <Suspense fallback={<ModalLoading />}>
          <SimulatorModal
            key={urlState.countryId ?? 'none'}
            open
            countries={countries}
            defaultTargetId={urlState.countryId}
            onOpenReport={() => openView('report')}
            onClose={closeView}
          />
        </Suspense>
      )}
      {loginOpen && (
        <Suspense fallback={<ModalLoading />}>
          <AuthModal
            open
            initialMode={urlState.view}
            onClose={closeView}
            onSuccess={() => openView('app')}
          />
        </Suspense>
      )}
      {marketOpen && (
        <Suspense fallback={<ModalLoading />}>
          <MarketAnalysis
            open
            countries={countries}
            defaultTargetId={urlState.countryId}
            generatedAt={generatedAt}
            onOpenReport={() => openView('report')}
            onClose={closeView}
          />
        </Suspense>
      )}
      {reportOpen && (
        <Suspense fallback={<ModalLoading />}>
          <InvestmentReport
            open
            countries={countries}
            selectedId={urlState.countryId}
            generatedAt={generatedAt}
            meta={meta}
            onClose={closeView}
          />
        </Suspense>
      )}
      {compareOpen && (
        <Suspense fallback={<ModalLoading />}>
          <CompareModal
            open
            countries={compareCountries}
            allCountries={countries}
            generatedAt={generatedAt}
            onRemove={removeCompare}
            onClose={closeView}
          />
        </Suspense>
      )}

      <p className="sr-only" aria-live="polite">
        {selected && selected.score !== null
          ? copy.app.selectedRisk(countryName(selected), Math.round(selected.score))
          : copy.app.noCountry}
      </p>
        <span className="sr-only">{copy.app.generated} {formatDate(generatedAt, locale)}</span>
    </div>
  );
}
