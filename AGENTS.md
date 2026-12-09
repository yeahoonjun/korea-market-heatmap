# AGENTS.md — 판세 (한국 증시 히트맵)

코스피·코스닥을 섹터 › 업종 › 종목 트리맵으로 보여 주는 Finviz 스타일 히트맵과 종목 상세 페이지예요.
사람과 에이전트가 모두 따르는 핵심 규칙·계약만 담았어요.
과거 세부 결정 기록(§3-3 ~ §3-41)은 [`docs/DECISIONS.md`](docs/DECISIONS.md), 단일 로드맵은 [`docs/ROADMAP.md`](docs/ROADMAP.md), 클라이언트 타입 계약은 [`src/types.d.ts`](src/types.d.ts)를 보세요.

---

## 0. 핵심 결정 사항

- **색**: 상승 빨강 · 하락 초록(`krg`) 기본. HTS 색(`krb`), 초록 상승(`global`), 색각 친화(`cvd`)는 선택지. 0% 회색. 국내(`khm.palette2`)와 해외·지표(`khm.paletteW`, 기본 `'same'`)는 따로 고를 수 있어요.
- **글꼴**: Pretendard Variable. 숫자는 `font-variant-numeric: tabular-nums`. 신문 테마의 명조 제목(`NotoSerifKR`)은 끌 수 있고 실시간 모드에서는 켤 때만 온디맨드로 받아요.
- **실시간 데이터**: 네이버 증권(비공식) + OpenDART + 공공데이터포털 + 수출입은행 + 한국투자 KIS(초대 전용). 브라우저는 네이버를 직접 부를 수 없어 항상 Cloudflare Worker가 대신 받아요.
- **배포 · 주소**: GitHub 공개 저장소 `yeahoonjun/korea-market-heatmap` + Cloudflare Worker `korea-market-heatmap` + Pages **`https://panse.pages.dev`**. 옛 주소 `kospimap.pages.dev`는 설정 이사 다리(`khm.inv`는 제외). Worker 주소 `korea-market-heatmap.ssslot.workers.dev`는 `X-Robots-Tag: noindex, nofollow`.
- **종목 상세**: 전체 화면 종목 페이지(`#s-{코드}` 및 공유용 `/s/{코드}` OG 라우트). 차트(분봉 팝오버 `1·5·10·30·60분` · 일 · 주 · 월 · 년, 이동평균선 5·20·60·120 범례 토글) + 호가 5단계 · 투자자 · 일별 · 재무 · 리서치 · 뉴스 · 공시 · 대차 · 기업 · 배당. 공매도는 KRX 로그인 필요로 제외.
- **투자 유의 문구**: `"투자 판단의 근거로 쓰지 마세요."`는 항상 바닥글 맨 마지막 줄이에요.
- **스냅샷 아티팩트**: `dist/index.html`은 네트워크가 막힌 단일 파일 미리보기(d3 · 폰트 · 일간 JSON 내장).

## 1. 폴더와 담당

| 경로 | 내용 | 담당 |
|---|---|---|
| `src/template.html` | 히트맵 코어 (HTML·CSS·JS, d3 v7, 테마·모션·검색·아래 막대·표식) | 히트맵 |
| `src/types.d.ts`, `jsconfig.json` | `window.KH` 및 모듈 인터페이스 타입 선언 | 공통 |
| `src/ui/` | 공용 스프링 모션 엔진(`KH.spring`) | UI/모션 |
| `src/stock/` | 종목 페이지(차트·호가·투자자·일별·재무·리서치·공시·대차·기업·배당) | 종목 페이지 |
| `src/extras/` | 시장 띠(티커), 시계·장 진행 막대, 이미지 저장, PWA, 리플레이 | 부가 기능 |
| `src/world/` | 해외 지수 · 지표(원자재·환율·금리·증시 자금) 탭 | 해외·지표 |
| `src/calendar/` | 증시 일정 탭 | 일정 |
| `src/flows/` | 투자자별 수급 순위 · 시장 3주체·프로그램 매매 카드 | 수급 |
| `src/summary/` | 오늘의 시장 요약 카드 | 요약 |
| `src/news/`, `src/disclosure/`, `src/policy/` | 시장 뉴스(RSS)·종목 매칭, 오늘 공시·귀퉁이 배지, 정책 자료(KDI·관보) | 뉴스·공시 |
| `src/live/` | WebSocket 실시간 허브 클라이언트(3초 델타) | 실시간 |
| `src/pwa/`, `src/fonts/`, `src/vendor/` | PWA 아이콘·SW(`khm-shell-v2`), 폰트 서브셋, 자체 호스팅 `d3-7.9.0.min.js` | 빌드 |
| `worker/src/index.js` | Worker 진입점: 정적 서빙, 보안 헤더, SEO(`/s/:code`, `/robots.txt`, `/sitemap.xml`), `/api/*` | Worker |
| `worker/src/live.js`, `live_core.js` | Durable Object `MarketHub`(장중 3초 델타 스트림) + 빠른/느린 키 비교 | 실시간 |
| `worker/src/flows.js`, `kis.js`, `inv.js` | 시장 3주체·프로그램 매매, KIS 장중 잠정 수급·기관 세부, 가족 초대 토큰 | 수급·보안 |
| `worker/src/calendar.js`, `koreaexim.js`, `policy.js`, `consensus.js` | 증시 캘린더(KRX 휴장표 포함), 수출입은행, 정책 RSS/관보, 컨센서스 스냅숏 | 데이터 |
| `worker/src/datago*.js`, `stock_datago.js` | 공공데이터포털 공용 클라이언트 · 증시 자금 · 법인등록번호 · 대차/기업/배당 | 공공데이터 |
| `worker/pages/` | Cloudflare Pages `_worker.js` · `kospimap_bridge.js` | 인프라 |
| `scripts/` | 빌드(`build_page.py`, `build_worker.mjs`), 일간 수집(`build_snapshot.py`, `build_daily.py`, `archive_daily.py`), 배포(`deploy_worker.mjs`), 통합 CI(`run_ci_tests.mjs`) | 빌드·운영 |
| `data/` | `snapshot.json`, `sector_map.json`, `ENDPOINTS*.md` | 데이터 |
| `dist/`, `web/` | 빌드 산출물(스냅샷 단일 파일 / 실시간 정적 파일) — 직접 편집 금지 | 빌드만 |
| `qa/` | 단위·CSS 감사·Playwright 회귀 점검 (`qa/common.py` 경로·Chrome 이식성 지원) | QA |

## 2. 명령어 및 CI/배포

```bash
python3 scripts/build_page.py                # dist/index.html + web/(index.html, vendor/d3, fonts, pwa, json)
python3 scripts/build_page.py --data-only    # dist/index.html + web/*.json만 갱신 (web/index.html 유지, daily.yml용)
node scripts/build_worker.mjs                # worker/dist/worker.js (Cloudflare 업로드용 단일 파일, gitignore)
node scripts/run_ci_tests.mjs                # 브라우저 없이 실행하는 전체 CI 스위트 (Worker·모듈·토큰·CSS 감사)
node scripts/run_ci_tests.mjs --worker       # Worker 관련 테스트만 실행 (deploy-worker.yml 사전 게이트)
python3 -m http.server 8791 -d web &         # 로컬 ASSET_BASE
NODE_USE_ENV_PROXY=1 ASSET_BASE=http://127.0.0.1:8791/ PORT=8788 node worker/dev/serve.mjs
```

- **환경·브라우저**: Playwright는 `qa/common.py`의 `launch(p)`를 사용해요(`CHROME_PATH` 환경변수 → Linux `/usr/bin/google-chrome` → macOS Chrome → Playwright 기본 Chromium). 로컬 서버 포트는 8788(기본), 에이전트별 8790+.
- **CI (`.github/workflows/ci.yml`)**: push/PR마다 Worker 빌드, 문법 점검, `node scripts/run_ci_tests.mjs` 전체 실행.
- **Worker 자동 배포 (`.github/workflows/deploy-worker.yml`)**: `worker/src/**`·`worker/wrangler.toml`·배포 스크립트 변경 시 `npm ci --prefix worker` → `node scripts/run_ci_tests.mjs --worker` → `node scripts/build_worker.mjs` → `node scripts/deploy_worker.mjs`. 배포 뒤 `/api/time`과 `/api/health` 모두 확인하고 실패하면 직전 버전으로 롤백해요.
- **Durable Object 클래스 규칙 (`MarketHub`)**: DO 클래스 추가·삭제·이름 변경은 Cloudflare 롤백 불가로 푸시 시 자동 배포되지 않아요. 반드시 Actions › `deploy-worker` › Run workflow에서 `allow_do_lifecycle`을 체크해 수동 배포해요. 점검: `node qa/worker/test_deploy_script.mjs`.
- **매일 데이터 (`.github/workflows/daily.yml`)**: 평일 KST 07:50(경보), 16:40(전체), 21:30(확정 수급). `--check-trading-day`는 휴장일(exit 10)만 정상 건너뛰고 그 외 오류는 워크플로우를 실패시켜요. `--data-only`로 `web/index.html` 충돌을 막고 `archive` 브랜치에 날짜별 사본을 남겨요.
- **보안 규칙**: 토큰·API 키 값은 저장소·파일·로그에 절대 남기지 않아요. 사용자 요청 없이 원격 push나 Cloudflare 수동 배포를 하지 않아요.

## 3. 데이터·보안·API 계약

### 히트맵·시세 행
- `{c 코드, n 종목명, m 'K'|'Q', s 섹터, i 업종, cap 시총(억원), p 현재가, d 전일대비, r 등락률(%), tv 거래대금(억원), v 거래량, lim?(1|-1), hx?(1), t?(KRX 체결시각 ISO), op?, hi?, lo?, nx?}`
- 우선주(끝자리 ≠ `0`)는 기본 지도에서 제외, 검색으로 선택 시 포함. 영숫자 6자리 KRX 코드(`[0-9A-Z]{6}`) 지원.

### 보안·프라이버시 경계
- **공통 보안 헤더 (`withSecHeaders`)**: 모든 비-101 응답에 `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Strict-Transport-Security`, `Permissions-Policy`, HTML `Content-Security-Policy` 적용. `*.workers.dev`는 `X-Robots-Tag: noindex, nofollow`.
- **CORS**: 공개 읽기 API는 `*`, KIS/비공개 경로(`worker/src/kis.js`)는 `https://panse.pages.dev`로 제한.
- **초대 토큰 (`X-Panse-Inv`)**: `GET/POST/DELETE /api/inv*`, `/api/flows/live*`, `/api/archive/consensus*`, `/api/kis/raw`(dev), `/api/koreaexim/probe`(dev), `/api/datago/status?warm=1`(dev). 변경 요청(`POST`/`DELETE /api/inv*`)은 `Origin`/`Sec-Fetch-Site` 동일 출처 검증 + 신규 초대 180일 TTL. 클라이언트 `#inv=` 링크가 기존 토큰을 덮어쓰려 하면 `sessionStorage(khm.inv.pending)`에 보관 후 사용자 확인을 받아요.
- **WebSocket (`/api/live`)**: 프로덕션 호스트에서 `Origin` 누락 시 403 거부.
- **정적/외부 입력**: `/api/quotes?codes=`는 `universe.json` 등록 코드만 허용; 외부 뉴스·공시 URL은 `https://` 화이트리스트 검증 및 `rel="noopener noreferrer"`; `/sw.js`는 `Cache-Control: no-cache`.

### 주요 Worker 경로 요약
| 경로 | 핵심 응답 · 규칙 | 캐시 |
|---|---|---|
| `/`, `/s/{code}`, `/robots.txt`, `/sitemap.xml`, `/vendor/d3.min.js`, `/fonts/*` | 정적 화면(GitHub Raw 12s 타임아웃 + 메모리 폴백), 종목별 동적 OG 메타, 자체 호스팅 D3 · 온디맨드 명조 폰트 | 2분~1일 (`sw.js` 0초) |
| `/api/quotes[?codes=\|scope=all]` | 시장별 상위 300(또는 전 종목) + 지수 + KRX `t` · `lim` · `hx` · `nx` | 8초 |
| `/api/live` (WS) · `/api/live/state` | `MarketHub` DO 3초 델타(`FAST`·`NX_FAST`에 `t` 포함) · 예산 상태 | 상태 60초~10분 |
| `/api/breadth?m=K\|Q`, `/api/market`, `/api/themes`, `/api/world*` | 전 종목 등락 분포(거래정지 제외), 시장 띠(동적 장 마감 시각), 테마, 해외·지표 | 30초~10분 |
| `/api/stock/{code}/summary\|chart\|orderbook\|investors\|daily\|news\|disclosures\|finance\|research\|lending\|corp\|dividend` | 종목 상세(분봉 10·30·60m 묶기, DART 일일 예산 `STOCK_DART_MAX=2000` 연동, 공공데이터 종목별 KST 1일 1회) | 2초~6시간 |
| `/api/flows/market`, `/api/flows/live*` | 시장 3주체 + **`program:{arb,nonArb,total}`**(추가 호출 0); KIS 잠정 순위(반대 부호 필터링 + 기관 7종 세부 `sub` 7번째 칸) | 60초 / `no-store` |
| `/api/disclosures/today`, `/api/news`, `/api/policy`, `/api/calendar`, `/api/funds*`, `/api/koreaexim` | DART 오늘 공시(ETag/304), RSS 뉴스, KDI/관보, 증시 캘린더(2026~2027 KRX 휴장표 · T+2 권리락 `exDateOf`), 증시 자금, 수출입은행 | 30초~1시간 |
| `/api/replay/dates\|replay\|status`, `/api/datago/status`, `/api/archive/consensus*` | 리플레이(5분·1분 · 메모리 캐시 15초), 공공데이터 상태(메모리 30초 · `warm=1` dev), 컨센서스(영구 KV) | 60초~1시간 / `no-store` |
| `/data/{themes,periods,flows,alerts,marks,names,close}.json`, `/data/theme_why/{id}.json` | 일간 생성 파일 서빙 | 10분 |

### `window.KH` 핵심 계약 (`src/types.d.ts` 참고)
- **데이터/색상**: `MODE`, `LIVE_URL`, `MKT_NAME`, `stock(c)`, `quote(c)`, `quotes.{put,tracked}`, `stocks()`, `asOf()`, `colorOf(r, scope?)`, `palette(scope?, opt?)`, `palScope()`, `palettePick()`, `fmt`, `ohlc`, `candleIcon`, `candleBar`, `loadData(name, fresh?)`, `index()`, `marketStatus()`, `basis()`, `sessionEnd()`, `exportViewModel()`.
- **UI/상호작용**: `h`, `ui` (`seg`, `sw`, `swap`, `roll`, `bubble`, `akey`, `retry`, `sheetDrag`, `popIn`), `spring`, `theme()`, `motion()`, `addSetting`, `getSetting`, `settingState`, `refresh()`, `view()`, `market()`, `range()`, `rangeInfo()`, `feedRange`, `autoRange`, `autoSteps`, `quick`, `hover`, `openStock`.
- **확장 훅**: `watch`, `alerts`, `marks` (`set`, `get`, `only`, `badge`, `lit`, `litKinds`, `badgeInfo`, `glyphs`), `cardExtra`, `legendItem`, `legendRefresh`, `layout()`, `mapCodes()`, `mapStat()`, `breadthInfo()`, `indRank()`, `setReplay`, `replay()`, `feed`, `pausePoll`, `scope()`, `polling()`, `inv`, `flowsLive`.
- **문서 이벤트 (`document`)**: `kh:data`, `kh:palette`, `kh:theme`, `kh:motion`, `kh:basis`, `kh:render`, `kh:watch`, `kh:alerts`, `kh:inv`, `kh:flowslive`, `kh:stock`, `kh:worlddetail`, `kh:setting`, `kh:refresh`, `kh:clearfilters`.

## 4. 화면 · 디자인 규칙 (`docs/standards/design.md`)

- 4테마(`base` · `paper` · `glass-dark` · `glass-light`), 강조색 앰버(`--acc`, 컨트롤·포커스·활성 탭만), 데이터 색은 등락에만.
- 척도 토큰 준수: 글자 `--fs-*`(최소 11px), 간격 `--space-*`, 모서리 `--r-*`, 높이 `--h-*`, 레이어 `--z-*`, 스프링 `--sp-*`.
- 모듈 CSS(`src/*/*.css`)는 자체 `backdrop-filter`나 `html[data-theme^="glass"]` 규칙을 두지 않고 `src/template.html` 유리 판 섹션에 모아 `qa/*/audit_css.py`를 통과시켜요.
- 해요체, 짧게. ALL CAPS·영문 장식·투자 조언 문구 금지. 출처·기준 시각·NXT 혼합 여부를 명확히 표시.

## 5. 품질 기준

- 360 / 390 / 768 / 1280 / 1920 가로 넘침 0, 콘솔 오류 0, 타일 라벨 넘침 0.
- 키보드 조작·포커스 복원·시트 포커스 트랩(`inert`)·IME 조합(`isComposing`) 가드·`줄이기` 동작 옵션 상시 제공.
- 모바일 터치 영역 ≥ 44px, 본문 대비 ≥ 4.5:1, 오프라인/네트워크 실패/빈 데이터/주말·휴장 상태 명시.
- `node scripts/run_ci_tests.mjs` 100% 통과 및 `web/index.html`·`dist/index.html` 전 `<script>` `node --check` 통과.

## 6. 에이전트 작업 원칙

- 큰 변경이나 구조 변경 전 기존 계약과 `qa/*/audit_css.py` 기준을 먼저 확인해요.
- `docs/ROADMAP.md`의 미착수 항목은 사용자 지시 전까지 임의로 시작하지 않아요.
- 보고는 간결하게: 바꾼 것 / 검증 결과(숫자) / 남은 확인 사항.
