# 판세 — 코스피·코스닥 실시간 히트맵

**주소: https://panse.pages.dev** (옛 주소 `kospimap.pages.dev`는 설정·관심종목을 옮긴 뒤 판세로 연결해요)

코스피·코스닥 전 종목을 섹터 › 업종 › 종목 트리맵으로 보여 주는 Finviz 스타일 한국 증시 히트맵이에요.
타일 크기는 시가총액·거래대금·외국인/기관 순매수, 색은 등락률(오늘·1주·1개월·3개월·올해·1년)이며, 테마 지도 · 관심종목 그룹 · 해외 지수 · 지표(원자재·환율·금리·증시 자금) · 증시 일정 · 수급 순위 · 시장 뉴스/공시/정책 자료 · 오늘의 시장 요약 · 장중 리플레이 · 전체 화면 종목 페이지(`/s/{코드}` · `#s-{코드}`)를 제공해요.

작업 규칙·계약은 [`AGENTS.md`](AGENTS.md), 과거 의사결정 기록은 [`docs/DECISIONS.md`](docs/DECISIONS.md), 로드맵은 [`docs/ROADMAP.md`](docs/ROADMAP.md)를 참고하세요.

## 폴더 구성

```
src/template.html          히트맵 코어 화면 (HTML·CSS·JS, d3 v7)
src/types.d.ts             window.KH 및 모듈 계약 타입 선언
src/ui/                    공용 스프링 모션 엔진 (KH.spring)
src/stock/                 종목 페이지 (차트·호가·투자자·일별·재무·리서치·뉴스·공시·대차·기업·배당)
src/extras/                시장 띠(티커), 시계·장 진행 막대, 이미지 저장, PWA, 리플레이
src/world/                 해외 지수 · 지표(원자재·환율·금리·증시 자금) 탭
src/calendar/              증시 일정 탭
src/flows/                 투자자별 수급 순위 · 시장 전체·프로그램 매매 카드
src/summary/               오늘의 시장 요약 카드
src/news/                  시장 뉴스 카드 (RSS) + 종목명 매칭
src/disclosure/            오늘 공시 탭 · 타일 귀퉁이 공시 배지
src/policy/                정책 자료 탭 (KDI·전자관보)
src/live/                  WebSocket 실시간 허브 클라이언트 (3초 델타)
src/pwa/ src/fonts/ src/vendor/  PWA 아이콘·서비스 워커, 폰트 서브셋, d3.min.js(자체 호스팅·스냅샷 내장)
data/snapshot.json         전 종목 + 업종·섹터 (KRX 15:30 종가로 고정)
data/ENDPOINTS*.md         네이버·KRX·DART·KIS·공공데이터 실측 노트
scripts/build_snapshot.py  KRX 종가 스냅샷 생성
scripts/build_daily.py     테마·기간 수익률·52주/거래급증 기준·투자자 동향·시장 경보 생성
scripts/build_page.py      dist/index.html(스냅샷), web/(실시간 정적 파일) 빌드 (--data-only 지원)
scripts/build_worker.mjs   worker/dist/worker.js 번들 빌드
scripts/deploy_worker.mjs  Cloudflare Worker 배포·cron 동기화·헬스체크 자동 롤백
scripts/archive_daily.py   archive 브랜치에 날짜별 사본 보관
scripts/run_ci_tests.mjs   브라우저 없이 실행하는 전체 CI 점검 스위트
worker/src/                Cloudflare Worker (API 프록시, MarketHub DO, 리플레이·수급·컨센서스 cron)
web/                       실시간 버전 정적 파일 — Worker가 GitHub Raw에서 서빙
qa/                        단위·CSS 감사·Playwright 회귀 점검
```

## 두 가지 모드

| 모드 | 위치 | 데이터 |
|---|---|---|
| 스냅샷 | `dist/index.html` (오프라인 단일 파일) | 빌드 시점 KRX 15:30 종가 + 내장 일간 JSON |
| 실시간 | https://panse.pages.dev | 네이버 증권·OpenDART·공공데이터·수출입은행·KIS, 장중 3초 실시간 갱신 |

브라우저는 외부 Origin에서 네이버 증권 API를 직접 호출할 수 없어(403), Cloudflare Worker가 서버에서 대신 받아 짧은 엣지 캐시 및 Durable Object(`MarketHub`)로 전달해요.

## 배포 및 자동화

- **화면**: `python3 scripts/build_page.py` 후 `web/`를 커밋·푸시하면 Worker가 `raw.githubusercontent.com`에서 읽어 서빙해요.
- **Worker 자동 배포**: `.github/workflows/deploy-worker.yml` — `worker/src/**`·`worker/wrangler.toml` 변경 푸시 시 테스트(`run_ci_tests.mjs --worker`) → 빌드 → 배포 → `/api/time` & `/api/health` 검증(실패 시 직전 버전 자동 롤백). Durable Object 생명주기 변경은 `allow_do_lifecycle` 수동 실행으로만 허용해요.
- **CI 검증**: `.github/workflows/ci.yml` — 푸시·PR마다 Worker 번들, 문법, `node scripts/run_ci_tests.mjs` 전체 통과를 확인해요.
- **브라우저 회귀 검사**는 Playwright와 Chrome이 설치된 환경에서 `python3 scripts/build_page.py`로 빌드한 뒤 실행해요. `python3 qa/extras/test_std.py`는 시계·상단 메뉴·모션을, `python3 qa/extras/test_market_states.py`는 가격 기준·장 상태·관심 종목 터치·관세청 오류 복구를 로컬 모의 응답으로 확인해요.
- **매일 데이터**: `.github/workflows/daily.yml` — 평일 07:50(시장 경보), 16:40(스냅샷·테마·기간·표식·수급·경보), 21:30(투자자 확정 수급) KST 실행. `--data-only`로 `web/index.html` 충돌을 방지하고 `archive` 브랜치에 날짜별 사본을 보관해요.
  - 저녁에는 `python3 scripts/validate_daily.py --only prices --trade-date YYYY-MM-DD`로 당일 종가와 기간 자료를 확인하고, 누락되거나 검증에 실패하면 다시 받아요. 테마·수급·경보는 각각 검증한 뒤 교체해요. 실패한 자료는 이전 파일을 유지하고 종가 게시 후 실패를 보고해요.
- **Worker cron**: `worker/wrangler.toml` — `* 0-7 * * 2-6` (UTC, KST 평일 09:00~16:59 매분: 리플레이 기록 · 장중 수급 · 장 마감 후 컨센서스 스냅숏).

## 주요 Worker API

| 경로 | 내용 | 캐시 |
|---|---|---|
| `/api/quotes` | 시장별 시총 상위 300종목 + 지수 (`?codes=` 지정 종목, `?scope=all` 전 종목) | 8초 |
| `/api/live` (WS) · `/api/live/state` | Durable Object `MarketHub` 3초 실시간 델타 스트림 | 상태 60초~10분 |
| `/api/breadth?m=K\|Q` | 시장 전 종목 등락 분포 | 30초~10분 |
| `/api/market` | 시장 띠 (코스피·코스닥·환율·미국 선물·WTI·금·BTC) | 30초 |
| `/api/world?kind=index\|commodity` | 해외 지수 · 지표(원자재·환율·금리) 및 차트 | 30초~10분 |
| `/api/themes` | 테마별 실시간 등락률 | 30초 |
| `/api/customs` · `/api/customs/chart/{key}` | 관세청 품목별 월간 수출액과 추이. 이전 자료와 일부 누락을 구분해요. | 1시간, 갱신 지연 시 10분 |
| `/api/flows/market` · `/api/flows/live*` | 시장 3주체·프로그램 매매(공개), 종목별 장중 KIS 잠정 수급(초대 전용) | 60초 / `no-store` |
| `/api/stock/{code}/*` | 종목 요약·차트·호가·투자자·일별·뉴스·공시·재무·리서치·대차·기업·배당 | 2초~6시간 |
| `/api/disclosures/today` · `/api/news` · `/api/policy` | 오늘 공시(DART) · 시장 뉴스(RSS) · 정책 자료(KDI·관보) | 30초~10분 |
| `/api/calendar` · `/api/funds` · `/api/koreaexim` | 증시 캘린더 · 증시 자금 · 수출입은행 환율/국제금리 | 2분~1시간 |
| `/api/replay/dates` · `/api/replay` · `/api/replay/status` | 장중 리플레이(5분·1분) 및 기록기 상태 | 60초~1시간 |
| `/s/{code}` | 종목 공유용 동적 OG 메타 + 종목 페이지 진입 경로 | 2분 |
| `/robots.txt` · `/sitemap.xml` · `/api/health` | 크롤러 안내 · 헬스체크 | 1일 / 없음 |

## 알아 둘 점

- 네이버 증권 API는 비공식 API이므로 예고 없이 바뀔 수 있어요.
- 정규장(15:30) 이후 시세에는 NXT·시간외 거래가 섞이며, 화면에서 KRX 종가 / NXT / 통합 시세를 전환할 수 있어요.
- 호가는 5단계까지 제공하며, 공매도 잔고는 KRX 로그인이 필요해 제외되어 있어요.
- 본 서비스는 정보 제공 목적이며 투자 판단의 근거로 쓰지 마세요.
