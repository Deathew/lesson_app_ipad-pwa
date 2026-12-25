const HOMEWORK_STORAGE_KEY = 'hk_classroom_homework_v1';
const HOMEWORK_DEFAULT_ASSIGNMENTS = 11;
const HOMEWORK_STATUS = {
    unsubmitted: { label: '未交功課', className: 'homework-status-unsubmitted' },
    'correction-pending': { label: '未完成改正', className: 'homework-status-correction-pending' },
    'all-correct': { label: '全對', className: 'homework-status-all-correct' },
    corrected: { label: '完成改正', className: 'homework-status-corrected' },
    'late-completed': { label: '遲交完成', className: 'homework-status-late-completed' }
};

let homeworkData = { groups: {} };
let selectedHomeworkCell = null;
const homeworkContinuousModes = {
    math1: { enabled: false, status: '', completedDate: '' },
    math2: { enabled: false, status: '', completedDate: '' }
};
const HOMEWORK_BOARD_TITLES = { math1: '數一功課', math2: '數二功課' };

function loadHomeworkData() {
    try {
        const raw = localStorage.getItem(HOMEWORK_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.groups && typeof parsed.groups === 'object') {
                homeworkData = parsed;
            }
        }
    } catch (error) {
        console.error('讀取功課記錄失敗', error);
        showToast('讀取功課記錄失敗，將使用空白記錄', 'error');
    }
}

function saveHomeworkData() {
    try {
        localStorage.setItem(HOMEWORK_STORAGE_KEY, JSON.stringify(homeworkData));
        if (typeof scheduleDriveSync === 'function') scheduleDriveSync();
    } catch (error) {
        showToast('功課記錄儲存失敗，請匯出或清理瀏覽器空間', 'error');
    }
}

function getHomeworkGroupKey() {
    return `${appState.currentForm}-${appState.currentGroupKey || 'AB'}`;
}

function createDefaultHomeworkAssignments(boardId = 'math1') {
    return Array.from({ length: HOMEWORK_DEFAULT_ASSIGNMENTS }, (_, index) => ({
        id: boardId === 'math1' ? `set-${index + 1}` : `${boardId}-set-${index + 1}`,
        label: `Set ${index + 1}`
    }));
}

function ensureHomeworkGroupByKey(key) {
    if (!homeworkData.groups[key]) {
        homeworkData.groups[key] = {
            assignments: createDefaultHomeworkAssignments('math1'),
            statuses: {},
            bookStatuses: {}
        };
    }
    const group = homeworkData.groups[key];
    if (!Array.isArray(group.assignments)) group.assignments = [];
    if (!group.statuses || typeof group.statuses !== 'object') group.statuses = {};
    if (!group.bookStatuses || typeof group.bookStatuses !== 'object' || Array.isArray(group.bookStatuses)) {
        group.bookStatuses = {};
    }
    return group;
}

function ensureHomeworkGroup() {
    return ensureHomeworkGroupByKey(getHomeworkGroupKey());
}

function getHomeworkBoardForGroupKey(key, boardId = 'math1') {
    const group = homeworkData.groups[key];
    if (!group) {
        return { assignments: createDefaultHomeworkAssignments(boardId), statuses: {}, bookStatuses: {} };
    }
    if (boardId === 'math1') return group;
    return group.boards?.[boardId] || {
        assignments: createDefaultHomeworkAssignments(boardId),
        statuses: {},
        bookStatuses: {}
    };
}

function ensureHomeworkBoardForGroupKey(key, boardId = 'math1') {
    const group = ensureHomeworkGroupByKey(key);
    if (boardId === 'math1') return group;
    if (!group.boards || typeof group.boards !== 'object') group.boards = {};
    if (!group.boards[boardId]) {
        group.boards[boardId] = {
            assignments: createDefaultHomeworkAssignments(boardId),
            statuses: {},
            bookStatuses: {}
        };
    }
    const board = group.boards[boardId];
    if (!Array.isArray(board.assignments)) board.assignments = [];
    if (!board.statuses || typeof board.statuses !== 'object') board.statuses = {};
    if (!board.bookStatuses || typeof board.bookStatuses !== 'object' || Array.isArray(board.bookStatuses)) {
        board.bookStatuses = {};
    }
    return board;
}

function ensureHomeworkBoard(boardId = 'math1') {
    return ensureHomeworkBoardForGroupKey(getHomeworkGroupKey(), boardId);
}

function escapeHomeworkText(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[char]);
}

function getHomeworkClassLabel(student) {
    const sourceClass = getStudentSourceClass(student);
    if (!sourceClass) return '';
    const formNumber = FORMS.findIndex(form => form.id === sourceClass.form) + 1;
    return `${formNumber > 0 ? formNumber : sourceClass.form}${sourceClass.section}`;
}

function getHomeworkStudentNumber(student) {
    return String(student.number).replace(/^0+(?=\d)/, '');
}

function getHomeworkSortedStudents(students) {
    const sectionOrder = appState.currentGroupKey === 'AB' ? ['A', 'B'] : ['C', 'D', 'E'];
    const sectionRank = section => {
        const index = sectionOrder.indexOf(section);
        return index < 0 ? sectionOrder.length : index;
    };
    const numericNumber = student => {
        const digits = String(student.number ?? '').match(/\d+/)?.[0];
        return digits === undefined ? NaN : Number(digits);
    };
    return (students || []).slice().sort((a, b) => {
        const classOrder = sectionRank(getStudentSourceClass(a)?.section)
            - sectionRank(getStudentSourceClass(b)?.section);
        if (classOrder) return classOrder;
        const numberA = numericNumber(a);
        const numberB = numericNumber(b);
        if (Number.isFinite(numberA) && Number.isFinite(numberB) && numberA !== numberB) {
            return numberA - numberB;
        }
        return String(a.number ?? '').localeCompare(String(b.number ?? ''), undefined, { numeric: true })
            || String(a.name ?? '').localeCompare(String(b.name ?? ''), 'zh-Hant');
    });
}

function getHomeworkCellRecord(group, studentId, assignmentId) {
    const stored = group?.statuses?.[studentId]?.[assignmentId];
    if (typeof stored === 'string') return { status: stored, selectedAt: '' };
    return stored || { status: 'unsubmitted', selectedAt: '' };
}

function getLocalHomeworkDate() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function getHomeworkGroupKeyForClass(classData) {
    if (!classData?.form || !classData?.section) return '';
    const group = ['A', 'B'].includes(classData.section) ? 'AB' : 'CDE';
    return `${classData.form}-${group}`;
}

function getHomeworkGroupKeysForAllClasses() {
    const keys = new Set();
    Object.values(appState.classes || {}).forEach(classData => {
        const key = getHomeworkGroupKeyForClass(classData);
        if (key) keys.add(key);
    });
    return Array.from(keys).sort((a, b) => {
        const [formA, groupA] = a.split('-');
        const [formB, groupB] = b.split('-');
        return formA.localeCompare(formB) || groupA.localeCompare(groupB);
    });
}

function getHomeworkClassesForGroup(groupKey) {
    const match = /^(S[1-6])-(AB|CDE)$/.exec(groupKey);
    if (!match) return [];
    const sections = match[2] === 'AB' ? ['A', 'B'] : ['C', 'D', 'E'];
    return sections.map(section => appState.classes[`${match[1]}-${section}`]).filter(Boolean);
}

function normalizeHomeworkJSONDate(value) {
    const date = String(value || '').trim();
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(date);
    if (!match) return '';
    const [, year, month, day] = match;
    const normalized = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const parsed = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    return parsed.getUTCFullYear() !== Number(year) ||
        parsed.getUTCMonth() !== Number(month) - 1 ||
        parsed.getUTCDate() !== Number(day)
        ? ''
        : normalized;
}

function exportHomeworkJSON(boardId) {
    if (!HOMEWORK_BOARD_TITLES[boardId]) return;
    const records = [];

    getHomeworkGroupKeysForAllClasses().forEach(groupKey => {
        const groupBoard = getHomeworkBoardForGroupKey(groupKey, boardId);
        const assignments = groupBoard.assignments || [];
        const students = getHomeworkClassesForGroup(groupKey)
            .flatMap(classData => (classData.students || []).map(student => ({ classData, student })));
        students.forEach(({ classData, student }) => {
            assignments.forEach(assignment => {
                const record = getHomeworkCellRecord(groupBoard, student.id, assignment.id);
                const status = HOMEWORK_STATUS[record.status] ? record.status : 'unsubmitted';
                const completedDate = status === 'late-completed'
                    ? (record.completedDate || (record.completedTime ? record.selectedAt : ''))
                    : '';
                records.push({
                    groupKey,
                    classKey: `${classData.form}-${classData.section}`,
                    studentNumber: String(student.number ?? ''),
                    studentName: String(student.name ?? ''),
                    assignmentId: assignment.id,
                    assignmentLabel: assignment.label,
                    assignmentDate: assignment.date || '',
                    status,
                    selectedAt: record.selectedAt || '',
                    completedDate
                });
            });
        });
    });

    if (!records.length) {
        showToast('目前沒有可匯出的班別或學生資料', 'info');
        return;
    }
    const payload = {
        type: 'classroom-homework',
        version: 1,
        boardId,
        boardTitle: HOMEWORK_BOARD_TITLES[boardId],
        exportedAt: new Date().toISOString(),
        records
    };
    const blob = new Blob([JSON.stringify(payload, null, 2) + '\n'], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${HOMEWORK_BOARD_TITLES[boardId]}_全部班別_${getLocalHomeworkDate()}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`已匯出 ${records.length} 筆${HOMEWORK_BOARD_TITLES[boardId]} JSON 記錄`, 'success');
}

function importHomeworkJSON(event, boardId) {
    const input = event.target;
    const file = input.files && input.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = loadEvent => {
        try {
            const parsed = JSON.parse(loadEvent.target.result);
            if (!parsed || parsed.type !== 'classroom-homework' || parsed.version !== 1 ||
                parsed.boardId !== boardId || !Array.isArray(parsed.records)) {
                throw new Error(`無效的${HOMEWORK_BOARD_TITLES[boardId]} JSON 格式`);
            }
            const statusByLabel = new Map(
                Object.entries(HOMEWORK_STATUS).map(([key, info]) => [info.label, key])
            );
            const updates = new Map();
            let skippedRows = 0;
            let skippedDates = 0;

            parsed.records.forEach(row => {
                if (!row || typeof row !== 'object' ||
                    !row.classKey || !row.studentNumber || !row.assignmentId || !row.status) {
                    skippedRows += 1;
                    return;
                }
                const classData = appState.classes?.[row.classKey];
                if (!classData) {
                    skippedRows += 1;
                    return;
                }
                const normalizeNumber = value => String(value ?? '').trim().replace(/^0+(?=\d)/, '');
                const student = (classData.students || []).find(item =>
                    normalizeNumber(item.number) === normalizeNumber(row.studentNumber)
                );
                if (!student) {
                    skippedRows += 1;
                    return;
                }
                const groupKey = getHomeworkGroupKeyForClass(classData);
                const groupBoard = getHomeworkBoardForGroupKey(groupKey, boardId);
                let assignment = groupBoard.assignments.find(item => item.id === row.assignmentId);
                if (!assignment && row.assignmentLabel) {
                    const matching = groupBoard.assignments.filter(item => item.label === row.assignmentLabel);
                    if (matching.length === 1) assignment = matching[0];
                }
                if (!assignment) {
                    skippedRows += 1;
                    return;
                }

                const rawStatus = String(row.status);
                const status = Object.prototype.hasOwnProperty.call(HOMEWORK_STATUS, rawStatus)
                    ? rawStatus
                    : statusByLabel.get(rawStatus);
                if (!status) {
                    skippedRows += 1;
                    return;
                }
                const selectedAt = normalizeHomeworkJSONDate(row.selectedAt);
                const completedDate = status === 'late-completed'
                    ? normalizeHomeworkJSONDate(row.completedDate)
                    : '';
                if ((row.selectedAt && !selectedAt) ||
                    (status === 'late-completed' && row.completedDate && !completedDate)) skippedDates += 1;
                const record = { status, selectedAt };
                if (completedDate) record.completedDate = completedDate;
                const updateKey = `${groupKey}\u0000${student.id}\u0000${assignment.id}`;
                updates.set(updateKey, { groupKey, studentId: student.id, assignmentId: assignment.id, record });
            });

            if (!updates.size) {
                showToast(`JSON 沒有可匯入的記錄${skippedRows ? `；略過 ${skippedRows} 筆` : ''}`, 'error');
                return;
            }
            const skippedMessage = skippedRows ? `\n略過 ${skippedRows} 筆（班別、學號、功課欄或狀態不匹配）。` : '';
            const dateMessage = skippedDates ? `\n${skippedDates} 筆日期格式無效，將不匯入該日期。` : '';
            if (!window.confirm(`即將合併匯入 ${updates.size} 筆${HOMEWORK_BOARD_TITLES[boardId]}狀態；JSON 未列出的記錄會保留。${skippedMessage}${dateMessage}\n\n確定匯入嗎？`)) return;

            updates.forEach(({ groupKey, studentId, assignmentId, record }) => {
                const groupBoard = ensureHomeworkBoardForGroupKey(groupKey, boardId);
                groupBoard.statuses[studentId] = groupBoard.statuses[studentId] || {};
                groupBoard.statuses[studentId][assignmentId] = record;
            });
            saveHomeworkData();
            renderHomeworkPage();
            showToast(
                `已匯入 ${updates.size} 筆${HOMEWORK_BOARD_TITLES[boardId]}記錄${skippedRows ? `，略過 ${skippedRows} 筆` : ''}`,
                skippedRows || skippedDates ? 'info' : 'success'
            );
        } catch (error) {
            showToast(error.message || '讀取功課 JSON 失敗', 'error');
        } finally {
            input.value = '';
        }
    };
    reader.onerror = () => {
        showToast('讀取功課 JSON 失敗', 'error');
        input.value = '';
    };
    reader.readAsText(file, 'UTF-8');
}

function renderHomeworkPage() {
    const cls = getCurrentClass();
    document.getElementById('homework-student-count').textContent = `${cls.students.length} 位學生`;
    renderHomeworkBoard('math1', cls);
    renderHomeworkBoard('math2', cls);
}

function renderHomeworkBoard(boardId, cls = getCurrentClass()) {
    const board = ensureHomeworkBoard(boardId);
    const head = document.getElementById(`homework-table-head-${boardId}`);
    const body = document.getElementById(`homework-table-body-${boardId}`);
    updateHomeworkContinuousUI(boardId);

    head.innerHTML = `<tr>
        <th class="homework-fixed-1">班別</th>
        <th class="homework-fixed-2">學號</th>
        <th class="homework-fixed-3 text-center px-3">姓名</th>
        ${board.assignments.map(assignment => `<th class="homework-assignment-header">
            <div class="homework-assignment-title">
                <span>${escapeHomeworkText(assignment.label)}</span>
            </div>
            <input type="date" class="homework-assignment-date"
                aria-label="${escapeHomeworkText(assignment.label)} 日期"
                data-board-id="${boardId}"
                data-assignment-id="${escapeHomeworkText(assignment.id)}"
                value="${escapeHomeworkText(assignment.date || '')}">
            <button type="button" class="homework-delete-assignment" title="刪除 ${escapeHomeworkText(assignment.label)}"
                aria-label="刪除 ${escapeHomeworkText(assignment.label)}"
                data-board-id="${boardId}"
                data-assignment-id="${escapeHomeworkText(assignment.id)}">
                <i class="fa-solid fa-xmark"></i>
            </button>
        </th>`).join('')}
    </tr>`;
    head.querySelectorAll('.homework-delete-assignment').forEach(button => {
            button.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                removeHomeworkAssignment(button.dataset.assignmentId, boardId);
            });
    });
    head.querySelectorAll('.homework-assignment-date').forEach(input => {
        input.addEventListener('change', event => {
            event.stopPropagation();
            setHomeworkAssignmentDate(input.dataset.assignmentId, input.value, boardId);
        });
    });

    if (!cls.students.length) {
        body.innerHTML = '';
        return;
    }

    body.innerHTML = getHomeworkSortedStudents(cls.students).map(student => {
        const studentId = escapeHomeworkText(student.id);
        const classLabel = escapeHomeworkText(getHomeworkClassLabel(student));
        const number = escapeHomeworkText(getHomeworkStudentNumber(student));
        const studentName = escapeHomeworkText(student.name);
        const cells = board.assignments.map(assignment => {
            const record = getHomeworkCellRecord(board, student.id, assignment.id);
            const status = record.status;
            const statusInfo = HOMEWORK_STATUS[status] || HOMEWORK_STATUS.unsubmitted;
            const lateCompletedDate = status === 'late-completed'
                ? (record.completedDate || (record.completedTime ? record.selectedAt : ''))
                : '';
            const title = `${classLabel} ${number} ${studentName} · ${assignment.label} · ${statusInfo.label}${status === 'unsubmitted' && record.selectedAt ? ` · 未準時 ${record.selectedAt}` : ''}${lateCompletedDate ? ` · 完成日期 ${lateCompletedDate}` : ''}`;
            const unsubmittedNote = status === 'unsubmitted' && record.selectedAt
                ? `<span class="homework-unsubmitted-label">未準時</span><span class="homework-unsubmitted-date">${escapeHomeworkText(record.selectedAt)}</span>`
                : '';
            const lateCompletedNote = lateCompletedDate
                ? `<span class="homework-late-date">${escapeHomeworkText(lateCompletedDate)}</span>`
                : '';
            return `<td>
                <button type="button" class="homework-cell ${statusInfo.className}"
                    aria-label="${escapeHomeworkText(title)}"
                    title="${escapeHomeworkText(title)}"
                    onclick="handleHomeworkCellClick('${boardId}', '${studentId}', '${escapeHomeworkText(assignment.id)}')">${unsubmittedNote}${lateCompletedNote}</button>
            </td>`;
        }).join('');
        const bookStatus = board.bookStatuses?.[student.id];
        const bookClass = bookStatus === 'present'
            ? 'homework-name-check-present'
            : bookStatus === 'missing'
                ? 'homework-name-check-missing'
                : 'homework-name-check-unchecked';
        const studentLabel = studentName || '—';
        const studentContext = escapeHomeworkText(`${classLabel} ${number} ${studentName}`);
        const bookLabel = bookStatus === 'present'
            ? '有簿'
            : bookStatus === 'missing'
                ? '無簿'
                : '未點算';
        const studentIdentifierButton = `<button type="button"
            class="homework-name-check ${bookClass}"
            aria-label="${escapeHomeworkText(`${studentContext}：${bookLabel}；按一下切換點算狀態`)}"
            title="${escapeHomeworkText(`${studentContext}：${bookLabel}；按一下切換`)}"
            onclick="cycleHomeworkBookStatus('${boardId}', '${studentId}')">${studentLabel}</button>`;
        return `<tr>
            <td class="homework-fixed-1 text-center font-bold">${classLabel}</td>
            <td class="homework-fixed-2 text-center">${number}</td>
            <td class="homework-fixed-3 homework-name-cell font-medium text-center">${studentIdentifierButton}</td>
            ${cells}
        </tr>`;
    }).join('');
    if (isHomeworkBoardFullscreen(boardId)) fitHomeworkTableToScreen(boardId);
}

function cycleHomeworkBookStatus(boardId, studentId) {
    const board = ensureHomeworkBoard(boardId);
    const current = board.bookStatuses[studentId];
    if (current === 'present') {
        board.bookStatuses[studentId] = 'missing';
    } else if (current === 'missing') {
        delete board.bookStatuses[studentId];
    } else {
        board.bookStatuses[studentId] = 'present';
    }
    saveHomeworkData();
    renderHomeworkBoard(boardId);
}

function resetHomeworkBookStatuses(boardId = 'math1') {
    const board = ensureHomeworkBoard(boardId);
    board.bookStatuses = {};
    saveHomeworkData();
    renderHomeworkBoard(boardId);
    showToast('已重新數簿，姓名格已重設為灰色', 'success');
}

function updateHomeworkContinuousUI(boardId) {
    const mode = homeworkContinuousModes[boardId];
    const button = document.getElementById(`homework-continuous-toggle-${boardId}`);
    const hint = document.getElementById(`homework-continuous-hint-${boardId}`);
    if (!button || !hint) return;
    button.setAttribute('aria-pressed', String(mode.enabled));
    button.className = mode.enabled
        ? 'px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold text-sm flex items-center gap-2'
        : 'px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-sm flex items-center gap-2';
    button.querySelector('span').textContent = `連續點選：${mode.enabled ? '開' : '關'}`;
    hint.classList.toggle('hidden', !mode.enabled);
    if (mode.enabled) {
        const selectedLabel = mode.status
            ? `已選「${HOMEWORK_STATUS[mode.status].label}」`
            : '請先點選一格並選擇狀態';
        hint.textContent = `連續點選已開啟：${selectedLabel}；之後點選其他格會套用相同狀態。再次按「連續點選：開」可結束。`;
        if (mode.status === 'late-completed' && mode.completedDate) {
            hint.textContent = `連續點選已開啟：遲交完成（${mode.completedDate}）；之後點選其他格會套用相同狀態和日期。再次按「連續點選：開」可結束。`;
        }
    }
}

function toggleHomeworkContinuousMode(boardId = 'math1') {
    const mode = homeworkContinuousModes[boardId];
    mode.enabled = !mode.enabled;
    mode.status = '';
    mode.completedDate = '';
    selectedHomeworkCell = null;
    updateHomeworkContinuousUI(boardId);
    showToast(mode.enabled
        ? '連續點選已開啟，先點一格選擇要套用的狀態'
        : '連續點選已關閉', 'info');
}

function resetHomeworkStatuses(boardId = 'math1') {
    const board = ensureHomeworkBoard(boardId);
    const hasStatuses = Object.values(board.statuses).some(statuses =>
        statuses && Object.keys(statuses).length > 0
    );
    if (!hasStatuses) {
        showToast(`「${HOMEWORK_BOARD_TITLES[boardId]}」沒有可重設的功課狀態`, 'info');
        return;
    }
    showConfirm(
        `重設${HOMEWORK_BOARD_TITLES[boardId]}`,
        `確定重設「${HOMEWORK_BOARD_TITLES[boardId]}」目前級別及組別的所有學生功課狀態？只會清除格仔狀態，功課欄及日期會保留。`,
        () => {
            board.statuses = {};
            saveHomeworkData();
            renderHomeworkBoard(boardId);
            showToast(`已重設「${HOMEWORK_BOARD_TITLES[boardId]}」功課狀態`, 'success');
        }
    );
}

function handleHomeworkCellClick(boardId, studentId, assignmentId) {
    const mode = homeworkContinuousModes[boardId];
    if (mode.enabled && mode.status) {
        saveHomeworkStatus(boardId, studentId, assignmentId, mode.status, mode.completedDate);
        renderHomeworkBoard(boardId);
        return;
    }
    openHomeworkStatusPicker(boardId, studentId, assignmentId);
}

function addHomeworkAssignment(boardId = 'math1') {
    const board = ensureHomeworkBoard(boardId);
    const nextNumber = board.assignments.reduce((max, assignment) => {
        const match = String(assignment.label).match(/^Set\s+(\d+)$/i);
        return match ? Math.max(max, Number(match[1])) : max;
    }, 0) + 1;
    board.assignments.push({ id: `${boardId}-set-${Date.now()}-${nextNumber}`, label: `Set ${nextNumber}`, date: '' });
    saveHomeworkData();
    renderHomeworkBoard(boardId);
    showToast(`已在「${HOMEWORK_BOARD_TITLES[boardId]}」新增 Set ${nextNumber}`, 'success');
}

function setHomeworkAssignmentDate(assignmentId, date, boardId = 'math1') {
    const board = ensureHomeworkBoard(boardId);
    const assignment = board.assignments.find(item => item.id === assignmentId);
    if (!assignment) return;
    assignment.date = date || '';
    saveHomeworkData();
    showToast(assignment.date ? `已設定「${assignment.label}」日期` : `已清除「${assignment.label}」日期`, 'success');
}

function removeHomeworkAssignment(assignmentId, boardId = 'math1') {
    const board = ensureHomeworkBoard(boardId);
    const assignment = board.assignments.find(item => item.id === assignmentId);
    if (!assignment) return;

    const message = `確定刪除「${assignment.label}」？此功課欄及所有學生的狀態和未準時日期都會一併刪除，且無法復原。`;
    const confirmModalExists = document.getElementById('modal-confirm')
        && document.getElementById('confirm-title')
        && document.getElementById('confirm-message');
    if (confirmModalExists && typeof showConfirm === 'function') {
        showConfirm('刪除功課', message, () => deleteHomeworkAssignment(board, assignmentId, assignment.label, boardId));
    } else if (window.confirm(message)) {
        deleteHomeworkAssignment(board, assignmentId, assignment.label, boardId);
    }
}

function deleteHomeworkAssignment(board, assignmentId, label, boardId) {
    board.assignments = board.assignments.filter(item => item.id !== assignmentId);
    Object.keys(board.statuses).forEach(studentId => {
        delete board.statuses[studentId][assignmentId];
        if (!Object.keys(board.statuses[studentId]).length) delete board.statuses[studentId];
    });
    saveHomeworkData();
    renderHomeworkBoard(boardId);
    showToast(`已從「${HOMEWORK_BOARD_TITLES[boardId]}」刪除「${label}」`, 'info');
}

function openHomeworkStatusPicker(boardId, studentId, assignmentId) {
    const cls = getCurrentClass();
    const student = cls.students.find(item => item.id === studentId);
    const board = ensureHomeworkBoard(boardId);
    const assignment = board.assignments.find(item => item.id === assignmentId);
    if (!student || !assignment) return;

    selectedHomeworkCell = { boardId, studentId, assignmentId };
    const number = getHomeworkStudentNumber(student);
    const record = getHomeworkCellRecord(board, studentId, assignmentId);
    document.getElementById('homework-status-context').textContent =
        `${HOMEWORK_BOARD_TITLES[boardId]} · ${getHomeworkClassLabel(student)} ${number} ${student.name} · ${assignment.label}`;
    const dateInput = document.getElementById('homework-late-completed-date');
    const existingCompletedDate = record.completedDate || (record.completedTime ? record.selectedAt : '');
    if (dateInput) dateInput.value = record.status === 'late-completed' && existingCompletedDate
        ? existingCompletedDate
        : getLocalHomeworkDate();
    openModal('modal-homework-status');
}

function setHomeworkStatus(status) {
    if (!selectedHomeworkCell || !HOMEWORK_STATUS[status]) return;
    const { boardId, studentId, assignmentId } = selectedHomeworkCell;
    const dateInput = document.getElementById('homework-late-completed-date');
    const completedDate = status === 'late-completed'
        ? (dateInput?.value || getLocalHomeworkDate())
        : '';
    saveHomeworkStatus(boardId, studentId, assignmentId, status, completedDate);
    closeModal('modal-homework-status');
    selectedHomeworkCell = null;
    const mode = homeworkContinuousModes[boardId];
    if (mode.enabled) {
        mode.status = status;
        mode.completedDate = completedDate;
        renderHomeworkBoard(boardId);
        showToast(`已套用「${HOMEWORK_STATUS[status].label}」，可繼續點選其他格`, 'success');
        return;
    }
    renderHomeworkBoard(boardId);
}

function saveHomeworkStatus(boardId, studentId, assignmentId, status, completedDate = '') {
    if (!HOMEWORK_STATUS[status]) return;
    const board = ensureHomeworkBoard(boardId);
    if (status === 'unsubmitted') {
        board.statuses[studentId] = board.statuses[studentId] || {};
        board.statuses[studentId][assignmentId] = { status: 'unsubmitted', selectedAt: getLocalHomeworkDate() };
    } else {
        board.statuses[studentId] = board.statuses[studentId] || {};
        board.statuses[studentId][assignmentId] = {
            status,
            selectedAt: getLocalHomeworkDate(),
            ...(status === 'late-completed' && completedDate ? { completedDate } : {})
        };
    }

    saveHomeworkData();
}

function resetPageState() {
    selectedHomeworkCell = null;
    Object.keys(homeworkContinuousModes).forEach(boardId => {
        homeworkContinuousModes[boardId].enabled = false;
        homeworkContinuousModes[boardId].status = '';
        homeworkContinuousModes[boardId].completedDate = '';
        updateHomeworkContinuousUI(boardId);
    });
    const modal = document.getElementById('modal-homework-status');
    if (modal && !modal.classList.contains('hidden')) closeModal('modal-homework-status');
}

let homeworkFallbackFullscreenBoardId = '';
let homeworkFallbackOriginalBodyOverflow = null;
const homeworkFullscreenPortalNodes = new Map();
const HOMEWORK_FULLSCREEN_PORTAL_IDS = [
    'modal-homework-status',
    'modal-confirm',
    'toast-container'
];

function getHomeworkFullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
}

function isHomeworkBoardFullscreen(boardId) {
    const card = document.getElementById(`homework-board-card-${boardId}`);
    return Boolean(card && (
        getHomeworkFullscreenElement() === card ||
        card.classList.contains('homework-fullscreen-fallback')
    ));
}

function moveHomeworkOverlaysIntoCard(card) {
    HOMEWORK_FULLSCREEN_PORTAL_IDS.forEach(id => {
        const element = document.getElementById(id);
        if (!element || element === card || card.contains(element)) return;
        if (!homeworkFullscreenPortalNodes.has(id)) {
            homeworkFullscreenPortalNodes.set(id, {
                parent: element.parentNode,
                nextSibling: element.nextSibling
            });
        }
        card.appendChild(element);
    });
}

function restoreHomeworkOverlays() {
    homeworkFullscreenPortalNodes.forEach(({ parent, nextSibling }, id) => {
        const element = document.getElementById(id);
        if (!element || !parent) return;
        const insertBefore = nextSibling && nextSibling.parentNode === parent ? nextSibling : null;
        parent.insertBefore(element, insertBefore);
    });
    homeworkFullscreenPortalNodes.clear();
}

function clearHomeworkTableFit(boardId) {
    const card = document.getElementById(`homework-board-card-${boardId}`);
    const table = document.getElementById(`homework-table-${boardId}`);
    const wrap = table?.closest('.homework-table-wrap');
    card?.classList.remove('homework-fit-entire-table');
    wrap?.classList.remove('homework-fit-table-wrap');
    if (table) {
        table.style.transform = '';
        table.style.transformOrigin = '';
    }
}

function fitHomeworkTableToScreen(boardId) {
    const card = document.getElementById(`homework-board-card-${boardId}`);
    const table = document.getElementById(`homework-table-${boardId}`);
    const wrap = table?.closest('.homework-table-wrap');
    if (!card || !table || !wrap || !isHomeworkBoardFullscreen(boardId)) return;

    card.classList.add('homework-fit-entire-table');
    wrap.classList.add('homework-fit-table-wrap');
    table.style.transform = 'none';
    table.style.transformOrigin = 'top left';

    requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!isHomeworkBoardFullscreen(boardId)) return;
        const tableWidth = Math.max(table.scrollWidth, table.offsetWidth, table.getBoundingClientRect().width);
        const tableHeight = Math.max(table.scrollHeight, table.offsetHeight, table.getBoundingClientRect().height);
        const availableWidth = wrap.clientWidth - 8;
        const availableHeight = wrap.clientHeight - 8;
        if (!tableWidth || !tableHeight || availableWidth <= 0 || availableHeight <= 0) return;

        const scale = Math.min(1, availableWidth / tableWidth, availableHeight / tableHeight);
        table.style.transform = scale < 0.999 ? `scale(${scale})` : '';
    }));
}

function updateHomeworkFullscreenButtons() {
    let activeBoardCount = 0;
    ['math1', 'math2'].forEach(boardId => {
        const button = document.getElementById(`homework-fullscreen-toggle-${boardId}`);
        const active = isHomeworkBoardFullscreen(boardId);
        if (active) {
            activeBoardCount += 1;
            fitHomeworkTableToScreen(boardId);
        } else {
            clearHomeworkTableFit(boardId);
        }
        if (!button) return;
        button.setAttribute('aria-pressed', String(active));
        const icon = button.querySelector('i');
        const label = button.querySelector('span');
        if (icon) {
            icon.classList.toggle('fa-expand', !active);
            icon.classList.toggle('fa-compress', active);
        }
        if (label) label.textContent = active ? '退出全表顯示' : '全表顯示';
    });
    if (!activeBoardCount) restoreHomeworkOverlays();
}

function enterHomeworkFullscreenFallback(card, boardId) {
    if (homeworkFallbackFullscreenBoardId && homeworkFallbackFullscreenBoardId !== boardId) {
        document.getElementById(`homework-board-card-${homeworkFallbackFullscreenBoardId}`)
            ?.classList.remove('homework-fullscreen-fallback');
    }
    if (homeworkFallbackOriginalBodyOverflow === null) {
        homeworkFallbackOriginalBodyOverflow = document.body.style.overflow;
    }
    homeworkFallbackFullscreenBoardId = boardId;
    document.body.style.overflow = 'hidden';
    moveHomeworkOverlaysIntoCard(card);
    card.classList.add('homework-fullscreen-fallback');
    updateHomeworkFullscreenButtons();
}

function exitHomeworkFullscreenFallback(card) {
    card.classList.remove('homework-fullscreen-fallback');
    homeworkFallbackFullscreenBoardId = '';
    if (homeworkFallbackOriginalBodyOverflow !== null) {
        document.body.style.overflow = homeworkFallbackOriginalBodyOverflow;
        homeworkFallbackOriginalBodyOverflow = null;
    }
    updateHomeworkFullscreenButtons();
}

async function toggleHomeworkFullscreen(boardId) {
    const card = document.getElementById(`homework-board-card-${boardId}`);
    if (!card) return;
    if (isHomeworkBoardFullscreen(boardId)) {
        if (getHomeworkFullscreenElement() === card) {
            try {
                if (document.exitFullscreen) await document.exitFullscreen();
                else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
                else exitHomeworkFullscreenFallback(card);
            } catch (error) {
                exitHomeworkFullscreenFallback(card);
            }
        } else {
            exitHomeworkFullscreenFallback(card);
        }
        return;
    }

    try {
        moveHomeworkOverlaysIntoCard(card);
        if (card.requestFullscreen) {
            await card.requestFullscreen({ navigationUI: 'hide' });
        } else if (card.webkitRequestFullscreen) {
            card.webkitRequestFullscreen();
        } else {
            enterHomeworkFullscreenFallback(card, boardId);
        }
    } catch (error) {
        enterHomeworkFullscreenFallback(card, boardId);
    }
    updateHomeworkFullscreenButtons();
}

['fullscreenchange', 'webkitfullscreenchange'].forEach(eventName => {
    document.addEventListener(eventName, updateHomeworkFullscreenButtons);
});
window.addEventListener('resize', () => {
    ['math1', 'math2'].forEach(boardId => {
        if (isHomeworkBoardFullscreen(boardId)) fitHomeworkTableToScreen(boardId);
    });
});
document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !homeworkFallbackFullscreenBoardId) return;
    const card = document.getElementById(`homework-board-card-${homeworkFallbackFullscreenBoardId}`);
    if (card) exitHomeworkFullscreenFallback(card);
});

window.renderHomeworkPage = renderHomeworkPage;

if (document.getElementById('view-homework')) {
    window.loadHomeworkData = loadHomeworkData;
} else {
    window.renderPage = renderHomeworkPage;
    window.resetPageState = resetPageState;
    window.addEventListener('load', async () => {
        if (typeof initializeDriveSync === 'function') await initializeDriveSync();
        loadState();
        loadHomeworkData();
        renderTopNavigation();
        renderHomeworkPage();
    });
}
