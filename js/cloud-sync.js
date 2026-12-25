const DRIVE_APP_STATE_KEY = 'hk_classroom_toolkit_v1';
const DRIVE_HOMEWORK_KEY = 'hk_classroom_homework_v1';
const DRIVE_PENDING_GROUPS_KEY = 'hk_classroom_pending_group_assignments_v1';
const DRIVE_SYNC_PENDING_KEY = 'hk_classroom_sync_pending_v1';
const DRIVE_SYNC_DB = 'hk_classroom_sync_cache_v1';
const DRIVE_SYNC_STORE = 'snapshots';
let driveSyncReady = false;
let driveSyncRevision = 0;
let driveSyncQueue = Promise.resolve();
let driveSyncErrorShown = false;
let driveSyncRetryTimer = null;
let driveSyncInitialized = false;

function readLocalJson(key) {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        console.error(`讀取本機資料失敗 (${key})`, error);
        return null;
    }
}

function readLocalPayload() {
    return cloneDrivePayload({
        appState: readLocalJson(DRIVE_APP_STATE_KEY),
        homeworkData: readLocalJson(DRIVE_HOMEWORK_KEY)
    });
}

function cloneDrivePayload(payload) {
    return JSON.parse(JSON.stringify(payload || {}));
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
    const payload = cloneDrivePayload({ appState: state.appState, homeworkData: state.homeworkData });
    if (payload.appState) {
        applyPendingGroupAssignments(payload.appState);
        localStorage.setItem(DRIVE_APP_STATE_KEY, JSON.stringify(payload.appState));
    } else {
        localStorage.removeItem(DRIVE_APP_STATE_KEY);
    }
    if (payload.homeworkData) {
        localStorage.setItem(DRIVE_HOMEWORK_KEY, JSON.stringify(payload.homeworkData));
    } else {
        localStorage.removeItem(DRIVE_HOMEWORK_KEY);
    }
}

function openSyncCache() {
    return new Promise((resolve, reject) => {
        if (!('indexedDB' in window)) {
            reject(new Error('此瀏覽器不支援離線同步快取'));
            return;
        }
        const request = indexedDB.open(DRIVE_SYNC_DB, 1);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(DRIVE_SYNC_STORE)) {
                db.createObjectStore(DRIVE_SYNC_STORE);
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('無法開啟離線同步快取'));
    });
}

async function readLastSyncedSnapshot() {
    const db = await openSyncCache();
    return new Promise((resolve, reject) => {
        const request = db.transaction(DRIVE_SYNC_STORE, 'readonly')
            .objectStore(DRIVE_SYNC_STORE).get('last-synced');
        request.onsuccess = () => {
            db.close();
            resolve(request.result || null);
        };
        request.onerror = () => {
            db.close();
            reject(request.error || new Error('無法讀取同步基準資料'));
        };
    });
}

async function storeLastSyncedSnapshot(snapshot) {
    const db = await openSyncCache();
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(DRIVE_SYNC_STORE, 'readwrite');
        transaction.objectStore(DRIVE_SYNC_STORE).put(snapshot, 'last-synced');
        transaction.oncomplete = () => {
            db.close();
            resolve();
        };
        transaction.onerror = transaction.onabort = () => {
            db.close();
            reject(transaction.error || new Error('無法儲存同步基準資料'));
        };
    });
}

function getPendingSync() {
    try {
        return JSON.parse(localStorage.getItem(DRIVE_SYNC_PENDING_KEY) || 'null');
    } catch (error) {
        return null;
    }
}

function markDriveSyncPending() {
    const previous = getPendingSync();
    const pending = {
        changedAt: Date.now(),
        firstChangedAt: previous?.firstChangedAt || Date.now()
    };
    localStorage.setItem(DRIVE_SYNC_PENDING_KEY, JSON.stringify(pending));
    updateDriveSyncIndicator();
    return pending;
}

function clearDriveSyncPending(expectedChangedAt = null) {
    const current = getPendingSync();
    if (expectedChangedAt && current?.changedAt !== expectedChangedAt) return false;
    localStorage.removeItem(DRIVE_SYNC_PENDING_KEY);
    driveSyncErrorShown = false;
    updateDriveSyncIndicator();
    return true;
}

function getDriveSyncIndicator() {
    let indicator = document.getElementById('drive-sync-indicator');
    if (!indicator) {
        indicator = document.createElement('div');
        indicator.id = 'drive-sync-indicator';
        indicator.setAttribute('role', 'status');
        indicator.setAttribute('aria-live', 'polite');
        indicator.className = 'fixed right-3 top-3 z-[80] rounded-full bg-white/95 px-3 py-1.5 text-xs font-bold text-slate-600 shadow-md';
        document.body.appendChild(indicator);
    }
    return indicator;
}

function updateDriveSyncIndicator(message = '') {
    if (!document.body) return;
    const indicator = getDriveSyncIndicator();
    if (message) {
        indicator.textContent = message;
        return;
    }
    if (!navigator.onLine) {
        indicator.textContent = getPendingSync() ? '離線・修改待同步' : '離線・本機儲存';
        return;
    }
    indicator.textContent = getPendingSync()
        ? '已本機儲存・等待同步'
        : (driveSyncReady ? '已同步' : '尚未連接同步資料');
}

async function readRemoteState() {
    if (window.supabaseMode) return window.supabaseReadState();
    const response = await fetch('/api/state', {
        credentials: 'same-origin',
        cache: 'no-store'
    });
    if (!response.ok) throw new Error(`無法讀取同步資料 (${response.status})`);
    return response.json();
}

async function writeRemoteState(expectedRevision, payload) {
    payload = cloneDrivePayload(payload);
    if (window.supabaseMode) {
        try {
            return await window.supabaseWriteState(expectedRevision, payload);
        } catch (error) {
            if (error.status === 409 || String(error.message || '').includes('SYNC_CONFLICT')) {
                error.status = 409;
            }
            throw error;
        }
    }
    const response = await fetch('/api/state', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision, ...payload })
    });
    const result = await response.json();
    if (response.status === 409) {
        const error = new Error(result.error || '同步版本衝突');
        error.status = 409;
        throw error;
    }
    if (!response.ok) throw new Error(result.error || `同步失敗 (${response.status})`);
    return result;
}

function isPlainSyncObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function syncValuesEqual(a, b) {
    if (a === undefined || b === undefined) return a === b;
    return JSON.stringify(a) === JSON.stringify(b);
}

const DRIVE_SYNC_MISSING = Symbol('missing');

function getSyncArrayItemKey(item) {
    if (!isPlainSyncObject(item)) return '';
    if (item.id !== undefined && item.id !== null) return `id:${String(item.id)}`;
    if (item.classKey && (item.normalizedNumber || item.studentNumber)) {
        return `score:${String(item.classKey)}|${String(item.normalizedNumber || item.studentNumber).replace(/^0+(?=\d)/, '')}`;
    }
    return '';
}

function getSyncArrayMap(value) {
    if (value === DRIVE_SYNC_MISSING) return new Map();
    if (!Array.isArray(value)) return null;
    const records = new Map();
    for (const item of value) {
        const key = getSyncArrayItemKey(item);
        if (!key) return null;
        if (records.has(key)) return null;
        records.set(key, item);
    }
    return records;
}

function mergeSyncValue(base, local, remote, localIsNewer) {
    const baseValue = base === DRIVE_SYNC_MISSING ? undefined : base;
    const localValue = local === DRIVE_SYNC_MISSING ? undefined : local;
    const remoteValue = remote === DRIVE_SYNC_MISSING ? undefined : remote;
    if (syncValuesEqual(localValue, baseValue)) return remote;
    if (syncValuesEqual(remoteValue, baseValue)) return local;
    if (syncValuesEqual(localValue, remoteValue)) return local;

    const baseRecords = getSyncArrayMap(base);
    const localRecords = getSyncArrayMap(local);
    const remoteRecords = getSyncArrayMap(remote);
    if (baseRecords && localRecords && remoteRecords) {
        const orderOf = records => records === DRIVE_SYNC_MISSING
            ? ''
            : records.map(getSyncArrayItemKey).join('\u0000');
        const localOrderChanged = orderOf(local) !== orderOf(base);
        const remoteOrderChanged = orderOf(remote) !== orderOf(base);
        const orderedSource = localOrderChanged && !remoteOrderChanged
            ? local
            : remoteOrderChanged && !localOrderChanged
                ? remote
                : localIsNewer ? local : remote;
        const otherSource = orderedSource === local ? remote : local;
        const mergedRecords = new Map();
        const keys = new Set([
            ...baseRecords.keys(),
            ...localRecords.keys(),
            ...remoteRecords.keys()
        ]);
        keys.forEach(key => {
            const value = mergeSyncValue(
                baseRecords.has(key) ? baseRecords.get(key) : DRIVE_SYNC_MISSING,
                localRecords.has(key) ? localRecords.get(key) : DRIVE_SYNC_MISSING,
                remoteRecords.has(key) ? remoteRecords.get(key) : DRIVE_SYNC_MISSING,
                localIsNewer
            );
            if (value !== DRIVE_SYNC_MISSING) mergedRecords.set(key, value);
        });
        const order = [
            ...orderedSource.map(getSyncArrayItemKey),
            ...otherSource.map(getSyncArrayItemKey)
        ];
        const result = [];
        const added = new Set();
        order.forEach(key => {
            if (mergedRecords.has(key) && !added.has(key)) {
                result.push(mergedRecords.get(key));
                added.add(key);
            }
        });
        return result;
    }

    const canMergeObjects = (value) => value === DRIVE_SYNC_MISSING || isPlainSyncObject(value);
    if (canMergeObjects(base) && canMergeObjects(local) && canMergeObjects(remote)) {
        const merged = {};
        const keys = new Set([
            ...Object.keys(base === DRIVE_SYNC_MISSING ? {} : base),
            ...Object.keys(local === DRIVE_SYNC_MISSING ? {} : local),
            ...Object.keys(remote === DRIVE_SYNC_MISSING ? {} : remote)
        ]);
        keys.forEach(key => {
            const baseChild = base !== DRIVE_SYNC_MISSING && Object.prototype.hasOwnProperty.call(base, key)
                ? base[key] : DRIVE_SYNC_MISSING;
            const localChild = local !== DRIVE_SYNC_MISSING && Object.prototype.hasOwnProperty.call(local, key)
                ? local[key] : DRIVE_SYNC_MISSING;
            const remoteChild = remote !== DRIVE_SYNC_MISSING && Object.prototype.hasOwnProperty.call(remote, key)
                ? remote[key] : DRIVE_SYNC_MISSING;
            const isRestoredStudentName = ['name', 'studentName'].includes(key)
                && typeof remoteChild === 'string'
                && remoteChild.trim()
                && (localChild === DRIVE_SYNC_MISSING || localChild === null || localChild === '');
            const value = isRestoredStudentName
                ? remoteChild
                : mergeSyncValue(baseChild, localChild, remoteChild, localIsNewer);
            if (value !== DRIVE_SYNC_MISSING) merged[key] = value;
        });
        return merged;
    }
    return localIsNewer ? local : remote;
}

function mergeOfflinePayload(base, local, remote, localChangedAt, remoteUpdatedAt) {
    const remoteTime = Date.parse(remoteUpdatedAt || '');
    const localIsNewer = !Number.isFinite(remoteTime)
        || Number(localChangedAt || 0) > remoteTime + 1000;
    const mergedAppState = mergeSyncValue(
        base?.appState ?? DRIVE_SYNC_MISSING,
        local?.appState ?? DRIVE_SYNC_MISSING,
        remote?.appState ?? DRIVE_SYNC_MISSING,
        localIsNewer
    );
    const mergedHomeworkData = mergeSyncValue(
        base?.homeworkData ?? DRIVE_SYNC_MISSING,
        local?.homeworkData ?? DRIVE_SYNC_MISSING,
        remote?.homeworkData ?? DRIVE_SYNC_MISSING,
        localIsNewer
    );
    return {
        appState: mergedAppState === DRIVE_SYNC_MISSING ? null : mergedAppState,
        homeworkData: mergedHomeworkData === DRIVE_SYNC_MISSING ? null : mergedHomeworkData
    };
}

function preserveNamesFromRemote(mergedPayload, remotePayload) {
    const mergedState = mergedPayload?.appState;
    const remoteState = remotePayload?.appState;
    if (!mergedState || !remoteState) return;

    Object.entries(mergedState.classes || {}).forEach(([classKey, mergedClass]) => {
        const remoteClass = remoteState.classes?.[classKey];
        if (!remoteClass || !Array.isArray(mergedClass.students)) return;
        const remoteStudentsById = new Map((remoteClass.students || []).map(student => [student.id, student]));
        const remoteStudentsByNumber = new Map((remoteClass.students || []).map(student => [
            String(student.number ?? '').replace(/^0+(?=\d)/, ''),
            student
        ]));
        mergedClass.students.forEach(student => {
            if (student.name) return;
            const remoteStudent = remoteStudentsById.get(student.id)
                || remoteStudentsByNumber.get(String(student.number ?? '').replace(/^0+(?=\d)/, ''));
            if (remoteStudent?.name) student.name = remoteStudent.name;
        });

        const remoteLogsById = new Map((remoteClass.logs || []).map(log => [log.id, log]));
        mergedClass.logs?.forEach(log => {
            if (log.studentName) return;
            const remoteLog = remoteLogsById.get(log.id);
            const remoteStudent = remoteStudentsById.get(log.studentId);
            if (remoteLog?.studentName || remoteStudent?.name) {
                log.studentName = remoteLog?.studentName || remoteStudent.name;
            }
        });
    });

    const remoteExamNames = new Map();
    (remoteState.examLeaderboardImports || []).forEach(exam => {
        (exam.scores || []).forEach(score => {
            const number = String(score.normalizedNumber || score.studentNumber || '').replace(/^0+(?=\d)/, '');
            remoteExamNames.set(`${score.classKey}|${number}`, score.name);
        });
    });
    (mergedState.examLeaderboardImports || []).forEach(exam => {
        (exam.scores || []).forEach(score => {
            if (score.name) return;
            const number = String(score.normalizedNumber || score.studentNumber || '').replace(/^0+(?=\d)/, '');
            const name = remoteExamNames.get(`${score.classKey}|${number}`);
            if (name) score.name = name;
        });
    });
}

function hasPayload(payload) {
    return Boolean(payload && (payload.appState || payload.homeworkData));
}

function saveRemoteSnapshot(state, payload) {
    payload = cloneDrivePayload(payload);
    return storeLastSyncedSnapshot({
        revision: state.revision || 0,
        updatedAt: state.updatedAt || new Date().toISOString(),
        appState: payload.appState,
        homeworkData: payload.homeworkData
    });
}

async function pushPendingChanges({ reloadIfRemoteMerged = false } = {}) {
    if (!navigator.onLine) {
        updateDriveSyncIndicator();
        return false;
    }

    const pending = getPendingSync();
    if (!pending) return false;

    updateDriveSyncIndicator('正在同步…');
    const initialLocal = readLocalPayload();
    let shouldReload = false;

    for (let attempt = 0; attempt < 5; attempt += 1) {
        const remote = await readRemoteState();
        if (!remote.initialized) {
            const isLocalSource = ['localhost', '127.0.0.1'].includes(window.location.hostname);
            if (!isLocalSource || !hasPayload(initialLocal)) {
                updateDriveSyncIndicator('待首次載入雲端資料');
                return false;
            }
        }

        const currentPending = getPendingSync() || pending;
        const local = readLocalPayload();
        const baseSnapshot = await readLastSyncedSnapshot().catch(() => null);
        const base = baseSnapshot
            ? { appState: baseSnapshot.appState, homeworkData: baseSnapshot.homeworkData }
            : { appState: DRIVE_SYNC_MISSING, homeworkData: DRIVE_SYNC_MISSING };
        const remotePayload = remote.initialized
            ? { appState: remote.appState, homeworkData: remote.homeworkData }
            : { appState: null, homeworkData: null };
        const merged = mergeOfflinePayload(
            base,
            local,
            remotePayload,
            currentPending.changedAt,
            remote.updatedAt
        );
        preserveNamesFromRemote(merged, remotePayload);
        const mergedRemote = remote.initialized
            && syncValuesEqual(merged.appState, remotePayload.appState)
            && syncValuesEqual(merged.homeworkData, remotePayload.homeworkData);

        if (mergedRemote) {
            const before = JSON.stringify(local);
            applyDriveStateToLocalStorage(remotePayload);
            shouldReload = shouldReload || before !== JSON.stringify(remotePayload);
            await saveRemoteSnapshot(remote, remotePayload);
            clearDriveSyncPending(currentPending.changedAt);
            driveSyncRevision = remote.revision || 0;
            return shouldReload && reloadIfRemoteMerged;
        }

        const pendingGroupsSnapshot = readPendingGroupAssignments();
        try {
            const result = await writeRemoteState(remote.revision || 0, merged);
            const latestLocal = readLocalPayload();
            const latestState = {
                revision: result.revision,
                updatedAt: result.updatedAt || new Date().toISOString(),
                initialized: true
            };
            await saveRemoteSnapshot(latestState, merged);
            clearSyncedGroupAssignments(pendingGroupsSnapshot);
            driveSyncRevision = result.revision;

            if (syncValuesEqual(latestLocal.appState, local.appState)
                && syncValuesEqual(latestLocal.homeworkData, local.homeworkData)) {
                applyDriveStateToLocalStorage({
                    appState: merged.appState,
                    homeworkData: merged.homeworkData
                });
                clearDriveSyncPending(currentPending.changedAt);
                shouldReload = shouldReload
                    || !syncValuesEqual(merged.appState, local.appState)
                    || !syncValuesEqual(merged.homeworkData, local.homeworkData);
                return shouldReload && reloadIfRemoteMerged;
            }

            markDriveSyncPending();
        } catch (error) {
            if (error.status !== 409) throw error;
        }
    }

    throw new Error('同步期間資料持續變更，請保持網絡並稍後重試。');
}

async function initializeDriveSync() {
    const isReconnect = driveSyncInitialized;
    driveSyncReady = false;
    driveSyncInitialized = true;
    if (!navigator.onLine) {
        updateDriveSyncIndicator();
        if (!driveSyncErrorShown && typeof showToast === 'function') {
            showToast('目前離線：資料會先保存在本機，恢復網絡後再同步。', 'info');
            driveSyncErrorShown = true;
        }
        return false;
    }

    try {
        const remote = await readRemoteState();
        driveSyncRevision = remote.revision || 0;

        if (getPendingSync()) {
            driveSyncReady = true;
            const reloadAfterMerge = await pushPendingChanges();
            if (reloadAfterMerge) window.location.reload();
            updateDriveSyncIndicator();
            return true;
        }

        if (remote.initialized) {
            const before = JSON.stringify(readLocalPayload());
            applyDriveStateToLocalStorage(remote);
            await saveRemoteSnapshot(remote, remote);
            if (isReconnect && before !== JSON.stringify({
                appState: remote.appState,
                homeworkData: remote.homeworkData
            })) {
                window.location.reload();
                return true;
            }
        } else {
            const isLocalSource = ['localhost', '127.0.0.1'].includes(window.location.hostname);
            const local = readLocalPayload();
            if (!isLocalSource || !hasPayload(local)) {
                if (typeof showToast === 'function') {
                    showToast(window.supabaseMode
                        ? '雲端尚未匯入現有資料；請先完成資料遷移，再於其他裝置使用。'
                        : '請先在 Mac 使用 localhost 開啟一次，匯入現有資料後再用 iPad。', 'info');
                }
                updateDriveSyncIndicator('等待首次匯入');
                return false;
            }
            markDriveSyncPending();
            driveSyncReady = true;
            const reloadAfterMerge = await pushPendingChanges();
            if (reloadAfterMerge) window.location.reload();
        }

        driveSyncReady = true;
        driveSyncErrorShown = false;
        updateDriveSyncIndicator();
        if (getPendingSync()) {
            await pushPendingChanges();
        }
        if (Object.keys(readPendingGroupAssignments()).length) {
            markDriveSyncPending();
            await pushPendingChanges();
        }
        return true;
    } catch (error) {
        console.error('雲端同步初始化失敗', error);
        driveSyncReady = false;
        updateDriveSyncIndicator(getPendingSync() ? '本機已儲存・待同步' : '同步暫不可用');
        if (!driveSyncErrorShown && typeof showToast === 'function') {
            showToast('無法連接同步資料；本機記錄仍可使用，恢復連線後會重試。', 'info');
            driveSyncErrorShown = true;
        }
        return false;
    }
}

function scheduleDriveSync() {
    markDriveSyncPending();
    if (!driveSyncReady || !navigator.onLine) return Promise.resolve(false);
    driveSyncQueue = driveSyncQueue
        .then(async () => {
            const reloadAfterMerge = await pushPendingChanges({ reloadIfRemoteMerged: true });
            if (reloadAfterMerge) window.location.reload();
            return true;
        })
        .catch(error => {
            console.error('雲端同步失敗', error);
            updateDriveSyncIndicator('本機已儲存・待同步');
            if (!driveSyncErrorShown && typeof showToast === 'function') {
                showToast('記錄已保存在本機；雲端同步稍後重試。', 'info');
                driveSyncErrorShown = true;
            }
            return false;
        });
    return driveSyncQueue;
}

function retryDriveSync() {
    if (!driveSyncInitialized || !navigator.onLine) {
        updateDriveSyncIndicator();
        return;
    }
    driveSyncReady = true;
    if (!getPendingSync()) {
        initializeDriveSync();
        return;
    }
    driveSyncQueue = driveSyncQueue
        .then(async () => {
            const reloadAfterMerge = await pushPendingChanges({ reloadIfRemoteMerged: true });
            if (reloadAfterMerge) window.location.reload();
            updateDriveSyncIndicator();
        })
        .catch(error => {
            console.error('恢復連線後同步失敗', error);
            updateDriveSyncIndicator('本機已儲存・待同步');
        });
}

window.addEventListener('online', retryDriveSync);
window.addEventListener('offline', updateDriveSyncIndicator);
window.addEventListener('storage', event => {
    if (event.key === DRIVE_SYNC_PENDING_KEY) updateDriveSyncIndicator();
});
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine) retryDriveSync();
});
window.addEventListener('load', () => {
    updateDriveSyncIndicator();
    if (driveSyncRetryTimer) clearInterval(driveSyncRetryTimer);
    driveSyncRetryTimer = setInterval(() => {
        if (navigator.onLine && getPendingSync()) retryDriveSync();
    }, 30000);
});

window.initializeDriveSync = initializeDriveSync;
window.scheduleDriveSync = scheduleDriveSync;
window.rememberPendingGroupAssignment = rememberPendingGroupAssignment;
