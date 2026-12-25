const MEDAL_HOMEWORK_STORAGE_KEY = 'hk_classroom_homework_v1';
const MEDAL_APP_STORAGE_KEY = 'hk_classroom_toolkit_v1';

function escapeMedalText(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[char]);
}

function readMedalStorage(key) {
    try {
        const value = localStorage.getItem(key);
        return value ? JSON.parse(value) : null;
    } catch (error) {
        console.error(`讀取 ${key} 失敗`, error);
        return null;
    }
}

function getTodayMedalDate() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function getMedalDate(value) {
    if (!value) return getTodayMedalDate();
    const date = String(value);
    return /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : getTodayMedalDate();
}

function getCurrentAcademicMedalRecords() {
    const cls = getCurrentClass();
    if (!cls) return [];
    const students = cls.students || [];
    const studentById = new Map(students.map(student => [student.id, student]));
    const records = [];

    const homeworkData = readMedalStorage(MEDAL_HOMEWORK_STORAGE_KEY);
    const homeworkGroupKey = `${appState.currentForm}-${appState.currentGroupKey || 'AB'}`;
    const homeworkGroup = homeworkData?.groups?.[homeworkGroupKey];
    if (homeworkGroup) {
        (homeworkGroup.assignments || []).forEach(assignment => {
            Object.entries(homeworkGroup.statuses || {}).forEach(([studentId, studentStatuses]) => {
                const student = studentById.get(studentId);
                if (!student) return;
                const raw = studentStatuses?.[assignment.id];
                const status = typeof raw === 'string' ? raw : raw?.status;
                if (status !== 'all-correct') return;

                const sourceClass = getStudentSourceClass(studentId);
                records.push({
                    id: `homework:${homeworkGroupKey}:${studentId}:${assignment.id}`,
                    studentId,
                    date: getMedalDate(assignment.date || (typeof raw === 'object' && raw?.selectedAt)),
                    section: sourceClass?.section || '',
                    number: student.number,
                    name: student.name,
                    source: '功課全對',
                    note: assignment.label || ''
                });
            });
        });
    }

    students.forEach(student => {
        const sourceClass = getStudentSourceClass(student.id);
        (student.giftRedemptions || []).forEach(redemption => {
            if (redemption.label !== '學術獎章') return;
            records.push({
                id: `gift:${student.id}:${redemption.id}`,
                studentId: student.id,
                date: getMedalDate(redemption.timestamp),
                section: sourceClass?.section || '',
                number: student.number,
                name: student.name,
                source: '換領禮物',
                note: '學術獎章'
            });
        });
    });

    const dismissedRecords = new Set(appState.dismissedAcademicMedalRecordIds || []);
    return records
        .filter(record => !dismissedRecords.has(record.id))
        .sort((a, b) => b.date.localeCompare(a.date) || a.section.localeCompare(b.section) || String(a.number).localeCompare(String(b.number), undefined, { numeric: true }));
}

function renderAcademicMedalPage() {
    const cls = getCurrentClass();
    const records = getCurrentAcademicMedalRecords();
    const thead = document.getElementById('academic-medal-head');
    const tbody = document.getElementById('academic-medal-records');
    const empty = document.getElementById('academic-medal-empty');

    const formNumber = FORMS.findIndex(form => form.id === appState.currentForm) + 1;
    const medalsByStudent = new Map();
    records.forEach(record => {
        if (!medalsByStudent.has(record.studentId)) medalsByStudent.set(record.studentId, []);
        medalsByStudent.get(record.studentId).push(record);
    });
    medalsByStudent.forEach(studentRecords => {
        studentRecords.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    });
    const medalColumnCount = Math.max(0, ...Array.from(medalsByStudent.values(), studentRecords => studentRecords.length));

    thead.innerHTML = `<tr>
        <th class="homework-fixed-1">班別</th>
        <th class="homework-fixed-2">學號</th>
        <th class="homework-fixed-3 text-center px-3">姓名</th>
        ${Array.from({ length: medalColumnCount }, (_, index) => `<th class="academic-medal-header">🏅 ${index + 1}</th>`).join('')}
    </tr>`;

    const awardedStudents = (cls?.students || []).filter(student => (medalsByStudent.get(student.id) || []).length > 0);
    tbody.innerHTML = awardedStudents.map(student => {
        const sourceClass = getStudentSourceClass(student.id);
        const section = sourceClass?.section || '';
        const classLabel = `${formNumber}${section}`;
        const studentRecords = medalsByStudent.get(student.id) || [];
        const medalCells = Array.from({ length: medalColumnCount }, (_, index) => {
            const record = studentRecords[index];
            if (!record) return '<td class="academic-medal-cell"></td>';
            const tooltip = `${record.date} · ${record.source}${record.note ? ` · ${record.note}` : ''}`;
            const sourceLabel = record.source === '功課全對'
                ? `${record.source}${record.note ? ` · ${record.note}` : ''}`
                : '換領禮物';
            return `<td class="academic-medal-cell academic-medal-awarded" title="${escapeMedalText(tooltip)}" aria-label="${escapeMedalText(tooltip)}">
                <div class="academic-medal-record">
                    <button type="button" class="academic-medal-remove" data-record-id="${escapeMedalText(record.id)}" onclick="dismissAcademicMedalRecord(this.dataset.recordId)" title="移除此獎章紀錄" aria-label="移除此獎章紀錄">×</button>
                    <span class="academic-medal-date">${escapeMedalText(record.date)}</span>
                    <span class="academic-medal-source">${escapeMedalText(sourceLabel)}</span>
                </div>
            </td>`;
        }).join('');
        return `<tr>
            <td class="homework-fixed-1 text-center font-bold">${escapeMedalText(classLabel)}</td>
            <td class="homework-fixed-2 text-center">${escapeMedalText(String(student.number).replace(/^0+(?=\d)/, ''))}</td>
            <td class="homework-fixed-3 px-3 font-medium text-center">${escapeMedalText(student.name || '')}</td>
            ${medalCells}
        </tr>`;
    }).join('');

    if (!records.length) empty.classList.remove('hidden');
    else empty.classList.add('hidden');
}

function dismissAcademicMedalRecord(recordId) {
    showConfirm(
        '移除學術獎章紀錄',
        '只會從學術獎章紀錄表隱藏這一筆，不會更改功課狀態、積分或換領紀錄。確定移除？',
        () => {
            const dismissed = new Set(appState.dismissedAcademicMedalRecordIds || []);
            dismissed.add(recordId);
            appState.dismissedAcademicMedalRecordIds = Array.from(dismissed);
            saveState();
            renderAcademicMedalPage();
            showToast('已移除該筆學術獎章紀錄', 'success');
        }
    );
}

window.renderAcademicMedalPage = renderAcademicMedalPage;

if (!document.getElementById('view-academic-medals')) {
    window.renderPage = renderAcademicMedalPage;
    window.resetPageState = function() {};
    window.addEventListener('load', () => {
        loadState();
        renderTopNavigation();
        renderAcademicMedalPage();
    });
}
