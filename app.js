(() => {
  'use strict';

  const STORAGE_KEYS = {
    history: 'manabi_drill_history_v1',
    progress: 'manabi_drill_progress_v1',
    settings: 'manabi_drill_settings_v1',
  };

  // Application State
  const state = {
    manifest: null,
    setsById: {},
    activeTab: 'home',
    selectedCategory: 'all',
    studySetId: null,
    studyMaskEnabled: true,
    studyFilter: 'all',
    studyRevealedIds: new Set(),
    launch: {
      setId: null,
      mode: 'input',     // 'input' | 'choice'
      scope: 'all',      // 'all' | '10' | 'weak'
      order: 'random',   // 'random' | 'sequential'
    },
    quiz: null,
    lecture: null,
    lastResult: null,
    selectedHistoryRecord: null,
    history: [],
    progress: {}, // { [questionId]: { attempts, correct, wrong, lastWrong, streak, setId } }
    settings: {
      webhookUrl: '',
      learnerName: '',
    },
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore storage quota / private mode errors
    }
  }

  function escapeHTML(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeReading(raw) {
    return String(raw ?? '')
      .trim()
      .replace(/[\s　]+/g, '')
      // Convert Katakana (ァ-ヶ) to Hiragana (ぁ-ゖ)
      .replace(/[\u30A1-\u30F6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
  }

  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function formatDateTime(iso) {
    const d = new Date(iso);
    const m = d.getMonth() + 1;
    const day = d.getDate();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${m}/${day} ${hh}:${mm}`;
  }

  function formatShortDate(iso) {
    const d = new Date(iso);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }

  let toastTimer = null;
  function showToast(message) {
    const el = $('toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2400);
  }

  function getQuestionStatus(qId) {
    const p = state.progress[qId];
    if (!p || p.attempts === 0) return 'unseen';
    if (p.lastWrong) return 'weak';
    if (p.correct >= 1) return 'mastered';
    return 'unseen';
  }

  function getSetStats(setId) {
    const setData = state.setsById[setId];
    if (!setData || setData.type === 'lecture') {
      const completedCount = state.history.filter((h) => h.setId === setId).length;
      return { total: setData?.steps?.length || 0, mastered: 0, weak: 0, bestScore: null, completedCount };
    }
    let mastered = 0;
    let weak = 0;
    for (const q of setData.questions) {
      const st = getQuestionStatus(q.id);
      if (st === 'mastered') mastered += 1;
      if (st === 'weak') weak += 1;
    }
    const setHistory = state.history.filter((h) => h.setId === setId);
    const bestScore = setHistory.length ? Math.max(...setHistory.map((h) => h.score)) : null;
    return { total: setData.questions.length, mastered, weak, bestScore, completedCount: setHistory.length };
  }

  function getAllQuestions() {
    const all = [];
    for (const meta of state.manifest.sets) {
      const setData = state.setsById[meta.id];
      if (!setData || setData.type === 'lecture' || !Array.isArray(setData.questions)) continue;
      for (const q of setData.questions) {
        all.push({ ...q, setId: meta.id, setTitle: setData.title });
      }
    }
    return all;
  }

  function getWeakQuestions(setId = null) {
    const pool = setId
      ? (state.setsById[setId]?.questions || []).map((q) => ({ ...q, setId, setTitle: state.setsById[setId].title }))
      : getAllQuestions();
    return pool.filter((q) => getQuestionStatus(q.id) === 'weak');
  }

  function isMathQuestion(q) {
    return Boolean(q && (q.prompt !== undefined || q.unit !== undefined));
  }

  function renderMathHTML(raw) {
    let s = escapeHTML(raw ?? '');
    // Stacked textbook fraction: [[num/den]]
    s = s.replace(/\[\[([^/\]]+)\/([^\]]+)\]\]/g, '<span class="math-frac"><span class="frac-num">$1</span><span class="frac-den">$2</span></span>');
    // Superscripts: ^2, ^3
    s = s.replace(/\^(\d+)/g, '<sup>$1</sup>');
    // Multi-line equations/proofs
    s = s.replace(/\n/g, '<br>');
    // Proof blank highlight: 【 ？ 】
    s = s.replace(/【\s*？\s*】/g, '<span class="proof-blank">？</span>');
    return s;
  }

  function stripMathMarkup(raw) {
    return String(raw ?? '')
      .replace(/\[\[([^/\]]+)\/([^\]]+)\]\]/g, '$1/$2')
      .replace(/\^2/g, '²')
      .replace(/\^3/g, '³')
      .replace(/\n+/g, ' / ');
  }

  function renderDiagramSVG(diagramId) {
    if (diagramId === 'sector-6-90') {
      return `
        <svg viewBox="0 0 220 170" role="img" aria-label="半径6cm、中心角90度のおうぎ形">
          <path d="M 54 140 L 164 140 A 110 110 0 0 0 54 30 Z" fill="#EDF6F1" stroke="#2D6A4F" stroke-width="2.6" stroke-linejoin="round"/>
          <path d="M 54 122 L 72 122 L 72 140" fill="none" stroke="#2D6A4F" stroke-width="2"/>
          <text x="80" y="128" font-size="14" font-weight="700" fill="#1F513B">90°</text>
          <text x="108" y="160" text-anchor="middle" font-size="15" font-weight="700" fill="#1E2430">6 cm</text>
          <text x="30" y="90" text-anchor="middle" font-size="14" font-weight="700" fill="#5B6472">6 cm</text>
        </svg>
      `;
    }
    if (diagramId === 'prism-tri-4-3-5') {
      return `
        <svg viewBox="0 0 240 185" role="img" aria-label="底面が底辺4cm、高さ3cmの直角三角形で、高さが5cmの三角柱">
          <line x1="78" y1="30" x2="78" y2="112" stroke="#8FA89B" stroke-width="1.8" stroke-dasharray="5 4"/>
          <line x1="42" y1="146" x2="78" y2="112" stroke="#8FA89B" stroke-width="1.8" stroke-dasharray="5 4"/>
          <line x1="172" y1="146" x2="78" y2="112" stroke="#8FA89B" stroke-width="1.8" stroke-dasharray="5 4"/>
          <polygon points="42,146 172,146 78,112" fill="#E3F1E9" opacity="0.75"/>
          <polygon points="42,64 172,64 78,30" fill="#EDF6F1" stroke="#2D6A4F" stroke-width="2.4" stroke-linejoin="round"/>
          <line x1="42" y1="64" x2="42" y2="146" stroke="#2D6A4F" stroke-width="2.4"/>
          <line x1="172" y1="64" x2="172" y2="146" stroke="#2D6A4F" stroke-width="2.4"/>
          <line x1="42" y1="146" x2="172" y2="146" stroke="#2D6A4F" stroke-width="2.4"/>
          <polyline points="54,64 62,56 50,56" fill="none" stroke="#2D6A4F" stroke-width="1.8"/>
          <text x="107" y="168" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">4 cm</text>
          <text x="48" y="42" text-anchor="end" font-size="14" font-weight="700" fill="#1E2430">3 cm</text>
          <text x="184" y="110" font-size="14" font-weight="700" fill="#1F513B">5 cm</text>
        </svg>
      `;
    }
    if (diagramId === 'linear-graph-1') {
      return `
        <svg viewBox="0 0 220 200" role="img" aria-label="点(0,2)と点(1,0)と点(2,-2)を通る一次関数のグラフ">
          <!-- Grid -->
          <g stroke="#E2DACB" stroke-width="1">
            <line x1="52" y1="24" x2="52" y2="180"/><line x1="76" y1="24" x2="76" y2="180"/>
            <line x1="124" y1="24" x2="124" y2="180"/><line x1="148" y1="24" x2="148" y2="180"/>
            <line x1="172" y1="24" x2="172" y2="180"/>
            <line x1="40" y1="36" x2="184" y2="36"/><line x1="40" y1="60" x2="184" y2="60"/>
            <line x1="40" y1="84" x2="184" y2="84"/><line x1="40" y1="132" x2="184" y2="132"/>
            <line x1="40" y1="156" x2="184" y2="156"/>
          </g>
          <!-- Axes -->
          <line x1="36" y1="108" x2="192" y2="108" stroke="#5B6472" stroke-width="1.8"/>
          <polygon points="196,108 188,104 188,112" fill="#5B6472"/>
          <line x1="100" y1="184" x2="100" y2="20" stroke="#5B6472" stroke-width="1.8"/>
          <polygon points="100,15 96,23 104,23" fill="#5B6472"/>
          <!-- Line y = -2x + 2 -->
          <line x1="84" y1="28" x2="158" y2="176" stroke="#C84B31" stroke-width="3" stroke-linecap="round"/>
          <!-- Marked lattice points -->
          <circle cx="100" cy="60" r="4.5" fill="#C84B31"/>
          <circle cx="124" cy="108" r="4.5" fill="#C84B31"/>
          <circle cx="148" cy="156" r="4.5" fill="#C84B31"/>
          <!-- Labels -->
          <text x="198" y="113" font-size="13" font-weight="700" font-style="italic" fill="#1E2430">x</text>
          <text x="108" y="21" font-size="13" font-weight="700" font-style="italic" fill="#1E2430">y</text>
          <text x="88" y="123" font-size="12" font-weight="700" fill="#5B6472">O</text>
          <text x="124" y="124" text-anchor="middle" font-size="12" font-weight="700" fill="#1E2430">1</text>
          <text x="148" y="124" text-anchor="middle" font-size="12" font-weight="700" fill="#5B6472">2</text>
          <text x="92" y="64" text-anchor="end" font-size="12" font-weight="700" fill="#1E2430">2</text>
          <text x="92" y="160" text-anchor="end" font-size="12" font-weight="700" fill="#5B6472">-2</text>
        </svg>
      `;
    }
    if (diagramId === 'parallel-bend-35-50') {
      return `
        <svg viewBox="0 0 240 165" role="img" aria-label="平行線lとmの間に折れ線があり、上の角35度、下の角50度、間の角x">
          <!-- Parallel lines -->
          <line x1="28" y1="34" x2="216" y2="34" stroke="#2D6A4F" stroke-width="2.4"/>
          <line x1="28" y1="136" x2="216" y2="136" stroke="#2D6A4F" stroke-width="2.4"/>
          <polyline points="196,29 204,34 196,39" fill="none" stroke="#2D6A4F" stroke-width="1.8"/>
          <polyline points="196,131 204,136 196,141" fill="none" stroke="#2D6A4F" stroke-width="1.8"/>
          <text x="16" y="39" font-size="15" font-weight="700" font-style="italic" fill="#1E2430">ℓ</text>
          <text x="12" y="141" font-size="14" font-weight="700" font-style="italic" fill="#1E2430">m</text>
          <!-- Bend segments -->
          <polyline points="68,34 142,78 92,136" fill="none" stroke="#1E2430" stroke-width="2.6" stroke-linejoin="round"/>
          <!-- Angle arcs -->
          <path d="M 102 34 A 34 34 0 0 1 97 51" fill="none" stroke="#2D6A4F" stroke-width="1.8"/>
          <text x="115" y="51" font-size="13" font-weight="700" fill="#1F513B">35°</text>
          <path d="M 122 136 A 30 30 0 0 0 112 113" fill="none" stroke="#2D6A4F" stroke-width="1.8"/>
          <text x="130" y="128" font-size="13" font-weight="700" fill="#1F513B">50°</text>
          <path d="M 120 65 A 25 25 0 0 0 125 97" fill="none" stroke="#C84B31" stroke-width="2.2"/>
          <text x="108" y="87" font-size="16" font-weight="700" font-style="italic" fill="#C84B31">x</text>
        </svg>
      `;
    }
    if (diagramId === 'congruence-sas') {
      return `
        <svg viewBox="-14 0 280 142" role="img" aria-label="2辺が5cmと7cm、その間の角が50度の合同な2つの三角形ABCとDEF">
          <!-- Triangle ABC -->
          <polygon points="48,24 22,112 114,112" fill="#EDF6F1" stroke="#2D6A4F" stroke-width="2.2" stroke-linejoin="round"/>
          <path d="M 42 112 A 20 20 0 0 0 28 93" fill="none" stroke="#C84B31" stroke-width="2"/>
          <text x="45" y="102" font-size="11" font-weight="700" fill="#C84B31">50°</text>
          <line x1="30" y1="64" x2="40" y2="68" stroke="#2D6A4F" stroke-width="2"/>
          <line x1="65" y1="107" x2="65" y2="117" stroke="#2D6A4F" stroke-width="1.8"/>
          <line x1="71" y1="107" x2="71" y2="117" stroke="#2D6A4F" stroke-width="1.8"/>
          <text x="48" y="17" text-anchor="middle" font-size="12" font-weight="700" fill="#1E2430">A</text>
          <text x="14" y="123" font-size="12" font-weight="700" fill="#1E2430">B</text>
          <text x="116" y="123" font-size="12" font-weight="700" fill="#1E2430">C</text>
          <text x="20" y="64" text-anchor="end" font-size="11" font-weight="700" fill="#1E2430">5cm</text>
          <text x="68" y="133" text-anchor="middle" font-size="11" font-weight="700" fill="#1E2430">7cm</text>
          <!-- Triangle DEF -->
          <polygon points="182,24 156,112 248,112" fill="#EDF6F1" stroke="#2D6A4F" stroke-width="2.2" stroke-linejoin="round"/>
          <path d="M 176 112 A 20 20 0 0 0 162 93" fill="none" stroke="#C84B31" stroke-width="2"/>
          <text x="179" y="102" font-size="11" font-weight="700" fill="#C84B31">50°</text>
          <line x1="164" y1="64" x2="174" y2="68" stroke="#2D6A4F" stroke-width="2"/>
          <line x1="199" y1="107" x2="199" y2="117" stroke="#2D6A4F" stroke-width="1.8"/>
          <line x1="205" y1="107" x2="205" y2="117" stroke="#2D6A4F" stroke-width="1.8"/>
          <text x="182" y="17" text-anchor="middle" font-size="12" font-weight="700" fill="#1E2430">D</text>
          <text x="148" y="123" font-size="12" font-weight="700" fill="#1E2430">E</text>
          <text x="250" y="123" font-size="12" font-weight="700" fill="#1E2430">F</text>
          <text x="154" y="64" text-anchor="end" font-size="11" font-weight="700" fill="#1E2430">5cm</text>
          <text x="202" y="133" text-anchor="middle" font-size="11" font-weight="700" fill="#1E2430">7cm</text>
        </svg>
      `;
    }
    if (diagramId === 'isosceles-40') {
      return `
        <svg viewBox="0 0 220 170" role="img" aria-label="AB=AC、頂角Aが40度の二等辺三角形ABCと底角x">
          <polygon points="110,24 54,146 166,146" fill="#EDF6F1" stroke="#2D6A4F" stroke-width="2.4" stroke-linejoin="round"/>
          <!-- Equal-side tick marks -->
          <line x1="76" y1="82" x2="88" y2="88" stroke="#2D6A4F" stroke-width="2.2"/>
          <line x1="144" y1="82" x2="132" y2="88" stroke="#2D6A4F" stroke-width="2.2"/>
          <!-- Vertex angle 40 deg -->
          <path d="M 99 48 A 26 26 0 0 0 121 48" fill="none" stroke="#2D6A4F" stroke-width="1.8"/>
          <text x="110" y="68" text-anchor="middle" font-size="13" font-weight="700" fill="#1F513B">40°</text>
          <!-- Base angle x -->
          <path d="M 76 146 A 22 22 0 0 0 64 126" fill="none" stroke="#C84B31" stroke-width="2.2"/>
          <text x="82" y="136" font-size="16" font-weight="700" font-style="italic" fill="#C84B31">x</text>
          <!-- Vertices -->
          <text x="110" y="16" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">A</text>
          <text x="42" y="156" font-size="14" font-weight="700" fill="#1E2430">B</text>
          <text x="172" y="156" font-size="14" font-weight="700" fill="#1E2430">C</text>
        </svg>
      `;
    }
    return '';
  }

  function renderLectureDiagramSVG(family, step) {
    if (family === 'lecture-trapezoid') {
      const showGoal = step === 2;
      const showTriangles = step >= 3;
      const showPremise = step >= 4;
      const showAngles = step >= 5;
      return `
        <svg viewBox="0 0 254 176" role="img" aria-label="台形ABCDと点E・交点Oの証明図解ステップ${step}">
          ${
            showTriangles
              ? `
                <polygon points="74,34 143,87 136,34" fill="#DDF0E4"/>
                <polygon points="212,140 143,87 150,140" fill="#FDF0DC"/>
              `
              : ''
          }
          <!-- Base geometry -->
          <line x1="74" y1="34" x2="136" y2="34" stroke="${showPremise ? '#2D6A4F' : '#1E2430'}" stroke-width="${showPremise ? '3.4' : '2.2'}"/>
          <line x1="74" y1="34" x2="40" y2="140" stroke="#9AA3B0" stroke-width="${showTriangles ? '1.8' : '2.2'}"/>
          <line x1="40" y1="140" x2="150" y2="140" stroke="${showTriangles ? '#9AA3B0' : '#1E2430'}" stroke-width="${showTriangles ? '1.8' : '2.2'}"/>
          <line x1="150" y1="140" x2="212" y2="140" stroke="${showPremise ? '#2D6A4F' : '#1E2430'}" stroke-width="${showPremise ? '3.4' : '2.2'}"/>
          <line x1="136" y1="34" x2="150" y2="140" stroke="#1E2430" stroke-width="2.2"/>
          <line x1="74" y1="34" x2="212" y2="140" stroke="#1E2430" stroke-width="2.2"/>
          <!-- Parallel arrows on AD // BC -->
          <polyline points="96,29 103,34 96,39" fill="none" stroke="#2D6A4F" stroke-width="1.8"/>
          <polyline points="90,135 97,140 90,145" fill="none" stroke="#2D6A4F" stroke-width="1.8"/>
          ${
            showGoal
              ? `
                <!-- Highlight Goal: DO = CO -->
                <line x1="136" y1="34" x2="143" y2="87" stroke="#C84B31" stroke-width="4.2" stroke-linecap="round"/>
                <line x1="143" y1="87" x2="150" y2="140" stroke="#C84B31" stroke-width="4.2" stroke-linecap="round"/>
                <text x="122" y="64" font-size="13" font-weight="700" fill="#C84B31">?</text>
                <text x="128" y="120" font-size="13" font-weight="700" fill="#C84B31">?</text>
              `
              : ''
          }
          ${
            showPremise
              ? `
                <!-- Premise ticks: AD = EC -->
                <line x1="115" y1="27" x2="115" y2="41" stroke="#2D6A4F" stroke-width="2.5"/>
                <line x1="182" y1="133" x2="182" y2="147" stroke="#2D6A4F" stroke-width="2.5"/>
              `
              : ''
          }
          ${
            showAngles
              ? `
                <!-- Red Z-line & angle arcs: ∠OAD = ∠OEC -->
                <polyline points="136,34 74,34 212,140 150,140" fill="none" stroke="#C84B31" stroke-width="2.4" stroke-dasharray="5 3" opacity="0.72"/>
                <path d="M 98 34 A 24 24 0 0 1 93 49" fill="none" stroke="#C84B31" stroke-width="2.6"/>
                <path d="M 188 140 A 24 24 0 0 1 193 125" fill="none" stroke="#C84B31" stroke-width="2.6"/>
                <!-- Blue angle arcs: ∠ODA = ∠OCE -->
                <path d="M 116 34 A 20 20 0 0 0 139 54" fill="none" stroke="#2B5B84" stroke-width="2.6"/>
                <path d="M 170 140 A 20 20 0 0 0 147 120" fill="none" stroke="#2B5B84" stroke-width="2.6"/>
              `
              : ''
          }
          <circle cx="143" cy="87" r="3.2" fill="${showGoal || showAngles ? '#C84B31' : '#1E2430'}"/>
          <text x="74" y="23" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">A</text>
          <text x="136" y="23" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">D</text>
          <text x="40" y="160" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">B</text>
          <text x="150" y="160" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">C</text>
          <text x="212" y="160" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">E</text>
          <text x="157" y="88" font-size="14" font-weight="700" fill="#1E2430">O</text>
        </svg>
      `;
    }
    if (family === 'lecture-bowtie') {
      const showGoal = step === 2;
      const showTriangles = step >= 3;
      const showPremise = step >= 4;
      const showAngles = step >= 5;
      return `
        <svg viewBox="0 0 250 176" role="img" aria-label="交わる2直線と対頂角の証明図解ステップ${step}">
          ${
            showTriangles
              ? `
                <polygon points="56,36 125,86 64,134" fill="#DDF0E4"/>
                <polygon points="194,136 125,86 186,38" fill="#FDF0DC"/>
              `
              : ''
          }
          <line x1="56" y1="36" x2="194" y2="136" stroke="${showPremise ? '#2D6A4F' : '#1E2430'}" stroke-width="${showPremise ? '3' : '2.2'}"/>
          <line x1="64" y1="134" x2="186" y2="38" stroke="${showPremise ? '#2B5B84' : '#1E2430'}" stroke-width="${showPremise ? '3' : '2.2'}"/>
          <line x1="56" y1="36" x2="64" y2="134" stroke="${showGoal ? '#C84B31' : '#1E2430'}" stroke-width="${showGoal ? '4.2' : '2.2'}" stroke-linecap="round"/>
          <line x1="194" y1="136" x2="186" y2="38" stroke="${showGoal ? '#C84B31' : '#1E2430'}" stroke-width="${showGoal ? '4.2' : '2.2'}" stroke-linecap="round"/>
          ${
            showGoal
              ? `
                <text x="45" y="90" font-size="13" font-weight="700" fill="#C84B31">?</text>
                <text x="202" y="90" font-size="13" font-weight="700" fill="#C84B31">?</text>
              `
              : ''
          }
          ${
            showPremise
              ? `
                <line x1="87" y1="66" x2="94" y2="56" stroke="#2D6A4F" stroke-width="2.5"/>
                <line x1="156" y1="116" x2="163" y2="106" stroke="#2D6A4F" stroke-width="2.5"/>
                <line x1="88" y1="107" x2="96" y2="116" stroke="#2B5B84" stroke-width="2.3"/>
                <line x1="94" y1="103" x2="102" y2="112" stroke="#2B5B84" stroke-width="2.3"/>
                <line x1="149" y1="60" x2="157" y2="69" stroke="#2B5B84" stroke-width="2.3"/>
                <line x1="155" y1="56" x2="163" y2="65" stroke="#2B5B84" stroke-width="2.3"/>
              `
              : ''
          }
          ${
            showAngles
              ? `
                <path d="M 105 71 A 25 25 0 0 0 105 101" fill="none" stroke="#C84B31" stroke-width="2.8"/>
                <path d="M 145 71 A 25 25 0 0 1 145 101" fill="none" stroke="#C84B31" stroke-width="2.8"/>
              `
              : ''
          }
          <circle cx="125" cy="86" r="3.2" fill="${showAngles ? '#C84B31' : '#1E2430'}"/>
          <text x="44" y="31" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">A</text>
          <text x="206" y="148" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">B</text>
          <text x="52" y="152" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">C</text>
          <text x="198" y="32" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">D</text>
          <text x="125" y="65" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">O</text>
        </svg>
      `;
    }
    if (family === 'lecture-bisector') {
      const showGoal = step === 2;
      const showTriangles = step >= 3;
      const showPremise = step >= 4;
      const showShared = step >= 5;
      return `
        <svg viewBox="0 0 250 178" role="img" aria-label="角の二等分線と共通な辺の証明図解ステップ${step}">
          ${
            showTriangles
              ? `
                <polygon points="125,26 46,144 125,144" fill="#DDF0E4"/>
                <polygon points="125,26 204,144 125,144" fill="#FDF0DC"/>
              `
              : ''
          }
          <line x1="125" y1="26" x2="46" y2="144" stroke="${showPremise ? '#2D6A4F' : '#1E2430'}" stroke-width="${showPremise ? '3.2' : '2.2'}"/>
          <line x1="125" y1="26" x2="204" y2="144" stroke="${showPremise ? '#2D6A4F' : '#1E2430'}" stroke-width="${showPremise ? '3.2' : '2.2'}"/>
          <line x1="46" y1="144" x2="125" y2="144" stroke="${showGoal ? '#C84B31' : '#1E2430'}" stroke-width="${showGoal ? '4.2' : '2.2'}" stroke-linecap="round"/>
          <line x1="125" y1="144" x2="204" y2="144" stroke="${showGoal ? '#C84B31' : '#1E2430'}" stroke-width="${showGoal ? '4.2' : '2.2'}" stroke-linecap="round"/>
          <line x1="125" y1="26" x2="125" y2="144" stroke="${showShared ? '#C84B31' : '#1E2430'}" stroke-width="${showShared ? '4.2' : '2.2'}" stroke-linecap="round"/>
          <!-- Angle bisector arcs -->
          <path d="M 109 49 A 28 28 0 0 0 125 54" fill="none" stroke="${showPremise ? '#2B5B84' : '#5B6472'}" stroke-width="${showPremise ? '2.6' : '1.8'}"/>
          <path d="M 125 54 A 28 28 0 0 0 141 49" fill="none" stroke="${showPremise ? '#2B5B84' : '#5B6472'}" stroke-width="${showPremise ? '2.6' : '1.8'}"/>
          <circle cx="117" cy="61" r="${showPremise ? '2.8' : '2'}" fill="${showPremise ? '#2B5B84' : '#5B6472'}"/>
          <circle cx="133" cy="61" r="${showPremise ? '2.8' : '2'}" fill="${showPremise ? '#2B5B84' : '#5B6472'}"/>
          ${
            showGoal
              ? `
                <text x="85" y="136" text-anchor="middle" font-size="13" font-weight="700" fill="#C84B31">?</text>
                <text x="165" y="136" text-anchor="middle" font-size="13" font-weight="700" fill="#C84B31">?</text>
              `
              : ''
          }
          ${
            showPremise
              ? `
                <line x1="80" y1="81" x2="91" y2="88" stroke="#2D6A4F" stroke-width="2.5"/>
                <line x1="170" y1="81" x2="159" y2="88" stroke="#2D6A4F" stroke-width="2.5"/>
              `
              : ''
          }
          <text x="125" y="17" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">A</text>
          <text x="34" y="154" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">B</text>
          <text x="216" y="154" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">C</text>
          <text x="125" y="166" text-anchor="middle" font-size="14" font-weight="700" fill="${showShared ? '#C84B31' : '#1E2430'}">D</text>
        </svg>
      `;
    }
    if (family === 'lecture-kite') {
      const showGoal = step === 2;
      const showTriangles = step >= 3;
      const showPremise = step >= 4;
      const showShared = step >= 5;
      return `
        <svg viewBox="0 0 250 184" role="img" aria-label="四角形ABCDに対角線ACを引く3組の辺の証明図解ステップ${step}">
          ${
            showTriangles
              ? `
                <polygon points="125,26 52,78 125,156" fill="#DDF0E4"/>
                <polygon points="125,26 198,78 125,156" fill="#FDF0DC"/>
              `
              : ''
          }
          <line x1="125" y1="26" x2="52" y2="78" stroke="${showPremise ? '#2D6A4F' : '#1E2430'}" stroke-width="${showPremise ? '3.2' : '2.2'}"/>
          <line x1="125" y1="26" x2="198" y2="78" stroke="${showPremise ? '#2D6A4F' : '#1E2430'}" stroke-width="${showPremise ? '3.2' : '2.2'}"/>
          <line x1="52" y1="78" x2="125" y2="156" stroke="${showPremise ? '#2B5B84' : '#1E2430'}" stroke-width="${showPremise ? '3.2' : '2.2'}"/>
          <line x1="198" y1="78" x2="125" y2="156" stroke="${showPremise ? '#2B5B84' : '#1E2430'}" stroke-width="${showPremise ? '3.2' : '2.2'}"/>
          ${
            showTriangles
              ? `<line x1="125" y1="26" x2="125" y2="156" stroke="${showShared ? '#C84B31' : '#5B6472'}" stroke-width="${showShared ? '4.2' : '2.2'}" ${showShared ? '' : 'stroke-dasharray="6 4"'} stroke-linecap="round"/>`
              : ''
          }
          ${
            showGoal
              ? `
                <path d="M 70 65 A 22 22 0 0 1 67 94" fill="none" stroke="#C84B31" stroke-width="3"/>
                <path d="M 180 65 A 22 22 0 0 0 183 94" fill="none" stroke="#C84B31" stroke-width="3"/>
                <text x="80" y="84" font-size="13" font-weight="700" fill="#C84B31">?</text>
                <text x="163" y="84" font-size="13" font-weight="700" fill="#C84B31">?</text>
              `
              : ''
          }
          ${
            showPremise
              ? `
                <line x1="84" y1="47" x2="92" y2="57" stroke="#2D6A4F" stroke-width="2.5"/>
                <line x1="166" y1="47" x2="158" y2="57" stroke="#2D6A4F" stroke-width="2.5"/>
                <line x1="81" y1="119" x2="90" y2="110" stroke="#2B5B84" stroke-width="2.3"/>
                <line x1="86" y1="124" x2="95" y2="115" stroke="#2B5B84" stroke-width="2.3"/>
                <line x1="169" y1="119" x2="160" y2="110" stroke="#2B5B84" stroke-width="2.3"/>
                <line x1="164" y1="124" x2="155" y2="115" stroke="#2B5B84" stroke-width="2.3"/>
              `
              : ''
          }
          <text x="125" y="17" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">A</text>
          <text x="37" y="83" text-anchor="middle" font-size="14" font-weight="700" fill="${showGoal ? '#C84B31' : '#1E2430'}">B</text>
          <text x="125" y="175" text-anchor="middle" font-size="14" font-weight="700" fill="#1E2430">C</text>
          <text x="213" y="83" text-anchor="middle" font-size="14" font-weight="700" fill="${showGoal ? '#C84B31' : '#1E2430'}">D</text>
        </svg>
      `;
    }
    return '';
  }

  function buildSentenceHTML(q, targetClass = 'target-kanji') {
    if (isMathQuestion(q)) {
      return renderMathHTML(q.prompt || '');
    }
    return `${escapeHTML(q.promptBefore)}<span class="${targetClass}">${escapeHTML(q.target)}</span>${escapeHTML(q.promptAfter)}`;
  }

  function buildPlainSentence(q) {
    if (isMathQuestion(q)) {
      const parts = [q.unit ? `[${q.unit}]` : '', q.prompt || '', q.formula ? stripMathMarkup(q.formula) : ''].filter(Boolean);
      return parts.join(' ');
    }
    return `${q.promptBefore}${q.target}${q.promptAfter}`;
  }

  function buildUnitDiagnosis(results, unitsOrder = []) {
    const map = new Map();
    for (const u of unitsOrder) {
      map.set(u, { unit: u, correct: 0, total: 0 });
    }
    for (const r of results) {
      const u = r.question.unit;
      if (!u) continue;
      if (!map.has(u)) {
        map.set(u, { unit: u, correct: 0, total: 0 });
      }
      const entry = map.get(u);
      entry.total += 1;
      if (r.isCorrect) entry.correct += 1;
    }
    return [...map.values()]
      .filter((item) => item.total > 0)
      .map((item) => {
        const pct = Math.round((item.correct / item.total) * 100);
        let status = 'good';
        let label = '◎ ばっちり';
        if (pct < 50) {
          status = 'weak';
          label = '× 要復習';
        } else if (pct < 100) {
          status = 'mid';
          label = '△ あと少し';
        }
        return { ...item, pct, status, label };
      });
  }

  function renderDiagnosisListHTML(unitSummary) {
    return unitSummary
      .map(
        (u) => `
        <div class="diag-row">
          <div class="diag-row-top">
            <span class="diag-unit-name">${escapeHTML(u.unit)}</span>
            <span class="diag-right">
              <span class="diag-frac">${u.correct} / ${u.total}問</span>
              <span class="diag-badge is-${u.status}">${u.label}</span>
            </span>
          </div>
          <div class="diag-bar-track">
            <div class="diag-bar-fill is-${u.status}" style="width:${Math.max(6, u.pct)}%"></div>
          </div>
        </div>`
      )
      .join('');
  }

  function buildDiagnosisAdviceHTML(unitSummary) {
    const weak = unitSummary.filter((u) => u.status === 'weak');
    const mid = unitSummary.filter((u) => u.status === 'mid');
    const isProof = unitSummary.some((u) => u.unit.startsWith('①'));
    const isGrade2 = unitSummary.some((u) => ['式の計算', '連立方程式', '三角形の合同と証明'].includes(u.unit));

    if (weak.length === 0 && mid.length === 0) {
      if (isProof) {
        return '<strong>証明の5ステップ完璧です！</strong>この流れが頭に入っていれば、ノートに白紙から書くときも迷わず書けます。もう一度ノートに書き出してみよう！';
      }
      return isGrade2
        ? '<strong>全単元ばっちりです！</strong>中2・二学期までの重要単元がしっかり定着しています。三学期（四角形・確率）もこの調子で進めます！'
        : '<strong>全単元ばっちりです！</strong>中1の基礎がしっかり定着しています。この調子で中2の単元にも自信をもって進めます。';
    }
    const targets = weak.length > 0 ? weak : mid;
    const priorityNames = targets.slice(0, 2).map((u) => `「${u.unit}」`).join('と');
    let reason = 'まずは間違えた問題の解き方とポイントを見直してから、もう一度チャレンジしてみましょう。';
    if (isProof) {
      reason = 'つまずいたステップのポイントを見直して、もう一度5ステップ通しで組み立ててみよう！';
    } else if (!isGrade2 && targets.some((u) => ['正負の数', '文字と式', '一次方程式'].includes(u.unit))) {
      reason = 'ここは中2の計算や連立方程式の土台になる単元なので、最優先で復習すると全体の点数がグッと伸びます。';
    } else if (isGrade2 && targets.some((u) => ['式の計算', '連立方程式', '一次関数（式と変化の割合）'].includes(u.unit))) {
      reason = '計算・連立方程式・一次関数は中3や高校入試でも配点が大きい土台単元なので、最優先で固めると効果絶大です。';
    }
    return `<strong>おすすめの復習スタート：${escapeHTML(priorityNames)}</strong>${escapeHTML(reason)}`;
  }

  // Navigation
  function showView(viewName) {
    const views = ['home', 'study', 'history', 'quiz', 'result', 'lecture'];
    for (const v of views) {
      const el = $(`view-${v}`);
      const active = v === viewName;
      el.hidden = !active;
      el.classList.toggle('is-active', active);
    }

    const isFocused = viewName === 'quiz' || viewName === 'lecture';
    document.body.classList.toggle('is-quiz-active', isFocused);

    if (viewName === 'home' || viewName === 'study' || viewName === 'history') {
      state.activeTab = viewName;
      document.querySelectorAll('.nav-item').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.nav === viewName);
      });
    }

    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function renderHeader() {
    $('header-attempts').textContent = `${state.history.length}回`;
  }

  // HOME VIEW
  function renderHome() {
    renderHeader();

    const chipsEl = $('category-chips');
    const categories = state.manifest.categories;
    const chipItems = [{ id: 'all', name: 'すべて' }, ...categories];
    chipsEl.innerHTML = chipItems
      .map(
        (c) => `
        <button type="button" class="chip ${state.selectedCategory === c.id ? 'is-active' : ''}" data-cat="${escapeHTML(c.id)}">
          ${escapeHTML(c.name)}
        </button>`
      )
      .join('');

    chipsEl.querySelectorAll('.chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedCategory = btn.dataset.cat;
        renderHome();
      });
    });

    const filteredSets = state.manifest.sets.filter(
      (s) => state.selectedCategory === 'all' || s.categoryId === state.selectedCategory
    );

    const listEl = $('set-list');
    listEl.innerHTML = filteredSets
      .map((meta) => {
        const cat = categories.find((c) => c.id === meta.categoryId);
        const catLabel = cat ? (cat.subject === cat.name ? cat.name : `${cat.subject}・${cat.name}`) : meta.categoryId;
        const stats = getSetStats(meta.id);

        if (meta.type === 'lecture') {
          return `
            <article class="set-card">
              <div class="set-card-top">
                <span class="cat-badge" style="color:${escapeHTML(cat?.accent || '#2D6A4F')};background:${escapeHTML(cat?.accentSoft || '#EDF6F1')}">
                  ${escapeHTML(catLabel)}・図解レクチャー
                </span>
                ${
                  stats.completedCount > 0
                    ? `<span class="lecture-done-badge">✓ 受講済み（${stats.completedCount}回）</span>`
                    : ''
                }
              </div>
              <h3 class="set-title">${escapeHTML(meta.title)}</h3>
              <p class="set-subtitle">${escapeHTML(meta.subtitle)}</p>

              <div style="margin-top: 14px;">
                <button type="button" class="btn btn-primary btn-block" data-lecture-set="${escapeHTML(meta.id)}">レクチャーを見る（図解${stats.total}ステップ）</button>
              </div>
            </article>
          `;
        }

        const pct = stats.total ? Math.round((stats.mastered / stats.total) * 100) : 0;
        return `
          <article class="set-card">
            <div class="set-card-top">
              <span class="cat-badge" style="color:${escapeHTML(cat?.accent || '#C84B31')};background:${escapeHTML(cat?.accentSoft || '#FDF1EE')}">
                ${escapeHTML(catLabel)}
              </span>
              ${
                stats.bestScore !== null
                  ? `<span class="best-score-badge">最高 ${stats.bestScore}点</span>`
                  : ''
              }
            </div>
            <h3 class="set-title">${escapeHTML(meta.title)}</h3>
            <p class="set-subtitle">${escapeHTML(meta.subtitle)}</p>

            <div class="set-progress-block">
              <div class="set-progress-labels">
                <span>習得済み ${stats.mastered} / ${stats.total}問</span>
                <span>${stats.weak > 0 ? `要復習 ${stats.weak}問` : `${pct}%`}</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill" style="width:${pct}%"></div>
              </div>
            </div>

            <div class="set-card-actions">
              <button type="button" class="btn btn-primary" data-launch-set="${escapeHTML(meta.id)}">テストを始める</button>
              <button type="button" class="btn btn-secondary" data-study-set="${escapeHTML(meta.id)}">暗記帳</button>
            </div>
          </article>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-lecture-set]').forEach((btn) => {
      btn.addEventListener('click', () => startLecture(btn.dataset.lectureSet));
    });
    listEl.querySelectorAll('[data-launch-set]').forEach((btn) => {
      btn.addEventListener('click', () => openLaunchModal(btn.dataset.launchSet));
    });
    listEl.querySelectorAll('[data-study-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.studySetId = btn.dataset.studySet;
        renderStudy();
        showView('study');
      });
    });

    const weakAll = getWeakQuestions();
    const weakBanner = $('weak-banner');
    if (weakAll.length > 0) {
      $('weak-banner-count').textContent = String(weakAll.length);
      weakBanner.hidden = false;
    } else {
      weakBanner.hidden = true;
    }
  }

  // INTERACTIVE VISUAL LECTURE ENGINE
  function startLecture(setId) {
    const data = state.setsById[setId];
    if (!data || !Array.isArray(data.steps) || !data.steps.length) return;
    state.lecture = {
      setId,
      data,
      index: 0,
      revealedSteps: new Set(),
    };
    showView('lecture');
    renderLectureStep();
  }

  function renderLectureStep() {
    const lec = state.lecture;
    if (!lec) return;
    const { data, index } = lec;
    const total = data.steps.length;
    const step = data.steps[index];

    $('lecture-title-label').textContent = data.title;
    $('lecture-counter').textContent = `${index + 1} / ${total}`;
    $('lecture-progress-bar').style.width = `${((index + 1) / total) * 100}%`;
    $('lecture-problem-text').textContent = data.problem || '';
    $('lecture-problem-details').open = index === 0;

    $('lecture-diagram').innerHTML = renderLectureDiagramSVG(data.diagramFamily, step.diagramStep || index + 1);

    const evEl = $('lecture-evidence');
    if (Array.isArray(step.evidence) && step.evidence.length) {
      evEl.innerHTML = step.evidence
        .map(
          (ev) => `
          <span class="evidence-chip tone-${escapeHTML(ev.tone || 'green')}">
            <span class="evidence-chip-kind">${escapeHTML(ev.kind)}</span>
            <span>${escapeHTML(ev.text)}</span>
          </span>`
        )
        .join('');
      evEl.hidden = false;
    } else {
      evEl.hidden = true;
    }

    $('lecture-step-badge').textContent = step.badge || `ステップ ${index + 1} / ${total}`;
    $('lecture-step-title').textContent = step.title || '';
    $('lecture-step-lead').textContent = step.lead || '';

    const bulletsEl = $('lecture-bullets');
    if (Array.isArray(step.bullets) && step.bullets.length) {
      bulletsEl.innerHTML = step.bullets.map((b) => `<li>${escapeHTML(b)}</li>`).join('');
      bulletsEl.hidden = false;
    } else {
      bulletsEl.hidden = true;
    }

    const thinkWrap = $('lecture-think-wrap');
    if (step.thinkPrompt) {
      const isRevealed = lec.revealedSteps.has(index);
      $('lecture-think-prompt').textContent = step.thinkPrompt;
      $('lecture-think-cta').textContent = isRevealed ? '▲ 考え方を閉じる' : '▼ タップして考え方を見る';
      const ansEl = $('lecture-think-answer');
      ansEl.textContent = step.thinkAnswer || '';
      ansEl.hidden = !isRevealed;
      thinkWrap.hidden = false;
    } else {
      thinkWrap.hidden = true;
    }

    const proofWrap = $('lecture-proof-wrap');
    if (Array.isArray(step.proofLines) && step.proofLines.length) {
      $('lecture-condition-badge').textContent = step.condition ? `合同条件：${step.condition}` : '完成した証明';
      $('lecture-proof-lines').innerHTML = step.proofLines
        .map((line) => `<div class="proof-line role-${escapeHTML(line.role || 'declare')}">${escapeHTML(line.text)}</div>`)
        .join('');
      proofWrap.hidden = false;
    } else {
      proofWrap.hidden = true;
    }

    const tipEl = $('lecture-tip');
    if (step.tip) {
      tipEl.textContent = `ポイント：${step.tip}`;
      tipEl.hidden = false;
    } else {
      tipEl.hidden = true;
    }

    $('btn-lecture-prev').disabled = index === 0;
    const isLast = index >= total - 1;
    $('btn-lecture-next').textContent = isLast ? 'わかった！レクチャー完了' : '次へ →';
  }

  async function completeLecture() {
    const lec = state.lecture;
    if (!lec) return;
    const { data } = lec;
    const total = data.steps.length;
    const record = {
      id: `rec-${Date.now()}`,
      date: new Date().toISOString(),
      setId: data.id,
      setTitle: data.title,
      mode: '図解レクチャー',
      scopeLabel: `全${total}ステップ`,
      correct: total,
      total,
      score: 100,
      isLecture: true,
      missed: [],
    };

    state.history.unshift(record);
    if (state.history.length > 200) {
      state.history = state.history.slice(0, 200);
    }
    saveJSON(STORAGE_KEYS.history, state.history);

    state.lecture = null;
    renderHome();
    showView('home');
    showToast(`${data.title} を完了しました！`);

    const url = (state.settings.webhookUrl || '').trim();
    if (url) {
      try {
        await postToWebhook(url, {
          date: formatDateTime(record.date),
          name: state.settings.learnerName || '',
          setTitle: record.setTitle,
          mode: `${record.mode}（${record.scopeLabel}）`,
          correct: total,
          total,
          score: '完了',
          missed: 'レクチャー完了',
        });
      } catch {
        // Already saved locally
      }
    }
  }

  // LAUNCH MODAL
  function openLaunchModal(setId) {
    const setData = state.setsById[setId];
    if (!setData) return;

    const stats = getSetStats(setId);
    const allowedModes = Array.isArray(setData.modes) && setData.modes.length ? setData.modes : ['input', 'choice'];
    const choiceOnly = allowedModes.length === 1 && allowedModes[0] === 'choice';

    state.launch.setId = setId;
    if (choiceOnly) {
      state.launch.mode = 'choice';
    } else if (!allowedModes.includes(state.launch.mode)) {
      state.launch.mode = allowedModes[0];
    }

    state.launch.order = setData.defaultOrder || 'random';
    if (state.launch.scope === 'weak' && stats.weak === 0) {
      state.launch.scope = 'all';
    }
    if (setData.diagnostic) {
      state.launch.scope = 'all';
    }

    $('launch-modal-sub').textContent = setData.subtitle;
    $('launch-modal-title').textContent = setData.title;

    $('launch-mode-group').hidden = choiceOnly;
    const modeNote = $('launch-mode-note');
    if (choiceOnly) {
      modeNote.textContent = '※ 紙やノートに計算して、4択から答えを選ぶ診断形式です';
      modeNote.hidden = false;
    } else {
      modeNote.hidden = true;
    }

    const allBtn = document.querySelector('[data-opt-scope="all"]');
    allBtn.textContent = `全問（${setData.questions.length}問）`;

    const scope10Btn = $('opt-scope-10');
    scope10Btn.hidden = Boolean(setData.diagnostic) || setData.questions.length <= 10;

    const weakBtn = $('opt-scope-weak');
    weakBtn.textContent = `苦手だけ（${stats.weak}問）`;
    weakBtn.disabled = stats.weak === 0;

    $('opt-order-sequential').textContent = setData.diagnostic ? '単元順（1〜）' : 'プリント順（1〜）';

    syncLaunchModalUI();
    $('launch-modal').hidden = false;
  }

  function closeLaunchModal() {
    $('launch-modal').hidden = true;
  }

  function syncLaunchModalUI() {
    document.querySelectorAll('[data-opt-mode]').forEach((btn) => {
      btn.classList.toggle('is-selected', btn.dataset.optMode === state.launch.mode);
    });
    document.querySelectorAll('[data-opt-scope]').forEach((btn) => {
      btn.classList.toggle('is-selected', btn.dataset.optScope === state.launch.scope);
    });
    document.querySelectorAll('[data-opt-order]').forEach((btn) => {
      btn.classList.toggle('is-selected', btn.dataset.optOrder === state.launch.order);
    });
  }

  // QUIZ ENGINE
  function startQuiz({ setId, title, instruction, questions, mode, scopeLabel, unitsOrder }) {
    if (!questions.length) {
      showToast('出題できる問題がありません');
      return;
    }

    state.quiz = {
      setId,
      title,
      instruction: instruction || '色つきの部分の読み方を答えよう',
      mode,
      scopeLabel,
      unitsOrder: unitsOrder || [],
      questions,
      index: 0,
      correctCount: 0,
      answered: false,
      results: [], // { question, userAnswer, isCorrect }
      startedAt: new Date().toISOString(),
    };

    closeLaunchModal();
    showView('quiz');
    renderQuizQuestion();
  }

  function startConfiguredQuiz() {
    const setData = state.setsById[state.launch.setId];
    if (!setData) return;

    let pool = setData.questions.map((q) => ({ ...q, setId: setData.id }));
    let scopeLabel = `全${pool.length}問`;

    if (state.launch.scope === 'weak') {
      pool = pool.filter((q) => getQuestionStatus(q.id) === 'weak');
      scopeLabel = `苦手復習 ${pool.length}問`;
    } else if (state.launch.scope === '10') {
      pool = shuffle(pool).slice(0, Math.min(10, pool.length));
      scopeLabel = `ランダム${pool.length}問`;
    }

    if (state.launch.order === 'random') {
      pool = shuffle(pool);
    } else {
      pool.sort((a, b) => (a.number || 0) - (b.number || 0));
    }

    startQuiz({
      setId: setData.id,
      title: setData.title,
      instruction: setData.instruction,
      questions: pool,
      mode: state.launch.mode,
      scopeLabel,
      unitsOrder: setData.unitsOrder || [],
    });
  }

  function startWeakPractice(setId = null) {
    const weakList = shuffle(getWeakQuestions(setId));
    if (!weakList.length) {
      showToast('現在、苦手な問題はありません！');
      return;
    }
    const hasMath = weakList.some((q) => isMathQuestion(q));
    const title = setId && state.setsById[setId]
      ? `${state.setsById[setId].title}（苦手復習）`
      : '苦手問題まとめ復習';
    startQuiz({
      setId: setId || weakList[0].setId,
      title,
      instruction: hasMath ? '間違えた問題をもう一度確認しよう' : '間違えた問題の読み方をもう一度確認しよう',
      questions: weakList,
      mode: hasMath ? 'choice' : (state.launch.mode || 'input'),
      scopeLabel: `苦手復習 ${weakList.length}問`,
      unitsOrder: setId && state.setsById[setId]?.unitsOrder ? state.setsById[setId].unitsOrder : [],
    });
  }

  function renderQuizQuestion() {
    const qz = state.quiz;
    const q = qz.questions[qz.index];
    const isMath = isMathQuestion(q);
    qz.answered = false;

    const total = qz.questions.length;
    const currentNum = qz.index + 1;

    $('quiz-set-label').textContent = qz.title;
    $('quiz-counter').textContent = `${currentNum} / ${total}`;
    $('quiz-progress-bar').style.width = `${(currentNum / total) * 100}%`;
    $('quiz-live-score').textContent = `${qz.correctCount}問正解`;

    $('quiz-q-badge').textContent = isMath
      ? `${q.unit || '数学'}${q.level ? `・${q.level}` : ''}`
      : `プリント No.${q.number}`;
    $('quiz-mode-pill').textContent = qz.mode === 'input' ? '入力テスト' : '4択クイズ';
    $('quiz-instruction').textContent = qz.instruction || (isMath ? '紙やノートに計算して、正しい答えを選ぼう' : '色つきの部分の読み方を答えよう');

    const sentenceEl = $('quiz-sentence');
    sentenceEl.classList.toggle('is-math', isMath);
    sentenceEl.innerHTML = buildSentenceHTML(q);

    const formulaEl = $('quiz-formula');
    if (isMath && q.formula) {
      const isProofBox = q.formula.includes('【 ？ 】') || q.formula.includes('〔証明〕');
      formulaEl.classList.toggle('is-proof', isProofBox);
      formulaEl.innerHTML = renderMathHTML(q.formula);
      formulaEl.hidden = false;
    } else {
      formulaEl.classList.remove('is-proof');
      formulaEl.hidden = true;
    }

    const diagramEl = $('quiz-diagram');
    if (isMath && q.diagram) {
      diagramEl.innerHTML = renderDiagramSVG(q.diagram);
      diagramEl.hidden = false;
    } else {
      diagramEl.hidden = true;
    }

    $('quiz-feedback').hidden = true;
    $('quiz-input-hint').hidden = true;

    const inputArea = $('quiz-input-area');
    const choiceArea = $('quiz-choice-area');

    if (qz.mode === 'input' && !isMath) {
      inputArea.hidden = false;
      choiceArea.hidden = true;
      const inputEl = $('quiz-text-input');
      inputEl.value = '';
      inputEl.disabled = false;
      $('btn-quiz-submit').disabled = false;
      $('btn-quiz-skip').disabled = false;
      setTimeout(() => inputEl.focus({ preventScroll: true }), 40);
    } else {
      inputArea.hidden = true;
      choiceArea.hidden = false;
      const choices = shuffle(q.choices);
      const hasLongChoice = choices.some((ch) => stripMathMarkup(ch).length >= 9);
      choiceArea.classList.toggle('is-single-col', hasLongChoice);
      choiceArea.innerHTML = choices
        .map(
          (ch, idx) => `
          <button type="button" class="choice-btn" id="choice-opt-${idx}" data-choice="${escapeHTML(ch)}">
            ${isMath ? renderMathHTML(ch) : escapeHTML(ch)}
          </button>`
        )
        .join('');
      choiceArea.querySelectorAll('.choice-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (qz.answered) return;
          evaluateAnswer(btn.dataset.choice, btn);
        });
      });
    }
  }

  function handleInputSubmit(event) {
    event.preventDefault();
    const qz = state.quiz;
    if (!qz || qz.answered) return;

    const q = qz.questions[qz.index];
    const inputEl = $('quiz-text-input');
    const normalized = normalizeReading(inputEl.value);

    if (!normalized) {
      inputEl.focus();
      return;
    }

    // Gentle non-penalizing hint if learner accidentally included okurigana (e.g. はかる for 諮)
    if (q.okurigana && normalized === `${q.answer}${q.okurigana}`) {
      const hintEl = $('quiz-input-hint');
      hintEl.textContent = `送り仮名の「${q.okurigana}」は除いて、色つきの「${q.target}」の読みだけ入力してみよう！`;
      hintEl.hidden = false;
      inputEl.focus();
      return;
    }

    evaluateAnswer(normalized, null);
  }

  function evaluateAnswer(userAnswer, clickedChoiceBtn) {
    const qz = state.quiz;
    if (!qz || qz.answered) return;
    qz.answered = true;

    const q = qz.questions[qz.index];
    const isMath = isMathQuestion(q);
    const rawUser = String(userAnswer ?? '').trim();
    const normalized = isMath ? rawUser : normalizeReading(rawUser);
    const accepted = [q.answer, ...(q.acceptedAnswers || [])].map((a) =>
      isMath ? String(a).trim() : normalizeReading(a)
    );
    const isCorrect = normalized !== '' && accepted.includes(normalized);

    if (isCorrect) {
      qz.correctCount += 1;
    }

    qz.results.push({
      question: q,
      userAnswer: normalized || '（未回答）',
      isCorrect,
    });

    // Update per-question progress
    const prev = state.progress[q.id] || {
      attempts: 0,
      correct: 0,
      wrong: 0,
      lastWrong: false,
      streak: 0,
      setId: q.setId || qz.setId,
    };
    prev.attempts += 1;
    if (isCorrect) {
      prev.correct += 1;
      prev.lastWrong = false;
      prev.streak = (prev.streak || 0) + 1;
    } else {
      prev.wrong += 1;
      prev.lastWrong = true;
      prev.streak = 0;
    }
    state.progress[q.id] = prev;
    saveJSON(STORAGE_KEYS.progress, state.progress);

    $('quiz-live-score').textContent = `${qz.correctCount}問正解`;

    // Lock inputs / style choices
    if (qz.mode === 'input' && !isMath) {
      $('quiz-text-input').disabled = true;
      $('btn-quiz-submit').disabled = true;
      $('btn-quiz-skip').disabled = true;
      $('quiz-input-hint').hidden = true;
    } else {
      document.querySelectorAll('#quiz-choice-area .choice-btn').forEach((btn) => {
        btn.disabled = true;
        const val = isMath ? String(btn.dataset.choice).trim() : normalizeReading(btn.dataset.choice);
        if (accepted.includes(val)) {
          btn.classList.add('is-correct');
        } else if (btn === clickedChoiceBtn) {
          btn.classList.add('is-wrong');
        } else {
          btn.classList.add('is-dimmed');
        }
      });
    }

    // Show Feedback Panel
    const banner = $('feedback-banner');
    banner.className = `feedback-banner ${isCorrect ? 'is-ok' : 'is-err'}`;
    $('feedback-icon').textContent = isCorrect ? '◎' : '×';
    $('feedback-verdict').textContent = isCorrect ? '正解！' : 'おしい！';

    if (isMath) {
      const ansHTML = renderMathHTML(q.answer);
      const userHTML = renderMathHTML(normalized || 'わからない');
      $('feedback-answer-line').innerHTML = isCorrect
        ? `正解：<strong>${ansHTML}</strong>`
        : `正解は <strong>${ansHTML}</strong>（あなたの回答：${userHTML}）`;

      $('feedback-row-meaning').hidden = true;
      $('feedback-row-kanji').hidden = true;
      $('feedback-row-compounds').hidden = true;

      $('feedback-row-explain').hidden = false;
      $('feedback-explain').innerHTML = (q.explanation || '')
        .split('\n')
        .map((line) => `<div>${renderMathHTML(line)}</div>`)
        .join('');

      $('feedback-row-point').hidden = !q.point;
      $('feedback-point').innerHTML = renderMathHTML(q.point || '');

      $('feedback-row-unit').hidden = !q.unit;
      $('feedback-unit').textContent = `${q.unit || ''}${q.level ? `（${q.level}）` : ''}`;
    } else {
      if (isCorrect) {
        $('feedback-answer-line').innerHTML = `<strong>${escapeHTML(q.target)}</strong> ＝ <strong>${escapeHTML(q.answer)}</strong>`;
      } else {
        $('feedback-answer-line').innerHTML =
          `正解は <strong>${escapeHTML(q.answer)}</strong>（あなたの回答：${escapeHTML(normalized || 'わからない')}）`;
      }

      $('feedback-row-meaning').hidden = false;
      $('feedback-row-kanji').hidden = false;
      $('feedback-row-compounds').hidden = false;
      $('feedback-row-explain').hidden = true;
      $('feedback-row-point').hidden = true;
      $('feedback-row-unit').hidden = true;

      $('feedback-meaning').textContent = q.meaning || '-';
      $('feedback-kanji-meta').textContent = `${q.kanji}（${q.strokes}・部首：${q.radical}・読み：${q.readings}）`;
      $('feedback-compounds').innerHTML = (q.compounds || [])
        .map((c) => `<span class="compound-chip">${escapeHTML(c)}</span>`)
        .join('');
    }

    const noteEl = $('feedback-note');
    if (q.note) {
      noteEl.textContent = q.note;
      noteEl.hidden = false;
    } else {
      noteEl.hidden = true;
    }

    const isLast = qz.index >= qz.questions.length - 1;
    $('btn-quiz-next').textContent = isLast ? '結果を見る' : '次の問題へ';
    $('quiz-feedback').hidden = false;

    setTimeout(() => {
      $('btn-quiz-next').focus({ preventScroll: true });
    }, 60);
  }

  function nextQuizStep() {
    const qz = state.quiz;
    if (!qz) return;
    if (qz.index < qz.questions.length - 1) {
      qz.index += 1;
      renderQuizQuestion();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      finishQuiz();
    }
  }

  function finishQuiz() {
    const qz = state.quiz;
    const total = qz.questions.length;
    const correct = qz.correctCount;
    const score = total ? Math.round((correct / total) * 100) : 0;
    const finishedAt = new Date().toISOString();

    const missedItems = qz.results
      .filter((r) => !r.isCorrect)
      .map((r) => ({
        id: r.question.id,
        number: r.question.number,
        unit: r.question.unit || '',
        target: r.question.target || (r.question.unit ? `${r.question.unit} No.${r.question.number}` : `No.${r.question.number}`),
        answer: stripMathMarkup(r.question.answer),
        okurigana: r.question.okurigana || '',
        sentence: buildPlainSentence(r.question),
        userAnswer: stripMathMarkup(r.userAnswer),
      }));

    const unitSummary = buildUnitDiagnosis(qz.results, qz.unitsOrder || []);

    const record = {
      id: `rec-${Date.now()}`,
      date: finishedAt,
      setId: qz.setId,
      setTitle: qz.title,
      mode: qz.mode === 'input' ? '入力テスト' : '4択クイズ',
      scopeLabel: qz.scopeLabel,
      correct,
      total,
      score,
      missed: missedItems,
      unitSummary: unitSummary.length ? unitSummary : undefined,
    };

    state.history.unshift(record);
    if (state.history.length > 200) {
      state.history = state.history.slice(0, 200);
    }
    saveJSON(STORAGE_KEYS.history, state.history);

    state.lastResult = { record, results: qz.results, quizConfig: qz };
    renderResult();
    showView('result');
    syncToWebhookIfConfigured(record);
  }

  function getEncouragement(score, hasDiagnosis = false) {
    if (score === 100) return '満点！完璧にマスターしました！';
    if (score >= 90) return 'すばらしい！ほぼ完璧です！';
    if (score >= 80) return 'いい調子！あと少しで満点です！';
    if (score >= 60) return hasDiagnosis ? 'よく頑張りました！弱点単元から復習しよう' : 'よく頑張りました！間違えた問題を復習しよう';
    return hasDiagnosis ? '今の弱点が見えました！基礎から1単元ずつ固めよう' : 'まずは覚え直しから！繰り返すとすぐ伸びます';
  }

  function renderResult() {
    renderHeader();
    const { record, results } = state.lastResult;
    const hasDiagnosis = Array.isArray(record.unitSummary) && record.unitSummary.length > 0;

    $('result-set-name').textContent = `${record.setTitle}・${record.mode}（${record.scopeLabel}）`;
    $('result-score-pct').textContent = String(record.score);
    $('result-heading').textContent = getEncouragement(record.score, hasDiagnosis);
    $('result-fraction').textContent = `${record.correct} / ${record.total}問 正解`;
    $('result-sync-status').hidden = true;

    // Animate score ring
    const circumference = 2 * Math.PI * 58; // ~364.4
    const ring = $('result-ring-fill');
    ring.style.stroke = record.score >= 80 ? '#26734D' : '#C84B31';
    ring.style.strokeDashoffset = String(circumference);
    requestAnimationFrame(() => {
      ring.style.strokeDashoffset = String(circumference * (1 - record.score / 100));
    });

    const missedCount = record.missed.length;
    const retryMissedBtn = $('btn-retry-missed');
    if (missedCount > 0) {
      retryMissedBtn.hidden = false;
      retryMissedBtn.textContent = `間違えた ${missedCount} 問だけ復習する`;
    } else {
      retryMissedBtn.hidden = true;
    }

    // Unit Diagnosis Card
    const diagCard = $('result-diagnosis-card');
    if (hasDiagnosis) {
      diagCard.hidden = false;
      $('result-diagnosis-list').innerHTML = renderDiagnosisListHTML(record.unitSummary);
      const adviceEl = $('result-diagnosis-advice');
      adviceEl.innerHTML = buildDiagnosisAdviceHTML(record.unitSummary);
      adviceEl.hidden = false;
    } else {
      diagCard.hidden = true;
    }

    $('result-review-meta').textContent = missedCount > 0 ? `間違い ${missedCount}問` : '全問正解！';

    // Sort wrong items first for easy review
    const sorted = [...results].sort((a, b) => Number(a.isCorrect) - Number(b.isCorrect));
    $('result-review-list').innerHTML = sorted
      .map((r) => {
        const isMath = isMathQuestion(r.question);
        const promptHTML = isMath
          ? `${r.question.unit ? `<span class="mini-target">[${escapeHTML(r.question.unit)}]</span> ` : ''}${renderMathHTML(r.question.prompt)}${r.question.formula ? `（${renderMathHTML(r.question.formula)}）` : ''}`
          : buildSentenceHTML(r.question, 'mini-target');
        const ansHTML = isMath ? renderMathHTML(r.question.answer) : escapeHTML(r.question.answer);
        const userHTML = isMath ? renderMathHTML(r.userAnswer) : escapeHTML(r.userAnswer);
        return `
        <div class="review-item ${r.isCorrect ? '' : 'is-wrong'}">
          <span class="review-mark ${r.isCorrect ? 'is-ok' : 'is-err'}">${r.isCorrect ? '◎' : '×'}</span>
          <div class="review-body">
            <p class="review-sentence">${promptHTML}</p>
            <p class="review-reading">
              正解：<strong>${ansHTML}</strong>
              ${
                !r.isCorrect
                  ? `<span class="review-wrong-input">回答：${userHTML}</span>`
                  : ''
              }
            </p>
          </div>
        </div>`;
      })
      .join('');
  }

  function formatWeakUnitsText(record) {
    if (!Array.isArray(record.unitSummary) || !record.unitSummary.length) return '';
    const needReview = record.unitSummary.filter((u) => u.status !== 'good');
    if (!needReview.length) return '全単元ばっちり！';
    return needReview.map((u) => `${u.unit}(${u.correct}/${u.total})`).join('、');
  }

  function buildShareText(record) {
    const namePrefix = state.settings.learnerName ? `（${state.settings.learnerName}）` : '';
    const missedText =
      record.missed && record.missed.length > 0
        ? record.missed
            .map((m) => `${m.target}(${m.answer})${m.okurigana || ''}`)
            .join('、')
        : 'なし（全問正解！）';
    const lines = [
      `【学習結果${namePrefix}】${record.setTitle}`,
      `日時: ${formatDateTime(record.date)}`,
      `モード: ${record.mode}（${record.scopeLabel}）`,
      `結果: ${record.correct} / ${record.total}問 正解（${record.score}点）`,
    ];
    const weakUnits = formatWeakUnitsText(record);
    if (weakUnits) {
      lines.push(`単元診断（要復習）: ${weakUnits}`);
    }
    lines.push(`間違えた問題: ${missedText}`);
    return lines.join('\n');
  }

  async function shareRecord(record) {
    const text = buildShareText(record);
    if (navigator.share) {
      try {
        await navigator.share({ title: `${record.setTitle} 学習結果`, text });
        return;
      } catch {
        // User cancelled or share unsupported; fall back to clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast('結果をコピーしました！LINEなどに貼り付けできます');
    } catch {
      prompt('以下のテキストをコピーして共有してください', text);
    }
  }

  async function postToWebhook(url, payload) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const text = (await res.text()).trim();
    if (text && text !== 'ok' && text.toLowerCase().includes('<html')) {
      throw new Error('GAS側でエラーが発生しました');
    }
    return text;
  }

  async function syncToWebhookIfConfigured(record) {
    const url = (state.settings.webhookUrl || '').trim();
    if (!url) return;
    const statusEl = $('result-sync-status');
    statusEl.textContent = 'スプレッドシートへ記録を送信中...';
    statusEl.style.color = '';
    statusEl.hidden = false;

    const weakUnits = formatWeakUnitsText(record);
    const missedList = record.missed.map((m) => `${m.target}(${m.answer})`).join('、') || 'なし';
    const missedCell = weakUnits ? `【要復習単元】${weakUnits} ／ ${missedList}` : missedList;

    const payload = {
      date: formatDateTime(record.date),
      name: state.settings.learnerName || '',
      setTitle: record.setTitle,
      mode: `${record.mode}（${record.scopeLabel}）`,
      correct: record.correct,
      total: record.total,
      score: record.score,
      missed: missedCell,
    };

    try {
      await postToWebhook(url, payload);
      statusEl.textContent = '✓ スプレッドシートへ記録しました';
    } catch {
      statusEl.style.color = 'var(--err)';
      statusEl.textContent = '※ スプレッドシート送信に失敗（URL・公開設定を確認／スマホ内には保存済み）';
    }
  }

  // STUDY VIEW (暗記帳)
  function renderStudy() {
    const selectEl = $('study-set-select');
    const studySets = state.manifest.sets.filter((s) => s.type !== 'lecture');
    if ((!state.studySetId || !studySets.some((s) => s.id === state.studySetId)) && studySets.length) {
      state.studySetId = studySets[0].id;
    }

    selectEl.innerHTML = studySets
      .map(
        (s) =>
          `<option value="${escapeHTML(s.id)}" ${s.id === state.studySetId ? 'selected' : ''}>${escapeHTML(s.title)}</option>`
      )
      .join('');

    const toggleBtn = $('btn-toggle-mask');
    toggleBtn.classList.toggle('is-on', state.studyMaskEnabled);
    toggleBtn.setAttribute('aria-pressed', String(state.studyMaskEnabled));

    document.querySelectorAll('#study-filter-chips .chip').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.studyFilter === state.studyFilter);
    });

    const setData = state.setsById[state.studySetId];
    const listEl = $('study-list');
    if (!setData || !Array.isArray(setData.questions)) {
      listEl.innerHTML = '<div class="empty-state">問題セットが見つかりません</div>';
      return;
    }

    const isMathSet = setData.type === 'math-choice';
    toggleBtn.querySelector('span:last-child').textContent = isMathSet ? '答えを隠す' : '読みを隠す';

    const filtered = setData.questions.filter((q) => {
      if (state.studyFilter === 'all') return true;
      return getQuestionStatus(q.id) === state.studyFilter;
    });

    if (!filtered.length) {
      listEl.innerHTML = '<div class="empty-state">この条件に当てはまる問題はありません</div>';
      return;
    }

    const statusLabels = {
      mastered: { text: '習得済み', cls: 'is-mastered' },
      weak: { text: '要復習', cls: 'is-weak' },
      unseen: { text: '未挑戦', cls: 'is-unseen' },
    };

    listEl.innerHTML = filtered
      .map((q) => {
        const st = getQuestionStatus(q.id);
        const badge = statusLabels[st];
        const revealed = !state.studyMaskEnabled || state.studyRevealedIds.has(q.id);
        const isMath = isMathQuestion(q);

        if (isMath) {
          return `
            <button type="button" class="study-card" data-study-qid="${escapeHTML(q.id)}">
              <div class="study-card-head">
                <span class="study-num">No.${q.number}・${escapeHTML(q.unit || '')}${q.level ? `（${escapeHTML(q.level)}）` : ''}</span>
                <span class="status-dot-pill ${badge.cls}">${badge.text}</span>
              </div>
              <p class="study-sentence is-math">${renderMathHTML(q.prompt || '')}</p>
              ${q.formula ? `<div class="study-formula">${renderMathHTML(q.formula)}</div>` : ''}
              ${
                revealed
                  ? `
                  <div class="study-answer-box">
                    <div class="study-reading-row">
                      <span class="study-reading">答え：${renderMathHTML(q.answer)}</span>
                    </div>
                    <p class="study-meaning">${renderMathHTML((q.explanation || '').replace(/\n/g, ' '))}</p>
                  </div>`
                  : '<p class="study-tap-hint">タップして答えと解き方を見る</p>'
              }
            </button>
          `;
        }

        return `
          <button type="button" class="study-card" data-study-qid="${escapeHTML(q.id)}">
            <div class="study-card-head">
              <span class="study-num">No.${q.number}</span>
              <span class="status-dot-pill ${badge.cls}">${badge.text}</span>
            </div>
            <p class="study-sentence">${buildSentenceHTML(q)}</p>
            ${
              revealed
                ? `
                <div class="study-answer-box">
                  <div class="study-reading-row">
                    <span class="study-reading">${escapeHTML(q.answer)}</span>
                    <span class="study-meta-small">${escapeHTML(q.kanji)}・${escapeHTML(q.strokes)}・部首:${escapeHTML(q.radical)}</span>
                  </div>
                  <p class="study-meaning">${escapeHTML(q.meaning)}</p>
                </div>`
                : '<p class="study-tap-hint">タップして読みと意味を見る</p>'
            }
          </button>
        `;
      })
      .join('');

    listEl.querySelectorAll('.study-card').forEach((card) => {
      card.addEventListener('click', () => {
        if (!state.studyMaskEnabled) return;
        const qid = card.dataset.studyQid;
        if (state.studyRevealedIds.has(qid)) {
          state.studyRevealedIds.delete(qid);
        } else {
          state.studyRevealedIds.add(qid);
        }
        renderStudy();
      });
    });
  }

  // HISTORY VIEW (記録)
  function renderHistory() {
    renderHeader();

    const totalRecords = state.history.length;
    const scoredHistory = state.history.filter((h) => !h.isLecture);
    const avgScore = scoredHistory.length
      ? Math.round(scoredHistory.reduce((sum, h) => sum + h.score, 0) / scoredHistory.length)
      : null;

    const allQuestions = getAllQuestions();
    const masteredCount = allQuestions.filter((q) => getQuestionStatus(q.id) === 'mastered').length;

    $('stat-total-tests').textContent = String(totalRecords);
    $('stat-avg-score').textContent = avgScore !== null ? String(avgScore) : '-';
    $('stat-mastered').textContent = String(masteredCount);

    // Score trend chart (last 10 scored test attempts, oldest -> newest)
    const trendCard = $('trend-card');
    if (scoredHistory.length > 0) {
      trendCard.hidden = false;
      const recent = scoredHistory.slice(0, 10).reverse();
      $('score-chart').innerHTML = recent
        .map((r) => {
          const heightPct = Math.max(8, r.score);
          return `
            <div class="chart-bar-col">
              <span class="chart-bar-val">${r.score}</span>
              <div class="chart-bar ${r.score >= 80 ? 'is-high' : ''}" style="height:${heightPct}%"></div>
              <span class="chart-bar-date">${formatShortDate(r.date)}</span>
            </div>
          `;
        })
        .join('');
    } else {
      trendCard.hidden = true;
    }

    // Weak words card
    const weakWords = allQuestions
      .filter((q) => (state.progress[q.id]?.wrong || 0) > 0)
      .sort((a, b) => {
        const pa = state.progress[a.id];
        const pb = state.progress[b.id];
        if (pa.lastWrong !== pb.lastWrong) return pa.lastWrong ? -1 : 1;
        return pb.wrong - pa.wrong;
      })
      .slice(0, 8);

    const weakCard = $('weak-words-card');
    if (weakWords.length > 0) {
      weakCard.hidden = false;
      $('weak-words-list').innerHTML = weakWords
        .map((q) => {
          const p = state.progress[q.id];
          const isMath = isMathQuestion(q);
          const mainLabel = isMath
            ? `[${q.unit || '数学'}] ${q.formula ? stripMathMarkup(q.formula) : `No.${q.number}`}`
            : `${q.target}${q.okurigana || ''}`;
          const answerLabel = isMath ? stripMathMarkup(q.answer) : q.answer;
          return `
            <div class="weak-word-row">
              <div>
                <span class="weak-word-main">${escapeHTML(mainLabel)}</span>
                <span class="weak-word-reading">${escapeHTML(answerLabel)}</span>
              </div>
              <span class="weak-word-miss">間違い ${p.wrong}回</span>
            </div>
          `;
        })
        .join('');
    } else {
      weakCard.hidden = true;
    }

    // History list
    const listEl = $('history-list');
    if (!totalRecords) {
      listEl.innerHTML = '<div class="empty-state">まだテストの記録がありません。最初のテストに挑戦してみよう！</div>';
      return;
    }

    listEl.innerHTML = state.history
      .map(
        (rec) => `
        <button type="button" class="history-row" data-history-id="${escapeHTML(rec.id)}">
          <div>
            <p class="history-title">${escapeHTML(rec.setTitle)}</p>
            <p class="history-meta">${formatDateTime(rec.date)}・${escapeHTML(rec.mode)}（${escapeHTML(rec.scopeLabel)}）</p>
          </div>
          <div class="history-score">
            ${
              rec.isLecture
                ? `<span class="history-score-num is-high">完了</span><span class="history-score-frac">${rec.total}ステップ</span>`
                : `<span class="history-score-num ${rec.score >= 80 ? 'is-high' : ''}">${rec.score}点</span><span class="history-score-frac">${rec.correct}/${rec.total}問</span>`
            }
          </div>
        </button>`
      )
      .join('');

    listEl.querySelectorAll('.history-row').forEach((row) => {
      row.addEventListener('click', () => {
        const rec = state.history.find((h) => h.id === row.dataset.historyId);
        if (rec) openHistoryDetailModal(rec);
      });
    });
  }

  function openHistoryDetailModal(record) {
    state.selectedHistoryRecord = record;
    $('history-detail-sub').textContent = `${formatDateTime(record.date)}・${record.mode}（${record.scopeLabel}）`;
    $('history-detail-title').textContent = record.isLecture
      ? `${record.setTitle}：受講完了`
      : `${record.setTitle}：${record.score}点（${record.correct}/${record.total}問）`;

    const body = $('history-detail-body');
    const blocks = [];

    if (record.isLecture) {
      blocks.push('<div class="empty-state">図解レクチャーを最後まで完了しました！</div>');
    } else {
      if (Array.isArray(record.unitSummary) && record.unitSummary.length > 0) {
        blocks.push(`
          <p class="option-label">単元別の理解度</p>
          <div class="diagnosis-list">${renderDiagnosisListHTML(record.unitSummary)}</div>
        `);
      }

      if (!record.missed || record.missed.length === 0) {
        blocks.push('<div class="empty-state">全問正解でした！素晴らしい結果です。</div>');
      } else {
        blocks.push(`
          <p class="option-label">間違えた問題（${record.missed.length}問）</p>
          ${record.missed
            .map(
              (m) => `
            <div class="review-item is-wrong">
              <span class="review-mark is-err">×</span>
              <div class="review-body">
                <p class="review-sentence">${escapeHTML(m.sentence)}</p>
                <p class="review-reading">
                  <strong>${escapeHTML(m.target)}</strong> ＝ <strong>${escapeHTML(m.answer)}</strong>
                  <span class="review-wrong-input">回答：${escapeHTML(m.userAnswer)}</span>
                </p>
              </div>
            </div>`
            )
            .join('')}
        `);
      }
    }

    body.innerHTML = blocks.join('');
    $('history-detail-modal').hidden = false;
  }

  function exportHistoryCSV() {
    if (!state.history.length) {
      showToast('出力するテスト履歴がまだありません');
      return;
    }
    const header = ['日時', 'テスト', 'モード', '範囲', '正解数', '問題数', '点数', '間違えた問題'];
    const rows = state.history.map((h) => [
      formatDateTime(h.date),
      h.setTitle,
      h.mode,
      h.scopeLabel,
      h.correct,
      h.total,
      h.score,
      (h.missed || []).map((m) => `${m.target}(${m.answer})`).join(' / '),
    ]);
    const csv = '\uFEFF' + [header, ...rows]
      .map((cols) => cols.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `manabi-drill-history-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('CSVファイルをダウンロードしました');
  }

  // EVENT WIRING
  function bindEvents() {
    // Bottom Navigation
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.nav;
        if (target === 'home') renderHome();
        if (target === 'study') renderStudy();
        if (target === 'history') renderHistory();
        showView(target);
      });
    });

    // Global weak practice buttons
    $('btn-start-global-weak').addEventListener('click', () => startWeakPractice(null));
    $('btn-history-weak-practice').addEventListener('click', () => startWeakPractice(null));

    // Launch Modal options
    $('btn-close-launch').addEventListener('click', closeLaunchModal);
    $('launch-modal').addEventListener('click', (e) => {
      if (e.target === $('launch-modal')) closeLaunchModal();
    });

    document.querySelectorAll('[data-opt-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.launch.mode = btn.dataset.optMode;
        syncLaunchModalUI();
      });
    });
    document.querySelectorAll('[data-opt-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        state.launch.scope = btn.dataset.optScope;
        syncLaunchModalUI();
      });
    });
    document.querySelectorAll('[data-opt-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.launch.order = btn.dataset.optOrder;
        syncLaunchModalUI();
      });
    });
    $('btn-launch-start').addEventListener('click', startConfiguredQuiz);

    // Quiz Screen
    $('quiz-input-area').addEventListener('submit', handleInputSubmit);
    $('btn-quiz-skip').addEventListener('click', () => evaluateAnswer('', null));
    $('btn-quiz-next').addEventListener('click', nextQuizStep);
    $('btn-quiz-exit').addEventListener('click', () => {
      if (state.quiz && state.quiz.results.length > 0) {
        if (!confirm('途中のテストを終了してホームに戻りますか？')) return;
      }
      state.quiz = null;
      renderHome();
      showView('home');
    });

    // Visual Lecture Screen
    $('btn-lecture-exit').addEventListener('click', () => {
      state.lecture = null;
      renderHome();
      showView('home');
    });
    $('btn-lecture-think').addEventListener('click', () => {
      if (!state.lecture) return;
      const idx = state.lecture.index;
      if (state.lecture.revealedSteps.has(idx)) {
        state.lecture.revealedSteps.delete(idx);
      } else {
        state.lecture.revealedSteps.add(idx);
      }
      renderLectureStep();
    });
    $('btn-lecture-prev').addEventListener('click', () => {
      if (!state.lecture || state.lecture.index <= 0) return;
      state.lecture.index -= 1;
      renderLectureStep();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    $('btn-lecture-next').addEventListener('click', () => {
      if (!state.lecture) return;
      if (state.lecture.index < state.lecture.data.steps.length - 1) {
        state.lecture.index += 1;
        renderLectureStep();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        completeLecture();
      }
    });

    // Result Screen
    $('btn-retry-missed').addEventListener('click', () => {
      if (!state.lastResult) return;
      const missedQuestions = state.lastResult.results
        .filter((r) => !r.isCorrect)
        .map((r) => r.question);
      const prev = state.lastResult.quizConfig;
      startQuiz({
        setId: prev.setId,
        title: prev.title,
        instruction: prev.instruction,
        questions: shuffle(missedQuestions),
        mode: prev.mode,
        scopeLabel: `間違い復習 ${missedQuestions.length}問`,
        unitsOrder: prev.unitsOrder,
      });
    });

    $('btn-retry-same').addEventListener('click', () => {
      if (!state.lastResult) return;
      const prev = state.lastResult.quizConfig;
      startQuiz({
        setId: prev.setId,
        title: prev.title,
        instruction: prev.instruction,
        questions: prev.unitsOrder && prev.unitsOrder.length ? prev.questions : shuffle(prev.questions),
        mode: prev.mode,
        scopeLabel: prev.scopeLabel,
        unitsOrder: prev.unitsOrder,
      });
    });

    $('btn-share-result').addEventListener('click', () => {
      if (state.lastResult) shareRecord(state.lastResult.record);
    });

    $('btn-result-home').addEventListener('click', () => {
      renderHome();
      showView('home');
    });

    // Study View
    $('study-set-select').addEventListener('change', (e) => {
      state.studySetId = e.target.value;
      state.studyRevealedIds.clear();
      renderStudy();
    });

    $('btn-toggle-mask').addEventListener('click', () => {
      state.studyMaskEnabled = !state.studyMaskEnabled;
      state.studyRevealedIds.clear();
      renderStudy();
    });

    document.querySelectorAll('#study-filter-chips .chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.studyFilter = btn.dataset.studyFilter;
        renderStudy();
      });
    });

    // History View
    $('btn-export-csv').addEventListener('click', exportHistoryCSV);
    $('btn-close-history-detail').addEventListener('click', () => {
      $('history-detail-modal').hidden = true;
    });
    $('history-detail-modal').addEventListener('click', (e) => {
      if (e.target === $('history-detail-modal')) $('history-detail-modal').hidden = true;
    });
    $('btn-share-history-item').addEventListener('click', () => {
      if (state.selectedHistoryRecord) shareRecord(state.selectedHistoryRecord);
    });

    $('btn-reset-records').addEventListener('click', () => {
      if (!confirm('これまでのテスト履歴と習得記録をすべて消去しますか？')) return;
      state.history = [];
      state.progress = {};
      saveJSON(STORAGE_KEYS.history, state.history);
      saveJSON(STORAGE_KEYS.progress, state.progress);
      renderHistory();
      renderHome();
      showToast('学習記録を初期化しました');
    });

    // Google Sheets Modal
    $('btn-open-sheets-modal').addEventListener('click', () => {
      $('input-webhook-url').value = state.settings.webhookUrl || '';
      $('input-learner-name').value = state.settings.learnerName || '';
      $('sheets-test-status').hidden = true;
      $('sheets-modal').hidden = false;
    });
    $('btn-close-sheets').addEventListener('click', () => {
      $('sheets-modal').hidden = true;
    });
    $('sheets-modal').addEventListener('click', (e) => {
      if (e.target === $('sheets-modal')) $('sheets-modal').hidden = true;
    });
    $('btn-copy-gas').addEventListener('click', async () => {
      const code = $('gas-code-snippet').textContent;
      try {
        await navigator.clipboard.writeText(code);
        showToast('GASコードをコピーしました');
      } catch {
        showToast('コピーに失敗しました');
      }
    });
    $('btn-test-sheets').addEventListener('click', async () => {
      const url = $('input-webhook-url').value.trim();
      const statusEl = $('sheets-test-status');
      if (!url) {
        statusEl.style.color = 'var(--err)';
        statusEl.textContent = '先に GAS ウェブアプリ URL を入力してください。';
        statusEl.hidden = false;
        return;
      }
      const btn = $('btn-test-sheets');
      btn.disabled = true;
      statusEl.style.color = 'var(--ink-secondary)';
      statusEl.textContent = 'テスト送信中...';
      statusEl.hidden = false;
      try {
        await postToWebhook(url, {
          date: formatDateTime(new Date().toISOString()),
          name: $('input-learner-name').value.trim(),
          setTitle: '接続テスト',
          mode: '動作確認',
          correct: 1,
          total: 1,
          score: 100,
          missed: 'なし',
        });
        statusEl.style.color = 'var(--ok)';
        statusEl.textContent = '✓ 送信成功！スプレッドシートに「接続テスト」の1行が追加されました。';
      } catch (err) {
        statusEl.style.color = 'var(--err)';
        statusEl.textContent = `× 送信失敗（${err.message || '通信エラー'}）。URL末尾が /exec か、GAS公開設定が「全員」か確認してください。`;
      } finally {
        btn.disabled = false;
      }
    });
    $('btn-save-sheets').addEventListener('click', () => {
      state.settings.webhookUrl = $('input-webhook-url').value.trim();
      state.settings.learnerName = $('input-learner-name').value.trim();
      saveJSON(STORAGE_KEYS.settings, state.settings);
      $('sheets-modal').hidden = true;
      showToast(state.settings.webhookUrl ? 'スプレッドシート連携を保存しました' : '設定を保存しました');
    });
  }

  // BOOTSTRAP
  async function init() {
    state.history = loadJSON(STORAGE_KEYS.history, []);
    state.progress = loadJSON(STORAGE_KEYS.progress, {});
    state.settings = loadJSON(STORAGE_KEYS.settings, { webhookUrl: '', learnerName: '' });

    // Optional one-click setup via ?gas=<URL>&name=<NAME>
    try {
      const params = new URLSearchParams(window.location.search);
      const gasParam = params.get('gas');
      const nameParam = params.get('name');
      if (gasParam && gasParam.startsWith('https://script.google.com/')) {
        state.settings.webhookUrl = gasParam.trim();
        if (nameParam !== null) state.settings.learnerName = nameParam.trim();
        saveJSON(STORAGE_KEYS.settings, state.settings);
        history.replaceState(null, '', window.location.pathname);
        showToast('スプレッドシート連携を自動設定しました');
      }
    } catch {
      // Ignore malformed URL params
    }

    bindEvents();

    try {
      const res = await fetch('./data/manifest.json');
      if (!res.ok) throw new Error('manifest load failed');
      state.manifest = await res.json();

      await Promise.all(
        state.manifest.sets.map(async (meta) => {
          const setRes = await fetch(meta.dataFile);
          if (!setRes.ok) throw new Error(`set load failed: ${meta.id}`);
          state.setsById[meta.id] = await setRes.json();
        })
      );

      renderHome();
      showView('home');
    } catch (err) {
      console.error(err);
      $('set-list').innerHTML =
        '<div class="empty-state">問題データの読み込みに失敗しました。ページを再読み込みしてください。</div>';
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
