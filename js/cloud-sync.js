const DRIVE_APP_STATE_KEY = 'hk_classroom_toolkit_v1';
const DRIVE_HOMEWORK_KEY = 'hk_classroom_homework_v1';
const DRIVE_PENDING_GROUPS_KEY = 'hk_classroom_pending_group_assignments_v1';
let driveSyncReady = false;
let driveSyncRevision = 0;
let driveSyncQueue = Promise.resolve();
let driveSyncErrorShown = false;

function readLocalJson(key) {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
}

function readPendingGroupAssignments() {
    try {
        const pending = JSON.parse(localStorage.getItem(DRIVE_PENDING_GROUPS_KEY) || '{}');
        return pending && typeof pending === 'object' && !Array.isArray(pending) ? pending : {};
    } catch (error) {
        console.error('讀取待同步分組設定失敗', error);
        return {};
    }
}

function rememberPendingGroupAssignment(student) {
    const pending = readPendingGroupAssignments();
    pending[student.id] = {
        groupNumber: student.groupNumber ?? null,
        groupRole: student.groupRole === 'leader' ? 'leader' : 'member'
    };
    localStorage.setItem(DRIVE_PENDING_GROUPS_KEY, JSON.stringify(pending));
}

function applyPendingGroupAssignments(appState) {
    if (!appState || !appState.classes) return;
    const pending = readPendingGroupAssignments();
    const studentsById = new Map();
    Object.values(appState.classes).forEach(cls => {
        (cls.students || []).forEach(student => studentsById.set(student.id, student));
    });
    Object.entries(pending).forEach(([studentId, assignment]) => {
        const student = studentsById.get(studentId);
        if (!student) return;
        student.groupNumber = assignment.groupNumber ?? null;
        student.groupRole = assignment.groupRole === 'leader' ? 'leader' : 'member';
    });
}

function clearSyncedGroupAssignments(syncedSnapshot) {
    const current = readPendingGroupAssignments();
    let changed = false;
    Object.entries(syncedSnapshot || {}).forEach(([studentId, assignment]) => {
        if (JSON.stringify(current[studentId]) === JSON.stringify(assignment)) {
            delete current[studentId];
            changed = true;
        }
    });
    if (!changed) return;
    if (Object.keys(current).length) {
        localStorage.setItem(DRIVE_PENDING_GROUPS_KEY, JSON.stringify(current));
    } else {
        localStorage.removeItem(DRIVE_PENDING_GROUPS_KEY);
    }
}

function applyDriveStateToLocalStorage(state) {
    if (state.appState) {
        applyPendingGroupAssignments(state.appState);
        localStorage.setItem(DRIVE_APP_STATE_KEY, JSON.stringify(state.appState));
    } else {
        localStorage.removeItem(DRIVE_APP_STATE_KEY);
    }
    if (state.homeworkData) {
        localStorage.setItem(DRIVE_HOMEWORK_KEY, JSON.stringify(state.homeworkData));
    } else {
        localStorage.removeItem(DRIVE_HOMEWORK_KEY);
    }
}

async function postLocalState(expectedRevision) {
    const pendingGroupSnapshot = readPendingGroupAssignments();
    const body = {
        expectedRevision,
        appState: readLocalJson(DRIVE_APP_STATE_KEY),
        homeworkData: readLocalJson(DRIVE_HOMEWORK_KEY)
    };
    let result;
    if (window.supabaseMode) {
        result = await window.supabaseWriteState(expectedRevision, body);
    } else {
        const response = await fetch('/api/state', {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        result = await response.json();
        if (!response.ok && response.status !== 409) {
            throw new Error(result.error || `同步失敗 (${response.status})`);
        }
        if (response.status === 409) result.status = 409;
    }
    if (result.status === 409) {
        driveSyncReady = false;
        if (typeof showToast === 'function') {
            showToast('另一部裝置已更新資料；這次修改尚未同步。請重新載入以取得最新資料。', 'error');
        }
        throw new Error(result.error || '同步版本衝突');
    }
    driveSyncRevision = result.revision;
    clearSyncedGroupAssignments(pendingGroupSnapshot);
    return result;
}

async function initializeDriveSync() {
    driveSyncReady = false;
    try {
        let state;
        if (window.supabaseMode) {
            state = await window.supabaseReadState();
        } else {
            const response = await fetch('/api/state', {
                credentials: 'same-origin',
                cache: 'no-store'
            });
            if (!response.ok) throw new Error(`無法讀取同步資料 (${response.status})`);
            state = await response.json();
        }
        driveSyncRevision = state.revision || 0;

        if (state.initialized) {
            applyDriveStateToLocalStorage(state);
        } else {
            // The selected source is this Mac's existing localhost browser profile.
            const isIMacSource = ['localhost', '127.0.0.1'].includes(window.location.hostname);
            const appState = readLocalJson(DRIVE_APP_STATE_KEY);
            const homeworkData = readLocalJson(DRIVE_HOMEWORK_KEY);
            if (!isIMacSource || !appState) {
                if (typeof showToast === 'function') {
                    showToast(window.supabaseMode
                        ? '雲端尚未匯入現有資料；請先完成資料遷移，再於其他裝置使用。'
                        : '請先在 Mac 使用 localhost 開啟一次，匯入現有資料後再用 iPad。', 'info');
                }
                return false;
            }
            if (appState || homeworkData) {
                const result = await postLocalState(driveSyncRevision);
                driveSyncRevision = result.revision;
            }
        }

        driveSyncReady = true;
        driveSyncErrorShown = false;
        if (Object.keys(readPendingGroupAssignments()).length) {
            await scheduleDriveSync();
        }
        return true;
    } catch (error) {
        console.error('雲端同步初始化失敗', error);
        driveSyncReady = false;
        if (!driveSyncErrorShown && typeof showToast === 'function') {
            showToast('無法連接雲端資料；本機記錄仍可使用，但尚未同步。', 'error');
            driveSyncErrorShown = true;
        }
        return false;
    }
}

function scheduleDriveSync() {
    if (!driveSyncReady) return Promise.resolve(false);
    driveSyncQueue = driveSyncQueue
        .then(() => postLocalState(driveSyncRevision))
        .then(() => true)
        .catch(error => {
            console.error('雲端同步失敗', error);
            if (driveSyncReady && !driveSyncErrorShown && typeof showToast === 'function') {
                showToast('記錄已保存在本機，但未能同步到雲端。', 'error');
                driveSyncErrorShown = true;
            }
            return false;
        });
    return driveSyncQueue;
}

window.initializeDriveSync = initializeDriveSync;
window.scheduleDriveSync = scheduleDriveSync;
window.rememberPendingGroupAssignment = rememberPendingGroupAssignment;
