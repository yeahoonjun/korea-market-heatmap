# ROADMAP.md — 판세 로드맵

> 사용자 결정 `§3-23c`(2026-11-16 00:40) 및 `§3-37`(2026-11-16 01:10) 기준 단일 로드맵이에요.
> 옛 버전(`§3-19`, `§3-23`, `§3-23b`)은 [`DECISIONS.md`](DECISIONS.md)에 보존되어 있어요.
> **새 로드맵 항목은 사용자 지시 전까지 임의로 시작하지 않아요.**

## 완료된 항목

- **디자인 기준 이관** (`docs/standards/design.md`, `ux/std-template` · `ux/motion-rigid` · `ux/glass-liquid`) — 템플릿 · 시총순 지도 · 종목 페이지 · 해외 · 지표 · 아래 막대 · 뉴스 · 공시 · 리퀴드 글라스 · 단단한 이동 완료.
- **§3-37 ⓐ 시장 경보 배지** (`feat/market-alerts`) — `web/alerts.json` + 실시간 `hx` + 거래 재개 감지 완료.
- **§3-23c ② 거래 급증 · 52주 신고가/신저가 + §3-37 ③ 연속 순매수 배지** (`feat/marks-data`, `feat/badges`, `feat/badges-summary`) — `web/marks.json` + 지도 왼쪽 아래 표식 판 + `#bgl` 범례 필터 + 이미지 저장 표식 판(`extras.js`) 완료.
- **§3-23c ③ 장중 수급 지도 · 수급 순위 카드** (`§3-40`) — KIS 가집계(초대 전용) + 네이버 시장 3주체·프로그램 매매 + `src/flows` 완료.
- **§3-37 잔여 5종 + 공용 캐시 버스 (`Phase 1`)** — `KH.sharedFetch` + ① 같은 날 소식(`src/why`, 공시·종목뉴스·`web/theme_why`) + ② 일정 카운트다운(`KHCal.next`, 일정 탭·티커·요약 24시간 내) + ④ 화면 안 알림(`src/alerts`, 상·하한가 도달·풀림·근접 + 관심 3분 ±5% 급변) + ⑤-ⓑ 권리락·배당락(툴팁·빠른 보기·일봉 차트 마커) + ⑤-ⓒ 관심종목 소식 모아보기(뉴스 카드 `"관심"` 탭) 완료.
- **탐색력 강화 묶음 (`Phase 2`)** — 조건 검색 스크리너(`src/screener`, 6종 프리셋·시세/기간/수급/표식/경보 필터·`KH.filterCodes` 지도 강조·관심 그룹 저장·`#screen=` 링크 공유) + 프리·애프터마켓 NXT 장외 흐름 카드(`src/nxt`, 거래대금·상승·하락 순위·KRX 괴리·`KH.setBasis` 원클릭 전환) + 종목 페이지 동종업종·테마·관심 멀티 비교 탭(`src/compare`, 정규화 상대강도 SVG 차트·12개 지표 비교 표) 완료.
- **개인화 · 포트폴리오 · 숨은 데이터 개방 (`Phase 3`)** — 보유 종목 손익 · 한 줄 메모 · 내 보유 종목 히트맵 · 섹터 쏠림 진단(`src/portfolio`) + E2EE 암호화 동기화(`worker/src/sync.js` · `src/sync`, Web Crypto PBKDF2+AES-256-GCM 24시간 전달 코드 · 초대 전용 암호화 금고 · 파일 백업) + 컨센서스 변화 추이(`src/consensus`, 초대 전용 목표주가/EPS 추이 · 상향/괴리율 순위) 완료.
- **알림 · 데이터 심화 · 회전/요약 공유 (`Phase 4`)** — 가격 알림 & 장전(08:45)·마감(15:40) 브리핑(`worker/src/notify.js` · `src/notify`, 로컬 목표가 알림 + 초대 전용 텔레그램/HTTPS 웹훅 연동) + 증시 캘린더 2단계(`worker/src/calendar.js`, 발표 시각표 보강 · OpenDART 공정공시 잠정실적/IR · 주총 소집결의 슬림 추출) + 관세청 주요 품목 월별 수출(`worker/src/datago_customs.js` · `src/world`) + 핵심 기업집단(그룹) 보기(`§3-36`, `data/groups.json` · `src/groups` · 종목 헤더 칩) + 장중 섹터 회전 타임라인 & 오늘의 시장 요약 1장 PNG 저장(`src/rotation` · `src/summary`) 완료.

## 남은 순위

1. **미국 주식 (`Phase 5`)** (S&P 500 · 나스닥 100 핵심 100~150종목 폴링 히트맵, 해외 탭 서브뷰)
