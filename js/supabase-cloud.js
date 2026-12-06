(() => {
    const config = window.SUPABASE_CONFIG || {};
    const isConfigured = Boolean(config.url && config.anonKey);
    const isGitHubPages = window.location.hostname.endsWith('.github.io');
    let client = null;
    let loginResolver = null;

    function showConfigurationError() {
        const overlay = document.createElement('div');
        overlay.className = 'fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/75 p-4';
        overlay.innerHTML = `
            <section class="w-full max-w-lg rounded-3xl bg-white p-6 shadow-2xl">
                <h1 class="text-2xl font-black text-slate-800">尚未設定雲端連線</h1>
                <p class="mt-3 text-sm leading-6 text-slate-600">
                    請在私人 GitHub repository 的 <code>js/supabase-config.js</code> 設定 Supabase Project URL
                    和 anon/publishable key，然後重新部署。不要在此檔案放入 service-role key。
                </p>
            </section>`;
        document.body.appendChild(overlay);
    }

    function showLogin(message = '') {
        let overlay = document.getElementById('supabase-login-overlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'supabase-login-overlay';
            overlay.className = 'fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/75 p-4';
            overlay.innerHTML = `
                <form id="supabase-login-form" class="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl">
                    <h1 class="text-2xl font-black text-slate-800">課堂 App 登入</h1>
                    <p class="mt-2 text-sm text-slate-600">請使用已獲授權的教師帳戶登入。</p>
                    <label class="mt-5 block text-sm font-bold text-slate-700">
                        電郵
                        <input id="supabase-login-email" type="email" autocomplete="username" required
                            class="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5">
                    </label>
                    <label class="mt-3 block text-sm font-bold text-slate-700">
                        密碼
                        <input id="supabase-login-password" type="password" autocomplete="current-password" required
                            class="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5">
                    </label>
                    <p id="supabase-login-message" role="alert" class="mt-3 min-h-5 text-sm text-rose-700"></p>
                    <button id="supabase-login-button" type="submit"
                        class="mt-2 w-full rounded-xl bg-teal-700 px-4 py-3 font-bold text-white">
                        登入並載入雲端資料
                    </button>
                </form>`;
            document.body.appendChild(overlay);
            overlay.querySelector('#supabase-login-form').addEventListener('submit', async event => {
                event.preventDefault();
                const button = overlay.querySelector('#supabase-login-button');
                const messageEl = overlay.querySelector('#supabase-login-message');
                button.disabled = true;
                button.textContent = '正在登入…';
                messageEl.textContent = '';
                const { data, error } = await client.auth.signInWithPassword({
                    email: overlay.querySelector('#supabase-login-email').value.trim(),
                    password: overlay.querySelector('#supabase-login-password').value
                });
                button.disabled = false;
                button.textContent = '登入並載入雲端資料';
                if (error || !data.session) {
                    messageEl.textContent = error?.message || '登入失敗，請檢查帳戶資料。';
                    return;
                }
                overlay.remove();
                addLogoutButton();
                if (loginResolver) {
                    loginResolver(true);
                    loginResolver = null;
                } else {
                    window.location.reload();
                }
            });
        }
        overlay.querySelector('#supabase-login-message').textContent = message;
        overlay.classList.remove('hidden');
    }

    function addLogoutButton() {
        if (document.getElementById('supabase-logout-button')) return;
        const button = document.createElement('button');
        button.id = 'supabase-logout-button';
        button.type = 'button';
        button.textContent = '登出';
        button.className = 'fixed bottom-3 left-3 z-[70] rounded-lg bg-slate-800/80 px-3 py-2 text-xs font-bold text-white';
        button.addEventListener('click', async () => {
            await client.auth.signOut();
            window.location.reload();
        });
        document.body.appendChild(button);
    }

    function responseFor(body, status = 200, contentType = 'application/json') {
        return new Response(body instanceof Blob ? body : JSON.stringify(body), {
            status,
            headers: { 'Content-Type': contentType }
        });
    }

    function toImageRecord(row) {
        return {
            id: row.id,
            classKey: row.class_key,
            name: row.name,
            mimeType: row.mime_type,
            createdAt: Number(row.created_at || 0),
            modifiedAt: Number(row.modified_at || 0),
            strokes: row.strokes || [],
            deleted: Boolean(row.deleted),
            syncDisabled: Boolean(row.sync_disabled),
            convertedFromHeic: Boolean(row.converted_from_heic)
        };
    }

    async function questionImagesApi(path, options = {}) {
        const url = new URL(path, window.location.origin);
        const method = String(options.method || 'GET').toUpperCase();
        const imagePath = url.pathname;
        const isCollection = imagePath === '/api/question-images';
        const match = imagePath.match(/^\/api\/question-images\/([A-Za-z0-9._-]{1,80})(?:\/(blob))?$/);

        if (isCollection && method === 'GET') {
            const { data, error } = await client.from('question_images')
                .select('*')
                .eq('class_key', url.searchParams.get('classKey'))
                .order('created_at', { ascending: true });
            if (error) throw error;
            return responseFor({ images: (data || []).map(toImageRecord) });
        }

        if (imagePath === '/api/question-images/exclude' && method === 'POST') {
            const body = JSON.parse(options.body || '{}');
            const ids = Array.isArray(body.ids) ? body.ids : [];
            const { error } = await client.from('question_images')
                .update({ sync_disabled: true, strokes: [], modified_at: Date.now() })
                .eq('class_key', body.classKey).in('id', ids);
            if (error) throw error;
            if (ids.length) {
                const { error: storageError } = await client.storage.from('question-images').remove(ids);
                if (storageError) throw storageError;
            }
            return responseFor({ ok: true, excludedIds: ids });
        }

        if (!match) throw new Error('Supabase 圖片 API 路徑無效');
        const id = decodeURIComponent(match[1]);
        const isBlob = Boolean(match[2]);

        if (isBlob && method === 'GET') {
            const { data, error } = await client.storage.from('question-images').download(id);
            if (error) throw error;
            return responseFor(data, 200, data.type || 'application/octet-stream');
        }
        if (isBlob && method === 'PUT') {
            const headers = options.headers || {};
            const contentType = headers['Content-Type'] || headers['content-type'] || 'application/octet-stream';
            const { error } = await client.storage.from('question-images').upload(id, options.body, {
                upsert: true,
                contentType
            });
            if (error) throw error;
            return responseFor({ ok: true });
        }
        if (!isBlob && method === 'PUT') {
            const body = JSON.parse(options.body || '{}');
            const row = {
                id,
                class_key: body.classKey,
                name: body.name || '題目圖片',
                mime_type: body.mimeType || 'application/octet-stream',
                created_at: Number(body.createdAt || Date.now()),
                modified_at: Number(body.modifiedAt || Date.now()),
                strokes: Array.isArray(body.strokes) ? body.strokes : [],
                deleted: false,
                sync_disabled: false,
                converted_from_heic: Boolean(body.convertedFromHeic)
            };
            const { error } = await client.from('question_images').upsert(row, { onConflict: 'id' });
            if (error) throw error;
            return responseFor({ ok: true });
        }
        if (!isBlob && method === 'DELETE') {
            const { error } = await client.from('question_images')
                .update({ deleted: true, modified_at: Date.now() }).eq('id', id);
            if (error) throw error;
            const { error: storageError } = await client.storage.from('question-images').remove([id]);
            if (storageError) throw storageError;
            return responseFor({ ok: true });
        }
        return responseFor({ error: 'Supabase 圖片 API 不支援此操作' }, 405);
    }

    async function initializeSupabaseCloud() {
        if (!isConfigured) {
            window.supabaseMode = false;
            if (isGitHubPages) {
                showConfigurationError();
                return false;
            }
            return true;
        }
        if (!window.supabase?.createClient) {
            showConfigurationError();
            return false;
        }
        client = window.supabase.createClient(config.url, config.anonKey, {
            auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
        });
        window.supabaseMode = true;
        window.supabaseClient = client;

        const { data, error } = await client.auth.getSession();
        if (error) {
            showLogin(error.message);
            return new Promise(resolve => { loginResolver = resolve; });
        }
        if (data.session) {
            addLogoutButton();
            return true;
        }
        showLogin();
        return new Promise(resolve => { loginResolver = resolve; });
    }

    async function readState() {
        const { data, error } = await client.from('classroom_state')
            .select('revision, initialized, app_state, homework_data, updated_at')
            .eq('id', 1).single();
        if (error) throw error;
        return {
            revision: Number(data.revision || 0),
            initialized: Boolean(data.initialized),
            appState: data.app_state,
            homeworkData: data.homework_data,
            updatedAt: data.updated_at
        };
    }

    async function writeState(expectedRevision, payload) {
        const { data, error } = await client.rpc('save_classroom_state', {
            p_expected_revision: expectedRevision,
            p_app_state: payload.appState,
            p_homework_data: payload.homeworkData
        });
        if (error) {
            if (String(error.message || '').includes('SYNC_CONFLICT')) {
                const conflict = new Error('另一部裝置已更新資料，請重新載入後再修改。');
                conflict.status = 409;
                throw conflict;
            }
            throw error;
        }
        return data;
    }

    window.initializeSupabaseCloud = initializeSupabaseCloud;
    window.supabaseReadState = readState;
    window.supabaseWriteState = writeState;
    window.supabaseQuestionImagesApi = questionImagesApi;
})();
