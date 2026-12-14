/* Jproject 로컬 엔진 (local_engine.js) — 폰 안에서 서버 없이 도는 순수 JS 코어
 * ---------------------------------------------------------------------------
 * 원본 projects/Jproject/core/{store,orchestrator,generator,reviewer,pipeline}.py 를
 * 안드로이드 WebView 안에서 그대로 돌도록 옮긴 것이다. 파이썬 서버 없이 동작한다.
 *
 * 화면(web/app.js)은 예전 그대로 fetch('/api/...') 를 부르고, 이 파일이 그 요청을
 * 가로채서 로컬 엔진의 답을 돌려준다(아래 fetchShim). 그래서 UI 코드는 건드리지 않는다.
 *
 *   POST /api/message   대화 → 규칙엔진(+외부 LLM) → 선택지/빌드/배포
 *   POST /api/choose    버튼형 선택지 확정(3분 로테이션·자동 확정 포함)
 *   GET  /api/state     화면이 0.9초마다 폴링하는 현재 상태
 *   GET  /api/project   프로젝트 파일(코드 탭)
 *   POST /api/action    select / build / deploy / rollback / recheck
 *   POST /api/settings  백엔드 가중치·키
 *   GET  /preview/<pid>/<file>  미리보기 파일 텍스트(코드 탭)
 * -------------------------------------------------------------------------*/
(function () {
  'use strict';

  var D = window.JP_DATA || {};
  var T = window.JP_TPL || {};
  var KIND_KEYWORDS = D.KIND_KEYWORDS || {};
  var THEMES = D.THEMES || [{ name: '네온 블루', accent: '#4F8CFF', accent2: '#22D3A7', bg: '#0B0E13' }];
  var DESIGNS = D.DESIGNS || {};
  var ACTION_WORDS = D.ACTION_WORDS || {};

  var GATE = '문제없이 이용 가능';
  var STATE_KEY = 'jp.state.v1';
  var FILES_PREFIX = 'jp.files.';
  var MAX_VERSIONS = 12;

  function now() { return Date.now() / 1000; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* =====================================================================
   * 0. 작은 도구들 — 해시(SHA-256), ZIP 쓰기, 바이트 수
   * =====================================================================*/
  var K256 = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256(bytes) {
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var l = bytes.length;
    var withPad = new Uint8Array(((l + 8) >> 6) * 64 + 64);
    withPad.set(bytes);
    withPad[l] = 0x80;
    var bits = l * 8;
    var dv = new DataView(withPad.buffer);
    dv.setUint32(withPad.length - 4, bits >>> 0);
    dv.setUint32(withPad.length - 8, Math.floor(bits / 4294967296));
    var w = new Int32Array(64);
    for (var off = 0; off < withPad.length; off += 64) {
      for (var i = 0; i < 16; i++) w[i] = dv.getInt32(off + i * 4);
      for (i = 16; i < 64; i++) {
        var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        var s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (i = 0; i < 64; i++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K256[i] + w[i]) | 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    var out = '';
    for (i = 0; i < 8; i++) out += ('00000000' + (H[i] >>> 0).toString(16)).slice(-8);
    return out;
  }
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  function utf8len(s) {
    try { return new TextEncoder().encode(s).length; } catch (e) { return s.length * 2; }
  }
  function utf8bytes(s) {
    try { return new TextEncoder().encode(s); } catch (e) {
      var b = new Uint8Array(s.length);
      for (var i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
      return b;
    }
  }
  function bytesToB64(bytes) {
    var s = '', chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(s);
  }

  /* --- ZIP (무압축 store). 생성 앱 한 벌은 수십 KB 라 충분하다. ---------- */
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function dosTime(d) {
    return {
      time: ((d.getHours() << 11) | (d.getMinutes() << 5) | (Math.floor(d.getSeconds() / 2))) & 0xFFFF,
      date: (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF
    };
  }
  function makeZip(files) {
    var names = Object.keys(files).sort();
    var parts = [], central = [], offset = 0;
    var dt = dosTime(new Date());
    names.forEach(function (name) {
      var data = utf8bytes(files[name]);
      var nameB = utf8bytes(name);
      var crc = crc32(data);
      var local = new Uint8Array(30 + nameB.length);
      var dv = new DataView(local.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0x0800, true);            /* UTF-8 이름 */
      dv.setUint16(8, 0, true);                 /* store */
      dv.setUint16(10, dt.time, true);
      dv.setUint16(12, dt.date, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, data.length, true);
      dv.setUint32(22, data.length, true);
      dv.setUint16(26, nameB.length, true);
      dv.setUint16(28, 0, true);
      local.set(nameB, 30);
      parts.push(local, data);

      var cen = new Uint8Array(46 + nameB.length);
      var cv = new DataView(cen.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dt.time, true);
      cv.setUint16(14, dt.date, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameB.length, true);
      cv.setUint32(42, offset, true);
      cen.set(nameB, 46);
      central.push(cen);
      offset += local.length + data.length;
    });
    var cenSize = central.reduce(function (a, b) { return a + b.length; }, 0);
    var end = new Uint8Array(22);
    var ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, names.length, true);
    ev.setUint16(10, names.length, true);
    ev.setUint32(12, cenSize, true);
    ev.setUint32(16, offset, true);
    var total = offset + cenSize + 22;
    var out = new Uint8Array(total), p = 0;
    parts.concat(central, [end]).forEach(function (b) { out.set(b, p); p += b.length; });
    return out;
  }

  /* =====================================================================
   * 1. 저장소(store.py) — 상태는 localStorage 하나. 원자적으로 쓰고,
   *    값이 깨지면 _broken 에 보관한 뒤 빈 상태로 시작한다.
   * =====================================================================*/
  function lget(k) {
    try { return window.localStorage.getItem(k); } catch (e) { return null; }
  }
  function lset(k, v) {
    try { window.localStorage.setItem(k, v); return true; } catch (e) { return false; }
  }
  function ldel(k) { try { window.localStorage.removeItem(k); } catch (e) { } }

  function emptyState() {
    return {
      schema: 1,
      version: 0,
      createdAt: now(),
      projects: {},
      activeProject: null,
      messages: [],
      task: null,
      chooser: null,
      review: null,
      files: {},                       /* "<pid>#<version>" -> {파일명: 내용} */
      orchestrator: {
        name: 'Jproject Core',
        backends: [
          { id: 'local-rule', name: '로컬 규칙 엔진', enabled: true, weight: 1.0, kind: 'rule', note: '키 없이 항상 동작' },
          { id: 'external-llm', name: '외부 LLM 어댑터', enabled: true, weight: 0.7, kind: 'openai', note: 'API 키를 넣으면 함께 비교' }
        ],
        apiKey: '',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        lastScores: []
      },
      settings: { rotationSeconds: 180, maxSets: 5, reviewGate: GATE },
      deploys: [],
      seq: 1,
      app: { installed: '', patchVersion: '', lastCheck: 0 }
    };
  }

  var state = null;

  function loadState() {
    var raw = lget(STATE_KEY);
    if (!raw) { state = emptyState(); return state; }
    var st;
    try {
      st = JSON.parse(raw);
      if (!st || typeof st !== 'object' || !st.projects) throw new Error('bad');
    } catch (e) {
      try { lset(STATE_KEY + '_broken', raw); } catch (e2) { }
      ldel(STATE_KEY);
      state = emptyState();
      return state;
    }
    var base = emptyState();
    Object.keys(base).forEach(function (k) { if (st[k] === undefined || st[k] === null) st[k] = base[k]; });
    if (!st.orchestrator || !st.orchestrator.backends) st.orchestrator = base.orchestrator;
    if (!st.settings) st.settings = base.settings;
    if (!st.files) st.files = {};
    state = st;
    return state;
  }

  function save() {
    try {
      state.version = (state.version || 0) + 1;
      /* 메시지는 최근 200개만 (원본 store.py 와 같다) */
      if (state.messages.length > 200) state.messages = state.messages.slice(-200);
      var ok = lset(STATE_KEY, JSON.stringify(state));
      if (!ok) {
        /* 저장 공간이 모자라면 오래된 버전 파일부터 버리고 한 번 더 */
        pruneFiles(4);
        lset(STATE_KEY, JSON.stringify(state));
      }
      return true;
    } catch (e) { return false; }
  }

  function pruneFiles(keep) {
    var keys = Object.keys(state.files || {});
    if (keys.length <= keep) return;
    keys.slice(0, keys.length - keep).forEach(function (k) { delete state.files[k]; });
  }

  function nextId(prefix) {
    var n = state.seq || 1;
    state.seq = n + 1;
    return prefix + '-' + n;
  }

  function addMessage(role, text, extra) {
    var msg = { id: nextId('m'), role: role, text: text, at: now() };
    if (extra) Object.keys(extra).forEach(function (k) { msg[k] = extra[k]; });
    state.messages.push(msg);
    if (state.messages.length > 200) state.messages = state.messages.slice(-200);
    return msg;
  }

  /* =====================================================================
   * 2. 오케스트레이터(orchestrator.py) — 앙상블 라우터
   * =====================================================================*/
  function classify(text) {
    var low = String(text).toLowerCase();
    var kind = null;
    Object.keys(KIND_KEYWORDS).some(function (k) {
      var hit = KIND_KEYWORDS[k].some(function (w) { return low.indexOf(w) >= 0; });
      if (hit) { kind = k; return true; }
      return false;
    });
    var action = 'chat';
    Object.keys(ACTION_WORDS).some(function (a) {
      var hit = ACTION_WORDS[a].some(function (w) { return low.indexOf(w) >= 0; });
      if (hit) { action = a; return true; }
      return false;
    });
    return { kind: kind, action: action };
  }

  function extractSpec(text) {
    var m = String(text).match(/([가-힣A-Za-z]{2,8})\s*별\s*([가-힣A-Za-z ]{2,14})/);
    var entity = '항목', metric = '수치';
    if (m) {
      entity = m[1];
      metric = m[2].replace(/(을|를|이|가|의|에|도|좀|기록|집계|통계|조회|보여|관리).*$/, '').trim();
    }
    if (!metric) metric = '건수';
    return { entity: entity, metric: metric.slice(0, 10) };
  }

  function cleanTitle(text) {
    var t = String(text || '').trim().replace(/["'`]/g, '');
    t = t.split(/[.!?。]/)[0];
    t = t.replace(/(같은|만들어줘|만들어|제작해줘|제작|해줘|좀|하나|프로그램|보여주는|보여줘|기록하고|관리하는|정리하는)/g, ' ');
    t = t.replace(/\s+/g, ' ').replace(/^[\s.,!~]+|[\s.,!~]+$/g, '');
    var words = t.split(' ');
    t = words.slice(0, 4).join(' ');
    var prev = null;
    while (prev !== t) {
      prev = t;
      t = t.replace(/(슈팅게임|슈터|게임|앱|페이지|사이트|도구|툴)$/, '').replace(/^[\s.,!~]+|[\s.,!~]+$/g, '');
    }
    t = t.replace(/\s+/g, ' ').replace(/^[\s.,!~]+|[\s.,!~]+$/g, '');
    if (!t) t = '새 프로젝트';
    return t.slice(0, 20);
  }

  function ruleBackend(text, ctx) {
    var c = classify(text);
    var kind = c.kind || ctx.kind || 'dashboard';
    var project = ctx.project || {};
    if (c.action === 'deploy') {
      return {
        text: '배포 화면으로 넘길게. 웹 산출물은 바로 내려받을 수 있는 링크로 만들고, 링크가 만료되면 다시 발급한다.',
        action: 'deploy', kind: kind, evidence: ['배포 절차 3단계', '링크 만료 대비'], conf: 0.86
      };
    }
    if (c.action === 'build' && project && project.id) {
      if (text.indexOf('만들') >= 0 || text.indexOf('제작') >= 0) {
        var ex0 = extractSpec(text);
        var t0 = (kind === 'record' && ex0.entity !== '항목') ? (ex0.entity + '별 ' + ex0.metric).slice(0, 20) : cleanTitle(text);
        return {
          text: '지금 ' + (project.name || '프로젝트') + '가 열려 있어. 새로 만들까, 지금 걸 고칠까? 버튼으로 골라줘.',
          action: 'ask_choice', kind: c.kind, choiceRole: 'scope', title: t0,
          entity: ex0.entity, metric: ex0.metric, evidence: ['기존 프로젝트 있음', '범위 확인 필요'], conf: 0.85
        };
      }
      return {
        text: (project.name || '이 프로젝트') + ' 다시 빌드할게. 끝나면 자동으로 검수에 올리고, 판정 나오는 대로 버전 올려서 알려줄게.',
        action: 'build', kind: kind, evidence: ['현재 사양 유지', '검수 게이트 통과까지 반복'], conf: 0.84
      };
    }
    if (c.action === 'modify' && project && project.id) {
      return {
        text: '수정 범위를 버튼으로 골라줘. 고른 것만 바꿔서 새 버전으로 올릴게.',
        action: 'ask_choice', kind: kind, choiceRole: 'modify',
        evidence: ['기존 사양 유지', '바뀐 부분만 재빌드'], conf: 0.82
      };
    }
    if (c.action === 'chat' && project && project.id) {
      return {
        text: '지금 상태는 이래. 다음에 뭘 할지 버튼으로 골라줘. 안 고르면 3분 뒤 알아서 다음 단계로 넘어가.',
        action: 'ask_choice', kind: kind, choiceRole: 'next', evidence: ['현재 버전 유지', '다음 단계 제안'], conf: 0.8
      };
    }
    if (!c.kind && !ctx.kind) {
      return {
        text: '어떤 종류로 만들까? 1·2·3 중에 눌러줘. 고르면 바로 시안 후보를 보여줄게.',
        action: 'ask_choice', kind: 'record', choiceRole: 'kind', title: cleanTitle(text),
        evidence: ['요청에 종류 단서 없음', '번호로 확인'], conf: 0.75
      };
    }
    var title = cleanTitle(text);
    var ex = extractSpec(text);
    if (kind === 'record' && ex.entity !== '항목') title = (ex.entity + '별 ' + ex.metric).slice(0, 20);
    var label = { shooter: '슈터 게임', dashboard: '관리 도구', record: '기록·통계 앱', landing: '소개 페이지' }[kind];
    return {
      text: '좋아. ' + title + ' — ' + label + '로 잡을게. 아래 1·2·3 중에 하나만 눌러줘. 3분 안에 고르면 바로 빌드하고, 안 고르면 다음 시안으로 넘어가며 최대 5세트까지 돌아.',
      action: 'ask_choice', kind: kind, title: title, choiceRole: 'design',
      entity: ex.entity, metric: ex.metric,
      evidence: ['요구 분석', '템플릿 후보 3개', '추천 점수'], conf: 0.9
    };
  }

  /* --- 외부 LLM(OpenAI 호환). 키가 없으면 조용히 건너뛴다. --------------- */
  function externalBackend(text) {
    var o = state.orchestrator;
    if (!o.apiKey) return Promise.resolve(null);
    var cfg = o;
    var payload = {
      model: cfg.model || 'gpt-4o-mini',
      messages: [
        { role: 'system', content: '너는 Jproject의 어시스턴트다. 한국어 반말로, 2문장 이내로 답한다. 사용자는 비개발자다. 선택을 요구할 때는 반드시 1. 2. 3. 번호 후보를 제시한다.' },
        { role: 'user', content: text }
      ],
      temperature: 0.4,
      max_tokens: 220
    };
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 20000);
    return fetch(String(cfg.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
      body: JSON.stringify(payload),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) { return r.json(); }).then(function (data) {
      var txt = (((data || {}).choices || [{}])[0].message || {}).content;
      if (!txt) return null;
      return { text: String(txt).trim(), action: 'chat', evidence: ['외부 LLM 응답'], conf: 0.6 };
    }).catch(function (e) {
      return { text: '', action: 'error', evidence: ['오류: ' + ((e && e.name) || 'Network')], conf: 0.0 };
    }).then(function (v) { clearTimeout(timer); return v; });
  }

  function tokens(t) {
    var m = String(t).toLowerCase().match(/[가-힣A-Za-z0-9]{2,}/g) || [];
    var s = {};
    m.forEach(function (x) { s[x] = 1; });
    return s;
  }
  function jaccard(a, b) {
    var ka = Object.keys(a), kb = Object.keys(b);
    if (!ka.length || !kb.length) return 0;
    var inter = 0;
    ka.forEach(function (k) { if (b[k]) inter++; });
    var union = ka.length + kb.length - inter;
    return union ? inter / union : 0;
  }

  function scoreCandidates(cands, backends) {
    var weights = {};
    backends.forEach(function (b) { weights[b.id] = (b.enabled === false ? 0 : (b.weight === undefined ? 1 : b.weight)); });
    var scored = [];
    cands.forEach(function (c) {
      if (!c || !c.text) return;
      var toks = tokens(c.text);
      var others = cands.filter(function (o) { return o !== c && o && o.text; }).map(function (o) { return tokens(o.text); });
      var consistency = 0;
      if (others.length) {
        consistency = others.reduce(function (a, o) { return a + jaccard(toks, o); }, 0) / others.length;
      }
      var evidence = Math.min((c.evidence || []).length, 5) / 5;
      var n = c.text.length, lo = 40, hi = 220;
      var lengthFit = (n >= lo && n <= hi) ? 1 : Math.max(0, 1 - Math.abs(n - (n < lo ? lo : hi)) / hi);
      var w = weights[c.backend] === undefined ? 0.5 : weights[c.backend];
      var s = (0.30 * consistency + 0.28 * evidence + 0.22 * lengthFit + 0.20 * (c.conf === undefined ? 0.5 : c.conf)) * w;
      var o2 = JSON.parse(JSON.stringify(c));
      o2.score = Math.round(s * 1000) / 1000;
      o2.parts = {
        '일관성': Math.round(consistency * 100) / 100,
        '근거': Math.round(evidence * 100) / 100,
        '길이': Math.round(lengthFit * 100) / 100,
        '확신': Math.round((c.conf === undefined ? 0.5 : c.conf) * 100) / 100
      };
      o2.weight = w;
      scored.push(o2);
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored;
  }

  function splitSents(t) {
    var m = String(t).match(/[^.!?。]+[.!?。]?/g) || [];
    return m.map(function (s) { return s.trim(); }).filter(Boolean);
  }
  function synthesize(a, b) {
    var seen = {}, out = [];
    splitSents(a.text).concat(splitSents(b.text)).forEach(function (s) {
      var k = s.slice(0, 24);
      if (!seen[k]) { seen[k] = 1; out.push(s); }
    });
    var merged = out.join(' ');
    if (merged.length > 320) merged = splitSents(a.text).join(' ');
    var o = JSON.parse(JSON.stringify(a));
    o.text = merged;
    o.synthesizedFrom = [a.backend, b.backend];
    return o;
  }

  function respond(text, ctx) {
    var cands = [];
    var rule = ruleBackend(text, ctx);
    if (rule) { rule.backend = 'local-rule'; cands.push(rule); }
    var o = state.orchestrator;
    var extEnabled = (o.backends || []).every(function (b) { return b.id !== 'external-llm' || b.enabled !== false; });
    var extPromise = extEnabled ? externalBackend(text) : Promise.resolve(null);
    return extPromise.then(function (ext) {
      if (ext && ext.text) { ext.backend = 'external-llm'; cands.push(ext); }
      var scored = scoreCandidates(cands, o.backends || []);
      if (!scored.length) {
        return { reply: '지금은 답을 만들지 못했어. 다시 한 번만 말해줘.', action: 'chat', scores: [] };
      }
      var best = scored[0];
      if (scored.length > 1 && (best.score - scored[1].score) < 0.05) best = synthesize(best, scored[1]);
      var out = {
        reply: best.text,
        action: best.action || 'chat',
        kind: best.kind,
        title: best.title,
        choiceRole: best.choiceRole,
        entity: best.entity, metric: best.metric,
        scores: scored.map(function (s) {
          return {
            backend: s.backend, name: s.name || s.backend, score: s.score, parts: s.parts,
            excerpt: String(s.text).slice(0, 60)
          };
        }),
        engine: 'Jproject Core (앙상블: ' + scored.map(function (s) { return s.backend || '?'; }).join(', ') + ')',
        synthesized: !!best.synthesizedFrom
      };
      o.lastScores = out.scores;
      return out;
    });
  }

  function designSet(kind, index) {
    var sets = DESIGNS[kind] || DESIGNS.dashboard || [];
    if (!sets.length) sets = [[['기본형', '가장 단순한 형태', 80, kind || 'dashboard']]];
    var opts = sets[index % sets.length];
    var theme = THEMES[index % THEMES.length];
    function breakdown(score) {
      var req = Math.round(score * 0.40), clarity = Math.round(score * 0.30);
      return { '요구 적합': req, '화면 명확': clarity, '구현 안정': score - req - clarity };
    }
    return {
      index: index,
      options: opts.map(function (o, i) {
        return {
          n: i + 1, label: o[0], desc: o[1], score: o[2], kind: o[3],
          theme: theme, features: [], breakdown: breakdown(o[2])
        };
      }),
      theme: theme
    };
  }

  /* =====================================================================
   * 3. 생성기(generator.py) — 고른 시안을 실제 HTML/JS 파일로
   * =====================================================================*/
  function baseCss(theme) {
    return T.BASE_CSS.replace(/__ACCENT__/g, theme.accent)
      .replace(/__ACCENT2__/g, theme.accent2)
      .replace(/__BG__/g, theme.bg);
  }

  var TEMPLATES = {
    shooter: function () { return [T.SHOOTER_HTML, T.SHOOTER_JS, 'index.html', 'game.js']; },
    dashboard: function () { return [T.DASH_HTML, T.DASH_JS, 'index.html', 'app.js']; },
    record: function () { return [T.RECORD_HTML, T.RECORD_JS, 'index.html', 'app.js']; },
    landing: function () { return [T.LANDING_HTML, '', 'index.html', null]; }
  };

  function kindLabel(kind) {
    return { shooter: '슈터 게임', dashboard: '관리 도구', record: '기록·통계 앱', landing: '소개 페이지' }[kind] || '웹 앱';
  }

  function renderApp(spec, version) {
    var kind = spec.kind || 'dashboard';
    var tpl = (TEMPLATES[kind] || TEMPLATES.dashboard)();
    var html = tpl[0], js = tpl[1], htmlName = tpl[2], jsName = tpl[3];
    var theme = spec.theme || THEMES[0];
    var title = spec.title || 'Jproject App';
    var sub = spec.subtitle || '필요한 것만 남긴 앱';
    var files = {};
    var body = html.replace(/__BASE__/g, baseCss(theme))
      .replace(/__TITLE__/g, title).replace(/__SUB__/g, sub)
      .replace(/__ENTITY__/g, spec.entity || '항목')
      .replace(/__METRIC__/g, spec.metric || '수치');
    if (jsName) {
      js = js.replace(/__SLUG__/g, spec.slug || 'app');
      body = body.replace(/__APP__/g, js).replace(/__GAME__/g, js);
      files[jsName] = js.trim() + '\n';
    }
    files[htmlName] = body;
    files['manifest.json'] = JSON.stringify({
      name: title, kind: kind, version: version, theme: theme,
      generator: 'Jproject v1.0.0 (앱 내 로컬 엔진)', features: spec.features || []
    }, null, 2);
    files['build.sh'] = T.BUILD_SH.replace(/\{slug\}/g, spec.slug || 'app').replace(/\{version\}/g, version);
    files['README.md'] = T.README
      .replace(/\{title\}/g, title)
      .replace(/\{kind_label\}/g, kindLabel(kind))
      .replace(/\{script\}/g, jsName || 'index.html')
      .replace(/\{version\}/g, version)
      .replace(/\{date\}/g, spec.date || '');
    return files;
  }

  function slugify(text) {
    var s = String(text || '').replace(/[^0-9A-Za-z가-힣]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
    if (!s) s = 'app';
    return s.slice(0, 32);
  }

  /* =====================================================================
   * 4. 검수기(reviewer.py) — 정적 검수 + 자동 수정
   * =====================================================================*/
  function issue(code, level, msg, fixable) {
    return { code: code, level: level, msg: msg, fixable: fixable !== false };
  }

  function reviewCheck(files) {
    var html = files['index.html'] || '';
    var issues = [];
    if (html.toLowerCase().indexOf('<!doctype html>') < 0) issues.push(issue('doctype', 'block', 'doctype 선언이 없다'));
    if (!/<html[^>]*\blang=/i.test(html)) issues.push(issue('lang', 'block', 'html lang 속성이 없다(한국어 화면인데 언어 미지정)'));
    if (!/<meta[^>]+name=["']viewport["']/i.test(html)) issues.push(issue('viewport', 'block', 'viewport 메타태그가 없어 폰에서 축소돼 보인다'));
    var m = html.match(/<title>([\s\S]*?)<\/title>/i);
    if (!m || m[1].trim().length < 4 || m[1].trim().length > 60) issues.push(issue('title', 'block', 'title이 없거나 60자를 넘는다'));
    if (/(src|href)=["']https?:\/\//i.test(html) && !/(src|href)=["']https?:\/\/[^"']*(fonts\.googleapis)/i.test(html)) {
      issues.push(issue('external', 'block', '외부 URL 자원을 불러온다(오프라인에서 깨질 수 있음)'));
    }
    var btnRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi, bm;
    while ((bm = btnRe.exec(html))) {
      var inner = bm[2].replace(/<[^>]+>/g, '').trim();
      if (!inner && bm[1].indexOf('aria-label') < 0) {
        issues.push(issue('btnlabel', 'block', '이름 없는 버튼이 있다(스크린리더가 못 읽음)'));
        break;
      }
    }
    if (html.indexOf('--accent') < 0) issues.push(issue('accent', 'block', '테마 강조색 변수(--accent)가 없다'));
    if (html.indexOf('min-height:48px') < 0 && html.indexOf('min-height: 48px') < 0) {
      issues.push(issue('tap', 'block', '버튼 최소 높이(48px) 규칙이 없어 손가락으로 누르기 어렵다'));
    }
    if (/\bTODO\b|lorem ipsum/i.test(html)) issues.push(issue('placeholder', 'block', 'TODO·임시 문구가 남아 있다'));
    if (!files['README.md']) issues.push(issue('readme', 'block', '사용법 README가 없다'));
    if (!files['manifest.json']) issues.push(issue('manifest', 'block', '빌드 정보 manifest가 없다'));
    var srcRe = /<script[^>]+src=["']([^"']+)["']/gi, sm;
    while ((sm = srcRe.exec(html))) {
      if (!files[sm[1]] && sm[1].indexOf('http') !== 0) {
        issues.push(issue('missingjs', 'block', '불러오는 스크립트 파일이 산출물에 없다: ' + sm[1]));
      }
    }
    if (html.indexOf('prefers-reduced-motion') < 0) issues.push(issue('motion', 'warn', '동작 줄이기(prefers-reduced-motion) 배려가 없다', false));
    if (utf8len(html) > 900000) issues.push(issue('size', 'warn', 'index.html이 900KB를 넘는다', false));

    var blocking = issues.filter(function (i) { return i.level === 'block'; });
    return {
      verdict: blocking.length ? '수정 필요' : GATE,
      passed: blocking.length === 0,
      issues: issues,
      blocking: blocking.length,
      source: '내장 정적 검수',
      checked: ['doctype', 'lang', 'viewport', 'title', 'external', 'btnlabel', 'accent', 'tap',
        'placeholder', 'readme', 'manifest', 'missingjs']
    };
  }

  function reviewAutofix(filesIn, spec, issues) {
    var files = JSON.parse(JSON.stringify(filesIn));
    var html = files['index.html'] || '';
    var fixed = [];
    var codes = {};
    issues.forEach(function (i) { if (i.fixable !== false) codes[i.code] = 1; });

    if (codes.doctype) {
      html = '<!doctype html>\n' + html.replace(/^\s*<!doctype[^>]*>\s*/i, '');
      fixed.push('doctype 추가');
    }
    if (codes.lang) {
      if (/<html/i.test(html)) {
        html = html.replace(/<html([^>]*)>/i, function (mm, g1) {
          return '<html' + (g1.indexOf('lang=') >= 0 ? '' : ' lang="ko"') + g1 + '>';
        });
      }
      fixed.push('lang=ko 지정');
    }
    if (codes.viewport) {
      html = html.replace(/(<meta[^>]+charset[^>]*>)/i, '$1\n<meta name="viewport" content="width=device-width,initial-scale=1">');
      if (html.indexOf('name="viewport"') < 0) {
        html = html.replace('<head>', '<head>\n<meta name="viewport" content="width=device-width,initial-scale=1">');
      }
      fixed.push('viewport 메타 추가');
    }
    if (codes.title) {
      var t = String(spec.title || 'Jproject App').slice(0, 58);
      if (/<title>[\s\S]*?<\/title>/i.test(html)) html = html.replace(/<title>[\s\S]*?<\/title>/i, '<title>' + t + '</title>');
      else html = html.replace('</head>', '<title>' + t + '</title>\n</head>');
      fixed.push('title 정리');
    }
    if (codes.external) {
      html = html.replace(/\s(src|href)=["']https?:\/\/[^"']*["']/gi, '');
      fixed.push('외부 URL 제거(오프라인 동작)');
    }
    if (codes.btnlabel) {
      html = html.replace(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi, function (mm, attrs, inner) {
        if (inner.replace(/<[^>]+>/g, '').trim() || attrs.indexOf('aria-label') >= 0) return mm;
        return '<button' + attrs + ' aria-label="버튼">' + inner + '</button>';
      });
      fixed.push('이름 없는 버튼에 aria-label 지정');
    }
    if (codes.accent) {
      var th = spec.theme || {};
      var a = th.accent || '#4F8CFF', a2 = th.accent2 || '#22D3A7', bg = th.bg || '#0B0E13';
      if (html.indexOf(':root{') >= 0) {
        html = html.replace(':root{', ':root{--accent:' + a + ';--accent2:' + a2 + ';--bg:' + bg + ';');
      } else {
        html = html.replace('</head>', '<style>:root{--accent:' + a + ';--accent2:' + a2 + ';--bg:' + bg + '}body{background:var(--bg);color:#EDF1F7}</style>\n</head>');
      }
      fixed.push('테마 변수 추가');
    }
    if (codes.tap) {
      if (html.indexOf('button{font:inherit') >= 0) html = html.replace('button{font:inherit', 'button{min-height:48px;font:inherit');
      else html = html.replace('</head>', '<style>button{min-height:48px}</style>\n</head>');
      fixed.push('버튼 최소 높이 48px');
    }
    if (codes.placeholder) {
      html = html.replace(/\bTODO\b/g, '할 일').replace(/lorem ipsum/gi, '예시 문구');
      fixed.push('임시 문구 제거');
    }
    if (codes.missingjs) {
      html = html.replace(/\s*<script[^>]+src=["'][^"']+["'][^>]*>\s*<\/script>/gi, '');
      fixed.push('없는 스크립트 참조 제거');
    }
    files['index.html'] = html;

    if (codes.readme) {
      files['README.md'] = T.README
        .replace(/\{title\}/g, spec.title || 'Jproject App')
        .replace(/\{kind_label\}/g, kindLabel(spec.kind))
        .replace(/\{script\}/g, 'app.js')
        .replace(/\{version\}/g, spec.version || '1.0')
        .replace(/\{date\}/g, spec.date || '');
      fixed.push('README 생성');
    }
    if (codes.manifest) {
      files['manifest.json'] = JSON.stringify({
        name: spec.title, kind: spec.kind, version: spec.version,
        generator: 'Jproject v1.0.0 (앱 내 로컬 엔진)'
      }, null, 2);
      fixed.push('manifest 생성');
    }
    return { files: files, fixed: fixed };
  }

  /* =====================================================================
   * 5. 실행 테스트 — 만든 앱을 iframe 에 진짜로 띄워 눌러본다
   *    (원본 runtime_test.py 의 headless 크로미움 자리에 WebView iframe)
   * =====================================================================*/
  var TEST_KEYS = /^jp-(dash|record)/;    /* 생성 앱이 쓰는 저장 키만 건드린다 */

  function runtimeTest(files, kind) {
    var html = files['index.html'] || '';
    var checks = [], errors = [];
    function add(name, ok, detail) { checks.push({ name: name, ok: !!ok, detail: String(detail === undefined ? '' : detail).slice(0, 160) }); }
    if (!html) {
      return Promise.resolve({ ok: false, skipped: false, checks: [add('index.html 있음', false, '파일 없음')], errors: ['index.html 없음'] });
    }
    var host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-9999px;top:0;width:412px;height:915px;overflow:hidden';
    var frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
    frame.style.cssText = 'width:412px;height:915px;border:0';
    host.appendChild(frame);
    document.body.appendChild(host);

    /* 테스트용 사본에만 오류 수집기를 심는다(산출물 자체는 건드리지 않는다) */
    var probe = '<script>window.__jpErrs=[];addEventListener("error",function(e){window.__jpErrs.push(String(e.message||e.error))});<\/script>';
    var doc = html.replace(/<head>/i, '<head>' + probe);

    function load(src) {
      return new Promise(function (res) {
        var done = false;
        function fin() { if (!done) { done = true; res(); } }
        frame.addEventListener('load', function h() { frame.removeEventListener('load', h); setTimeout(fin, 120); });
        frame.srcdoc = src;
        setTimeout(fin, 3500);
      });
    }
    function W() { return frame.contentWindow; }
    function Doc() { return frame.contentDocument || (W() && W().document); }
    function $(sel) { var d = Doc(); return d ? d.querySelector(sel) : null; }
    function $$(sel) { var d = Doc(); return d ? Array.prototype.slice.call(d.querySelectorAll(sel)) : []; }
    function text() { var d = Doc(); return d && d.body ? d.body.innerText : ''; }
    function type(el, v) {
      if (!el) return;
      el.focus();
      el.value = v;
      el.dispatchEvent(new (W().Event)('input', { bubbles: true }));
      el.dispatchEvent(new (W().Event)('change', { bubbles: true }));
    }

    return load(doc).then(function () {
      var title = (Doc() && Doc().title) || '';
      add('페이지가 열림', !!Doc() && !!Doc().body, title);
      add('제목 있음', title.length >= 2, title);
      var sub = null;
      if (kind === 'record' || kind === 'dashboard') {
        var inputs = $$('input');
        add('입력칸 있음', inputs.length >= 2, inputs.length);
        if (inputs.length >= 2) {
          type(inputs[0], '테스트 항목');
          type(inputs[1], kind === 'dashboard' ? '12000' : '7');
          var btn = $('button[type=submit]') || $('form button');
          if (btn) btn.click();
          sub = sleep(320).then(function () {
            add('입력 후 목록에 반영', text().indexOf('테스트 항목') >= 0, '');
            var keys = 0;
            try { keys = W().localStorage.length; } catch (e) { keys = 0; }
            add('브라우저에 저장됨', keys >= 1, keys);
            return load(doc);
          }).then(function () {
            add('새로고침 후 유지', text().indexOf('테스트 항목') >= 0, '');
            var ins = $$('input');
            if (ins.length >= 2) type(ins[0], '');
            if (ins.length >= 2) type(ins[1], '0');
            var btn2 = $('button[type=submit]') || $('form button');
            if (btn2) btn2.click();
            return sleep(220);
          }).then(function () {
            add('잘못된 입력에도 안 죽음', !!Doc() && !!Doc().body, '');
            var sel = $('#total') ? '#total' : '#sumNow';
            var el = $(sel);
            var sumTxt = el ? el.innerText : '';
            add('합계 표시', String(sumTxt).trim() !== '' && String(sumTxt).trim() !== '0', sumTxt);
            var before = $$('.row').length;
            if (before) {
              var del = $('.del') || $('.row');
              if (del) del.click();
              return sleep(260).then(function () {
                add('삭제 동작', $$('.row').length < before, before + '→' + $$('.row').length);
              });
            }
          }).then(function () {
            /* 저장값이 깨져 있어도 화면이 살아나는지 — 생성 앱 키만 건드린다 */
            var backup = {};
            try {
              var ls = W().localStorage;
              for (var i = 0; i < ls.length; i++) {
                var k = ls.key(i);
                if (TEST_KEYS.test(k) && !/_broken$/.test(k)) {
                  backup[k] = ls.getItem(k);
                  ls.setItem(k, '{broken json');
                }
              }
            } catch (e) { }
            return load(doc).then(function () {
              add('깨진 저장값 복구', !!Doc() && $$('input').length >= 1, '');
              try {
                var ls2 = W().localStorage;
                Object.keys(backup).forEach(function (k) { ls2.setItem(k, backup[k]); });
              } catch (e) { }
            });
          });
        }
      } else if (kind === 'shooter') {
        add('캔버스 있음', $$('canvas').length === 1, $$('canvas').length);
        var start = $('#start');
        if (start) start.click();
        sub = sleep(500).then(function () {
          add('시작 버튼 동작', !$('#over.show'), $('#over') ? $('#over').className : '');
          var hp = $('#hp');
          add('HUD 갱신', !!(hp && /^[0-9]+$/.test(String(hp.innerText).trim())), hp ? hp.innerText : '');
        });
      } else {
        add('히어로 있음', $$('h1').length >= 1, '');
        add('링크 있음', $$('a').length >= 2, $$('a').length);
      }
      return sub;
    }).then(function () {
      return sleep(200);
    }).then(function () {
      var errs = [];
      try { errs = (W() && W().__jpErrs) || []; } catch (e) { }
      add('자바스크립트 오류 없음', errs.length === 0, errs.slice(0, 3).join('; '));
      var ov = 0;
      try {
        var de = Doc().documentElement;
        ov = de.scrollWidth - de.clientWidth;
      } catch (e) { }
      add('가로로 넘치지 않음', ov <= 2, '넘침 ' + ov + 'px');
      /* 테스트가 남긴 생성 앱 저장값 정리 */
      try {
        var ls = W().localStorage, del = [];
        for (var i = 0; i < ls.length; i++) { var k = ls.key(i); if (TEST_KEYS.test(k)) del.push(k); }
        del.forEach(function (k) { ls.removeItem(k); });
      } catch (e) { }
      return { ok: checks.every(function (c) { return c.ok; }), skipped: false, checks: checks, errors: errors.slice(0, 5) };
    }).catch(function (e) {
      add('테스트 실행', false, ((e && e.name) || 'Error') + ': ' + ((e && e.message) || e));
      return { ok: false, skipped: false, checks: checks, errors: [String(e && e.message || e)] };
    }).then(function (res) {
      try { host.parentNode.removeChild(host); } catch (e) { }
      return res;
    });
  }

  /* =====================================================================
   * 6. 파이프라인(pipeline.py) — 빌드·검수 루프·버전·롤백·배포
   * =====================================================================*/
  var STEP_LABELS = ['기획', '화면 설계', '코드 생성', '빌드', '검수'];

  function newTask(title, steps) {
    var labels = steps || STEP_LABELS;
    var task = {
      id: nextId('t'), title: title, status: 'running', progress: 0, stage: labels[0],
      startedAt: now(), steps: labels.map(function (l) { return { label: l, status: 'idle', pct: 0 }; }),
      logs: []
    };
    state.task = task;
    return task;
  }
  function log(text, level) {
    var t = state.task;
    if (!t) return;
    var d = new Date();
    var hh = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) + ':' + ('0' + d.getSeconds()).slice(-2);
    t.logs.push({ t: hh, text: text, level: level || 'info' });
    if (t.logs.length > 120) t.logs = t.logs.slice(-120);
  }
  function step(i, pct, statusStr) {
    var t = state.task;
    if (!t) return;
    var s = t.steps[i];
    if (!s) return;
    s.pct = pct;
    s.status = statusStr || (pct >= 100 ? 'done' : 'run');
    t.stage = s.label;
    var total = t.steps.length;
    var done = t.steps.filter(function (x) { return x.status === 'done'; }).length;
    t.progress = Math.min(99, Math.round((done + (statusStr === 'done' ? 0 : pct / 100)) / total * 100));
  }
  function finishTask() {
    var t = state.task;
    if (!t) return;
    t.status = 'done'; t.progress = 100; t.stage = '완료';
    t.steps.forEach(function (s) { s.status = 'done'; s.pct = 100; });
  }

  function createProject(spec) {
    var pid = nextId('p');
    var slug = slugify(spec.title || 'app');
    var base = slug, n = 2;
    while (Object.keys(state.projects).some(function (k) { return state.projects[k].slug === slug; })) {
      slug = base + '-' + n; n++;
    }
    var project = {
      id: pid, slug: slug, name: spec.title || '새 프로젝트',
      kind: spec.kind || 'dashboard', theme: spec.theme,
      spec: spec, versions: [], activeVersion: null, createdAt: now(),
      platforms: { web: '대기', android: '앱 안에서 동작', steam: '빌드 서버 필요' }
    };
    state.projects[pid] = project;
    state.activeProject = pid;
    return project;
  }

  function versionTuple(v) {
    var m = String(v).match(/\d+/g) || [];
    return m.slice(0, 3).map(function (x) { return parseInt(x, 10) || 0; });
  }
  function nextVersion(project) {
    if (!project.versions.length) return '1.0.0';
    var last = project.versions.map(function (v) { return versionTuple(v.version); })
      .sort(function (a, b) { return (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]); }).pop();
    return last[0] + '.' + last[1] + '.' + (last[2] + 1);
  }

  function filesKey(pid, version) { return pid + '#' + version; }

  function publish(project, files, spec, reason) {
    var version = nextVersion(project);
    var zname = project.slug + '_v' + version + '.zip';
    var zip = makeZip(files);
    var size = zip.length;
    var digest = sha256(zip);
    var names = Object.keys(files);
    var ver = {
      version: version, at: now(), reason: reason, files: names.slice().sort(), size: size,
      artifact: { name: zname, bytes: size, sha256: digest },
      review: null, deploy: null
    };
    project.versions.push(ver);
    project.activeVersion = version;
    state.files[filesKey(project.id, version)] = files;
    /* 미리보기 서버(preview_host.js)가 읽는 현재 파일 */
    lset(FILES_PREFIX + project.id, JSON.stringify({ version: version, files: files }));
    trimVersions(project);
    save();
    return ver;
  }

  function trimVersions(project) {
    while (project.versions.length > MAX_VERSIONS) {
      var gone = project.versions.shift();
      delete state.files[filesKey(project.id, gone.version)];
    }
  }

  function buildOnce(project, reason) {
    var version = nextVersion(project);
    var spec = JSON.parse(JSON.stringify(project.spec || {}));
    var d = new Date();
    spec.version = version;
    spec.date = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2) +
      ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    spec.slug = project.slug;
    spec.title = project.name;
    var files = renderApp(spec, version);
    log('[3/5] 코드 생성 ..... 파일 ' + Object.keys(files).length + '개', 'ok');
    var ver = publish(project, files, spec, reason);
    log('[4/5] 빌드 ......... ' + Math.round(ver.size / 1024) + 'KB · ' + ver.artifact.name, 'ok');
    var rec = reviewCheck(files);
    log('[5/5] 정적 검수 ... ' + rec.verdict + (rec.passed ? '' : ' · 지적 ' + rec.blocking + '건'), rec.passed ? 'ok' : 'warn');
    ver.review = rec;
    return { ver: ver, files: files, spec: spec };
  }

  function runRuntime(ver, project) {
    return runtimeTest(state.files[filesKey(project.id, ver.version)] || {}, project.kind).then(function (rt) {
      if (!ver.review) ver.review = reviewCheck({});
      ver.review.runtime = rt;
      if (rt.skipped) { log('실행 테스트 생략 · ' + rt.reason, 'warn'); return true; }
      if (rt.ok) { log('실행 테스트 통과 · ' + rt.checks.length + '항목', 'ok'); return true; }
      var bad = rt.checks.filter(function (c) { return !c.ok; }).map(function (c) { return c.name; });
      log('실행 테스트 실패 · ' + bad.join(', ').slice(0, 80), 'err');
      ver.review.issues = (ver.review.issues || []).concat([{
        code: 'runtime', level: 'block', msg: '실행 테스트 실패: ' + bad.join(', '), fixable: false
      }]);
      vert_verdict(ver);
      return false;
    });
  }
  function vert_verdict(ver) {
    var blocking = (ver.review.issues || []).filter(function (i) { return i.level === 'block'; });
    ver.review.blocking = blocking.length;
    ver.review.passed = blocking.length === 0;
    ver.review.verdict = blocking.length ? '수정 필요(실행 테스트 실패)' : GATE;
  }

  function reviewLoop(project, maxRounds) {
    var latest = null, files = null, spec = null, rnd = 1;
    function nextRound() {
      if (rnd > maxRounds) {
        if (latest) log('최대 ' + maxRounds + '회 안에 통과 못 함 · 마지막 판정: ' + latest.review.verdict, 'err');
        return Promise.resolve(latest);
      }
      var built;
      if (!files) {
        built = buildOnce(project, '검수 ' + rnd + '차');
        latest = built.ver; files = built.files; spec = built.spec;
      } else {
        var ver = publish(project, files, spec, '검수 ' + rnd + '차(수정본)');
        log('수정본 빌드 · v' + ver.version, 'info');
        ver.review = reviewCheck(files);
        latest = ver;
        log('[5/5] 정적 검수 ... ' + ver.review.verdict, ver.review.passed ? 'ok' : 'warn');
      }
      var rec = latest.review;
      if (rec.passed) {
        return runRuntime(latest, project).then(function () {
          if (latest.review.passed) log('검수 통과 · v' + latest.version + ' · ' + latest.review.verdict, 'ok');
          return latest;
        });
      }
      var blocking = (rec.issues || []).filter(function (i) { return i.level === 'block'; });
      log('지적 ' + blocking.length + '건 → 자동 수정', 'warn');
      log(blocking.slice(0, 3).map(function (i) { return i.msg; }).join(', ').slice(0, 90), 'dim');
      var backupFiles = JSON.parse(JSON.stringify(files));
      var fix = reviewAutofix(files, spec, rec.issues);
      if (!fix.fixed.length) {
        log('자동 수정으로 고칠 수 없는 지적이 남았어', 'err');
        return Promise.resolve(latest);
      }
      log('수정 반영 · ' + fix.fixed.join(', ').slice(0, 80), 'info');
      files = fix.files;
      var v2 = reviewCheck(files);
      if (v2.passed) {
        var ver2 = publish(project, files, spec, '검수 ' + rnd + '차(수정본)');
        ver2.review = v2;
        return runRuntime(ver2, project).then(function (okRt) {
          if (okRt) { log('재검수 통과 · v' + ver2.version + ' · ' + v2.verdict, 'ok'); return ver2; }
          /* 실행 테스트 실패 — 수정본을 되돌리고 실패로 기록 */
          state.files[filesKey(project.id, ver2.version)] = backupFiles;
          lset(FILES_PREFIX + project.id, JSON.stringify({ version: ver2.version, files: backupFiles }));
          vert_verdict(ver2);
          return ver2;
        });
      }
      latest = publish(project, files, spec, '검수 ' + rnd + '차(수정본)');
      latest.review = v2;
      log('재검수 실패 · 지적 ' + v2.blocking + '건 · 백업 유지', 'warn');
      rnd++;
      return sleep(120).then(nextRound);
    }
    return nextRound();
  }

  function runBuild(projectId, reason) {
    var project = state.projects[projectId];
    if (!project) return Promise.resolve(null);
    if (project.building) return Promise.resolve(null);
    project.building = true;
    newTask(project.name + ' v' + nextVersion(project));
    save();
    var delays = [420, 520, 620, 560];
    return sleep(delays[0]).then(function () {
      step(0, 60);
      log('[1/5] 기획 ......... ' + (reason || '새 빌드'), 'dim');
      log('종류 ' + project.kind + ' · 테마 ' + ((project.theme || {}).name || '기본'), 'dim');
      step(0, 100);
      return sleep(delays[1]);
    }).then(function () {
      step(1, 70);
      log('[2/5] 화면 설계 ..... 상단 HUD · 본문 · 조작부', 'ok');
      step(1, 100);
      return sleep(delays[2]);
    }).then(function () {
      step(2, 30);
      step(2, 100);
      return sleep(delays[3]);
    }).then(function () {
      step(3, 40);
      return reviewLoop(project, 6).then(function (ver) {
        step(3, 100);
        step(4, 100);
        log('배포 준비 ......... 링크 대기 · 롤백 지점 v' + (ver ? ver.version : '-'), 'dim');
        if (ver) {
          state.review = {
            version: ver.version, verdict: ver.review.verdict, passed: ver.review.passed,
            issues: ver.review.issues, at: now(), project: project.id
          };
          addMessage('assistant',
            'v' + ver.version + ' 완료. 검수 판정: ' + ver.review.verdict + ' (' + (ver.review.issues || []).length +
            '건 지적). 배포 누르면 링크 나온다.', { kind: 'build_done', ref: { version: ver.version } });
        }
        finishTask();
        project.building = false;
        save();
        return ver;
      });
    }).catch(function (e) {
      var t = state.task;
      if (t) { t.status = 'failed'; log('오류: ' + ((e && e.name) || 'Error') + ': ' + ((e && e.message) || e), 'err'); }
      project.building = false;
      save();
      return null;
    });
  }

  /* --- 배포: 앱 안에서는 (1) GoFile 업로드(네이티브 경유) (2) 안 되면 기기에 저장 --- */
  function nativeBridge() {
    return (window.Android && window.Android.uploadGofile) ? window.Android : null;
  }

  function uploadGofile(name, b64) {
    var n = nativeBridge();
    if (!n) return Promise.resolve(null);
    var token = '';
    try { token = n.gofileStart(name, b64) || ''; } catch (e) { token = ''; }
    if (!token) return Promise.resolve(null);
    return new Promise(function (res) {
      var tries = 0;
      var iv = setInterval(function () {
        tries++;
        var st = null;
        try { st = JSON.parse(n.gofileState(token) || 'null'); } catch (e) { st = null; }
        if (st && (st.state === 'done' || st.state === 'error')) {
          clearInterval(iv);
          res(st.state === 'done' ? st : null);
        } else if (tries > 240) {      /* 60초 */
          clearInterval(iv);
          res(null);
        }
      }, 250);
    });
  }

  function httpStatus(url) {
    var n = window.Android;
    if (!n || !n.httpStatus) return Promise.resolve(0);
    return new Promise(function (res) {
      try { res(parseInt(n.httpStatus(url) || '0', 10) || 0); } catch (e) { res(0); }
    });
  }

  function deployVersion(project, version) {
    var ver = project.versions.filter(function (v) {
      return v.version === (version || project.activeVersion);
    })[0];
    if (!ver) return Promise.resolve({ ok: false, error: '버전 없음' });
    var files = state.files[filesKey(project.id, ver.version)] || {};
    var zip = makeZip(files);
    var name = ver.artifact.name;
    return uploadGofile(name, bytesToB64(zip)).then(function (up) {
      if (up && up.url) {
        return httpStatus(up.url).then(function (code) {
          var alive = code === 200 || code === 301 || code === 302;
          var dep = {
            at: now(), version: ver.version, target: 'GoFile', url: up.url,
            status: alive ? '공개' : '공개(확인 실패)', verified: alive,
            uploadedBytes: up.size || zip.length, sha256: ver.artifact.sha256,
            sizeMatch: !up.size || Number(up.size) === zip.length,
            note: 'GoFile 원클릭 링크' + (alive ? '' : ' · 링크 응답 확인 실패')
          };
          finishDeploy(project, ver, dep, '배포 완료 · GoFile · 링크 확인 ' + (alive ? 'OK' : '실패') + ' · ' + up.url, 'ok');
          return Object.assign({ ok: true }, dep);
        });
      }
      /* 폴백 — 폰 기기에 zip 저장 */
      var saved = '';
      try {
        saved = window.Android && window.Android.saveFile ? window.Android.saveFile(name, bytesToB64(zip)) : '';
      } catch (e) { saved = ''; }
      var dep2 = {
        at: now(), version: ver.version, target: '기기 저장',
        url: saved ? saved.replace(/^ok:/, '') : ('(저장 실패) ' + name),
        status: saved ? '저장됨' : '실패', verified: false,
        uploadedBytes: zip.length, sha256: ver.artifact.sha256, sizeMatch: true,
        note: saved ? '링크 업로드가 안 돼서 폰 다운로드 폴더에 저장했어' : '업로드·저장 모두 실패'
      };
      finishDeploy(project, ver, dep2, saved ? '배포 실패 → 기기 저장: ' + dep2.url : '배포 실패', saved ? 'warn' : 'err');
      return Object.assign({ ok: !!saved }, dep2);
    });
  }

  function finishDeploy(project, ver, dep, logText, level) {
    ver.deploy = dep;
    project.platforms.web = dep.status;
    state.deploys.unshift(Object.assign({}, dep, { project: project.id }));
    state.deploys = state.deploys.slice(0, 50);
    log(logText, level);
    save();
  }

  function recheckLink(project) {
    var ver = project.versions.filter(function (v) { return v.version === project.activeVersion; })[0];
    if (!ver || !ver.deploy) return Promise.resolve({ ok: false, error: '배포 기록 없음' });
    var url = ver.deploy.url || '';
    if (!/^https?:/i.test(url)) return Promise.resolve({ ok: false, error: '이 링크는 앱 밖에서 확인할 수 없어(기기 저장)' });
    return httpStatus(url).then(function (code) {
      if (code === 200 || code === 301 || code === 302) {
        ver.deploy.checkedAt = now();
        ver.deploy.verified = true;
        save();
        return { ok: true, alive: true, url: url };
      }
      return deployVersion(project, project.activeVersion).then(function (dep) {
        return { ok: !!dep.ok, alive: false, url: dep.url || '' };
      });
    });
  }

  function rollback(project, version) {
    var ver = project.versions.filter(function (v) { return v.version === version; })[0];
    if (!ver) return { ok: false, error: '그 버전이 없다' };
    var files = state.files[filesKey(project.id, version)];
    if (!files) return { ok: false, error: '그 버전 파일이 남아 있지 않아' };
    project.activeVersion = version;
    lset(FILES_PREFIX + project.id, JSON.stringify({ version: version, files: files }));
    save();
    return { ok: true, version: version, note: '현재 화면을 그 버전으로 되돌림' };
  }

  /* =====================================================================
   * 7. 선택지(서버 make_chooser / resolve_choice / tick)
   * =====================================================================*/
  function makeChooser(role, kind, title, question) {
    var secs = state.settings.rotationSeconds || 180;
    var maxSets = state.settings.maxSets || 5;
    var sets = [];
    if (role === 'design') {
      for (var i = 0; i < maxSets; i++) sets.push(designSet(kind, i));
    } else if (role === 'kind') {
      sets = [{
        index: 0, options: [
          { n: 1, label: '기록·통계 앱', desc: '입력한 값을 모아 합계·그래프로 보기', score: 88, kind: 'record', theme: null, features: [] },
          { n: 2, label: '슈터 게임', desc: '웨이브를 막는 탑뷰 사격', score: 80, kind: 'shooter', theme: null, features: [] },
          { n: 3, label: '가계부', desc: '수입·지출 기록과 잔액', score: 82, kind: 'dashboard', theme: null, features: [] }
        ]
      }];
      maxSets = 1;
    } else if (role === 'scope') {
      sets = [{
        index: 0, options: [
          { n: 1, label: '지금 프로젝트 수정', desc: '열려 있는 걸 고쳐서 새 버전', score: 86, kind: kind, theme: null, features: [] },
          { n: 2, label: '새로 만들기', desc: '디자인 후보부터 새로 고르기', score: 84, kind: kind, theme: null, features: [] },
          { n: 3, label: '그냥 다시 빌드', desc: '지금 사양 그대로 한 번 더', score: 70, kind: kind, theme: null, features: [] }
        ]
      }];
      maxSets = 1;
    } else if (role === 'modify') {
      sets = [{
        index: 0, options: [
          { n: 1, label: '색·테마 교체', desc: '강조색과 배경만 바꿔서 새 버전', score: 88, kind: kind, theme: THEMES[1], features: [] },
          { n: 2, label: '기능 추가', desc: '지금 앱에 기능 한 가지 더', score: 84, kind: kind, theme: THEMES[0], features: ['추가 기능'] },
          { n: 3, label: '문구 다듬기', desc: '화면 제목·설명 문장만 수정', score: 76, kind: kind, theme: THEMES[0], features: [] }
        ]
      }];
      maxSets = 1;
    } else {
      sets = [{
        index: 0, options: [
          { n: 1, label: '지금 버전 다시 빌드', desc: '코드·검수 한 바퀴 더', score: 86, kind: kind, theme: null, features: [] },
          { n: 2, label: '배포 링크 만들기', desc: 'GoFile 원클릭 링크 생성', score: 84, kind: kind, theme: null, features: [] },
          { n: 3, label: '새 시안으로 다시', desc: '디자인 후보부터 다시 고르기', score: 78, kind: kind, theme: null, features: [] }
        ]
      }];
      maxSets = 1;
    }
    var ch = {
      id: nextId('c'), role: role, kind: kind, title: title, question: question,
      sets: sets, setIndex: 0, maxSets: maxSets,
      deadline: now() + secs, secs: secs, status: 'open', chosen: null, rotations: 0
    };
    state.chooser = ch;
    return ch;
  }

  function resolveChoice(ch, opt, auto) {
    ch.status = auto ? 'auto' : 'chosen';
    ch.chosen = { n: opt.n, label: opt.label, auto: !!auto };
    var role = ch.role;
    var note = auto ? '3분 지나서 추천안으로 자동 확정했어' : (opt.n + '번 골랐어');
    var project = state.projects[state.activeProject || ''] || null;

    if (role === 'design') {
      var spec = {
        title: ch.title, kind: opt.kind || ch.kind,
        theme: opt.theme || THEMES[0], subtitle: opt.desc,
        features: opt.features || [], choice: opt.label,
        entity: ch.pendingEntity || '항목', metric: ch.pendingMetric || '수치'
      };
      var p = createProject(spec);
      addMessage('user', opt.n + '. ' + opt.label, { kind: 'choice' });
      addMessage('assistant', note + '. ' + opt.label + '로 확정. 지금 빌드 들어가고, 끝나면 검수까지 돌려서 보고할게.', { kind: 'text' });
      return { project: p.id };
    }
    if (role === 'kind') {
      addMessage('user', opt.n + '. ' + opt.label, { kind: 'choice' });
      var kind2 = opt.kind || 'record';
      var ch2 = makeChooser('design', kind2, ch.pendingTitle || '새 프로젝트', '디자인 후보 1·2·3 중에 골라줘');
      ch2.pendingKind = kind2;
      ch2.pendingTitle = ch.pendingTitle;
      ch2.pendingEntity = ch.pendingEntity;
      ch2.pendingMetric = ch.pendingMetric;
      addMessage('assistant', note + '. 이제 디자인 후보를 보여줄게.', { kind: 'chooser', ref: { chooser: ch2.id } });
      return { chooser: ch2.id };
    }
    if (role === 'scope' && project) {
      addMessage('user', opt.n + '. ' + opt.label, { kind: 'choice' });
      if (opt.n === 3) {
        addMessage('assistant', note + '. 그대로 다시 빌드할게.', { kind: 'text' });
        return { project: project.id, build: true };
      }
      if (opt.n === 1) {
        var ch3 = makeChooser('modify', project.kind, project.name, '어디를 고칠까? 버튼으로 골라줘');
        addMessage('assistant', '수정 범위를 골라줘.', { kind: 'chooser', ref: { chooser: ch3.id } });
        return { chooser: ch3.id };
      }
      if (!ch.pendingKind) {
        var chk = makeChooser('kind', 'record', ch.pendingTitle || '새 프로젝트', '어떤 종류로 만들까? 1·2·3 중에 눌러줘');
        chk.pendingTitle = ch.pendingTitle;
        chk.pendingEntity = ch.pendingEntity;
        chk.pendingMetric = ch.pendingMetric;
        addMessage('assistant', '새로 갈게. 먼저 종류를 골라줘.', { kind: 'chooser', ref: { chooser: chk.id } });
        return { chooser: chk.id };
      }
      var ch2b = makeChooser('design', ch.pendingKind || project.kind, ch.pendingTitle || '새 프로젝트', '새 디자인 후보 1·2·3 중에 골라줘');
      ch2b.pendingKind = ch.pendingKind;
      ch2b.pendingTitle = ch.pendingTitle;
      ch2b.pendingEntity = ch.pendingEntity;
      ch2b.pendingMetric = ch.pendingMetric;
      addMessage('assistant', '새로 갈게. 디자인 후보 골라줘.', { kind: 'chooser', ref: { chooser: ch2b.id } });
      return { chooser: ch2b.id };
    }
    if (role === 'modify' && project) {
      if (opt.n === 1) {
        project.spec.theme = opt.theme;
        project.theme = opt.theme;
      } else if (opt.n === 2) {
        project.spec.features = project.spec.features || [];
        project.spec.features.push('추가 기능 ' + (project.spec.features.length + 1));
        project.spec.subtitle = '기능을 한 가지 더 넣은 버전';
      } else {
        project.spec.subtitle = '문구를 다듬은 버전';
      }
      addMessage('user', opt.n + '. ' + opt.label, { kind: 'choice' });
      addMessage('assistant', note + '. 수정해서 새 버전으로 빌드할게.', { kind: 'text' });
      return { project: project.id, build: true };
    }
    if (role === 'next' && project) {
      addMessage('user', opt.n + '. ' + opt.label, { kind: 'choice' });
      if (opt.n === 2) return { project: project.id, deploy: true };
      if (opt.n === 3) {
        var ch2c = makeChooser('design', project.kind, project.name, '새 디자인 후보 1·2·3 중에 골라줘');
        addMessage('assistant', '새 시안으로 다시 갈게. 아래에서 골라줘.', { kind: 'chooser', ref: { chooser: ch2c.id } });
        return { chooser: ch2c.id };
      }
      addMessage('assistant', '다시 빌드할게.', { kind: 'text' });
      return { project: project.id, build: true };
    }
    return {};
  }

  /* 선택 결과 → 실제 빌드/배포. 화면이 기다리지 않도록 Promise 로 돌린다. */
  function applyChoiceResult(res, reason) {
    if (!res || !res.project) return Promise.resolve(res);
    if (res.deploy) {
      var project = state.projects[res.project];
      return deployVersion(project, null).then(function (dep) {
        addMessage('assistant', '배포 끝났어. 링크: ' + (dep.url || ''), { kind: 'deploy_done', ref: { url: dep.url, version: dep.version } });
        save();
        return res;
      });
    }
    if (res.build || res.project) return runBuild(res.project, reason).then(function () { return res; });
    return Promise.resolve(res);
  }

  function tick() {
    var ch = state.chooser;
    if (!ch || ch.status !== 'open') return false;
    var t = now();
    if (t < ch.deadline) return false;
    if (ch.setIndex + 1 < ch.maxSets) {
      ch.setIndex += 1;
      ch.rotations += 1;
      ch.deadline = t + ch.secs;
      addMessage('assistant', '3분 지나서 시안 세트 ' + (ch.setIndex + 1) + '로 넘어갔어. 아래에서 골라줘.',
        { kind: 'chooser', ref: { chooser: ch.id } });
      save();
      return true;
    }
    var best = ch.sets[ch.setIndex].options.reduce(function (a, b) { return b.score > a.score ? b : a; });
    var res = resolveChoice(ch, best, true);
    ch.status = 'auto';
    save();
    applyChoiceResult(res, '자동 확정 후 첫 빌드');
    return true;
  }

  /* =====================================================================
   * 8. 공개 상태(public_state / public_orch)
   * =====================================================================*/
  function publicOrch() {
    var o = state.orchestrator;
    return {
      name: o.name,
      backends: (o.backends || []).map(function (b) { return Object.assign({}, b); }),
      hasKey: !!o.apiKey,
      model: o.model,
      baseUrl: o.baseUrl,
      lastScores: o.lastScores || []
    };
  }

  function publicState() {
    var pid = state.activeProject;
    var project = pid ? state.projects[pid] : null;
    if (project) {
      project = Object.assign({}, project, {
        versions: project.versions.map(function (v) {
          var c = Object.assign({}, v);
          return c;
        })
      });
    }
    var ch = state.chooser;
    if (ch) {
      var c2 = Object.assign({}, ch);
      c2.remain = Math.max(0, Math.round(ch.deadline - now()));
      c2.set = ch.sets[ch.setIndex];
      c2.setCount = ch.maxSets;
      delete c2.sets;
      ch = c2;
    }
    return {
      messages: state.messages,
      task: state.task,
      chooser: ch,
      project: project,
      projects: Object.keys(state.projects).map(function (k) {
        var p = state.projects[k];
        return { id: p.id, name: p.name, slug: p.slug, versions: p.versions.length, activeVersion: p.activeVersion };
      }),
      review: state.review,
      orchestrator: publicOrch(),
      deploys: state.deploys,
      settings: state.settings,
      release: state.app,
      now: now()
    };
  }

  /* =====================================================================
   * 9. API — 서버(server.py)의 라우팅을 그대로 흉내낸다
   * =====================================================================*/
  function apiMessage(body) {
    var text = String((body || {}).text || '').trim();
    if (!text) return Promise.resolve([400, { ok: false, error: '빈 메시지' }]);
    addMessage('user', text);
    var pid = state.activeProject;
    var project = pid ? state.projects[pid] : null;
    save();
    return respond(text, { project: project, kind: project ? project.kind : null }).then(function (out) {
      addMessage('assistant', out.reply, { kind: 'text' });
      var result = { action: out.action };
      var after = Promise.resolve();
      if (out.action === 'ask_choice') {
        var role = out.choiceRole || 'design';
        var title = out.title || (project ? project.name : null) || '새 프로젝트';
        var ch = makeChooser(role, out.kind || 'dashboard', title, out.reply);
        ch.pendingKind = out.kind;
        ch.pendingTitle = out.title || title;
        ch.pendingEntity = out.entity;
        ch.pendingMetric = out.metric;
        addMessage('assistant', '', { kind: 'chooser', ref: { chooser: ch.id } });
        result.chooser = ch.id;
      } else if (out.action === 'build' && project) {
        after = runBuild(project.id, '사용자 요청 빌드');
        result.build = true;
      } else if (out.action === 'deploy' && project) {
        after = deployVersion(project, null).then(function (dep) {
          addMessage('assistant', '배포 링크: ' + dep.url, { kind: 'deploy_done', ref: { url: dep.url } });
          result.deploy = dep;
        });
      }
      save();
      return after.then(function () {
        save();
        return [200, Object.assign({ ok: true }, result, {
          reply: out.reply, engine: out.engine, scores: out.scores
        })];
      });
    });
  }

  function apiChoose(body) {
    body = body || {};
    if (body.cancel) {
      var ch = state.chooser;
      if (ch && ch.status === 'open') {
        ch.status = 'cancelled';
        addMessage('assistant', '선택지 닫았어. 필요하면 다시 말해줘.', { kind: 'text' });
        save();
      }
      return Promise.resolve([200, { ok: true, cancelled: true }]);
    }
    var ch2 = state.chooser;
    if (!ch2 || ch2.status !== 'open') return Promise.resolve([409, { ok: false, error: '열린 선택지 없음' }]);
    var idx = parseInt(body.option, 10);
    var opts = ch2.sets[ch2.setIndex].options;
    var opt = opts.filter(function (o) { return o.n === idx; })[0];
    if (!opt) return Promise.resolve([400, { ok: false, error: '없는 번호' }]);
    var res = resolveChoice(ch2, opt, false);
    save();
    var after = applyChoiceResult(res, res.build ? '수정 반영 빌드' : '첫 빌드');
    return after.then(function () {
      save();
      return [200, Object.assign({ ok: true }, res, { state: publicState() })];
    });
  }

  function apiAction(body) {
    body = body || {};
    var action = body.action;
    var pid = body.project || state.activeProject;
    var project = pid ? state.projects[pid] : null;
    if (action === 'select') {
      if (!project) return Promise.resolve([400, { ok: false, error: '프로젝트 없음' }]);
      state.activeProject = project.id;
      var f = state.files[filesKey(project.id, project.activeVersion)];
      if (f) lset(FILES_PREFIX + project.id, JSON.stringify({ version: project.activeVersion, files: f }));
      save();
      return Promise.resolve([200, { ok: true, project: project.id }]);
    }
    if (action === 'build') {
      if (!project) return Promise.resolve([400, { ok: false, error: '프로젝트 없음' }]);
      runBuild(project.id, '수동 빌드');
      return Promise.resolve([200, { ok: true, building: true }]);
    }
    if (action === 'deploy') {
      if (!project) return Promise.resolve([400, { ok: false, error: '프로젝트 없음' }]);
      return deployVersion(project, body.version).then(function (dep) {
        addMessage('assistant', '배포 링크: ' + dep.url, { kind: 'deploy_done', ref: { url: dep.url } });
        save();
        return [200, dep];
      });
    }
    if (action === 'rollback') {
      if (!project) return Promise.resolve([400, { ok: false, error: '프로젝트 없음' }]);
      var r = rollback(project, body.version);
      if (r.ok) addMessage('assistant', 'v' + r.version + '로 되돌렸어. 이전 버전으로 열린다.', { kind: 'text' });
      save();
      return Promise.resolve([200, r]);
    }
    if (action === 'recheck') {
      if (!project) return Promise.resolve([400, { ok: false, error: '프로젝트 없음' }]);
      return recheckLink(project).then(function (r) {
        if (r.url) addMessage('assistant', '링크 확인 결과: ' + r.url, { kind: 'deploy_done', ref: { url: r.url } });
        save();
        return [200, r];
      });
    }
    if (action === 'ask_design') {
      if (!project) return Promise.resolve([400, { ok: false, error: '프로젝트 없음' }]);
      var ch = makeChooser('design', project.kind, project.name, '새 디자인 후보 1·2·3 중에 골라줘');
      addMessage('assistant', '', { kind: 'chooser', ref: { chooser: ch.id } });
      save();
      return Promise.resolve([200, { ok: true, chooser: ch.id }]);
    }
    return Promise.resolve([400, { ok: false, error: '알 수 없는 action' }]);
  }

  function apiSettings(body) {
    body = body || {};
    var o = state.orchestrator;
    if ('apiKey' in body) o.apiKey = body.apiKey;
    if ('baseUrl' in body) o.baseUrl = body.baseUrl;
    if ('model' in body) o.model = body.model;
    (o.backends || []).forEach(function (b) {
      if (body.toggles && b.id in body.toggles) b.enabled = !!body.toggles[b.id];
      if (body.weights && b.id in body.weights) b.weight = Math.max(0, Math.min(1.5, parseFloat(body.weights[b.id]) || 0));
    });
    save();
    return Promise.resolve([200, { ok: true, orchestrator: publicOrch() }]);
  }

  function apiProject(query) {
    var pid = (query.get('id') || '') || state.activeProject;
    var project = pid ? state.projects[pid] : null;
    if (!project) return [404, { ok: false, error: '프로젝트 없음' }];
    var files = state.files[filesKey(project.id, project.activeVersion)] || {};
    return [200, {
      ok: true, project: project, files: Object.keys(files).sort(),
      code: files['index.html'] || ''
    }];
  }

  /* --- zip 내려받기(화면의 '받기'·'zip' 버튼이 부른다) ------------------ */
  function saveZip(pid, version, name) {
    var project = state.projects[pid || state.activeProject];
    if (!project) return 'fail:프로젝트 없음';
    var v = version || project.activeVersion;
    var files = state.files[filesKey(project.id, v)];
    if (!files) return 'fail:파일 없음';
    var zip = makeZip(files);
    var fname = name || (project.slug + '_v' + v + '.zip');
    var n = window.Android;
    if (n && n.saveFile) {
      try { return n.saveFile(fname, bytesToB64(zip)); } catch (e) { return 'fail:' + e; }
    }
    /* 브라우저(개발 확인용)에서는 그냥 다운로드 */
    try {
      var blob = new Blob([zip], { type: 'application/zip' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
      return 'ok:' + fname;
    } catch (e) { return 'fail:' + e; }
  }

  /* =====================================================================
   * 10. fetch 가로채기 — app.js 는 이 사실을 모른다
   * =====================================================================*/
  var origFetch = window.fetch ? window.fetch.bind(window) : null;

  function jsonResponse(obj, code) {
    return new Response(JSON.stringify(obj), {
      status: code || 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }

  function handle(method, path, query, body) {
    if (path === '/api/state') return Promise.resolve([200, publicState()]);
    if (path === '/api/project') return Promise.resolve(apiProject(query));
    if (method === 'POST' && path === '/api/message') return apiMessage(body);
    if (method === 'POST' && path === '/api/choose') return apiChoose(body);
    if (method === 'POST' && path === '/api/action') return apiAction(body);
    if (method === 'POST' && path === '/api/settings') return apiSettings(body);
    /* 미리보기 파일 텍스트 — /preview/<pid>/<file> */
    var pm = path.match(/^\/preview\/([^/]+)\/?(.*)$/);
    if (pm) {
      var project = state.projects[decodeURIComponent(pm[1])];
      if (!project) return Promise.resolve([404, { ok: false, error: 'no project' }]);
      var files = state.files[filesKey(project.id, project.activeVersion)] || {};
      var name = decodeURIComponent(pm[2] || 'index.html') || 'index.html';
      var content = files[name];
      if (content === undefined) return Promise.resolve([404, { ok: false, error: 'no file' }]);
      return Promise.resolve([200, content, 'text/plain; charset=utf-8']);
    }
    return Promise.resolve([404, { ok: false, error: 'no route' }]);
  }

  function installFetchShim() {
    if (!origFetch) return;
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var u;
      try { u = new URL(url, location.href); } catch (e) { return origFetch(input, init); }
      var local = (u.host === location.host || !u.host);
      var path = u.pathname;
      if (!local || !(/^\/api\//.test(path) || /^\/preview\//.test(path))) return origFetch(input, init);
      var method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      var body = null;
      if (init && init.body) { try { body = JSON.parse(init.body); } catch (e) { body = null; } }
      return handle(method, path, u.searchParams, body).then(function (r) {
        var payload = r[1];
        var ctype = r[2];
        if (ctype) {
          return new Response(String(payload), { status: r[0], headers: { 'Content-Type': ctype } });
        }
        return jsonResponse(payload, r[0]);
      }).catch(function (e) {
        return jsonResponse({ ok: false, error: String((e && e.message) || e) }, 500);
      });
    };
  }

  /* =====================================================================
   * 11. 부팅 — 상태 복구, 끊긴 작업 정리, 로테이션 타이머
   * =====================================================================*/
  function boot() {
    loadState();
    /* 앱이 꺼져서 작업이 끊겼으면 '중단됨'으로 정리 (recover_interrupted) */
    if (state.task && state.task.status === 'running') {
      state.task.status = 'interrupted';
      state.task.stage = '중단됨';
      log('앱이 꺼져서 작업이 중단됐어. 다시 빌드하면 같은 사양으로 새 버전이 나온다.', 'err');
      addMessage('assistant', '하던 작업이 중간에 끊겼어. [다시 빌드] 누르면 이어서 새 버전으로 만들게.', { kind: 'text' });
    }
    Object.keys(state.projects).forEach(function (k) { state.projects[k].building = false; });
    /* 미리보기용 현재 파일이 없으면 다시 심는다 */
    Object.keys(state.projects).forEach(function (k) {
      var p = state.projects[k];
      if (!lget(FILES_PREFIX + p.id)) {
        var f = state.files[filesKey(p.id, p.activeVersion)];
        if (f) lset(FILES_PREFIX + p.id, JSON.stringify({ version: p.activeVersion, files: f }));
      }
    });
    save();
    installFetchShim();
    setInterval(function () { if (tick()) save(); }, 1000);
    /* 네이티브가 읽는 앱 정보 */
    try {
      if (window.Android && window.Android.appInfo) {
        var info = JSON.parse(window.Android.appInfo() || 'null');
        if (info) state.app.installed = 'v' + info.name;
      }
      if (window.Android && window.Android.patchInfo) {
        state.app.patchVersion = window.Android.patchInfo() || '';
      }
    } catch (e) { }
  }

  window.JPEngine = {
    get state() { return state; },
    boot: boot,
    save: save,
    publicState: publicState,
    saveZip: saveZip,
    tick: tick,
    reset: function () { ldel(STATE_KEY); loadState(); save(); }
  };

  boot();
})();
