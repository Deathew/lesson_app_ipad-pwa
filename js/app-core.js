/* =====================================================================
   課堂三合一 — 共用核心 (app-core.js)
   包含：資料狀態、localStorage、音效、頂部導航、加扣分、名單、升班、
         備份、通用彈窗 / Toast
   頁面接口：window.renderPage() / window.resetPageState()（由各頁提供）
   ===================================================================== */

// ---------------------------------------------------------------------
// 1. 預設資料與狀態管理 (State & LocalStorage)
// ---------------------------------------------------------------------
const STORAGE_KEY = 'hk_classroom_toolkit_v1';
const FORMS = [
    { id: 'S1', name: '中一' },
    { id: 'S2', name: '中二' },
    { id: 'S3', name: '中三' },
    { id: 'S4', name: '中四' },
    { id: 'S5', name: '中五' },
    { id: 'S6', name: '中六' }
];

// 香港常見學生中文姓名庫（用於初始化各班預設 22 名學生）
const HK_SURNAMES = ['陳', '李', '張', '黃', '王', '何', '吳', '周', '林', '徐', '梁', '郭', '馬', '胡', '朱', '鄭', '謝', '劉', '葉', '羅', '鄧', '曾', '蔡', '蘇'];
const HK_GIVEN_NAMES = [
    '子軒', '梓晴', '俊傑', '嘉欣', '浩然', '樂瑤', '宇軒', '凱晴', '卓霖', '心怡',
    '柏翹', '芷晴', '朗熙', '曉晴', '梓朗', '詩雅', '承恩', '思穎', '家豪', '美玲',
    '文傑', '詠琳', '天朗', '可晴'
];

function generateDefaultStudents(seedOffset = 0, count = 22) {
    const list = [];
    for (let i = 1; i <= count; i++) {
        const num = String(i).padStart(2, '0');
        const surname = HK_SURNAMES[(i + seedOffset) % HK_SURNAMES.length];
        const given = HK_GIVEN_NAMES[(i * 3 + seedOffset) % HK_GIVEN_NAMES.length];
        list.push({
            id: 'stu_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5) + '_' + i,
            number: num,
            name: surname + given,
            score: 0
        });
    }
    return list;
}

// ---------------------------------------------------------------------
// 名單檔案 (students.js) 支援
// ---------------------------------------------------------------------

// 解析單一班別的名單：支援字串區塊或陣列
// 每行格式「學號 姓名」；只有姓名時自動編號 01、02…
function parseRosterBlock(block) {
    if (!block) return [];
    const lines = Array.isArray(block) ? block : String(block).split('\n');
    const result = [];

    lines.forEach(raw => {
        const line = String(raw).trim();
        if (!line) return;

        const parts = line.split(/[\s,\t]+/);
        let number;
        let name;

        if (parts.length >= 2 && /^\d+$/.test(parts[0])) {
            number = parts[0].padStart(2, '0');
            name = parts.slice(1).join(' ');
        } else if (parts.length === 1 && /^\d+$/.test(parts[0])) {
            number = parts[0].padStart(2, '0');
            name = '';
        } else {
            number = String(result.length + 1).padStart(2, '0');
            name = parts.join(' ');
        }

        result.push({ number: number, name: name });
    });

    return result;
}

// 從 students.js 取得某班名單；沒有則回傳 null
function getSeedRoster(classKey) {
    const rosters = window.STUDENT_ROSTERS;
    if (!rosters || !rosters[classKey]) return null;
    const parsed = parseRosterBlock(rosters[classKey]);
    return parsed.length ? parsed : null;
}

// 由名單建立學生資料（新學年 / 新班別初始化用）
function buildStudentsFromRoster(entries) {
    return entries.map((entry, idx) => ({
        id: 'stu_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5) + '_' + (idx + 1),
        number: entry.number,
        name: entry.name,
        score: 0
    }));
}

// 建立初始資料庫結構
function createInitialState() {
    const classes = {};
    const defaultSections = ['A', 'B', 'C', 'D'];

    FORMS.forEach((f, fIdx) => {
        const sections = defaultSections.slice();
        if (getSeedRoster(`${f.id}-E`)) sections.push('E');
        sections.forEach((sec, sIdx) => {
            const classKey = `${f.id}-${sec}`;
            // 優先使用 students.js 的名單檔案；沒有才用預設姓名
            const seedRoster = getSeedRoster(classKey);
            const students = seedRoster
                ? buildStudentsFromRoster(seedRoster)
                : generateDefaultStudents(fIdx * 5 + sIdx * 2, 22);
            // 預設將前 22 位學生依序排入 6x5 座位表
            const seats = {};
            students.forEach((st, idx) => {
                const r = Math.floor(idx / 6);
                const c = idx % 6;
                seats[`${r}-${c}`] = st.id;
            });

            classes[classKey] = {
                form: f.id,
                section: sec,
                students: students,
                seating: {
                    rows: 5,
                    cols: 6,
                    seats: seats,
                    teacherTop: true
                },
                logs: []
            };
        });
    });

    return {
        academicYear: '2026-2027',
        currentForm: 'S1',
        currentClassKey: 'S1-A',
        currentGroupKey: 'AB',
        groupSeating: {},
        soundEnabled: true,
        wheelTone: 'warm', // 'warm' 暖色 / 'cool' 冷色
        examLeaderboardImports: [],
        learningJourneyPlans: {},
        presets: [
            { id: 'p1', label: '主動答問', points: 1 },
            { id: 'p2', label: '回答正確', points: 2 },
            { id: 'p3', label: '功課齊全', points: 2 },
            { id: 'p4', label: '幫助同學', points: 2 },
            { id: 'p5', label: '小組表現優異', points: 3 },
            { id: 'n1', label: '欠交功課', points: -1 },
            { id: 'n2', label: '課堂談話', points: -1 },
            { id: 'n3', label: '遲到', points: -1 },
            { id: 'n4', label: '未帶課本/文具', points: -1 },
            { id: 'n5', label: '不守課室規則', points: -2 },
            { id: 'n6', label: '答錯答案', points: -1 }
        ],
        classes: classes,
        archivedClasses: [] // 存放畢業的 S6 資料
    };
}

let appState = null;

function loadState() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            appState = JSON.parse(raw);
        } else {
            appState = createInitialState();
            saveState();
        }
    } catch (e) {
        console.error('讀取資料失敗，使用預設資料', e);
        appState = createInitialState();
    }
    // 兼容舊版備份 / 舊 localStorage：缺少色調設定時預設為暖色
    if (appState.wheelTone !== 'cool' && appState.wheelTone !== 'warm') {
        appState.wheelTone = 'warm';
    }
    let shouldSavePresetMigration = false;
    if (!['AB', 'CDE'].includes(appState.currentGroupKey)) {
        const section = (appState.currentClassKey || '').split('-').slice(1).join('-');
        appState.currentGroupKey = ['A', 'B'].includes(section) ? 'AB' : 'CDE';
    }
    if (!Array.isArray(appState.presets)) appState.presets = [];
    if (!Array.isArray(appState.examLeaderboardImports)) {
        appState.examLeaderboardImports = [];
        shouldSavePresetMigration = true;
    }
    if (!appState.learningJourneyPlans || typeof appState.learningJourneyPlans !== 'object' || Array.isArray(appState.learningJourneyPlans)) {
        appState.learningJourneyPlans = {};
        shouldSavePresetMigration = true;
    }
    if (!appState.presets.some(preset => preset.label === '答錯答案')) {
        appState.presets.push({ id: 'n6', label: '答錯答案', points: -1 });
        shouldSavePresetMigration = true;
    }
    if (!appState.groupSeating || typeof appState.groupSeating !== 'object') {
        appState.groupSeating = {};
    }
    if (shouldSavePresetMigration) saveState();
}

function saveState() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
        if (typeof scheduleDriveSync === 'function') scheduleDriveSync();
    } catch (e) {
        showToast('儲存空間已滿，建議匯出 JSON 備份後清理舊日誌', 'error');
    }
}

function getCurrentClass() {
    const group = appState.currentGroupKey || 'AB';
    const sections = group === 'AB' ? ['A', 'B'] : ['C', 'D', 'E'];
    const sourceClasses = sections
        .map(section => appState.classes[`${appState.currentForm}-${section}`])
        .filter(Boolean);
    if (!sourceClasses.length) return appState.classes[appState.currentClassKey];

    const key = `${appState.currentForm}-${group}`;
    if (!appState.groupSeating[key]) {
        const students = sourceClasses.flatMap(cls => cls.students || []);
        const cols = 6;
        const rows = Math.max(5, Math.ceil(students.length / cols));
        const seats = {};
        students.forEach((student, idx) => { seats[`${Math.floor(idx / cols)}-${idx % cols}`] = student.id; });
        appState.groupSeating[key] = { rows, cols, seats, teacherTop: true };
        saveState();
    }
    return {
        form: appState.currentForm,
        section: group,
        students: sourceClasses.flatMap(cls => cls.students || []),
        logs: sourceClasses.flatMap(cls => cls.logs || []).sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
        seating: appState.groupSeating[key],
        _sourceClasses: sourceClasses
    };
}

function getStudentSourceClass(studentId) {
    return Object.values(appState.classes).find(cls => (cls.students || []).some(student => student.id === studentId));
}

function formatStudentIdentifier(student) {
    if (!student) return '';
    const sourceClass = getStudentSourceClass(student.id);
    const number = String(student.number).padStart(2, '0');
    return `${sourceClass ? sourceClass.section : ''}${number}`;
}

function formatLogStudentIdentifier(log) {
    if (!log) return '';
    const rawNumber = String(log.studentNumber || '');
    const prefixedNumber = rawNumber.match(/^([A-E])(\d+)$/i);
    if (prefixedNumber) {
        return `${prefixedNumber[1].toUpperCase()}${prefixedNumber[2].padStart(2, '0')}`;
    }
    const sourceClass = getStudentSourceClass(log.studentId);
    const number = rawNumber.padStart(2, '0');
    return `${sourceClass ? sourceClass.section : ''}${number}`;
}

function removeGroupLog(logId) {
    const source = Object.values(appState.classes).find(cls => (cls.logs || []).some(log => log.id === logId));
    if (!source) return null;
    const index = source.logs.findIndex(log => log.id === logId);
    return source.logs.splice(index, 1)[0];
}

function clearCurrentGroupLogs() {
    getCurrentClass()._sourceClasses.forEach(cls => { cls.logs = []; });
}

// ---------------------------------------------------------------------
// 2. Web Audio API 合成音效 (無需外部檔案)
// ---------------------------------------------------------------------
let audioCtx = null;

function initAudio() {
    if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state === 'suspended') {
        audioCtx.resume();
    }
}

function playTickSound() {
    if (!appState.soundEnabled) return;
    try {
        initAudio();
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(650, audioCtx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(200, audioCtx.currentTime + 0.04);
        gain.gain.setValueAtTime(0.15, audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.04);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.04);
    } catch (e) {}
}

function playWinSound() {
    if (!appState.soundEnabled) return;
    try {
        initAudio();
        const notes = [523.25, 659.25, 783.99, 1046.50]; // C5, E5, G5, C6
        notes.forEach((freq, idx) => {
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = 'sine';
            const startTime = audioCtx.currentTime + idx * 0.09;
            osc.frequency.setValueAtTime(freq, startTime);
            gain.gain.setValueAtTime(0.2, startTime);
            gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.35);
            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.start(startTime);
            osc.stop(startTime + 0.35);
        });
    } catch (e) {}
}

function playPointSound(isPositive) {
    if (!appState.soundEnabled) return;
    try {
        initAudio();
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        if (isPositive) {
            osc.frequency.setValueAtTime(587.33, audioCtx.currentTime);
            osc.frequency.setValueAtTime(880, audioCtx.currentTime + 0.08);
        } else {
            osc.frequency.setValueAtTime(300, audioCtx.currentTime);
            osc.frequency.linearRampToValueAtTime(180, audioCtx.currentTime + 0.18);
        }
        gain.gain.setValueAtTime(0.15, audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.22);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.22);
    } catch (e) {}
}

// ---------------------------------------------------------------------
// 3. 導航與班別切換邏輯
// ---------------------------------------------------------------------
function renderTopNavigation() {
    // 渲染中一至中六按鈕
    const formContainer = document.getElementById('form-selector');
    formContainer.innerHTML = FORMS.map(f => {
        const isActive = appState.currentForm === f.id;
        return `<button onclick="selectForm('${f.id}')" class="px-3 py-1.5 rounded-lg text-sm font-bold transition whitespace-nowrap ${
            isActive ? 'bg-teal-500 text-white shadow' : 'text-blue-200 hover:text-white hover:bg-blue-900'
        }">${f.name}</button>`;
    }).join('');

    // 每級固定顯示兩個合併班別選項
    const classContainer = document.getElementById('class-selector');
    const groups = ['AB', 'CDE'];
    if (!groups.includes(appState.currentGroupKey)) appState.currentGroupKey = 'AB';
    classContainer.innerHTML = groups.map(group => {
        const isActive = appState.currentGroupKey === group;
        return `<button onclick="selectClass('${group}')" class="px-3.5 py-1.5 rounded-xl text-sm font-bold transition ${
            isActive ? 'bg-white text-brand-navy shadow-md' : 'bg-blue-800/70 text-blue-100 hover:bg-blue-700'
        }">${group} 班</button>`;
    }).join('');
    const addClassButton = classContainer.parentElement.querySelector('button[onclick="openAddClassModal()"]');
    if (addClassButton) addClassButton.classList.add('hidden');

    // 更新頂部資訊顯示
    const curCls = getCurrentClass();
    const formObj = FORMS.find(f => f.id === appState.currentForm);
    if (curCls && formObj) {
        document.getElementById('header-class-info').textContent = `${formObj.name} ${curCls.section} 班 (${curCls.students.length}人)`;
    }
    document.getElementById('current-academic-year').textContent = appState.academicYear;
}

function selectForm(formId) {
    appState.currentForm = formId;
    saveState();
    onClassChanged();
}

function selectClass(groupKey) {
    appState.currentGroupKey = groupKey === 'CDE' ? 'CDE' : 'AB';
    saveState();
    onClassChanged();
}

function onClassChanged() {
    // 讓各頁清空自己的暫存狀態（抽獎池、多選、調位選取等）
    if (typeof window.resetPageState === 'function') {
        window.resetPageState();
    }

    renderTopNavigation();

    // 重新渲染當前頁面
    refreshPage();
}

// 各頁提供的 renderPage()，若不存在則不做事
function refreshPage() {
    if (typeof window.renderPage === 'function') {
        window.renderPage();
    }
}

// 新增班別
function openAddClassModal() {
    const existingSections = Object.keys(appState.classes)
        .filter(k => appState.classes[k].form === appState.currentForm)
        .map(k => appState.classes[k].section);

    const candidates = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
    const nextSec = candidates.find(s => !existingSections.includes(s));

    if (!nextSec) {
        showToast('此級別班別數量已達上限', 'error');
        return;
    }

    const newKey = `${appState.currentForm}-${nextSec}`;
    const students = generateDefaultStudents(Math.floor(Math.random() * 20), 20);
    const seats = {};
    students.forEach((st, idx) => {
        seats[`${Math.floor(idx / 6)}-${idx % 6}`] = st.id;
    });

    appState.classes[newKey] = {
        form: appState.currentForm,
        section: nextSec,
        students: students,
        seating: { rows: 5, cols: 6, seats: seats, teacherTop: true },
        logs: []
    };
    appState.currentClassKey = newKey;
    saveState();
    onClassChanged();
    showToast(`已新增 ${FORMS.find(f => f.id === appState.currentForm).name} ${nextSec} 班`, 'success');
}

// ---------------------------------------------------------------------
// 4. 加扣分核心（三個工具共用）
// ---------------------------------------------------------------------
let activeScoreTargetIds = []; // 彈窗當前要加扣分的學生 IDs
let activeSeatKeyForModal = null;

function openSingleStudentScoreModal(studentId, seatKey = null) {
    const cls = getCurrentClass();
    const student = cls.students.find(s => s.id === studentId);
    if (!student) return;

    activeScoreTargetIds = [studentId];
    activeSeatKeyForModal = seatKey;

    document.getElementById('score-modal-title').textContent = `${formatStudentIdentifier(student)} ${student.name}`;
    document.getElementById('score-modal-subtitle').textContent = `目前累積積分：${student.score > 0 ? '+' + student.score : student.score} 分`;

    // 只有座位表頁面才有這組按鈕
    const seatActions = document.getElementById('seat-specific-actions');
    if (seatActions) {
        if (seatKey) {
            seatActions.classList.remove('hidden');
        } else {
            seatActions.classList.add('hidden');
        }
    }

    populateScoreModalPresets();
    openModal('modal-score');
}

function populateScoreModalPresets() {
    const posContainer = document.getElementById('modal-positive-presets');
    const negContainer = document.getElementById('modal-negative-presets');

    const posItems = appState.presets.filter(p => p.points >= 0);
    const negItems = appState.presets.filter(p => p.points < 0);

    posContainer.innerHTML = posItems.map(p => `
        <button onclick="applyPresetScore('${p.id}')" class="p-3 rounded-2xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 font-bold text-sm flex flex-col items-center justify-center gap-1 active:scale-95 transition">
            <span>${p.label}</span>
            <span class="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-xs">+${p.points}</span>
        </button>
    `).join('');

    negContainer.innerHTML = negItems.map(p => `
        <button onclick="applyPresetScore('${p.id}')" class="p-3 rounded-2xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-800 font-bold text-sm flex flex-col items-center justify-center gap-1 active:scale-95 transition">
            <span>${p.label}</span>
            <span class="px-2 py-0.5 rounded-full bg-rose-600 text-white text-xs">${p.points}</span>
        </button>
    `).join('');
}

function applyPresetScore(presetId) {
    const preset = appState.presets.find(p => p.id === presetId);
    if (!preset || activeScoreTargetIds.length === 0) return;

    recordStudentPoints(activeScoreTargetIds, preset.label, preset.points);
    closeModal('modal-score');
    refreshPage();

    const targetDesc = activeScoreTargetIds.length > 1
        ? `${activeScoreTargetIds.length} 位學生`
        : getCurrentClass().students.find(s => s.id === activeScoreTargetIds[0])?.name;
    showToast(`已為 ${targetDesc} 記錄「${preset.label}」(${preset.points > 0 ? '+' + preset.points : preset.points})`, 'success');
}

function applyCustomScore() {
    const reason = document.getElementById('custom-score-reason').value.trim() || '課堂表現調整';
    const pts = parseInt(document.getElementById('custom-score-val').value);
    if (isNaN(pts) || pts === 0) {
        showToast('請輸入有效的非零分數', 'error');
        return;
    }
    recordStudentPoints(activeScoreTargetIds, reason, pts);
    document.getElementById('custom-score-reason').value = '';
    closeModal('modal-score');
    refreshPage();
    showToast(`已記錄「${reason}」(${pts > 0 ? '+' + pts : pts})`, 'success');
}

function recordStudentPoints(studentIds, reason, points) {
    const cls = getCurrentClass();
    const now = new Date();
    const timeStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    studentIds.forEach(id => {
        const st = cls.students.find(s => s.id === id);
        if (st) {
            st.score += points;
            const sourceClass = getStudentSourceClass(st.id) || cls._sourceClasses[0];
            sourceClass.logs.unshift({
                id: 'log_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
                timestamp: timeStr,
                studentId: st.id,
                studentNumber: formatStudentIdentifier(st),
                studentName: st.name,
                reason: reason,
                points: points
            });
        }
    });

    playPointSound(points > 0);
    saveState();
}

// ---------------------------------------------------------------------
// 5. 學生名單管理與年度升班 / 記錄承繼系統
// ---------------------------------------------------------------------
function openRosterModal() {
    const cls = getCurrentClass();
    const formName = FORMS.find(f => f.id === cls.form)?.name || cls.form;
    document.getElementById('roster-class-title').textContent = `${formName} ${cls.section} 班（合併名單）`;

    const lines = cls.students.map(s => `${formatStudentIdentifier(s)} ${s.name}`).join('\n');
    document.getElementById('roster-textarea').value = lines;
    openModal('modal-roster');
}

function saveRosterChanges() {
    const rawText = document.getElementById('roster-textarea').value.trim();
    const lines = rawText.split('\n').map(l => l.trim()).filter(l => l.length > 0);

    if (lines.length === 0) {
        showToast('學生名單不能為空', 'error');
        return;
    }

    const cls = getCurrentClass();
    const oldStudents = cls.students;
    const newStudents = [];
    const matchedStudentIds = new Set();

    lines.forEach((line, idx) => {
        // 支援空格、Tab 或逗號分隔學號與姓名
        const parts = line.split(/[\s,\t]+/);
        let num = '';
        let name = '';
        let sourceSection = '';
        const prefixedNumber = parts[0].match(/^([A-E])(\d+)$/i);
        if (parts.length >= 2 && /^\d+$/.test(parts[0])) {
            num = parts[0].padStart(2, '0');
            name = parts.slice(1).join(' ');
        } else if (parts.length === 1 && /^\d+$/.test(parts[0])) {
            num = parts[0].padStart(2, '0');
            name = '';
        } else if (parts.length >= 2 && prefixedNumber) {
            sourceSection = prefixedNumber[1].toUpperCase();
            num = prefixedNumber[2].padStart(2, '0');
            name = parts.slice(1).join(' ');
        } else if (parts.length === 1 && prefixedNumber) {
            sourceSection = prefixedNumber[1].toUpperCase();
            num = prefixedNumber[2].padStart(2, '0');
            name = '';
        } else if (parts.length >= 2) {
            num = parts[0].padStart(2, '0');
            name = parts.slice(1).join(' ');
        } else {
            num = String(idx + 1).padStart(2, '0');
            name = parts[0];
        }

        // 嘗試比對舊名單中相同學號或姓名的學生，以保留其積分與 ID
        const candidates = oldStudents.filter(s => !matchedStudentIds.has(s.id)
            && (!sourceSection || getStudentSourceClass(s.id)?.section === sourceSection));
        const existing = candidates.find(s => s.name === name && s.number === num)
            || candidates.find(s => s.name === name)
            || candidates.find(s => s.number === num);
        if (existing) {
            matchedStudentIds.add(existing.id);
            existing.number = num;
            existing.name = name;
            newStudents.push(existing);
        } else {
            newStudents.push({
                id: 'stu_' + Date.now() + '_' + idx + '_' + Math.random().toString(36).substr(2, 4),
                number: num,
                name: name,
                score: 0
            });
        }
    });

    if (cls._sourceClasses) {
        const sourceForStudent = new Map();
        cls._sourceClasses.forEach(source => (source.students || []).forEach(student => sourceForStudent.set(student.id, source)));
        cls._sourceClasses.forEach(source => { source.students = []; });
        newStudents.forEach(student => {
            const source = sourceForStudent.get(student.id) || cls._sourceClasses[0];
            source.students.push(student);
        });
        // 確保合併座位表中不存在已刪除學生的座位
        const validIds = new Set(newStudents.map(student => student.id));
        Object.keys(cls.seating.seats).forEach(seat => {
            if (!validIds.has(cls.seating.seats[seat])) delete cls.seating.seats[seat];
        });
    } else {
        cls.students = newStudents;
    }
    saveState();
    closeModal('modal-roster');
    onClassChanged();
    exportStudentsFile(true);
    showToast(`已成功更新名單並下載 students.js（共 ${newStudents.length} 位學生）`, 'success');
}

function deleteCurrentClass() {
    if (appState.currentGroupKey) {
        showToast('合併班別不能整組刪除；請在名單中編輯學生', 'info');
        return;
    }
    const matchingKeys = Object.keys(appState.classes).filter(k => appState.classes[k].form === appState.currentForm);
    if (matchingKeys.length <= 1) {
        showToast('每個級別至少需保留一個班別', 'error');
        return;
    }
    showConfirm('刪除班別', '確定要刪除此班別及其所有學生資料嗎？此操作無法復原。', () => {
        delete appState.classes[appState.currentClassKey];
        saveState();
        closeModal('modal-roster');
        onClassChanged();
        showToast('已刪除該班別', 'info');
    });
}

// ---------------------------------------------------------------------
// 名單檔案重新載入：套用 students.js 到所有列出的班別
// ---------------------------------------------------------------------
function applyRosterSeed() {
    const rosters = window.STUDENT_ROSTERS;
    if (!rosters || typeof rosters !== 'object') return null;

    let classCount = 0;
    let studentCount = 0;

    Object.keys(rosters).forEach(classKey => {
        const entries = parseRosterBlock(rosters[classKey]);
        if (!entries.length) return;

        const parts = classKey.split('-');
        const form = parts[0];
        const section = parts.slice(1).join('-');
        if (!FORMS.some(f => f.id === form) || !section) return;

        const isNewClass = !appState.classes[classKey];
        let cls = appState.classes[classKey];

        if (isNewClass) {
            cls = {
                form: form,
                section: section,
                students: [],
                seating: { rows: 5, cols: 6, seats: {}, teacherTop: true },
                logs: []
            };
        }

        const oldStudents = cls.students.slice();
        const matchedOldIds = new Set();

        const newStudents = entries.map((entry, idx) => {
            // 先按學號配對，找不到再按姓名，以保留積分與 ID
            let old = oldStudents.find(s => !matchedOldIds.has(s.id) && s.number === entry.number);
            if (!old) {
                old = oldStudents.find(s => !matchedOldIds.has(s.id) && s.name === entry.name);
            }
            if (old) {
                matchedOldIds.add(old.id);
                old.number = entry.number;
                old.name = entry.name;
                return old;
            }
            return {
                id: 'stu_' + Date.now() + '_' + idx + '_' + Math.random().toString(36).substr(2, 4),
                number: entry.number,
                name: entry.name,
                score: 0
            };
        });

        cls.students = newStudents;

        if (isNewClass) {
            // 新班別：依名單順序自動排入座位
            newStudents.forEach((st, idx) => {
                const r = Math.floor(idx / cls.seating.cols);
                const c = idx % cls.seating.cols;
                if (r < cls.seating.rows) {
                    cls.seating.seats[`${r}-${c}`] = st.id;
                }
            });
            appState.classes[classKey] = cls;
        } else {
            // 保留現有座位；移除已不在名單中的學生座位
            const validIds = new Set(newStudents.map(s => s.id));
            Object.keys(cls.seating.seats).forEach(seatKey => {
                if (!validIds.has(cls.seating.seats[seatKey])) {
                    delete cls.seating.seats[seatKey];
                }
            });
        }

        classCount++;
        studentCount += newStudents.length;
    });

    saveState();
    return { classes: classCount, students: studentCount };
}

// 由按鈕觸發：重新讀取 students.js（加時間戳避免瀏覽器快取），再套用
function loadRosterFile() {
    showConfirm(
        '重新載入名單檔案',
        '將讀取 students.js 的最新內容，並套用到檔案中列出的所有班別。學生的積分與座位會按學號保留。確定繼續嗎？',
        () => {
            const oldScript = document.getElementById('students-roster-script');
            if (oldScript) oldScript.remove();

            const script = document.createElement('script');
            script.id = 'students-roster-script';
            // Resolve from the current /html page; a bare "students.js" points
            // to /html/students.js instead of the real /js/students.js file.
            script.src = new URL('../js/students.js?t=' + Date.now(), document.baseURI).href;

            script.onload = function() {
                const result = applyRosterSeed();
                if (result) {
                    closeModal('modal-roster');
                    onClassChanged();
                    showToast(`已從 students.js 更新 ${result.classes} 班、${result.students} 位學生`, 'success');
                } else {
                    showToast('students.js 沒有有效的名單資料', 'error');
                }
            };

            script.onerror = function() {
                showToast('找不到或無法讀取 students.js', 'error');
            };

            document.head.appendChild(script);
        }
    );
}

// 由目前 App 內的名單生成 students.js 檔案內容
function buildStudentsFileContent() {
    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    const lines = [];
    lines.push('// =====================================================================');
    lines.push('// 課堂三合一 — 學生名單檔案');
    lines.push('//');
    lines.push('// 修改方法：');
    lines.push('//   1. 每行一位學生，格式為「學號 姓名」（例如：01 陳大文）。');
    lines.push('//   2. 只寫姓名也可以，系統會自動編號 01、02、03…');
    lines.push('//   3. 每班用一對 backtick ` ` 包住，班別 key 格式為 "S1-A"。');
    lines.push('//   4. 未列出的班別會保留原有名單；不想改的班別可以整段刪掉。');
    lines.push('//   5. 改完後，在 App 的「學生名單」彈窗按「從 students.js 重新載入」。');
    lines.push('//      學生積分與座位會按學號自動保留。');
    lines.push(`//   6. 本檔案由 App 於 ${stamp} 匯出，可直接再手動編輯。`);
    lines.push('// =====================================================================');
    lines.push('');
    lines.push('window.STUDENT_ROSTERS = {');
    lines.push('');

    FORMS.forEach(f => {
        const classKeys = Object.keys(appState.classes)
            .filter(k => appState.classes[k].form === f.id)
            .sort((a, b) => appState.classes[a].section.localeCompare(appState.classes[b].section));

        classKeys.forEach(key => {
            const cls = appState.classes[key];
            if (!cls.students.length) return;

            lines.push(`  "${key}": \``);
            cls.students.forEach(st => {
                // 轉義反斜線、反引號與 ${，避免生成的檔案語法錯誤
                const safeName = String(st.name)
                    .replace(/\\/g, '\\\\')
                    .replace(/`/g, '\\`')
                    .replace(/\$\{/g, '\\${');
                lines.push(`${st.number} ${safeName}`);
            });
            lines.push('`,');
            lines.push('');
        });
    });

    lines.push('};');
    lines.push('');
    return lines.join('\n');
}

// 由按鈕觸發：把目前 App 名單下載成 students.js
function exportStudentsFile(silent = false) {
    const content = buildStudentsFileContent();

    let classCount = 0;
    let studentCount = 0;
    Object.keys(appState.classes).forEach(key => {
        const cls = appState.classes[key];
        if (cls.students.length > 0) {
            classCount++;
            studentCount += cls.students.length;
        }
    });

    const blob = new Blob([content], { type: 'text/javascript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'students.js';
    a.click();
    URL.revokeObjectURL(url);

    if (!silent) {
        showToast(`已匯出 students.js（${classCount} 班、${studentCount} 位學生），請覆蓋資料夾內的檔案`, 'success');
    }
}

// 升班與承繼系統
function openRolloverModal() {
    // 自動推算下一個學年字串
    const parts = appState.academicYear.split('-');
    if (parts.length === 2 && !isNaN(parseInt(parts[0]))) {
        const nextStart = parseInt(parts[0]) + 1;
        document.getElementById('rollover-new-year').value = `${nextStart}-${nextStart + 1}`;
    }
    openModal('modal-rollover');
}

function executeSchoolRollover() {
    const newYear = document.getElementById('rollover-new-year').value.trim() || '新學年';
    const scoreMode = document.getElementById('rollover-score-mode').value;

    showConfirm(
        '確認執行全校一鍵升班？',
        `所有中一至中五班別將自動升上一級（進入 ${newYear} 學年），原中六班別將轉入畢業封存。確定繼續嗎？`,
        () => {
            const nextClasses = {};
            const formOrder = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];

            // 1. 處理現有班別升班
            Object.keys(appState.classes).forEach(key => {
                const cls = appState.classes[key];
                const formIdx = formOrder.indexOf(cls.form);

                // 處理學生分數與日誌模式
                const updatedStudents = cls.students.map(st => ({
                    ...st,
                    score: scoreMode === 'keep_all' ? st.score : 0
                }));

                let updatedLogs = [...cls.logs];
                if (scoreMode === 'clean_all') {
                    updatedLogs = [];
                } else if (scoreMode === 'reset_keep_log') {
                    updatedLogs.unshift({
                        id: 'sys_' + Date.now(),
                        timestamp: new Date().toISOString().slice(0, 10),
                        studentId: 'SYSTEM',
                        studentNumber: '--',
                        studentName: '系統升班紀錄',
                        reason: `升班至 ${newYear} 學年（積分已重置）`,
                        points: 0
                    });
                }

                if (formIdx >= 0 && formIdx < 5) {
                    // S1 -> S2 ... S5 -> S6
                    const nextForm = formOrder[formIdx + 1];
                    const nextKey = `${nextForm}-${cls.section}`;
                    nextClasses[nextKey] = {
                        ...cls,
                        form: nextForm,
                        students: updatedStudents,
                        logs: updatedLogs
                    };
                } else if (formIdx === 5) {
                    // S6 畢業封存
                    appState.archivedClasses.push({
                        graduatedYear: appState.academicYear,
                        ...cls
                    });
                }
            });

            // 2. 為新的中一 (S1) 建立預設空白/範例班別 (A, B, C, D)
            ['A', 'B', 'C', 'D'].forEach((sec, idx) => {
                const s1Key = `S1-${sec}`;
                const students = generateDefaultStudents(idx * 3, 22);
                const seats = {};
                students.forEach((st, i) => {
                    seats[`${Math.floor(i / 6)}-${i % 6}`] = st.id;
                });
                nextClasses[s1Key] = {
                    form: 'S1',
                    section: sec,
                    students: students,
                    seating: { rows: 5, cols: 6, seats: seats, teacherTop: true },
                    logs: []
                };
            });

            appState.academicYear = newYear;
            appState.classes = nextClasses;
            appState.currentForm = 'S2';
            appState.currentClassKey = Object.keys(nextClasses).filter(k => k.startsWith('S2-')).sort()[0] || 'S1-A';

            saveState();
            closeModal('modal-rollover');
            onClassChanged();
            showToast(`升班成功！已切換至 ${newYear} 學年`, 'success');
        }
    );
}

function exportBackupJSON() {
    const dataStr = JSON.stringify(appState, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `香港中學課堂三合一備份_${appState.academicYear}_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('完整備份檔 (.json) 已匯出', 'success');
}

function exportSeatingJSON() {
    const seatingData = {
        type: 'classroom-seating',
        version: 1,
        exportedAt: new Date().toISOString(),
        academicYear: appState.academicYear || '',
        classes: {},
        groups: {}
    };

    Object.entries(appState.classes || {}).forEach(([key, cls]) => {
        if (cls && cls.seating) seatingData.classes[key] = { ...cls.seating };
    });
    Object.entries(appState.groupSeating || {}).forEach(([key, seating]) => {
        if (seating) seatingData.groups[key] = { ...seating };
    });

    const blob = new Blob([JSON.stringify(seatingData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `座位表_${appState.academicYear || '班級'}_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('各班座位表 JSON 已匯出', 'success');
}

function importSeatingJSON(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    const input = event.target;
    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const parsed = JSON.parse(e.target.result);
            if (!parsed || parsed.type !== 'classroom-seating' || parsed.version !== 1 ||
                !parsed.classes || typeof parsed.classes !== 'object' ||
                !parsed.groups || typeof parsed.groups !== 'object') {
                showToast('無效的座位表 JSON 格式', 'error');
                return;
            }

            const updates = [];
            const missing = [];
            const validateSeating = (key, seating, students, label) => {
                if (!seating || !Number.isInteger(seating.rows) || seating.rows < 1 ||
                    !Number.isInteger(seating.cols) || seating.cols < 1 ||
                    !seating.seats || typeof seating.seats !== 'object' || Array.isArray(seating.seats)) {
                    throw new Error(`${label} 座位資料格式錯誤`);
                }
                const studentIds = new Set((students || []).map(student => student.id));
                const occupiedIds = new Set();
                Object.entries(seating.seats).forEach(([seatKey, studentId]) => {
                    const match = /^(\d+)-(\d+)$/.exec(seatKey);
                    if (!match || Number(match[1]) >= seating.rows || Number(match[2]) >= seating.cols) {
                        throw new Error(`${label} 有無效的座位位置`);
                    }
                    if (!studentIds.has(studentId)) throw new Error(`${label} 找不到座位上的學生，請確認班別名單一致`);
                    if (occupiedIds.has(studentId)) throw new Error(`${label} 有學生被安排在多個座位`);
                    occupiedIds.add(studentId);
                });
                updates.push({ target: key, seating: { rows: seating.rows, cols: seating.cols, seats: { ...seating.seats }, teacherTop: seating.teacherTop !== false } });
            };

            Object.entries(parsed.classes).forEach(([key, seating]) => {
                const cls = appState.classes && appState.classes[key];
                if (!cls) {
                    missing.push(key);
                    return;
                }
                validateSeating(key, seating, cls.students, `班別 ${key}`);
            });
            Object.entries(parsed.groups).forEach(([key, seating]) => {
                const match = /^(S[1-6])-(AB|CDE)$/.exec(key);
                const sections = match ? (match[2] === 'AB' ? ['A', 'B'] : ['C', 'D', 'E']) : [];
                const sourceClasses = sections.map(section => appState.classes[`${match[1]}-${section}`]).filter(Boolean);
                if (!match || !sourceClasses.length) {
                    missing.push(key);
                    return;
                }
                validateSeating(key, seating, sourceClasses.flatMap(cls => cls.students || []), `合併班 ${key}`);
            });

            if (!updates.length) {
                showToast('檔案中沒有可套用到目前班別的座位資料', 'error');
                return;
            }
            const message = `即將更新 ${updates.length} 個班別的座位表，檔案未包含的班別及其他記錄不會更改。此操作會取代對應班別目前的座位安排。${missing.length ? `\n\n以下班別在目前資料中不存在，將略過：${missing.join('、')}` : ''}\n\n確定匯入嗎？`;
            if (!window.confirm(message)) return;

            updates.forEach(({ target, seating }) => {
                if (appState.classes[target]) appState.classes[target].seating = seating;
                else appState.groupSeating[target] = seating;
            });
            saveState();
            onClassChanged();
            showToast(`已匯入 ${updates.length} 個班別的座位表`, 'success');
        } catch (err) {
            showToast(err.message || '讀取座位表 JSON 失敗', 'error');
        } finally {
            input.value = '';
        }
    };
    reader.onerror = function() {
        showToast('讀取座位表 JSON 失敗', 'error');
        input.value = '';
    };
    reader.readAsText(file);
}

function importBackupJSON(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const parsed = JSON.parse(e.target.result);
            if (parsed && parsed.classes && parsed.presets) {
                appState = parsed;
                saveState();
                closeModal('modal-rollover');
                onClassChanged();
                showToast('備份資料已成功匯入並還原！', 'success');
            } else {
                showToast('無效的備份檔案格式', 'error');
            }
        } catch (err) {
            showToast('讀取備份檔案失敗', 'error');
        }
    };
    reader.readAsText(file);
    event.target.value = '';
}

// ---------------------------------------------------------------------
// 6. 通用 UI 輔助工具 (Modals, Toasts, Confirm)
// ---------------------------------------------------------------------
function openModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('hidden');
    el.classList.add('flex');
}

function closeModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.add('hidden');
    el.classList.remove('flex');
}

function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');

    const colors = {
        success: 'bg-emerald-600 text-white',
        error: 'bg-rose-600 text-white',
        info: 'bg-slate-800 text-white'
    };
    const icons = {
        success: 'fa-circle-check',
        error: 'fa-triangle-exclamation',
        info: 'fa-circle-info'
    };

    toast.className = `${colors[type] || colors.info} px-4 py-3 rounded-2xl shadow-lg font-bold text-sm flex items-center gap-2.5 animate-pop pointer-events-auto`;
    toast.innerHTML = `<i class="fa-solid ${icons[type] || icons.info}"></i><span>${message}</span>`;

    container.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity 0.3s';
        setTimeout(() => toast.remove(), 300);
    }, 2800);
}

let confirmCallback = null;
function showConfirm(title, message, onConfirm) {
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-message').textContent = message;
    confirmCallback = onConfirm;
    openModal('modal-confirm');
}

function closeConfirmModal(result) {
    closeModal('modal-confirm');
    if (result && typeof confirmCallback === 'function') {
        confirmCallback();
    }
    confirmCallback = null;
}
