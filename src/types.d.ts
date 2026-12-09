/**
 * Shared client-side contracts for 판세 (korea-market-heatmap).
 * Used for editor IntelliSense & JSDoc type checking (see jsconfig.json).
 */

export type MarketCode = 'K' | 'Q' | 'ALL' | 'THEME' | 'WORLD' | 'CMDTY' | 'WATCH' | 'CAL';
export type BasisId = 'krx' | 'nxt' | 'int' | 'krx-prev';
export type MotionMode = 'reduced' | 'standard' | 'fancy';
export type ThemeId = 'base' | 'paper' | 'glass-dark' | 'glass-light';
export type PaletteScope = 'kr' | 'world' | 'tab' | { scope?: 'kr' | 'world' | 'tab'; range?: number };

export interface OhlRow {
  op: number;
  hi: number;
  lo: number;
}

export interface NxtQuote {
  p: number;
  d: number;
  r: number;
  s: 'pre' | 'reg' | 'after';
  o: 0 | 1;
  t: string | null;
  tm: number;
  v: number | null;
  tv: number | null;
  ohl: OhlRow | null;
}

export interface StockRow {
  c: string;
  n: string;
  m: 'K' | 'Q';
  s: string;
  i: string;
  cap: number;
  p: number;
  d: number;
  r: number;
  tv: number;
  v: number;
  lim: -1 | 0 | 1;
  limf: -1 | 0 | 1;
  hx: 0 | 1;
  tm: number;
  ts: number;
  ohl: OhlRow | null;
  nx: NxtQuote | null;
  nonx?: boolean;
  nxOn?: boolean;
  intOn?: boolean;
  intNx?: boolean;
  krx?: boolean;
  live?: StockRow;
}

export interface PaletteInfo {
  key: string;
  label: string;
  stops: string[];
  up: string;
  down: string;
  flat: string;
  upText: string;
  dnText: string;
  scope: 'kr' | 'world';
  same: boolean;
  tone?: 'dark';
}

export interface ExportViewModel {
  market: MarketCode;
  marketName: string;
  focus: { s: string; i?: string } | null;
  theme: { id: number; name: string } | null;
  crumbs: string[];
  basis: BasisId;
  asOf: string | null;
  replay: { t: string; date: string | null } | null;
}

export interface WatchGroup {
  id: string;
  name: string;
  count: number;
}

export interface KHWatchApi {
  has(code: string): boolean;
  list(gid?: string): string[];
  toggle(code: string, gid?: string): boolean;
  groups(): WatchGroup[];
  groupsOf(code: string): string[];
  add(code: string, gid?: string): boolean;
  remove(code: string, gid?: string): boolean;
  setGroups(code: string, ids: string[]): void;
  createGroup(name: string): string | null;
  renameGroup(id: string, name: string): boolean;
  deleteGroup(id: string): boolean;
  moveGroup(id: string, toIndex: number): boolean;
  active(): string;
  setActive(id: string): void;
  pick(code: string, opener?: HTMLElement | null, opts?: { name?: string; cls?: string }): boolean;
}

export interface KHInvApi {
  has(): boolean;
  name(): string | null;
  own(): boolean;
  ready(): Promise<boolean>;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  forget(): void;
}

export interface KHFlowsLiveApi {
  data(): Record<string, any> | null;
  want(key: string, on: boolean): void;
  refresh(): Promise<Record<string, any> | null>;
  status(): { wants: string[]; polling: boolean; next: number | null; ivl: number; at: number; ok: boolean | null };
}

export interface KHMarksApi {
  set(name: string, map: Map<string, { size: 'n' | 'new'; label: string; title?: string; fresh?: boolean }> | null): void;
  get(name: string): Map<string, any> | null;
  only(name: string | null): void;
  onlyName(): string | null;
  badge(code: string): { kinds: string[]; plate: any[]; now: any[]; aria: string } | null;
  lit(kinds: string | string[] | null): void;
  litKinds(): string[];
  badgeInfo(): Record<string, any>;
  glyphs: Record<string, string>;
}

export interface KHApi {
  MODE: 'snapshot' | 'live';
  LIVE_URL: string;
  MKT_NAME: Record<MarketCode, string>;
  stock(code: string): StockRow | null;
  quote(code: string): (StockRow & { basis: BasisId; venue: 'KRX' | 'NXT' }) | null;
  quotes: {
    put(rows: any[], asOf?: string): number;
    tracked(code: string): boolean;
  };
  stocks(): StockRow[];
  asOf(): string | null;
  colorOf(r: number | null | undefined, scope?: PaletteScope): string;
  palette(scope?: 'kr' | 'world' | 'tab', opt?: { tone?: 'dark' }): PaletteInfo;
  palScope(): 'kr' | 'world';
  palettePick(): { kr: string; world: string };
  fmt: {
    pct(v: number, d?: number): string;
    int(v: number): string;
    chg(v: number): string;
    eok(v: number): string;
    vol(v: number): string;
    cls(v: number): 'up' | 'dn' | 'flat';
  };
  ohlc(x: string | Record<string, any>): { pc: number; o: number; h: number; l: number; c: number } | null;
  candleIcon(o: { pc: number; o: number; h: number; l: number; c: number } | null): HTMLElement;
  candleBar(o: { pc: number; o: number; h: number; l: number; c: number } | null, range?: number): HTMLElement;
  h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Record<string, any> | null, ...kids: any[]): HTMLElementTagNameMap[K];
  loadData(name: 'themes' | 'periods' | 'flows' | 'names' | 'close' | 'alerts' | 'marks' | 'market', fresh?: boolean): Promise<any>;
  alerts: {
    of(code: string): { keys: string[]; labels: string[]; live: boolean; file: boolean; when: string; quoteAt: string } | null;
    tags(code: string, opts?: { max?: number; cls?: string }): HTMLElement | null;
    note(code: string): string;
    aria(code: string): string;
    info(): { asOf: string; at: string; n: number; count: number; fresh: boolean; when: string } | null;
    label(k: string): string;
  };
  watch: KHWatchApi;
  layout(): Array<Record<string, any>>;
  setReplay(frame: Record<string, any> | null, opts?: { tween?: number; easing?: 'out' | 'linear' }): void;
  index(): Record<string, { value: number; change: number; ratio: number }> | null;
  marketStatus(): Record<string, string>;
  motion(): MotionMode;
  addSetting(opts: Record<string, any>): any;
  getSetting(key: string): any;
  refresh(): Promise<boolean>;
  view(): 'map' | 'table';
  range(): number;
  rangeInfo(): Record<string, any>;
  feedRange(kind: 'index' | 'commodity', ratios: number[], zones?: any[]): void;
  autoRange(key: string, values: number[], unit?: '%' | 'bp'): { value: number; p95: number } | null;
  autoSteps(unit?: '%' | 'bp'): number[];
  market(): string;
  basis(): BasisId;
  sessionEnd(): string;
  exportViewModel(): ExportViewModel;
  ui: Record<string, any>;
  theme(): ThemeId;
  quick(code: string, opener?: HTMLElement | null): void;
  hover(codes: string[] | null): void;
  marks: KHMarksApi;
  cardExtra: {
    add(key: string, fn: (st: StockRow, how: 'tip' | 'sheet') => HTMLElement | null): void;
    remove(key: string): void;
    refresh(): void;
  };
  legendItem(key: string, fn: (() => HTMLElement | HTMLElement[] | null) | null): void;
  legendRefresh(): void;
  settingState(key: string, state: Record<string, any>): void;
  mapCodes(): string[];
  replay(): { t: string; date: string | null } | null;
  breadthInfo(): Record<string, any> | null;
  indRank(): Record<string, any> | null;
  mapStat(): { n: number; cap: number; text: string } | null;
  feed(body: Record<string, any>): boolean;
  inv: KHInvApi;
  flowsLive: KHFlowsLiveApi;
  pausePoll(on: boolean): void;
  scope(): 'top' | 'all';
  polling(): { paused: boolean; ok: boolean; last: number | null; wait: number };
  openStock(code: string, opts?: Record<string, any>): boolean;
  spring?: Record<string, any>;
  now?: () => number;
  disclosures?: Record<string, any>;
}

declare global {
  interface Window {
    KH: KHApi;
    KHStock?: { open(code: string, opts?: Record<string, any>): void; close(): void; isOpen(): boolean };
    KHWorld?: { show(kind: string): void; hide(): void; detailOpen?(): boolean; openDetail?(key: string, opts?: Record<string, any>): Promise<boolean>; zones?(): any };
    KHCal?: { show(kind: string): void; hide(): void; footText?(): string };
    KHFlows?: { market?(): any };
    KHNews?: { fold?(box: HTMLElement, want: boolean, apply: () => void, o?: any): void };
    KHDisc?: Record<string, any>;
    KHLive?: Record<string, any>;
    KHSummary?: Record<string, any>;
  }
}
