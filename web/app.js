/* Jproject 프론트 — 상태는 엔진(local_engine.js)이 들고, 여기는 그리고 누르는 일만 한다.
   1.0.0 APK: 서버 없이 폰 안에서 돈다. fetch('/api/...') 는 local_engine.js 가 가로챈다.
   바뀐 점 — ① zip 내려받기는 [받기] 버튼(=기기에 저장) ② 미리보기는 앱 안 전체화면
   ③ 설정의 '앱 자체 배포' 자리에 [앱·자동 업데이트 정보] ④ 뒤로가기(window.jpBack). */
const S = {
  st: null, route: "chat", tab: "code", proj: null, sig: "", offset: 0,
  fileTab: "index.html", busy: false, lastMsgCount: 0, code: "", files: [], prevVer: "",
};

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");
const won = (n) => (n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + "MB" : Math.round(n / 1024) + "KB");
const hhmm = (t) => {
  const d = new Date(t * 1000);
  const today = new Date();
  const same = d.toDateString() === today.toDateString();
  const hm = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  return same ? "오늘 " + hm : (d.getMonth() + 1) + "/" + d.getDate() + " " + hm;
};

async function api(path, body) {
  const r = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  try { return await r.json(); } catch (e) { return { ok: false }; }
}

function toast(text) {
  const el = $("#toast");
  el.textContent = text;
  el.classList.add("on");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("on"), 2600);
}

function sheet(html) {
  $("#sheetBody").innerHTML = html;
  $("#sheet").hidden = false;
}
function closeSheet() { $("#sheet").hidden = true; }

/* ---------------------------------------------------------------- 조각 */

function remainText() {
  const ch = S.st && S.st.chooser;
  if (!ch || ch.status !== "open") return "";
  const left = Math.max(0, Math.round(ch.deadline - (Date.now() / 1000 + S.offset)));
  const m = Math.floor(left / 60), s = left % 60;
  return m + ":" + String(s).padStart(2, "0");
}

function taskCardHTML() {
  const t = S.st.task;
  if (!t) return "";
  const status = t.status === "running" ? "빌드 중" : t.status === "failed" ? "실패"
    : t.status === "interrupted" ? "중단됨" : "완료";
  const cls = t.status === "done" ? "green" : "amber";
  const steps = t.steps.map((s) => {
    const st = s.status === "done" ? "완료" : s.status === "run" ? "진행 " + s.pct + "%" : "대기";
    return `<div class="step ${s.status === "done" ? "done" : s.status === "run" ? "run" : ""}">
      <i class="dot"></i><span>${esc(s.label)}</span><span class="st">${st}</span></div>`;
  }).join("");
  const remain = t.status === "running" ? "약 1분 남음" : "";
  return `<div class="taskcard" data-task>
    <div class="top"><h3>${esc(t.title)}</h3><span class="pill ${cls}">${status}</span></div>
    <div class="bar"><i style="width:${t.progress}%"></i></div>
    <div class="meta"><span><b>${t.progress}%</b> ${esc(t.stage)} 단계</span><span>${remain}</span></div>
    <div class="steps">${steps}</div>
    <div class="task-foot">${t.status === "interrupted" || t.status === "failed"
      ? `<a href="#" data-act="build"><span>다시 빌드</span><span class="sep">/</span><span>실행 로그 보기</span></a>`
      : `<a href="#" data-act="taskLog">실행 로그 보기</a><span class="sep">/</span><a href="#" data-act="openPreview">미리보기</a>`}</div>
  </div>`;
}

function chooserHTML() {
  const ch = S.st.chooser;
  if (!ch || ch.status !== "open") return "";
  const bestOpt = ch.set.options.reduce((a, b) => (b.score > a.score ? b : a), ch.set.options[0]);
  const opts = ch.set.options.map((o) => {
    const best = bestOpt.score;
    return `<button class="opt" data-act="choose" data-n="${o.n}">
      <span class="num">${o.n}</span>
      <span class="txt"><b>${esc(o.label)}</b><small>${esc(o.desc)}</small></span>
      ${o.score === best ? '<span class="rec">추천</span>' : ""}
    </button>`;
  }).join("");
  return `<div class="choose" data-choose>
    <div class="head"><b>${esc(ch.question.length > 26 ? "디자인 후보" : ch.question)}</b>
      <span class="setno">시안 세트 ${ch.setIndex + 1}/${ch.setCount}</span>
      <span class="timer" data-timer>${remainText()}</span>
      <button class="rt-x" data-act="cancelChoose" aria-label="선택 취소">✕</button></div>
    <div class="tbar"><i data-tbar style="width:100%"></i></div>
    ${opts}
    <div class="note">${bestOpt && bestOpt.breakdown ? `<b style="color:#8A94A6">추천 ${bestOpt.score}점</b> · 요구 적합 ${bestOpt.breakdown["요구 적합"]} + 화면 명확 ${bestOpt.breakdown["화면 명확"]} + 구현 안정 ${bestOpt.breakdown["구현 안정"]}<br>` : ""}3분 안에 안 고르면 다음 시안 세트(색·구도가 다른 후보)로 넘어가고, 5세트 뒤엔 추천안으로 확정해.</div>
  </div>`;
}

function messagesHTML() {
  return S.st.messages.filter((m) => m.text || m.kind === "deploy_done").map((m) => {
    if (m.kind === "choice") return `<div class="msg choice"><div class="bub">${esc(m.text)}</div></div>`;
    if (m.kind === "deploy_done")
      return `<div class="msg assistant"><div class="bub">배포 끝났어. 링크 눌러서 바로 내려받아.<br>
        <a href="${esc(m.ref && m.ref.url)}" target="_blank" rel="noopener" style="color:#7EA6FF">${esc(m.ref && m.ref.url)}</a></div></div>`;
    return `<div class="msg ${m.role === "user" ? "user" : "assistant"}"><div class="bub">${esc(m.text)}</div></div>`;
  }).join("");
}

/* ---------------------------------------------------------------- 화면 */

function starterHTML() {
  if (S.st.messages.length) return "";
  return `<div class="msg assistant"><div class="bub">하고 싶은 걸 말로 하면 돼. 아래 버튼으로 바로 시작해도 되고.<br>
    시안은 3분 안에 안 고르면 알아서 다음 걸로 넘어가.</div></div>
    <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px">
      <button class="opt" data-act="starter" data-text="병원별 심사 건수를 기록하고 월별 통계 보여주는 프로그램 만들어줘">
        <span class="num">1</span><span class="txt"><b>기록·통계 앱</b><small>입력한 값을 모아 합계·그래프로</small></span></button>
      <button class="opt" data-act="starter" data-text="데드맨 핸드 같은 슈팅게임 만들어줘">
        <span class="num">2</span><span class="txt"><b>슈터 게임</b><small>웨이브를 막는 탑뷰 사격</small></span></button>
      <button class="opt" data-act="starter" data-text="장보기 가계부 만들어줘">
        <span class="num">3</span><span class="txt"><b>가계부</b><small>수입·지출 기록과 잔액</small></span></button>
    </div>`;
}

function screenChat() {
  const st = S.st;
  const running = st.task && st.task.status === "running" ? 1 : 0;
  const projectCount = st.projects.length;
  const quick = st.project ? `<div class="quick">
      <button class="btn" data-act="openPreview">실행</button>
      <button class="btn" data-act="quick" data-q="수정">수정</button>
      <button class="btn" data-act="quick" data-q="빌드">빌드</button>
      <button class="btn" data-act="quick" data-q="배포">배포</button></div>` : "";
  return `<div class="screen">
    <div class="chat-top">
      <div class="avatar">ㅎ</div>
      <div class="who">호야<small>${running ? "작업 중 " + running + "개 진행" : "대기 중"}</small></div>
      <button class="menu" data-act="menu" aria-label="메뉴">☰</button>
    </div>
    <div class="chip-row"><button class="chip" data-act="projects"><span>프로젝트 목록</span><span>${projectCount}개</span></button></div>
    <div class="scroll chat-scroll pad" id="chatScroll">
      ${starterHTML()}
      ${messagesHTML()}
      ${taskCardHTML()}
      ${chooserHTML()}
      ${quick}
      <div style="height:6px"></div>
    </div>
    <form class="composer" data-act="sendForm" onsubmit="return false">
      <input id="composer" placeholder="수정할 거나 다음 작업 말해줘" autocomplete="off" aria-label="메시지 입력">
      <button class="send" data-act="send" aria-label="보내기">↑</button>
    </form>
    <div class="foot-hint">파일 첨부 / 시안 요청 / 배포 지시 모두 여기서</div>
  </div>`;
}

function logHTML() {
  const t = S.st.task;
  const lines = [];
  lines.push(`<span class="cmd">$ ./build.sh --target web</span>`);
  if (t) for (const l of t.logs) {
    const cls = l.level === "ok" ? "ok" : l.level === "warn" ? "warn" : l.level === "err" ? "err" : "";
    lines.push(`<span class="${cls}">› ${esc(l.text)}</span>`);
  }
  if (t && t.status === "running") lines.push(`<span class="dim">· 작업 중…</span>`);
  if (!t) lines.push(`<span class="dim">아직 실행한 작업이 없어. 대화에서 주문하면 여기에 로그가 흐른다.</span>`);
  return `<div class="term" id="term">${lines.join("\n")}</div>`;
}

function artifactsHTML() {
  const p = S.st.project;
  if (!p) return `<div class="card"><h3>산출물</h3><div class="muted" style="font-size:13px">프로젝트가 없어.</div></div>`;
  const v = p.versions.find((x) => x.version === p.activeVersion) || p.versions[p.versions.length - 1];
  if (!v) return `<div class="card"><h3>산출물</h3><div class="muted" style="font-size:13px">아직 빌드 전이야.</div></div>`;
  return `<div class="card"><h3>산출물</h3>
    <div class="file"><i class="box"></i><span class="nm">${esc(v.artifact.name)}</span><span class="sz">${won(v.artifact.bytes)}</span>
      <button class="dl" data-act="savezip" data-v="${esc(v.version)}" data-name="${esc(v.artifact.name)}">받기</button></div>
    ${v.files.filter(f => !v.artifact.name.includes(f)).slice(0, 4).map((f) =>
      `<div class="file"><i class="box"></i><span class="nm">${esc(f)}</span><span class="sz">소스</span></div>`).join("")}
  </div>`;
}

function previewCardHTML() {
  const p = S.st.project;
  const has = p && p.versions.length;
  return `<div class="card"><h3>실시간 미리보기</h3>
    <div class="preview-box">
      <div class="play"></div>
      <div class="preview-meta">
        <div>해상도 <b>390 × 844</b></div>
        <div>${has ? "빌드 <b>v" + esc(p.activeVersion) + "</b>" : "빌드 <b>전</b>"}</div>
        <div>용량 <b>${has ? won((p.versions.find(x => x.version === p.activeVersion) || {}).size || 0) : "-"}</b></div>
      </div>
    </div>
    ${has ? `<button class="btn sm" style="margin-top:12px;width:100%" data-act="openPreview">앱 열어보기</button>` : ""}
  </div>`;
}

function screenRun() {
  const st = S.st, p = st.project;
  const tab = S.tab;
  const tabs = [["overview", "개요"], ["code", "코드"], ["log", "로그"], ["build", "빌드"]];
  let body = "";
  if (tab === "overview") {
    const v = p && (p.versions.find((x) => x.version === p.activeVersion) || {});
    body = `<div class="pad overview">
      <div class="card"><h3>${esc(p ? p.name : "프로젝트 없음")}</h3>
        <div class="kv"><span>종류</span><b>${p ? { shooter: "슈터 게임", dashboard: "관리 도구", record: "기록·통계 앱", landing: "소개 페이지" }[p.kind] || "웹 앱" : "-"}</b></div>
        <div class="kv"><span>현재 버전</span><b>${p ? "v" + esc(p.activeVersion || "-") : "-"}</b></div>
        <div class="kv"><span>검수 판정</span><b style="color:${v.review && v.review.passed ? "#34D399" : "#F5A524"}">${esc(v.review ? v.review.verdict : "미검수")}</b></div>
        <div class="kv"><span>버전 수</span><b>${p ? p.versions.length : 0}</b></div>
      </div>
      ${taskCardHTML()}
      <div class="card"><h3>이 앱은 이렇게 동작해</h3>
        <div class="muted" style="font-size:13px;line-height:1.7">대화로 주문 → 시안 1·2·3 버튼 → 코드 생성 → zip 빌드 → 정적 검수 → 통과하면 배포 링크.
        검수가 지적하면 스스로 고쳐 다시 빌드해.</div></div>
    </div>`;
  } else if (tab === "code") {
    body = codePane();
  } else if (tab === "log") {
    body = `<div class="pad">${logHTML()}</div>`;
  } else {
    body = `<div class="pad">${logHTML()}${artifactsHTML()}${previewCardHTML()}
      <div class="big-actions"><button class="btn" data-act="build">다시 빌드</button>
      <button class="btn primary" data-act="deploy">배포</button></div></div>`;
  }
  return `<div class="screen">
    <div class="mhead"><button class="back" data-act="chat" aria-label="뒤로">‹</button>
      <h1>${esc(p ? p.name : "실행")} ${p ? "<span class='muted'>v" + esc(p.activeVersion || "") + "</span>" : ""}</h1>
      <button class="right" data-act="openPreview">실행</button></div>
    <div class="tabs">${tabs.map(([k, l]) => `<button class="tab ${tab === k ? "on" : ""}" data-act="tab" data-tab="${k}">${l}</button>`).join("")}</div>
    <div class="scroll">${body}<div class="foot-hint">실패하면 여기서 원인까지 바로 보여줘요</div></div>
  </div>`;
}

function codePane() {
  const code = S.code || "";
  const files = (S.files && S.files.length) ? S.files : ["index.html", "app.js", "manifest.json", "README.md", "build.sh"];
  const lines = code.split("\n").map((l, i) =>
    `<div class="codeline"><span class="n">${i + 1}</span><span>${esc(l)}</span></div>`).join("");
  return `<div class="code-h">${files.map((f) => `<button class="f ${f === S.fileTab ? "on" : ""}" data-act="file" data-f="${esc(f)}">${esc(f)}</button>`).join("")}</div>
    <div class="code">${lines || '<div class="muted">코드가 아직 없어.</div>'}</div>`;
}

/* ---------------------------------------------------------------- 미리보기
   만든 앱(index.html)을 그대로 앱 안 iframe 에 띄운다. srcdoc 라서 오프라인에서도 돈다. */
function previewDoc() {
  const p = S.st && S.st.project;
  if (!p) return "";
  try {
    const raw = localStorage.getItem("jp.files." + p.id);
    const box = raw ? JSON.parse(raw) : null;
    if (box && box.files && box.files["index.html"]) return box.files["index.html"];
  } catch (e) { }
  return (S.code && S.code.indexOf("<html") >= 0) ? S.code : "";
}

function mountPreview() {
  const doc = previewDoc();
  const small = $("#prevMount");
  if (small && doc && small.getAttribute("srcdoc") !== doc) small.setAttribute("srcdoc", doc);
  const big = $("#bigPrev");
  if (big && doc && big.getAttribute("srcdoc") !== doc) big.setAttribute("srcdoc", doc);
}

function screenPreview() {
  const p = S.st && S.st.project;
  const v = p && (p.versions.find((x) => x.version === p.activeVersion) || {});
  const ok = v && v.review && v.review.passed;
  const doc = previewDoc();
  return `<div class="fullprev">
    <div class="fullhead">
      <button class="back" data-act="closePreview" aria-label="뒤로">‹</button>
      <div class="l"><h1>${esc(p ? p.name : "미리보기")}</h1>
        <small>${p ? "v" + esc(p.activeVersion || "-") : ""} ${v && v.review ? "· " + esc(ok ? "검수 통과" : "지적 있음") : ""}</small></div>
      <button class="right" data-act="closePreview">닫기</button></div>
    ${doc ? `<iframe id="bigPrev" class="bigprev" title="만든 앱 실행"></iframe>`
      : `<div class="pad"><div class="card"><h3>아직 만들어진 앱이 없어</h3>
        <div class="muted" style="font-size:13px;line-height:1.7">대화에서 주문하고 시안을 고르면 여기서 바로 돌려볼 수 있어.</div></div></div>`}
    <div class="fullfoot">${doc ? "이 화면은 방금 만든 앱이에요. 입력한 건 이 폰에만 저장됩니다." : ""}</div>
  </div>`;
}

function screenDeploy() {
  const st = S.st, p = st.project;
  const v = p && (p.versions.find((x) => x.version === p.activeVersion) || {});
  const dep = v && v.deploy;
  const versions = p ? p.versions.slice().reverse() : [];
  const rows = versions.map((ver) => {
    const passed = ver.review && ver.review.passed;
    const active = ver.version === p.activeVersion;
    return `<div class="vrow"><div class="l"><b>v${esc(ver.version)}</b>
      <small>${hhmm(ver.at)} · ${esc(ver.reason)}</small></div>
      <span class="r ${passed ? "" : "bad"}">${passed ? "검수 통과" : "지적 " + (ver.review ? ver.review.blocking : 0) + "건"}${ver.review && ver.review.runtime && ver.review.runtime.ok ? " · 실행 OK" : ""}</span>
      <button class="rb" data-act="savezip" data-v="${esc(ver.version)}" data-name="${esc(ver.artifact.name)}">zip</button>
      ${active ? "" : `<button class="rb" data-act="rollback" data-v="${esc(ver.version)}">롤백</button>`}
      </div>`;
  }).join("") || `<div class="muted" style="font-size:13px">빌드 기록이 아직 없어.</div>`;

  return `<div class="screen">
    <div class="mhead"><button class="back" data-act="chat" aria-label="뒤로">‹</button><h1>배포</h1>
      <button class="right" data-act="settings">설정</button></div>
    <div class="scroll pad">
      <div class="dcard"><div class="h"><b>Android</b><span class="pill green">앱 안에서 동작</span></div>
        <div class="v">v${esc(p ? p.activeVersion || "-" : "-")} · 웹 코드 공통</div>
        <div class="s muted">만든 앱은 이 Jproject 안에서 폰으로 그대로 열려요(오프라인).</div>
        <button class="act" data-act="platInfo" data-p="android">필요한 것 보기</button></div>
      <div class="dcard"><div class="h"><b>Windows / Steam</b><span class="pill">준비 중</span></div>
        <div class="v">v${esc(p ? p.activeVersion || "-" : "-")}</div>
        <div class="s muted">설치 파일은 전용 빌드가 필요해요.</div>
        <button class="act" data-act="platInfo" data-p="steam">필요한 것 보기</button></div>
      <div class="dcard"><div class="h"><b>Web 데모</b><span class="pill ${dep ? "green" : ""}">${dep ? "공개" : "대기"}</span></div>
        <div class="v">v${esc(p ? p.activeVersion || "-" : "-")}</div>
        <div class="s">${dep ? esc(dep.url) : "배포 누르면 GoFile 원클릭 링크가 나와요."}${dep && dep.verified === false ? ' <span class="dim">(응답 확인 실패)</span>' : ""}</div>
        ${dep ? `<div class="muted" style="font-size:10px;margin:-4px 0 8px;word-break:break-all">SHA-256 ${esc((dep.sha256 || "").slice(0, 16))}… · 업로드 크기 ${dep.sizeMatch ? "일치" : "불일치"}</div>` : ""}
        <div style="display:flex;gap:7px">
          ${dep ? `<button class="act" data-act="copy" data-url="${esc(dep.url)}">링크 복사</button>
                   <button class="act" data-act="recheck">링크 확인/재발급</button>` :
                 `<button class="act" data-act="deploy">지금 배포하기</button>`}
        </div></div>
      <div style="display:flex;align-items:center;margin:16px 0 9px"><b style="font-size:15px">버전 기록</b></div>
      ${rows}
      ${p && p.versions.length > 1 ? `<button class="rollback" data-act="rollback" data-v="${esc(prevVersion())}">직전 버전으로 되돌리기<b>롤백</b></button>` : ""}
      <div class="foot-hint">출시 버전은 내가 마지막에 한 번 더 확인할게요</div>
    </div>
  </div>`;
}

function prevVersion() {
  const p = S.st.project;
  if (!p || p.versions.length < 2) return "";
  const idx = p.versions.findIndex((x) => x.version === p.activeVersion);
  const target = p.versions[idx > 0 ? idx - 1 : p.versions.length - 2];
  return target ? target.version : "";
}

function screenSettings() {
  const o = S.st.orchestrator;
  const backends = o.backends.map((b) => `<div class="setrow">
    <div class="l">${esc(b.name)}<small>${esc(b.note)}</small></div>
    <button class="wbtn" data-act="weight" data-id="${b.id}" data-d="-0.1" aria-label="가중치 내리기">−</button>
    <span class="wval">${b.weight.toFixed(1)}</span>
    <button class="wbtn" data-act="weight" data-id="${b.id}" data-d="0.1" aria-label="가중치 올리기">+</button>
    <button class="sw ${b.enabled ? "on" : ""}" data-act="toggle" data-id="${b.id}" aria-label="${esc(b.name)} 켜기"><i></i></button>
  </div>`).join("");
  const scores = (o.lastScores || []).map((s) =>
    `${(s.backend || "").padEnd(14)} ${String(s.score).padStart(5)}  ${JSON.stringify(s.parts)}\n`).join("");
  return `<div class="screen">
    <div class="mhead"><button class="back" data-act="chat" aria-label="뒤로">‹</button><h1>설정</h1></div>
    <div class="scroll pad">
      <div class="card"><h3>${esc(o.name)}</h3>
        <div class="muted" style="font-size:13px;line-height:1.7">여러 백엔드의 답을 동시에 받아 비교·채점해 하나로 합쳐 보여줍니다.<br>
        <b style="color:#C3CBDA">파인튜닝된 단일 모델이 아니라 앙상블 라우터입니다.</b></div></div>
      <div class="card"><h3>백엔드</h3>${backends}</div>
      <div class="card"><h3>외부 API 키</h3>
        <input class="keyin" id="keyin" type="password" placeholder="${o.hasKey ? "저장돼 있음 (바꾸려면 입력)" : "sk-... (없어도 규칙 엔진만으로 동작)"}" aria-label="API 키">
        <div style="display:flex;gap:8px;margin-top:10px">
          <button class="btn sm" data-act="saveKey">키 저장</button>
          <button class="btn sm ghost" data-act="saveKey" data-clear="1">지우기</button></div>
        <div class="muted" style="font-size:12px;margin-top:8px">키는 이 컴퓨터의 data/state.json에만 저장됩니다.</div></div>
      <div class="card"><h3>마지막 응답 채점</h3>
        <div class="scoretbl">${scores ? esc(scores) : "아직 없어. 대화를 한 번 하면 채워져."}</div></div>
      <div class="card"><h3>앱 · 자동 업데이트</h3>
        <div class="kv"><span>설치된 앱</span><b>${esc((S.st.release && S.st.release.installed) || "Jproject v1.0.0")}</b></div>
        <div class="kv"><span>화면(번들)</span><b>${esc((S.st.release && S.st.release.patchVersion) || "기본 동봉")}</b></div>
        <div class="muted" style="font-size:11.5px;line-height:1.6;margin-top:6px">앱을 켤 때마다 새 화면·새 앱이 있는지 스스로 확인해서 알아서 바꿉니다. 누를 버튼은 없어요.</div></div>
      <div class="card"><h3>시안 회전</h3>
        <div class="kv"><span>한 세트 시간</span><b>3분</b></div>
        <div class="kv"><span>최대 세트</span><b>5세트</b></div>
        <div class="kv"><span>검수 게이트</span><b>${esc(S.st.settings.reviewGate || "문제없이 이용 가능")}</b></div></div>
      <div class="foot-hint">Jproject v0.3 · 검수 통과할 때까지 버전 올라감</div>
    </div></div>`;
}

function screenProjects() {
  const rows = S.st.projects.map((p) => `<button class="prow" data-act="select" data-id="${p.id}">
    <span class="ic">▣</span>
    <span class="l"><b>${esc(p.name)}</b><small>v${esc(p.activeVersion || "-")} · 버전 ${p.versions}개</small></span>
    <span class="muted" style="font-size:12px">${p.id === (S.st.project && S.st.project.id) ? "열림" : "›"}</span></button>`).join("");
  return `<div class="screen">
    <div class="mhead"><button class="back" data-act="chat" aria-label="뒤로">‹</button><h1>프로젝트 목록</h1>
      <button class="right" data-act="newProject">새 작업</button></div>
    <div class="scroll pad">
      ${rows || '<div class="muted" style="font-size:13px;padding:10px 0">아직 프로젝트가 없어. 대화로 주문해봐.</div>'}
      <div class="foot-hint">누르면 그 프로젝트로 전환</div>
    </div></div>`;
}

/* ---------------------------------------------------------------- 데스크톱 */

function desk() {
  const st = S.st, p = st.project;
  const msgs = st.messages.filter((m) => m.text).slice(-8).map((m) =>
    `<div class="rmsg ${m.role === "user" ? "user" : "assistant"}"><div class="b">${esc(m.text)}</div></div>`).join("");
  const task = st.task;
  const tcard = task ? `<div class="rcard"><div class="t">${esc(task.title)}<span class="p">${task.status === "running" ? "빌드 중" : "완료"}</span></div>
    <div class="bar"><i style="width:${task.progress}%"></i></div>
    <div class="m">${task.progress}% · ${esc(task.stage)} <span>${task.status === "running" ? "약 1분 남음" : ""}</span></div></div>` : "";
  const files = (S.files.length ? S.files : ["index.html", "app.js", "manifest.json", "README.md", "build.sh"])
    .map((f) => `<button class="frow ${f === S.fileTab ? "on" : ""}" data-act="file" data-f="${esc(f)}">${esc(f)}</button>`).join("");
  const code = (S.code || "").split("\n").slice(0, 60).map((l, i) =>
    `<div class="dline"><span class="n">${i + 1}</span><span>${esc(l)}</span></div>`).join("");
  const v = p && (p.versions.find((x) => x.version === p.activeVersion) || {});
  const logs = (task ? task.logs.slice(-8) : []).map((l) =>
    `<div><span class="${l.level === "ok" ? "ok" : l.level === "warn" ? "warn" : ""}">› ${esc(l.text)}</span></div>`).join("");
  const dep = st.deploys && st.deploys[0];
  const tab = S.tab;

  let center = "";
  if (tab === "code") center = `<div class="dcode">${code || '<span class="muted">코드가 아직 없어. 대화로 주문해봐.</span>'}</div>`;
  else if (tab === "log") center = `<div class="dcode" style="font-family:var(--mono);font-size:11.5px;line-height:1.9">${logs || '<span class="muted">로그 없음</span>'}</div>`;
  else if (tab === "build") center = `<div class="dcode"><div style="max-width:520px">${artifactsHTML()}${previewCardHTML()}</div></div>`;
  else center = `<div class="dcode"><div style="max-width:560px">${taskCardHTML()}
    <div class="card"><h3>${esc(p ? p.name : "프로젝트 없음")}</h3>
      <div class="kv"><span>현재 버전</span><b>${p ? "v" + esc(p.activeVersion || "-") : "-"}</b></div>
      <div class="kv"><span>검수</span><b>${esc(v.review ? v.review.verdict : "미검수")}</b></div>
      <div class="kv"><span>버전 수</span><b>${p ? p.versions.length : 0}</b></div></div></div></div>`;

  return `<div class="desk">
    <aside class="rail">
      <div class="brand"><span class="lg">ㅎ</span><div><b>호야 스튜디오</b><small>Jproject · v0.3</small></div>
        <span class="st">${task && task.status === "running" ? "실행 중" : ""}</span></div>
      <div class="rail-sec"><span>대화</span><button class="new" data-act="newProject">새 작업</button></div>
      <div class="rail-chat">${tcard}${msgs}</div>
      <div class="rail-sec"><span>파일</span><span>${S.files.length || 0}개</span></div>
      <div class="filelist">${files}</div>
      <form class="rail-input" data-act="sendForm" onsubmit="return false">
        <input id="composer" placeholder="수정할 거나 다음 작업 말해줘" aria-label="메시지 입력">
        <button class="s" data-act="send" aria-label="보내기">↑</button>
      </form>
    </aside>
    <main class="center">
      <div class="topbar">
        <button class="sel" data-act="projects">${esc(p ? p.name : "프로젝트 선택")} <span class="muted">▾</span></button>
        <span class="sp"></span>
        <button class="btn" data-act="openPreview">실행</button>
        <button class="btn" data-act="build">빌드</button>
        <button class="btn primary" data-act="deploy">배포</button>
        <span class="av">J</span>
      </div>
      <div class="ctabs">
        <button class="ctab ${tab === "code" ? "on bluetxt" : ""}" data-act="tab" data-tab="code">코드</button>
        <button class="ctab ${tab === "overview" ? "on" : ""}" data-act="tab" data-tab="overview">개요</button>
        <button class="ctab ${tab === "log" ? "on" : ""}" data-act="tab" data-tab="log">로그</button>
        <button class="ctab ${tab === "build" ? "on" : ""}" data-act="tab" data-tab="build">빌드</button>
      </div>
      ${center}
    </main>
    <aside class="side">
      <h4>실시간 미리보기<span class="r">390 × 844 · 60fps</span></h4>
      <div class="prevbox">${p ? `<iframe class="prev-frame" id="prevMount" title="미리보기" style="transform:scale(0.45)"></iframe>
        <button class="prevplay" data-act="openPreview"><i></i><span>데모 실행</span></button>` : ""}</div>
      <h4>빌드 정보</h4>
      <div class="sidebox"><div class="stats">
        <span>플랫폼</span><b>Web · Android 후보</b>
        <span>버전</span><b>${p ? esc(p.activeVersion || "-") : "-"}</b>
        <span>크기</span><b>${v && v.artifact ? won(v.artifact.bytes) : "-"}</b>
        <span>서명</span><b>${v ? "정적 검수 " + (v.review && v.review.passed ? "통과" : "지적") : "-"}</b>
        <span>상태</span><b style="color:#F5A524">${task ? "진행 " + task.progress + "%" : "대기"}</b>
      </div></div>
      <h4>터미널</h4>
      <div class="sidebox"><div class="dterm"><div class="cmd">$ ./build.sh --target web</div>${logs || '<div style="color:#5C6678">대기 중</div>'}</div></div>
      <h4>배포</h4>
      <div class="dcards">
        <div class="dc"><b>Google Play</b><span>키 필요</span></div>
        <div class="dc"><b>Steam</b><span class="g">준비 중</span></div>
        <div class="dc"><b>Web 데모</b><span class="${dep ? "g" : ""}">${dep ? "공개" : "대기"}</span></div>
      </div>
      <h4>버전 기록</h4>
      <div class="sidebox">${(p ? p.versions.slice().reverse().slice(0, 4) : []).map((ver) =>
        `<div class="commit"><b>v${esc(ver.version)}</b><span>${ver.review && ver.review.passed ? "검수 통과" : "지적"}</span></div>`).join("")
        || '<div class="commit"><span>기록 없음</span></div>'}</div>
    </aside>
  </div>`;
}

/* ---------------------------------------------------------------- 렌더 */

function sigOf(st) {
  const t = st.task || {};
  const ch = st.chooser || {};
  return [st.messages.length, t.progress, t.status, (t.logs || []).length,
    ch.id, ch.status, ch.setIndex, st.project && st.project.activeVersion,
    st.project && st.project.versions.length, st.route || "", S.route, S.tab,
    st.projects.length, st.orchestrator.lastScores.length, st.deploys.length].join("|");
}

function render() {
  const st = S.st;
  if (!st) return;
  const focus = document.activeElement && document.activeElement.id;
  const val = focus === "composer" ? document.activeElement.value : "";
  const isDesk = window.innerWidth >= 1000;
  let html;
  if (isDesk) html = desk();
  else if (S.route === "run") html = screenRun();
  else if (S.route === "preview") html = screenPreview();
  else if (S.route === "deploy") html = screenDeploy();
  else if (S.route === "settings") html = screenSettings();
  else if (S.route === "projects") html = screenProjects();
  else html = screenChat();
  $("#app").innerHTML = html;
  $("#app").dataset.route = isDesk ? "desk" : S.route;
  if (focus === "composer") {
    const el = $("#composer");
    if (el) { el.value = val; el.focus({ preventScroll: true }); }
  }
  const sc = $("#chatScroll");
  if (sc) sc.scrollTop = sc.scrollHeight;
  mountPreview();
  updateTimer();
}

function updateTimer() {
  const ch = S.st && S.st.chooser;
  const el = $("[data-timer]");
  const bar = $("[data-tbar]");
  if (!ch || ch.status !== "open" || !el) return;
  el.textContent = remainText();
  const left = Math.max(0, ch.deadline - (Date.now() / 1000 + S.offset));
  if (bar) bar.style.width = Math.max(0, Math.min(100, left / ch.secs * 100)) + "%";
}

async function refresh() {
  const st = await api("/api/state");
  if (!st || !st.messages) return;
  S.st = st;
  S.offset = st.now - Date.now() / 1000;
  const sig = sigOf(st);
  if (sig !== S.sig) {
    S.sig = sig;
    if (st.project) {
      if (!S.proj || S.proj !== st.project.id) { S.proj = st.project.id; S.prevVer = ""; }
      /* 같은 프로젝트라도 새 버전이 생기면 코드·파일 목록을 다시 읽는다 */
      if (S.prevVer !== st.project.activeVersion) {
        S.prevVer = st.project.activeVersion;
        loadProject();
      }
    }
    render();
  }
}

async function loadProject() {
  const p = S.st && S.st.project;
  if (!p) { S.code = ""; S.files = []; return; }
  const r = await api("/api/project?id=" + p.id);
  if (r.ok) { S.code = r.code; S.files = r.files; render(); }
}

/* ---------------------------------------------------------------- 동작 */

async function send() {
  const el = $("#composer");
  const text = (el && el.value || "").trim();
  if (!text || S.busy) return;
  S.busy = true;
  el.value = "";
  await api("/api/message", { text });
  await refresh();
  S.busy = false;
}

async function act(name, el) {
  if (name === "send") return send();
  /* 메뉴 시트에서 화면을 옴길 때 시트를 먼저 닫는다(가림 방지) */
  if (name === "chat" || name === "projects" || name === "settings" || name === "deployScreen") closeSheet();
  if (name === "chat") { S.route = "chat"; return render(); }
  if (name === "menu") {
    return sheet(`<h3>메뉴</h3>
      <button class="btn" style="width:100%;margin-bottom:8px" data-act="projects">프로젝트 목록</button>
      <button class="btn" style="width:100%;margin-bottom:8px" data-act="deployScreen">배포</button>
      <button class="btn" style="width:100%" data-act="settings">설정</button>`);
  }
  if (name === "closeSheet") return closeSheet();
  if (name === "projects") { S.route = "projects"; return render(); }
  if (name === "deployScreen") { S.route = "deploy"; return render(); }
  if (name === "settings") { S.route = "settings"; return render(); }
  if (name === "newProject") {
    S.route = "chat";
    render();
    const el2 = $("#composer");
    if (el2) el2.focus();
    toast("아래 칸에 만들고 싶은 걸 말해줘");
    return;
  }
  if (name === "tab") { S.tab = el.dataset.tab; return render(); }
  if (name === "file") {
    S.fileTab = el.dataset.f;
    const p = S.st.project;
    if (p) {
      const r = await fetch(`/preview/${p.id}/${el.dataset.f}`).then((x) => x.ok ? x.text() : "");
      if (r) S.code = r;
    }
    return render();
  }
  if (name === "taskLog") { S.route = "run"; S.tab = "log"; return render(); }
  if (name === "openPreview") {
    const p = S.st.project;
    if (!p) return toast("먼저 프로젝트를 만들어줘");
    S.route = "preview";
    return render();
  }
  if (name === "closePreview") { S.route = "chat"; return render(); }
  if (name === "savezip") {
    const r = (window.JPEngine && window.JPEngine.saveZip)
      ? window.JPEngine.saveZip(S.st.project && S.st.project.id, el.dataset.v, el.dataset.name) : "fail:엔진 없음";
    toast(String(r).indexOf("ok:") === 0 ? "저장했어 · Download/Jproject" : "저장 실패 · " + r);
    return;
  }
  if (name === "starter") {
    const text = el.dataset.text;
    await api("/api/message", { text });
    await refresh();
    toast("작업 시작 · 시안 고르면 바로 빌드");
    return;
  }
  if (name === "cancelChoose") {
    await api("/api/choose", { cancel: true });
    await refresh();
    toast("선택지 닫았어");
    return;
  }
  if (name === "choose") {
    const n = el.dataset.n;
    const r = await api("/api/choose", { option: n });
    if (r.ok) { await refresh(); toast(`${n}번 선택 · 빌드 시작`); S.route = "chat"; render(); }
    else toast(r.error || "선택 실패");
    return;
  }
  if (name === "quick") {
    const q = el.dataset.q;
    if (q === "배포") return act("deploy", el);
    if (q === "빌드") return act("build", el);
    await api("/api/message", { text: "수정" });
    await refresh();
    return;
  }
  if (name === "build") {
    const p = S.st.project;
    if (!p) return toast("프로젝트가 없어");
    await api("/api/action", { action: "build" });
    await refresh();
    toast("빌드 시작 · 검수까지 자동");
    return;
  }
  if (name === "deploy") {
    const p = S.st.project;
    if (!p) return toast("프로젝트가 없어");
    toast("배포 중… GoFile 업로드");
    const r = await api("/api/action", { action: "deploy" });
    await refresh();
    if (r.ok) toast("배포 링크: " + r.url);
    else toast(r.error || "배포 실패");
    return;
  }
  if (name === "rollback") {
    const v = el.dataset.v;
    const r = await api("/api/action", { action: "rollback", version: v });
    await refresh();
    toast(r.ok ? `v${v}로 되돌렸어` : (r.error || "실패"));
    return;
  }
  if (name === "copy") {
    const url = el.dataset.url;
    try { await navigator.clipboard.writeText(url); toast("링크 복사됨"); }
    catch (e) { toast(url); }
    return;
  }
  if (name === "platInfo") {
    const p = el.dataset.p;
    if (p === "android") return sheet(`<h3>APK로 따로 굽는 법</h3>
      <p>만든 앱은 이미 이 폰에서 그대로 돌아갑니다(오프라인·설치 없음).</p>
      <p>스토어에 올릴 APK로 굽는 건 별도 빌드가 필요해요.</p>
      <p>1. 안드로이드 서명 키(keystore)<br>2. 패키지명·버전코드 확정<br>3. 구글플레이 등록 정보</p>`);
    return sheet(`<h3>설치 파일을 만들려면</h3>
      <p>윈도우 설치 파일은 전용 빌드 서버(윈도우)가 필요합니다. 지금 이 맥/리눅스 환경에서는 웹 산출물까지만 만들어집니다.</p>
      <p>대신 zip을 내려받아 압축을 풀고 index.html을 열면 바로 실행돼요.</p>`);
  }
  if (name === "toggle" || name === "weight") {
    const o = S.st.orchestrator;
    const id = el.dataset.id;
    const toggles = {}, weights = {};
    o.backends.forEach((b) => {
      toggles[b.id] = b.enabled;
      weights[b.id] = b.weight;
    });
    if (name === "toggle") toggles[id] = !toggles[id];
    else weights[id] = Math.max(0, Math.min(1.5, +(weights[id] + parseFloat(el.dataset.d)).toFixed(1)));
    await api("/api/settings", { toggles, weights });
    await refresh();
    return;
  }
  if (name === "saveKey") {
    const clear = el.dataset.clear === "1";
    const key = clear ? "" : ($("#keyin") || {}).value || "";
    await api("/api/settings", { apiKey: key });
    await refresh();
    toast(clear ? "키 지움 · 규칙 엔진만 동작" : key ? "키 저장됨" : "키 없음 · 규칙 엔진만 동작");
    return;
  }
  if (name === "recheck") {
    toast("링크 확인 중…");
    const r = await api("/api/action", { action: "recheck" });
    await refresh();
    toast(r.ok ? (r.alive ? "링크 살아 있음" : "만료 → 새 링크: " + r.url) : (r.error || "확인 실패"));
    return;
  }
  if (name === "release") {
    toast("zip 만들고 업로드 중…");
    const r = await api("/api/action", { action: "release" });
    await refresh();
    if (r.ok) toast(r.gofile ? "링크: " + r.gofile.url : "로컬 zip: " + r.path);
    else toast("실패");
    return;
  }
  if (name === "select") {
    await api("/api/action", { action: "select", project: el.dataset.id });
    S.route = "chat";
    await refresh();
    render();
    return;
  }
}

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  e.preventDefault();
  act(el.dataset.act, el);
});

document.addEventListener("submit", () => false);
document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.id === "composer") { e.preventDefault(); send(); }
});

window.addEventListener("resize", () => { S.sig = ""; render(); });

/* 안드로이드 뒤로가기 — 전체화면 미리보기 → 화면(탭) → 대화 → 종료 */
window.jpBack = function () {
  const sh = $("#sheet");
  if (sh && !sh.hidden) { closeSheet(); return "modal"; }
  if (S.route !== "chat") {
    S.route = (S.route === "preview") ? "run" : "chat";
    render();
    return "tab";
  }
  return "root";
};

refresh();
setInterval(refresh, 900);
setInterval(updateTimer, 500);
