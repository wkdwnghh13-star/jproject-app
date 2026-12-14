# Jproject (app)

Jproject 안드로이드 앱의 **자동 업데이트 창고**입니다. 앱이 켜질 때 이 저장소의
`version.json` 을 먼저 읽고, 더 새 화면(웹 번들)이나 더 새 앱(APK)이 있으면
스스로 내려받아 적용합니다. 사용자가 누를 버튼은 없습니다.

```
version.json        현재 최신 버전 안내(앱·화면 버전, APK 파일 이름·크기)
web/                앱이 서빙하는 화면 번들 (핫패치 대상)
  index.html
  app.css
  app.js
  local_engine.js   서버 없이 도는 로컬 엔진(오케스트레이터·생성기·검수기·파이프라인)
  tpl_js.js         생성 앱 템플릿(원본 core/generator.py 에서 자동 추출)
  data_js.js        시안·테마 데이터(원본 core/orchestrator.py 에서 자동 추출)
```

- 앱(APK)은 Releases 탭의 `Jproject-v<버전>.apk` 로 배포합니다.
- `version.json` 의 `versionCode` 가 설치된 앱보다 크면 앱이 APK 를 받아 설치 화면을 엽니다.
- `webVersion` 이 설치된 화면보다 크면 `webFiles` 에 적힌 파일만 받아 갈아끼웁니다.

빌드: 원본 작업 폴더의 `build_apk.sh` (Gradle 없이 aapt2 + javac + d8 + apksigner).
