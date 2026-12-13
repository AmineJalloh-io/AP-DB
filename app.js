/* =========================================================================
   AfriPay Admin Dashboard — v2.9.2
   Full JavaScript logic + 📱 SMS Broadcast + ✅ Local Agent integration
   ========================================================================= */

/* ---------- 1. BOOT ERROR HANDLING ---------- */
(function clearStaleBanner() {
    const box = document.getElementById('bootError');
    if (box) { box.style.display = 'none'; box.innerHTML = ''; box.removeAttribute('data-count'); }
})();

(function () {
    window.__afripayBoot = { started: Date.now(), ok: false, errors: [] };
    function flagBoot(title, detail) {
        try {
            if (window.__afripayBoot.errors.length < 6) window.__afripayBoot.errors.push(title);
            var txt = document.getElementById('connText');
            var dot = document.getElementById('connDot');
            if (txt) txt.textContent = 'Error';
            if (dot) dot.className = 'conn-dot offline';
            var box = document.getElementById('bootError');
            if (box) {
                var n = (parseInt(box.getAttribute('data-count') || '0', 10) || 0) + 1;
                box.setAttribute('data-count', String(n));
                box.style.display = 'block';
                box.style.background = ''; box.style.color = ''; box.style.borderColor = '';
                box.innerHTML = '<div class="be-title">⚠️ ' + title + '</div>' +
                    (detail ? '<div class="be-detail">' + detail + '</div>' : '') +
                    (n > 1 ? ' <span class="be-detail">(+' + (n - 1) + ' more)</span>' : '');
            }
        } catch (_) { }
    }
    window.__afripayFlagBoot = flagBoot;
    window.addEventListener('error', function (e) {
        var msg = (e && e.message) ? (e.message + (e.lineno ? '  (line ' + e.lineno + ')' : '')) : 'Unknown script error';
        flagBoot('Script error', msg);
    }, true);
    window.addEventListener('unhandledrejection', function (e) {
        var r = e && e.reason;
        flagBoot('Unhandled promise rejection', (r && r.message) ? r.message : String(r || 'unknown'));
    });
    window.setTimeout(function () {
        if (window.__afripayBoot.ok) return;
        flagBoot('The dashboard is taking longer than expected to load data.', 'Press F12 → Console for details.');
    }, 30000);
})();

/* ---------- 2. SUPABASE INIT ---------- */
const SUPABASE_URL = 'https://adxtvefswcosnooezdha.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFkeHR2ZWZzd2Nvc25vb2V6ZGhhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkwNzU1NzQsImV4cCI6MjEwNDY1MTU3NH0.zfeZdUzCHcRCcBCkgrtvp5uriqcK0FyI5xGiHNMk42A';

let sb = null;
let TX_LAST_ERROR = null;

/* ---------- 3. SDK LOADING ---------- */
function loadScriptTag(src, ms) {
    return new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        var done = false;
        var timer = setTimeout(function () { if (!done) { done = true; reject(new Error('Timed out ' + src)); } }, ms);
        s.src = src; s.async = true;
        s.onload = function () { if (!done) { done = true; clearTimeout(timer); resolve(); } };
        s.onerror = function () { if (!done) { done = true; clearTimeout(timer); reject(new Error('Failed ' + src)); } };
        document.head.appendChild(s);
    });
}
async function ensureSupabaseSDK() {
    if (window.supabase && typeof window.supabase.createClient === 'function') return true;
    const sources = [
        'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2?v=2.4',
        'https://unpkg.com/@supabase/supabase-js@2',
        'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js'
    ];
    for (const src of sources) {
        try {
            await loadScriptTag(src, 8000);
            if (window.supabase && typeof window.supabase.createClient === 'function') return true;
        } catch (e) { console.warn('⚠️ SDK source failed:', src, e.message); }
    }
    return false;
}
function withTimeout(promise, ms, label) {
    let timer = null;
    const timeout = new Promise(function (_, reject) {
        timer = setTimeout(function () { reject(new Error((label || 'query') + ' timed out after ' + ms + 'ms')); }, ms);
    });
    return Promise.race([promise, timeout]).finally(function () { if (timer) clearTimeout(timer); });
}
function markBootComplete() { if (window.__afripayBoot) window.__afripayBoot.ok = true; }

/* ---------- 4. robustInsert ---------- */
async function robustInsert(table, payload) {
    if (!sb) throw new Error('Supabase not configured');
    let p = Object.assign({}, payload || {});
    delete p.id;
    let lastErr = null;
    for (let attempt = 0; attempt < 15; attempt++) {
        const { error } = await sb.from(table).insert(p);
        if (!error) return true;
        lastErr = error;
        const msg = String(error.message || '');
        const colMatch =
            msg.match(/column\s+"?([a-zA-Z_0-9]+)"?\s+of\s+relation/i) ||
            msg.match(/could\s+not\s+find\s+the\s+'?([a-zA-Z_0-9]+)'?\s+column/i) ||
            msg.match(/column\s+"?([a-zA-Z_0-9]+)"?\s+does\s+not\s+exist/i);
        if (colMatch && colMatch[1] && Object.prototype.hasOwnProperty.call(p, colMatch[1])) {
            console.warn(`robustInsert(${table}): dropping unknown column "${colMatch[1]}"`);
            delete p[colMatch[1]];
            continue;
        }
        throw error;
    }
    throw lastErr || new Error('Insert failed after multiple retries');
}

/* ---------- 5. CONSTANTS ---------- */
const VIOLATION_REASONS = [
    { key: 'principles_violation', label: 'Principles Violation', icon: '📜', desc: 'Breached app principles, terms, or community guidelines' },
    { key: 'mismanagement',        label: 'Mismanagement',        icon: '⚙️', desc: 'Poor handling of funds, accounts, or responsibilities' },
    { key: 'fraud',                label: 'Fraud / Scam',         icon: '🚫', desc: 'Engaged in fraudulent, deceptive, or scam activity' },
    { key: 'abuse',                label: 'Abuse / Harassment',   icon: '⚠️', desc: 'Abused or harassed other users or the platform' },
    { key: 'spam',                 label: 'Spam / Misuse',        icon: '📢', desc: 'Spamming, bulk misuse, or inappropriate content' },
    { key: 'security',             label: 'Security Concern',     icon: '🔒', desc: 'Suspicious, unsafe, or compromised account activity' },
    { key: 'inactivity',           label: 'Inactivity',           icon: '💤', desc: 'Prolonged inactivity or abandoned account' },
    { key: 'other',                label: 'Other Violation',      icon: '📝', desc: 'Other reason — please describe in the notes below' }
];
function getReason(key) {
    return VIOLATION_REASONS.find(r => r.key === key) || { key, label: key, icon: '❓', desc: '' };
}

const State = {
    transactions: [], agents: [], businesses: [], clients: [], users: [],
    complaints: [], paybacks: [], subscribers: [], chat: [],
    pendingItems: [], agentClients: [],
    activeTab: 'transactions', channels: [], realtimeConnected: false,
    lastUpdated: null, showReviewed: false
};

const ACCOUNT_TABLES = {
    agents:     { label: 'Agent',    emoji: '🏢', table: 'agents' },
    businesses: { label: 'Business', emoji: '🏪', table: 'businesses' },
    clients:    { label: 'Client',   emoji: '👥', table: 'clients' },
    users:      { label: 'User',     emoji: '🧑', table: 'users' }
};

const COUNTRY_LIST = ['Sierra Leone','Guinea','Senegal','Mali','Ivory Coast','Ghana','Niger','Benin','Guinea Bissau','Gambia','Togo','Kenya','Central Africa Rep','Ethiopia','Gabon','Madagascar','Morocco','Rwanda','Uganda','DR Congo','Burkina Faso','Liberia'];

/* ---------- 6. HELPERS ---------- */
const $ = id => document.getElementById(id);
const val = id => { const el = $(id); return el ? el.value : ''; };
function on(id, evt, fn) { const el = $(id); if (!el) return null; el.addEventListener(evt, fn); return el; }

const escapeHTML = str => {
    if (str == null) return '';
    const map = { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#x27;','/':'&#x2F;' };
    return String(str).replace(/[&<>"'\/]/g, s => map[s]);
};
const safeId = v => String(v == null ? '' : v).replace(/[^a-zA-Z0-9_\-]/g, '');
const safeLower = v => String(v == null ? '' : v).toLowerCase();
const asObj = v => {
    if (!v) return {};
    if (typeof v === 'string') { try { const p = JSON.parse(v); return (p && typeof p === 'object') ? p : {}; } catch (e) { return {}; } }
    return typeof v === 'object' ? v : {};
};
const fmtMoney = n => { const v = parseFloat(n) || 0; return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
const fmtDate = iso => { if (!iso) return '—'; try { return new Date(iso).toLocaleString(); } catch { return iso; } };
const shortDate = iso => {
    if (!iso) return '—';
    try {
        const d = new Date(iso), now = new Date(), diff = (now - d) / 1000;
        if (diff < 60) return `${Math.floor(diff)}s ago`;
        if (diff < 3600) return `${Math.floor(diff/60)}m ago`;
        if (diff < 86400) return `${Math.floor(diff/3600)}h ago`;
        return d.toLocaleDateString();
    } catch { return iso; }
};
const logError = (where, e) => console.error(`❌ ${where}:`, { message: e?.message, details: e?.details, hint: e?.hint, code: e?.code });

function _chatCols(m) {
    return {
        id:        m.id,
        sender:    m.sender_name || m.sender || m.from_name || m.from || '—',
        time:      m.created_at || m.timestamp,
        text:      m.message != null ? String(m.message)
                 : m.body    != null ? String(m.body)
                 : m.text    != null ? String(m.text)
                 : '(empty)',
        fromAdmin: m.from_admin === true || m.role === 'admin' ||
                   m.sender === 'admin' || m.sender_name === 'Admin'
    };
}

function showToast(msg, type = 'info', dur = 2800) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'toast show ' + type;
    clearTimeout(el._hide);
    el._hide = setTimeout(() => { el.className = 'toast ' + type; }, dur);
}
function updateClock() { const el = $('clock'); if (el) el.textContent = new Date().toLocaleTimeString(); }
setInterval(updateClock, 1000); updateClock();
function touchLastUpdated() {
    State.lastUpdated = new Date();
    const el = $('lastUpdated');
    if (el) el.textContent = `Updated ${State.lastUpdated.toLocaleTimeString()}`;
}
function setConnection(status) {
    const dot = $('connDot'), txt = $('connText');
    if (dot) dot.className = 'conn-dot ' + (status === 'online' ? 'online' : status === 'offline' ? 'offline' : '');
    if (txt) txt.textContent = status === 'online' ? 'Live' : status === 'offline' ? 'Offline' : 'Connecting…';
}
function setBadge(id, n) {
    const el = $(id); if (!el) return;
    if (n > 0) { el.style.display = 'inline-block'; el.textContent = n; } else el.style.display = 'none';
}
function setTxLoadStatus(text, done) {
    const el = $('txLoadStatus'); if (!el) return;
    el.classList.remove('failed');
    el.innerHTML = '<span class="mini-dot"></span>' + escapeHTML(text);
    el.classList.toggle('done', !!done);
}
function setTxLoadFailed(text) {
    const el = $('txLoadStatus'); if (!el) return;
    el.classList.remove('done'); el.classList.add('failed');
    el.innerHTML = '<span class="mini-dot"></span>' + escapeHTML(text);
}
function isSuspended(rec) {
    if (!rec) return false;
    if (rec.suspended === true) return true;
    if (rec.is_suspended === true) return true;
    if (rec.is_active === false) return true;
    if (rec.active === false) return true;
    const s = safeLower(rec.status);
    return s === 'suspended' || s === 'disabled' || s === 'blocked';
}
function isPendingApproval(type, rec) {
    if (!rec) return false;
    if (isSuspended(rec)) return false;
    if (type === 'agents' || type === 'businesses') {
        if (rec.approved === false) return true;
        if (rec.is_approved === false) return true;
        const s = safeLower(rec.status);
        if (s === 'pending' || s === 'pending approval' || s === 'awaiting approval') return true;
    }
    if (type === 'clients') {
        if (rec.approved === false) return true;
        if (safeLower(rec.status) === 'pending') return true;
    }
    return false;
}
function pick(obj, keys, fallback = '') {
    if (!obj || typeof obj !== 'object') return fallback;
    for (let i = 0; i < keys.length; i++) {
        const v = obj[keys[i]];
        if (v !== undefined && v !== null && v !== '') return v;
    }
    return fallback;
}
function normalizeType(t) {
    const s = safeLower(t).trim();
    const map = {
        agent: 'agent', agents: 'agent', 'agent-application': 'agent',
        business: 'business', businesses: 'business', shop: 'business', store: 'business',
        product: 'product', products: 'product', item: 'product', goods: 'product',
        service: 'service', services: 'service',
        client: 'client', clients: 'client', customer: 'client'
    };
    return map[s] || s;
}

/* ---------- 7. SUSPEND / RESTORE / DELETE ---------- */
async function writeSuspendedFlag(table, id, suspend) {
    const attempts = [
        { col: 'suspended', val: !!suspend }, { col: 'is_suspended', val: !!suspend },
        { col: 'is_active', val: !suspend }, { col: 'active', val: !suspend },
        { col: 'status', val: suspend ? 'suspended' : 'active' }
    ];
    let lastErr = null;
    for (const a of attempts) {
        try {
            const { error } = await sb.from(table).update({ [a.col]: a.val }).eq('id', id);
            if (!error) return a.col;
            lastErr = error;
        } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('No supported suspend column on ' + table);
}
async function writeSuspensionMeta(table, id, reasonKey, reasonLabel, notes) {
    const payload = {
        suspension_reason: reasonKey, suspension_label: reasonLabel,
        suspension_notes: notes || null, suspended_at: new Date().toISOString(), suspended_by: 'admin'
    };
    try {
        const { error } = await sb.from(table).update(payload).eq('id', id);
        if (!error) return true;
        const { error: e2 } = await sb.from(table).update({ suspension_reason: reasonKey }).eq('id', id);
        return !e2;
    } catch (e) { return false; }
}
async function clearSuspensionMeta(table, id) {
    try {
        const { error } = await sb.from(table).update({
            suspension_reason: null, suspension_label: null, suspension_notes: null,
            suspended_at: null, suspended_by: null
        }).eq('id', id);
        if (!error) return true;
    } catch (e) { }
    try {
        const { error } = await sb.from(table).update({ suspension_reason: null }).eq('id', id);
        return !error;
    } catch (e) { return false; }
}
function applySuspendedLocally(rec, suspend, meta = {}) {
    if (!rec) return;
    rec.suspended = !!suspend;
    if (suspend) {
        if (rec.status && rec.status !== 'suspended') rec._prevStatus = rec.status;
        rec.status = 'suspended';
        if (meta.reasonKey) {
            rec.suspension_reason = meta.reasonKey;
            rec.suspension_label = meta.reasonLabel;
            rec.suspension_notes = meta.notes || null;
            rec.suspended_at = new Date().toISOString();
            rec.suspended_by = 'admin';
        }
    } else {
        if (rec._prevStatus) { rec.status = rec._prevStatus; delete rec._prevStatus; }
        else if (rec.status === 'suspended') rec.status = 'active';
        delete rec.suspension_reason; delete rec.suspension_label; delete rec.suspension_notes;
        delete rec.suspended_at; delete rec.suspended_by;
    }
}
function getAccountList(type) {
    return { agents: State.agents, businesses: State.businesses, clients: State.clients, users: State.users }[type] || [];
}
function setAccountList(type, arr) {
    if (type === 'agents') State.agents = arr;
    else if (type === 'businesses') State.businesses = arr;
    else if (type === 'clients') State.clients = arr;
    else if (type === 'users') State.users = arr;
}
function renderAccountList(type) {
    if (type === 'agents') renderAgents(val('searchAgents'));
    else if (type === 'businesses') { renderBusinesses(val('searchBusinesses')); renderEditBiz(val('searchEditBiz')); }
    else if (type === 'clients') renderClients(val('searchClients'));
    else if (type === 'users') renderUsers(val('searchUsers'));
}
function accountTitle(rec, type) {
    if (!rec) return '—';
    if (type === 'agents' || type === 'agent') return rec.business_name || rec.businessName || rec.owner_name || 'Agent';
    if (type === 'businesses' || type === 'business') return rec.name || rec.business_name || 'Business';
    if (type === 'clients' || type === 'client') return rec.name || rec.full_name || 'Client';
    if (type === 'users' || type === 'user') return rec.full_name || rec.name || rec.username || rec.email || rec.phone || 'User';
    return '—';
}

const SuspendReasonCtx = { type: null, id: null, selectedKey: null };

function openSuspendReasonModal(type, id) {
    const meta = ACCOUNT_TABLES[type] || { label: 'Account', emoji: '📋' };
    const rec = getAccountList(type).find(r => String(r.id) === String(id));
    if (!rec) { showToast('❌ Account not found', 'error'); return; }
    const title = accountTitle(rec, type);
    SuspendReasonCtx.type = type; SuspendReasonCtx.id = id; SuspendReasonCtx.selectedKey = null;
    $('reasonTitle').innerHTML = `⏸️ Suspend ${meta.emoji} ${escapeHTML(meta.label)}`;
    $('reasonSubtitle').innerHTML = `You are about to suspend <strong>${escapeHTML(title)}</strong>.<br>Select the violation reason and add any notes.`;
    $('reasonNote').value = '';
    $('reasonGrid').innerHTML = VIOLATION_REASONS.map(r => `
        <label class="reason-option" data-key="${r.key}">
            <input type="radio" name="suspReason" value="${r.key}" />
            <span class="reason-opt-icon">${r.icon}</span>
            <div class="reason-opt-body">
                <div class="reason-opt-title">${escapeHTML(r.label)}</div>
                <div class="reason-opt-desc">${escapeHTML(r.desc)}</div>
            </div>
        </label>
    `).join('');
    $('reasonGrid').querySelectorAll('.reason-option').forEach(opt => {
        opt.addEventListener('click', () => {
            $('reasonGrid').querySelectorAll('.reason-option').forEach(o => o.classList.remove('selected'));
            opt.classList.add('selected');
            SuspendReasonCtx.selectedKey = opt.dataset.key;
            $('confirmReason').disabled = false;
        });
    });
    $('confirmReason').disabled = true;
    $('reasonModal').classList.add('open');
}
function closeReasonModal() {
    $('reasonModal').classList.remove('open');
    SuspendReasonCtx.type = null; SuspendReasonCtx.id = null; SuspendReasonCtx.selectedKey = null;
}
async function confirmSuspendFromModal() {
    const { type, id, selectedKey } = SuspendReasonCtx;
    if (!type || !id || !selectedKey) return;
    const reason = getReason(selectedKey);
    const notes = ($('reasonNote').value || '').trim();
    const meta = ACCOUNT_TABLES[type];
    const rec = getAccountList(type).find(r => String(r.id) === String(id));
    const title = accountTitle(rec, type);
    closeReasonModal();
    if (!rec) { showToast('❌ Account no longer available', 'error'); return; }
    if (!sb) { showToast('❌ Supabase not configured', 'error'); return; }
    const snapshot = Object.assign({}, rec);
    applySuspendedLocally(rec, true, { reasonKey: selectedKey, reasonLabel: reason.label, notes });
    renderAccountList(type); updateKPIs();
    try {
        await writeSuspendedFlag(meta.table, id, true);
        await writeSuspensionMeta(meta.table, id, selectedKey, reason.label, notes);
        showToast(`${reason.icon} ${meta.label} suspended (${reason.label}): ${title}`, 'warn', 4200);
        touchLastUpdated();
    } catch (e) {
        logError('confirmSuspend', e);
        Object.keys(rec).forEach(k => { if (!(k in snapshot)) delete rec[k]; });
        Object.assign(rec, snapshot);
        renderAccountList(type); updateKPIs();
        showToast('❌ Could not suspend: ' + (e.message || 'unknown error'), 'error', 4600);
    }
}
async function toggleSuspend(type, id, suspend) {
    if (!sb) { showToast('❌ Supabase not configured', 'error'); return; }
    const rec = getAccountList(type).find(r => String(r.id) === String(id));
    if (!rec) { showToast('❌ Account not found', 'error'); return; }
    const meta = ACCOUNT_TABLES[type];
    const title = accountTitle(rec, type);
    if (suspend) { openSuspendReasonModal(type, id); return; }
    if (!confirm(`▶️ RESTORE ${meta.label.toUpperCase()}?\n\n"${title}"\n\nThis account will become active again.`)) return;
    const snapshot = Object.assign({}, rec);
    applySuspendedLocally(rec, false);
    renderAccountList(type); updateKPIs();
    try {
        await writeSuspendedFlag(meta.table, id, false);
        await clearSuspensionMeta(meta.table, id);
        showToast(`▶️ Restored: ${title}`, 'success', 3200);
        touchLastUpdated();
    } catch (e) {
        logError('toggleSuspend-restore', e);
        Object.keys(rec).forEach(k => { if (!(k in snapshot)) delete rec[k]; });
        Object.assign(rec, snapshot);
        renderAccountList(type); updateKPIs();
        showToast('❌ Could not restore: ' + (e.message || 'unknown error'), 'error', 4600);
    }
}

/* ---------- 8. APPROVE ACCOUNT ---------- */
async function approveAccount(type, id) {
    if (!sb) { showToast('❌ Supabase not configured', 'error'); return; }
    const meta = ACCOUNT_TABLES[type];
    if (!meta) { showToast('❌ Unknown account type', 'error'); return; }
    const rec = getAccountList(type).find(r => String(r.id) === String(id));
    if (!rec) { showToast('❌ Account not found', 'error'); return; }
    const title = accountTitle(rec, type);
    let patch = { approved: true, is_approved: true, is_active: true, active: true, status: 'active' };
    let lastErr = null;
    for (let i = 0; i < 12; i++) {
        try {
            const { error } = await sb.from(meta.table).update(patch).eq('id', id);
            if (!error) {
                Object.assign(rec, patch);
                renderAccountList(type); updateKPIs();
                showToast(`✅ Approved ${meta.label}: ${title}`, 'success', 3200);
                touchLastUpdated();
                return;
            }
            lastErr = error;
            const msg = String(error.message || '');
            const colMatch = msg.match(/column\s+"?([a-z_0-9]+)"?\s+of\s+relation/i) ||
                             msg.match(/could\s+not\s+find\s+the\s+'?([a-z_0-9]+)'?\s+column/i) ||
                             msg.match(/column\s+"?([a-z_0-9]+)"?\s+does\s+not\s+exist/i);
            if (colMatch && colMatch[1] && Object.prototype.hasOwnProperty.call(patch, colMatch[1])) {
                delete patch[colMatch[1]];
                if (!Object.keys(patch).length) { lastErr = new Error('No supported approval column found'); break; }
                continue;
            }
            break;
        } catch (e) { lastErr = e; break; }
    }
    logError('approveAccount', lastErr);
    let msg = lastErr?.message || 'unknown error';
    if (lastErr?.code === '42501') msg = 'RLS blocked the update.';
    showToast('❌ Approve failed: ' + msg, 'error', 6500);
}

/* ---------- 9. PENDING ITEMS ---------- */
async function approvePendingItem(id) {
    if (!sb) { showToast('❌ Supabase not configured', 'error'); return; }
    const item = State.pendingItems.find(p => String(p.id) === String(id));
    if (!item) { showToast('❌ Pending item not found', 'error'); return; }
    const type = normalizeType(item.type);
    const data = asObj(item.data);

    try {
        if (type === 'agent' || type === 'business' || type === 'client') {
            const table = { agent: 'agents', business: 'businesses', client: 'clients' }[type];
            const row = Object.assign({}, data);

            const mappings = {
                businessName: 'name', ownerName: 'owner_name',
                mobileMoney: 'mobile_money', businessType: 'type',
                isAgent: 'is_agent', countryCode: 'country_code',
                contactPhone: 'contact', streetAddress: 'address',
                bizName: 'name', bizContact: 'contact',
                bizMobileMoney: 'mobile_money', bizType: 'type',
                bizIcon: 'icon', bizCity: 'city', bizCountry: 'country',
                bizAddress: 'address', bizWebsite: 'website'
            };
            for (const [camel, snake] of Object.entries(mappings)) {
                if (row[camel] !== undefined) {
                    if (row[snake] === undefined) row[snake] = row[camel];
                    delete row[camel];
                }
            }

            row.status = 'active';
            if (row.approved === undefined) row.approved = true;
            if (row.is_active === undefined) row.is_active = true;
            if (row.approved_at === undefined) row.approved_at = new Date().toISOString();

            if (type === 'business' && !Array.isArray(row.goods)) {
                row.goods = Array.isArray(data.goods) ? data.goods : [];
            }

            await robustInsert(table, row);

            if (type === 'business' && Array.isArray(data.products) && data.products.length) {
                const merged = (Array.isArray(row.goods) ? row.goods : []).concat(data.products);
                try {
                    await sb.from('businesses').update({ goods: merged }).eq('name', row.name);
                } catch (e) { console.warn('merge products failed:', e.message); }
            }

            // ✅ Auto-assign local agent if the pending data has one
            if (type === 'business') {
                const bizName = row.name || row.business_name;
                const laId = data.local_agent_id || data.agent_id || null;
                if (laId) {
                    const { data: agentRow } = await sb.from('agents').select('id').eq('id', laId).limit(1);
                    if (agentRow && agentRow[0]) {
                        await sb.from('businesses').update({ local_agent_id: laId, agent_id: laId }).ilike('name', bizName);
                    }
                } else {
                    const moneyPhone = row.mobile_money || row.contact;
                    if (moneyPhone) {
                        const { data: agentRow } = await sb.from('agents').select('id').eq('mobile_money', moneyPhone).limit(1);
                        if (agentRow && agentRow[0]) {
                            await sb.from('businesses').update({ local_agent_id: agentRow[0].id, agent_id: agentRow[0].id }).ilike('name', bizName);
                        }
                    }
                }
            }

            try {
                await sb.from('pending_items').update({ status: 'approved', reviewed_at: new Date().toISOString() }).eq('id', id);
            } catch (e) { console.warn('pending_items update failed:', e.message); }
            item.status = 'approved';

            if (type === 'agent')    { State.agents     = await fetchAgents();     renderAgents(val('searchAgents')); }
            if (type === 'business') { State.businesses = await fetchBusinesses(); renderBusinesses(val('searchBusinesses')); renderEditBiz(val('searchEditBiz')); }
            if (type === 'client')   { State.clients    = await fetchClients();    renderClients(val('searchClients')); }
        }
        else if (type === 'product' || type === 'service') {
            const bizRef = data.business_name || data.businessName || data.biz_name || data.business || data.business_id;
            if (!bizRef) throw new Error('Product missing business reference');

            let bizRow = null;
            if (typeof bizRef === 'number' || /^\d+$/.test(String(bizRef))) {
                const { data: rows } = await sb.from('businesses').select('*').eq('id', bizRef).limit(1);
                bizRow = rows && rows[0];
            }
            if (!bizRow) {
                const { data: rows } = await sb.from('businesses').select('*').ilike('name', bizRef).limit(1);
                bizRow = rows && rows[0];
            }
            if (!bizRow) throw new Error('Parent business not found: ' + bizRef);

            const goods = Array.isArray(bizRow.goods) ? bizRow.goods.slice() : [];
            goods.push({
                name: data.name || data.product_name || data.title || '(unnamed)',
                price: data.price || 0,
                category: data.category || type,
                kind: type,
                quality: data.quality || 'Standard',
                icon: data.icon || '📦',
                image: data.image || null,
                quantity: data.quantity || 1
            });

            const { error: upErr } = await sb.from('businesses').update({ goods }).eq('id', bizRow.id);
            if (upErr) throw upErr;

            await sb.from('pending_items').update({ status: 'approved', reviewed_at: new Date().toISOString() }).eq('id', id);
            item.status = 'approved';
            State.businesses = await fetchBusinesses();
            renderBusinesses(val('searchBusinesses'));
            renderEditBiz(val('searchEditBiz'));
        }

        renderPending(val('searchPending'));
        updateKPIs(); touchLastUpdated();
        showToast(`✅ Approved — now live in Quick Pay`, 'success', 3200);
    } catch (e) {
        logError('approvePendingItem', e);
        let msg = e?.message || 'unknown error';
        if (e?.code === '42501') msg = 'RLS denied INSERT/UPDATE — check table policies.';
        if (e?.code === '23502') msg = `NOT NULL violation: ${e.details || msg}`;
        showToast('❌ Approve failed: ' + msg, 'error', 7000);
    }
}
async function rejectPendingItem(id) {
    if (!sb) return;
    if (!confirm('Reject this pending item?')) return;
    try {
        await sb.from('pending_items').update({ status: 'rejected', reviewed_at: new Date().toISOString() }).eq('id', id);
        const p = State.pendingItems.find(x => String(x.id) === String(id));
        if (p) p.status = 'rejected';
        renderPending(val('searchPending'));
        updateKPIs();
        showToast('❌ Rejected', 'warn', 2600);
    } catch (e) { showToast('❌ Reject failed: ' + e.message, 'error', 4000); }
}

/* ---------- 10. DELETE ---------- */
async function deleteAccount(type, id) {
    if (!sb) { showToast('❌ Supabase not configured', 'error'); return; }
    const rec = getAccountList(type).find(r => String(r.id) === String(id));
    if (!rec) { showToast('❌ Account not found', 'error'); return; }
    const meta = ACCOUNT_TABLES[type];
    const title = accountTitle(rec, type);
    const cascadeSteps = [];
    const cascadeMsgParts = [];
    if (type === 'agents') {
        cascadeSteps.push({ table: 'agent_clients', column: 'agent_id', value: id });
        cascadeSteps.push({ table: 'clients',       column: 'agent_id', value: id });
        cascadeSteps.push({ table: 'businesses',    column: 'agent_id', value: id });
        cascadeMsgParts.push('their client-queue rows', 'their live clients', 'their businesses (and their products)');
    } else if (type === 'businesses') {
        cascadeSteps.push({ table: 'products', column: 'business_id', value: id });
        cascadeMsgParts.push('their products / services');
    } else if (type === 'clients') {
        if (rec.phone) cascadeSteps.push({ table: 'agent_clients', column: 'phone', value: rec.phone });
        else if (rec.name || rec.full_name) cascadeSteps.push({ table: 'agent_clients', column: 'name', value: rec.name || rec.full_name, mode: 'ilike' });
        cascadeMsgParts.push('any matching agent-queue row');
    } else if (type === 'users') {
        if (rec.phone) cascadeSteps.push({ table: 'clients', column: 'phone', value: rec.phone });
        if (rec.email) cascadeSteps.push({ table: 'clients', column: 'email', value: rec.email });
        cascadeMsgParts.push('any matching client rows');
    }
    let msg = `🗑️ DELETE ${meta.label.toUpperCase()} PERMANENTLY?\n\n"${title}"\n\n`;
    if (cascadeMsgParts.length) msg += `This will also remove:\n• ${cascadeMsgParts.join('\n• ')}\n\n`;
    msg += `Cannot be undone.`;
    if (!confirm(msg)) return;
    if (!confirm(`Are you absolutely sure?\n\nFinal confirmation for: ${title}`)) return;
    const container = type === 'agents' ? $('listAgents') : type === 'businesses' ? $('listBusinesses') : type === 'clients' ? $('listClients') : $('listUsers');
    let rowEl = null;
    if (container) { rowEl = container.querySelector(`[data-row-id="${safeId(id)}"]`); if (rowEl) rowEl.classList.add('deleting'); }
    const listBefore = getAccountList(type).slice();
    setAccountList(type, listBefore.filter(r => String(r.id) !== String(id)));
    renderAccountList(type); updateKPIs();
    try {
        for (const step of cascadeSteps) {
            if (!step.value) continue;
            try {
                let q = sb.from(step.table).delete();
                q = step.mode === 'ilike' ? q.ilike(step.column, step.value) : q.eq(step.column, step.value);
                const { error } = await q;
                if (error) console.warn(`⚠️ cascade ${step.table}.${step.column} failed:`, error.message);
            } catch (e) { console.warn(`⚠️ cascade ${step.table} threw:`, e); }
        }
        const { error } = await sb.from(meta.table).delete().eq('id', id);
        if (error) throw error;
        showToast(`🗑️ ${meta.label} deleted: ${title}`, 'success', 3600);
        touchLastUpdated();
    } catch (e) {
        logError('deleteAccount', e);
        setAccountList(type, listBefore); renderAccountList(type); updateKPIs();
        if (rowEl) rowEl.classList.remove('deleting');
        showToast('❌ Delete failed: ' + (e.message || 'unknown error'), 'error', 5000);
    }
}
async function deleteRecord(table, id, label) {
    if (!sb) { showToast('❌ Supabase not configured', 'error'); return; }
    if (!confirm(`🗑️ DELETE ${label} PERMANENTLY?\n\nCannot be undone.`)) return;
    try {
        const { error } = await sb.from(table).delete().eq('id', id);
        if (error) throw error;
        if (table === 'complaints') { State.complaints = State.complaints.filter(c => String(c.id) !== String(id)); renderComplaints(val('searchComplaints')); }
        else if (table === 'chat_messages') { State.chat = (State.chat || []).filter(c => String(c.id) !== String(id)); renderChat(); }
        else if (table === 'transactions') { State.transactions = State.transactions.filter(t => String(t.id) !== String(id)); renderTransactions(val('searchTx')); }
        else if (table === 'paybacks') { State.paybacks = State.paybacks.filter(p => String(p.id) !== String(id)); renderPaybacks(val('searchPaybacks')); }
        updateKPIs();
        showToast(`🗑️ ${label} deleted`, 'success', 3000);
        touchLastUpdated();
    } catch (e) { logError('deleteRecord:' + table, e); showToast('❌ Delete failed: ' + (e.message || 'unknown error'), 'error', 4800); }
}
async function deleteAgentClient(id) {
    if (!sb) { showToast('❌ Supabase not configured', 'error'); return; }
    const c = State.agentClients.find(x => String(x.id) === String(id));
    if (!c) { showToast('❌ Client not found', 'error'); return; }
    const name = c.name || '(no name)';
    if (!confirm(`🗑️ DELETE CLIENT PERMANENTLY?\n\n"${name}" · ${c.phone || 'no phone'}\n\nCannot be undone.`)) return;
    try {
        const { error: e1 } = await sb.from('agent_clients').delete().eq('id', id);
        if (e1) console.warn('⚠️ queue delete failed:', e1.message);
        if (c.phone) { try { await sb.from('clients').delete().eq('phone', c.phone); } catch (e) { } }
        if (c.name) { try { await sb.from('clients').delete().ilike('name', c.name); } catch (e) { } }
        State.agentClients = State.agentClients.filter(x => String(x.id) !== String(id));
        renderAgentClients(val('searchAgentClients'));
        State.clients = await fetchClients(); renderClients(val('searchClients'));
        updateKPIs();
        showToast(`🗑️ Client removed: ${name}`, 'success', 3400);
        touchLastUpdated();
    } catch (e) { logError('deleteAgentClient', e); showToast('❌ Delete failed: ' + (e.message || 'unknown error'), 'error', 4800); }
}

/* ---------- 11. FETCHERS ---------- */
async function fetchTransactions() {
    TX_LAST_ERROR = null;
    if (!sb) { TX_LAST_ERROR = 'Supabase not configured'; return []; }
    const projection = 'id, tx_id, provider_tx_id, transfer_code, sender_name, sender_phone, agent_name, agent_phone, client_name, client_phone, amount, charge, gst, total, currency, mode, status, created_at';
    try {
        const { data, error } = await withTimeout(sb.from('transactions').select(projection).order('created_at', { ascending: false }).limit(100), 5000, 'transactions');
        if (error) throw error;
        return data || [];
    } catch (e) { logError('fetchTransactions(projected)', e); }
    try {
        const { data, error } = await withTimeout(sb.from('transactions').select('*').limit(100), 4500, 'tx-fallback');
        if (error) throw error;
        return (data || []).slice().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    } catch (e) { logError('fetchTransactions(wildcard)', e); TX_LAST_ERROR = e.message || 'query failed'; return []; }
}
async function fetchAgents() {
    if (!sb) return [];
    try {
        const { data, error } = await withTimeout(sb.from('agents').select('*').order('created_at', { ascending: false }).limit(500), 6000, 'agents');
        if (!error && Array.isArray(data) && data.length > 0) return data;
    } catch (e) { }
    try {
        const { data, error } = await withTimeout(sb.from('agents').select('*').limit(500), 6000, 'agents-fallback');
        if (error) throw error;
        return data || [];
    } catch (e2) { console.warn('fetchAgents failed:', e2?.message); return []; }
}
async function fetchComplaints() {
    if (!sb) return [];
    try { const { data, error } = await withTimeout(sb.from('complaints').select('*').order('created_at', { ascending: false }).limit(500), 6000, 'complaints'); if (error) throw error; return data || []; } catch (e) { return []; }
}
async function fetchPaybacks() {
    if (!sb) return [];
    try { const { data, error } = await withTimeout(sb.from('paybacks').select('*').order('created_at', { ascending: false }).limit(500), 6000, 'paybacks'); if (error) throw error; return data || []; } catch (e) { return []; }
}
async function fetchSubscribers() {
    if (!sb) return [];
    try { const { data, error } = await withTimeout(sb.from('subscribers').select('*').order('subscribed_at', { ascending: false }).limit(500), 6000, 'subs'); if (error) throw error; return data || []; } catch (e) { return []; }
}
async function fetchChat() {
    if (!sb) return null;
    try {
        const { data, error } = await withTimeout(sb.from('chat_messages').select('*').order('created_at', { ascending: true }).limit(500), 6000, 'chat');
        if (!error && Array.isArray(data)) return data;
    } catch (e) { console.warn('fetchChat (ordered) failed:', e && e.message); }
    try {
        const { data, error } = await withTimeout(sb.from('chat_messages').select('*').limit(500), 6000, 'chat-fallback');
        if (!error && Array.isArray(data)) return data.slice().sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
    } catch (e2) { console.warn('fetchChat (fallback) failed:', e2 && e2.message); }
    return null;
}
async function fetchPendingItems() {
    if (!sb) return [];
    try { const { data, error } = await withTimeout(sb.from('pending_items').select('*').order('submitted_at', { ascending: false }).limit(500), 6000, 'pending'); if (error) throw error; return data || []; } catch (e) { return []; }
}
async function fetchAgentClients() {
    if (!sb) return [];
    try { const { data, error } = await withTimeout(sb.from('agent_clients').select('*').order('created_at', { ascending: false }).limit(500), 6000, 'agent_clients'); if (error) throw error; return data || []; } catch (e) { return []; }
}
async function safeFetch(table, orderCol = 'created_at', limit = 500) {
    if (!sb) return [];
    try {
        let q = sb.from(table).select('*');
        if (orderCol) q = q.order(orderCol, { ascending: false });
        if (limit) q = q.limit(limit);
        const { data, error } = await withTimeout(q, 6000, table);
        if (error) throw error;
        return data || [];
    } catch (e) {
        try {
            const { data, error } = await withTimeout(sb.from(table).select('*').limit(limit || 500), 6000, table + '-fb');
            if (error) throw error;
            return data || [];
        } catch (e2) { return []; }
    }
}
const fetchBusinesses = () => safeFetch('businesses');
const fetchClients    = () => safeFetch('clients');

const USER_SOURCES = ['users', 'profiles', 'app_users', 'registrations', 'customers', 'accounts', 'user_profiles', 'members'];
let USER_RESOLVED_SOURCE = null;

async function fetchUsers() {
    if (!sb) return [];
    async function attempt(table, ms) {
        try {
            const { data, error } = await withTimeout(sb.from(table).select('*').limit(2000), ms, table + '-fetch');
            if (error) return { ok: false, error, data: null };
            if (!Array.isArray(data)) return { ok: false, error: new Error('not an array'), data: null };
            return { ok: true, error: null, data };
        } catch (e) { return { ok: false, error: e, data: null }; }
    }
    if (USER_RESOLVED_SOURCE) {
        const r = await attempt(USER_RESOLVED_SOURCE, 10000);
        if (r.ok) { setUserSourceInfo(USER_RESOLVED_SOURCE, r.data.length); return r.data; }
        if (r.error && /timed out/i.test(String(r.error.message || ''))) {
            setUserSourceInfo(USER_RESOLVED_SOURCE + ' (slow)', '—');
            return [];
        }
        USER_RESOLVED_SOURCE = null;
    }
    let emptyCandidate = null;
    for (const table of ['users'].concat(USER_SOURCES.filter(t => t !== 'users'))) {
        const isUsers = table === 'users';
        const r = await attempt(table, isUsers ? 12000 : 6000);
        if (r.ok && r.data.length > 0) { USER_RESOLVED_SOURCE = table; setUserSourceInfo(table, r.data.length); return r.data; }
        if (r.ok && r.data.length === 0) { if (!emptyCandidate) emptyCandidate = table; continue; }
        const msg = String(r.error?.message || '');
        if (/does not exist/i.test(msg)) continue;
        if (/timed out/i.test(msg) && isUsers) { USER_RESOLVED_SOURCE = 'users'; setUserSourceInfo('users (slow)', '—'); return []; }
    }
    if (emptyCandidate) { USER_RESOLVED_SOURCE = emptyCandidate; setUserSourceInfo(emptyCandidate, 0); return []; }
    { const r = await attempt('all_registered_users', 8000); if (r.ok) { USER_RESOLVED_SOURCE = 'all_registered_users'; setUserSourceInfo('all_registered_users', r.data.length); return r.data; } }
    try {
        const { data, error } = await withTimeout(sb.rpc('list_registered_users'), 8000, 'rpc');
        if (!error && Array.isArray(data)) { setUserSourceInfo('RPC:list_registered_users', data.length); return data; }
    } catch (e) { }
    setUserSourceInfo('unresolved', 0);
    return [];
}
function setUserSourceInfo(source, count) {
    const el = $('userSourceInfo'); if (!el) return;
    el.style.display = 'inline-flex';
    el.textContent = `🔎 Source: ${source} · ${count} row(s)`;
}

/* ---------- 12. SHARED ROW ACTIONS ---------- */
function accountActionButtons(type, rec) {
    const id = safeId(rec.id);
    const suspended = isSuspended(rec);
    const pending = isPendingApproval(type, rec);
    return `
        ${pending ? `<button class="btn-mini green" onclick="approveAccount('${type}','${id}')">✅ Approve</button>` : ''}
        <button class="btn-mini purple" onclick="openDirectChat('${type}','${id}')">💬 Chat</button>
        <button class="btn-mini blue" onclick="showAccountDetail('${type}','${id}')">👁️ View</button>
        ${suspended
            ? `<button class="btn-mini green" onclick="toggleSuspend('${type}','${id}',false)">▶️ Restore</button>`
            : `<button class="btn-mini orange" onclick="toggleSuspend('${type}','${id}',true)">⏸️ Suspend</button>`}
        <button class="btn-mini red" data-del="${id}" onclick="deleteAccount('${type}','${id}')">🗑️ Delete</button>
    `;
}
function suspendedBadge(rec) {
    if (!isSuspended(rec)) return '';
    if (rec.suspension_label) {
        const reason = getReason(rec.suspension_reason);
        return `<span class="badge red" title="${escapeHTML(rec.suspension_notes || reason.desc)}">⏸ ${escapeHTML(reason.icon)} ${escapeHTML(rec.suspension_label)}</span>`;
    }
    return `<span class="badge red">⏸ Suspended</span>`;
}

/* ---------- 13. RENDERERS ---------- */
function renderTransactions(filter = '') {
    const wrap = $('listTx'); if (!wrap) return;
    const q = safeLower(filter);
    let items = Array.isArray(State.transactions) ? State.transactions : [];
    if (q) items = items.filter(t =>
        safeLower(t.tx_id).includes(q) || safeLower(t.sender_name).includes(q) ||
        safeLower(t.sender_phone).includes(q) || safeLower(t.agent_name).includes(q) ||
        safeLower(t.provider_tx_id).includes(q));
    if (!items.length) {
        if (TX_LAST_ERROR) {
            wrap.innerHTML = `<div class="empty-state"><div class="em-icon">⚠️</div>Could not load.<br><span style="font-size:0.72rem;color:#bdc3c7;">${escapeHTML(TX_LAST_ERROR)}</span><br><br><button class="btn-mini blue" id="retryTxInline">🔄 Try again</button></div>`;
            on('retryTxInline', 'click', () => { const b = $('refreshTx'); if (b) b.click(); });
            setTxLoadFailed('Failed');
        } else {
            wrap.innerHTML = `<div class="empty-state"><div class="em-icon">💳</div>No transactions${q ? ' for "'+escapeHTML(filter)+'"' : ''}.</div>`;
            setTxLoadStatus('Empty', true);
        }
        return;
    }
    wrap.innerHTML = items.map(t => {
        const mode = safeLower(t.mode).includes('int') ? 'blue' : 'green';
        const tid = safeId(t.id);
        return `<div class="list-row" data-row-id="${tid}">
            <div class="row-avatar">${escapeHTML(String(t.currency || 'SLL').substring(0,3))}</div>
            <div class="row-main">
                <div class="row-title">${escapeHTML(t.tx_id || 'TX')}</div>
                <div class="row-sub">👤 ${escapeHTML(t.sender_name || '—')} (${escapeHTML(t.sender_phone || '—')}) → 🏪 ${escapeHTML(t.agent_name || '—')}</div>
                <div class="row-sub" style="margin-top:3px;">
                    <span class="badge ${mode}">${escapeHTML(t.mode || 'Local')}</span>
                    <span class="badge blue">${escapeHTML(t.currency || '—')}</span>
                    <span class="badge gray">${shortDate(t.created_at)}</span>
                </div>
            </div>
            <div class="row-amount">${escapeHTML(t.currency || '')} ${fmtMoney(t.total)}</div>
            <div class="row-actions">
                <button class="btn-mini blue" onclick="showTxDetail('${tid}')">👁️ View</button>
                <button class="btn-mini red" onclick="deleteRecord('transactions','${tid}','Transaction ${escapeHTML(t.tx_id || '')}')">🗑️ Delete</button>
            </div>
        </div>`;
    }).join('');
    setTxLoadStatus(`${items.length} loaded`, true);
}

function renderAgents(filter = '') {
    const wrap = $('listAgents'); if (!wrap) return;
    const q = safeLower(filter);
    const statusF = val('agentStatusFilter') || 'all';
    let items = Array.isArray(State.agents) ? State.agents : [];
    if (statusF === 'active') items = items.filter(a => !isSuspended(a));
    else if (statusF === 'suspended') items = items.filter(a => isSuspended(a));
    if (q) items = items.filter(a =>
        safeLower(a.business_name || a.businessName).includes(q) ||
        safeLower(a.owner_name).includes(q) || safeLower(a.city).includes(q) ||
        safeLower(a.country_code).includes(q) || safeLower(a.mobile_money).includes(q));
    if (!items.length) { wrap.innerHTML = `<div class="empty-state"><div class="em-icon">🏢</div>No agents.</div>`; return; }
    wrap.innerHTML = items.map(a => {
        const suspended = isSuspended(a);
        const name = a.business_name || a.businessName || 'Agent';
        const initials = String(name).substring(0,2).toUpperCase();
        return `<div class="list-row ${suspended ? 'suspended' : ''}" data-row-id="${safeId(a.id)}">
            <div class="row-avatar ${suspended ? 'susp' : ''}">${escapeHTML(initials)}</div>
            <div class="row-main">
                <div class="row-title">${escapeHTML(name)}</div>
                <div class="row-sub">👤 ${escapeHTML(a.owner_name || '—')} · 📍 ${escapeHTML(a.city || '—')} · ${escapeHTML(a.country_code || '—')}</div>
                <div class="row-sub" style="margin-top:3px;">
                    ${suspendedBadge(a)}
                    <span class="badge ${a.approved ? 'green' : 'orange'}">${a.approved ? '✓ Approved' : '⏳ Pending'}</span>
                    <span class="badge blue">💳 ${fmtMoney(a.collateral_limit || a.collateral_amount)}</span>
                </div>
            </div>
            <div class="row-actions">${accountActionButtons('agents', a)}</div>
        </div>`;
    }).join('');
}

function renderBusinesses(filter = '') {
    const wrap = $('listBusinesses'); if (!wrap) return;
    const q = safeLower(filter);
    const statusF = val('businessStatusFilter') || 'all';
    let items = Array.isArray(State.businesses) ? State.businesses : [];
    if (statusF === 'active') items = items.filter(b => !isSuspended(b));
    else if (statusF === 'suspended') items = items.filter(b => isSuspended(b));
    if (q) items = items.filter(b =>
        safeLower(b.name || b.business_name).includes(q) || safeLower(b.contact).includes(q) ||
        safeLower(b.city).includes(q) || safeLower(b.type).includes(q));
    if (!items.length) { wrap.innerHTML = `<div class="empty-state"><div class="em-icon">🏪</div>No businesses.</div>`; return; }
    wrap.innerHTML = items.map(b => {
        const suspended = isSuspended(b);
        const pending = isPendingApproval('businesses', b);
        const goodsCount = Array.isArray(b.goods) ? b.goods.length : 0;
        return `<div class="list-row ${suspended ? 'suspended' : ''}" data-row-id="${safeId(b.id)}">
            <div class="row-avatar ${suspended ? 'susp' : ''}" style="${suspended ? '' : 'background:#fef4e6;color:#c97e2a;'}">${escapeHTML(b.icon || b.emoji || '🏪')}</div>
            <div class="row-main">
                <div class="row-title">${escapeHTML(b.name || b.business_name || '—')}</div>
                <div class="row-sub">📞 ${escapeHTML(b.contact || '—')} · 💳 ${escapeHTML(b.mobile_money || '—')}</div>
                <div class="row-sub" style="margin-top:3px;">
                    ${suspendedBadge(b)}
                    ${pending ? '<span class="badge orange">⏳ Pending</span>' : ''}
                    <span class="badge blue">🏷️ ${escapeHTML(b.type || b.business_type || 'Other')}</span>
                    <span class="badge gray">📍 ${escapeHTML(b.city || '—')}</span>
                    <span class="badge purple">📦 ${goodsCount} item${goodsCount === 1 ? '' : 's'}</span>
                </div>
            </div>
            <div class="row-actions">
                <button class="btn-mini purple" onclick="openEditBiz('${safeId(b.id)}')">✏️ Edit Biz</button>
                ${accountActionButtons('businesses', b)}
            </div>
        </div>`;
    }).join('');
}

function renderEditBiz(filter = '') {
    const wrap = $('listEditBiz'); if (!wrap) return;
    const q = safeLower(filter);
    const countryF = val('editBizCountryFilter') || 'all';
    let items = Array.isArray(State.businesses) ? State.businesses : [];
    if (countryF !== 'all') items = items.filter(b => safeLower(b.country) === safeLower(countryF));
    if (q) items = items.filter(b =>
        safeLower(b.name || b.business_name).includes(q) || safeLower(b.contact).includes(q) ||
        safeLower(b.mobile_money).includes(q) || safeLower(b.city).includes(q) ||
        safeLower(b.country).includes(q) || safeLower(b.type).includes(q) || safeLower(b.pin).includes(q));
    const info = $('editBizCountInfo');
    if (info) info.innerHTML = `🏪 <strong>${items.length}</strong> of <strong>${(State.businesses || []).length}</strong> business(es)`;
    if (!items.length) { wrap.innerHTML = `<div class="empty-state"><div class="em-icon">✏️</div>No businesses match.</div>`; return; }
    wrap.innerHTML = items.map(b => {
        const suspended = isSuspended(b);
        const goodsCount = (Array.isArray(b.goods) ? b.goods.length : 0);
        const hasPin = !!b.pin;
        return `<div class="list-row ${suspended ? 'suspended' : ''}" data-row-id="${safeId(b.id)}">
            <div class="row-avatar ${suspended ? 'susp' : ''}" style="${suspended ? '' : 'background:#fef4e6;color:#c97e2a;'}">${escapeHTML(b.icon || '🏪')}</div>
            <div class="row-main">
                <div class="row-title">${escapeHTML(b.name || b.business_name || '—')}</div>
                <div class="row-sub">📞 ${escapeHTML(b.contact || '—')} · 💳 ${escapeHTML(b.mobile_money || '—')}</div>
                <div class="row-sub" style="margin-top:3px;">
                    ${suspended ? '<span class="badge red">⏸ Suspended</span>' : '<span class="badge green">✅ Active</span>'}
                    <span class="badge blue">🏷️ ${escapeHTML(b.type || b.business_type || 'Other')}</span>
                    <span class="badge gray">📍 ${escapeHTML(b.city || '—')}</span>
                    <span class="badge ${hasPin ? 'green' : 'orange'}">🔐 ${hasPin ? 'PIN set' : 'No PIN'}</span>
                    <span class="badge purple">📦 ${goodsCount} item${goodsCount === 1 ? '' : 's'}</span>
                </div>
            </div>
            <div class="row-actions">
                <button class="btn-mini purple" onclick="openEditBiz('${safeId(b.id)}')">✏️ Edit Biz</button>
                <button class="btn-mini blue" onclick="showAccountDetail('businesses','${safeId(b.id)}')">👁️ View</button>
            </div>
        </div>`;
    }).join('');
}

function renderClients(filter = '') {
    const wrap = $('listClients'); if (!wrap) return;
    const q = safeLower(filter);
    const statusF = val('clientStatusFilter') || 'all';
    let items = Array.isArray(State.clients) ? State.clients : [];
    if (statusF === 'active') items = items.filter(c => !isSuspended(c));
    else if (statusF === 'suspended') items = items.filter(c => isSuspended(c));
    if (q) items = items.filter(c =>
        safeLower(c.name || c.full_name).includes(q) ||
        safeLower(c.phone).includes(q) || safeLower(c.city).includes(q));
    if (!items.length) { wrap.innerHTML = `<div class="empty-state"><div class="em-icon">👥</div>No clients.</div>`; return; }
    wrap.innerHTML = items.map(c => {
        const suspended = isSuspended(c);
        const displayName = c.name || c.full_name || '—';
        return `<div class="list-row ${suspended ? 'suspended' : ''}" data-row-id="${safeId(c.id)}">
            <div class="row-avatar ${suspended ? 'susp' : ''}">👤</div>
            <div class="row-main">
                <div class="row-title">${escapeHTML(displayName)}</div>
                <div class="row-sub">📱 ${escapeHTML(c.phone || '—')} · 📍 ${escapeHTML(c.city || '—')}</div>
                <div class="row-sub" style="margin-top:3px;">
                    ${suspendedBadge(c)}
                    ${c.agent_id ? `<span class="badge blue">Agent: ${escapeHTML(String(c.agent_id).substring(0,12))}</span>` : `<span class="badge purple">Direct</span>`}
                    <span class="badge gray">${shortDate(c.created_at)}</span>
                </div>
            </div>
            <div class="row-actions">${accountActionButtons('clients', c)}</div>
        </div>`;
    }).join('');
}

function renderUsers(filter = '') {
    const wrap = $('listUsers'); if (!wrap) return;
    const q = safeLower(filter);
    const statusF = val('userStatusFilter') || 'all';
    const roleF   = val('userRoleFilter') || 'all';
    let items = Array.isArray(State.users) ? State.users : [];
    if (statusF === 'active') items = items.filter(u => !isSuspended(u));
    else if (statusF === 'suspended') items = items.filter(u => isSuspended(u));
    if (roleF !== 'all') items = items.filter(u => safeLower(u.role || 'user') === roleF);
    if (q) items = items.filter(u => {
        const name = safeLower(u.full_name || u.name || u.username);
        return name.includes(q) || safeLower(u.email).includes(q) ||
            safeLower(u.phone).includes(q) || safeLower(u.country).includes(q) ||
            safeLower(u.role).includes(q);
    });
    const info = $('userCounts');
    if (info) {
        const total = (State.users || []).length;
        const suspended = (State.users || []).filter(isSuspended).length;
        info.innerHTML = `👥 <strong>${total}</strong> total · ✅ <strong>${total - suspended}</strong> active · ⏸️ <strong>${suspended}</strong> suspended`;
    }
    if (!items.length) {
        wrap.innerHTML = `<div class="empty-state"><div class="em-icon">🧑</div>No users${q ? ' for "'+escapeHTML(filter)+'"' : ''}.<br><span style="font-size:0.75rem; color:#bdc3c7;">Try 🩺 Diagnose Users in the top bar.</span></div>`;
        return;
    }
    wrap.innerHTML = items.map(u => {
        const suspended = isSuspended(u);
        const name = u.full_name || u.name || u.username || u.email || '—';
        const initials = String(name).substring(0,2).toUpperCase();
        return `<div class="list-row ${suspended ? 'suspended' : ''}" data-row-id="${safeId(u.id)}">
            <div class="row-avatar ${suspended ? 'susp' : ''}">${escapeHTML(initials)}</div>
            <div class="row-main">
                <div class="row-title">${escapeHTML(name)}</div>
                <div class="row-sub">${u.email ? `📧 ${escapeHTML(u.email)}` : ''}${u.phone ? ` · 📱 ${escapeHTML(u.phone)}` : ''}</div>
                <div class="row-sub" style="margin-top:3px;">
                    ${suspendedBadge(u)}
                    ${u.role ? `<span class="badge purple">${escapeHTML(u.role)}</span>` : `<span class="badge purple">user</span>`}
                    ${u.country ? `<span class="badge gray">🌍 ${escapeHTML(u.country)}</span>` : ''}
                    <span class="badge gray">${shortDate(u.created_at)}</span>
                </div>
            </div>
            <div class="row-actions">${accountActionButtons('users', u)}</div>
        </div>`;
    }).join('');
}

function renderComplaints(filter = '') {
    const wrap = $('listComplaints'); if (!wrap) return;
    const q = safeLower(filter);
    let items = Array.isArray(State.complaints) ? State.complaints : [];
    if (q) items = items.filter(c => safeLower(c.name).includes(q) || safeLower(c.phone).includes(q) || safeLower(c.category).includes(q));
    if (!items.length) { wrap.innerHTML = `<div class="empty-state"><div class="em-icon">🚨</div>No complaints.</div>`; return; }
    wrap.innerHTML = items.map(c => {
        const status = safeLower(c.status || 'pending');
        const statusClass = status === 'resolved' ? 'green' : (status === 'reviewing' ? 'orange' : 'red');
        const cid = safeId(c.id);
        return `<div class="list-row" data-row-id="${cid}">
            <div class="row-avatar" style="background:#fdeaea; color:#c0392b;">🚨</div>
            <div class="row-main">
                <div class="row-title">${escapeHTML(c.category || 'Complaint')}</div>
                <div class="row-sub">👤 ${escapeHTML(c.name || '—')} · 📱 ${escapeHTML(c.phone || '—')}</div>
                <div class="row-sub" style="margin-top:3px; color:#555;">${escapeHTML(String(c.details || '').substring(0, 120))}${String(c.details||'').length > 120 ? '…' : ''}</div>
                <div class="row-sub" style="margin-top:3px;">
                    <span class="badge ${statusClass}">${status.toUpperCase()}</span>
                    <span class="badge gray">${shortDate(c.created_at)}</span>
                </div>
            </div>
            <div class="row-actions" style="flex-direction:column; gap:4px;">
                <select class="status-select ${status}" onchange="changeComplaintStatus('${cid}', this.value)">
                    <option value="pending" ${status==='pending'?'selected':''}>Pending</option>
                    <option value="reviewing" ${status==='reviewing'?'selected':''}>Reviewing</option>
                    <option value="resolved" ${status==='resolved'?'selected':''}>Resolved</option>
                </select>
                <button class="btn-mini blue" onclick="showComplaintDetail('${cid}')">👁️ View</button>
                <button class="btn-mini red" onclick="deleteRecord('complaints','${cid}','Complaint')">🗑️ Delete</button>
            </div>
        </div>`;
    }).join('');
}

function renderPending(filter = '') {
    const wrap = $('listPending'); if (!wrap) return;
    const q = safeLower(filter);
    const typeFilter = val('pendingTypeFilter') || 'all';
    let items = (Array.isArray(State.pendingItems) ? State.pendingItems : []).slice();
    if (!State.showReviewed) items = items.filter(p => (p.status || 'pending') === 'pending');
    if (typeFilter !== 'all') items = items.filter(p => normalizeType(p.type) === typeFilter);
    if (q) items = items.filter(p => {
        const d = asObj(p.data);
        return safeLower(JSON.stringify(d)).includes(q) || safeLower(p.submitted_by).includes(q) || safeLower(p.country).includes(q);
    });
    const pendingCount = (State.pendingItems || []).filter(p => (p.status || 'pending') === 'pending').length;
    const info = $('pendingCountInfo');
    if (info) info.innerHTML = `⏳ <strong>${pendingCount}</strong> pending · 🗂️ <strong>${(State.pendingItems||[]).length - pendingCount}</strong> reviewed`;
    if (!items.length) { wrap.innerHTML = `<div class="empty-state"><div class="em-icon">✅</div>No approvals.</div>`; return; }
    wrap.innerHTML = items.map(p => {
        const d = asObj(p.data);
        const status = safeLower(p.status || 'pending');
        const statusClass = status === 'approved' ? 'green' : (status === 'rejected' ? 'red' : 'orange');
        const type = normalizeType(p.type);
        const typeIcon = { agent:'🧑‍💼', business:'🏪', product:'📦', service:'🛠️', client:'👥' }[type] || '📄';
        const title = pick(d, ['businessName','business_name','name','title'], '(untitled)');
        const pid = safeId(p.id);
        return `<div class="list-row" data-row-id="${pid}">
            <div class="row-avatar">${typeIcon}</div>
            <div class="row-main">
                <div class="row-title">${escapeHTML(title)}</div>
                <div class="row-sub">Type: ${escapeHTML(type || '—')} · 👤 ${escapeHTML(p.submitted_by || '—')}</div>
                <div class="row-sub" style="margin-top:3px;">
                    <span class="badge ${statusClass}">${status.toUpperCase()}</span>
                    <span class="badge gray">${shortDate(p.submitted_at || p.created_at)}</span>
                </div>
            </div>
            <div class="row-actions">
                ${status === 'pending' ? `
                    <button class="btn-mini green" onclick="approvePendingItem('${pid}')">✅ Approve</button>
                    <button class="btn-mini red" onclick="rejectPendingItem('${pid}')">❌ Reject</button>
                ` : ''}
            </div>
        </div>`;
    }).join('');
}

function renderAgentClients(filter = '') {
    const wrap = $('listAgentClients'); if (!wrap) return;
    const q = safeLower(filter);
    let items = Array.isArray(State.agentClients) ? State.agentClients : [];
    if (q) items = items.filter(c =>
        safeLower(c.name).includes(q) || safeLower(c.phone).includes(q) || safeLower(c.agent_name).includes(q));
    if (!items.length) { wrap.innerHTML = `<div class="empty-state"><div class="em-icon">👥</div>No queued clients.</div>`; return; }
    wrap.innerHTML = items.map(c => {
        const cid = safeId(c.id);
        return `<div class="list-row" data-row-id="${cid}">
            <div class="row-avatar">👤</div>
            <div class="row-main">
                <div class="row-title">${escapeHTML(c.name || '—')}</div>
                <div class="row-sub">📱 ${escapeHTML(c.phone || '—')} · 📍 ${escapeHTML(c.city || '—')}</div>
                <div class="row-sub" style="margin-top:3px;">
                    <span class="badge blue">Agent: ${escapeHTML(c.agent_name || c.agent_id || '—')}</span>
                    <span class="badge gray">${shortDate(c.created_at)}</span>
                </div>
            </div>
            <div class="row-actions">
                <button class="btn-mini red" onclick="deleteAgentClient('${cid}')">🗑️ Delete</button>
            </div>
        </div>`;
    }).join('');
}

function renderPaybacks(filter = '') {
    const wrap = $('listPaybacks'); if (!wrap) return;
    const q = safeLower(filter);
    let items = Array.isArray(State.paybacks) ? State.paybacks : [];
    if (q) items = items.filter(p => safeLower(p.agent_name).includes(q) || safeLower(p.tx_id).includes(q));
    if (!items.length) { wrap.innerHTML = `<div class="empty-state"><div class="em-icon">💰</div>No paybacks.</div>`; return; }
    wrap.innerHTML = items.map(p => {
        const pid = safeId(p.id);
        return `<div class="list-row" data-row-id="${pid}">
            <div class="row-avatar" style="background:#e8f8f0;color:#27ae60;">💰</div>
            <div class="row-main">
                <div class="row-title">${escapeHTML(p.agent_name || '—')}</div>
                <div class="row-sub">TX: ${escapeHTML(p.tx_id || '—')}</div>
                <div class="row-sub" style="margin-top:3px;">
                    <span class="badge ${safeLower(p.status) === 'paid' ? 'green' : 'orange'}">${escapeHTML(p.status || 'pending').toUpperCase()}</span>
                    <span class="badge gray">${shortDate(p.created_at)}</span>
                </div>
            </div>
            <div class="row-amount">${escapeHTML(p.currency || '')} ${fmtMoney(p.amount)}</div>
            <div class="row-actions">
                <button class="btn-mini red" onclick="deleteRecord('paybacks','${pid}','Payback')">🗑️ Delete</button>
            </div>
        </div>`;
    }).join('');
}

function renderSubs(filter = '') {
    const wrap = $('listSubs'); if (!wrap) return;
    const q = safeLower(filter);
    let items = Array.isArray(State.subscribers) ? State.subscribers : [];
    if (q) items = items.filter(s => safeLower(s.email).includes(q));
    if (!items.length) { wrap.innerHTML = `<div class="empty-state"><div class="em-icon">📧</div>No subscribers.</div>`; return; }
    wrap.innerHTML = items.map(s => {
        return `<div class="list-row">
            <div class="row-avatar" style="background:#eef7ff;color:#1c6e8f;">📧</div>
            <div class="row-main">
                <div class="row-title">${escapeHTML(s.email || '—')}</div>
                <div class="row-sub">${shortDate(s.subscribed_at || s.created_at)}</div>
            </div>
        </div>`;
    }).join('');
}

function renderChat() {
    const wrap = $('chatLive'); if (!wrap) return;
    const items = Array.isArray(State.chat) ? State.chat : [];
    const info = $('chatCountInfo');
    if (info) info.textContent = `💬 ${items.length} message${items.length === 1 ? '' : 's'}`;
    if (!items.length) {
        wrap.innerHTML = '<div class="empty-state"><div class="em-icon">💬</div>Waiting for messages…</div>';
        return;
    }
    wrap.innerHTML = items.map(m => {
        const c = _chatCols(m);
        const mid = safeId(c.id);
        return `<div class="chat-bubble">
            <div class="cb-name">${escapeHTML(c.sender)} <span class="cb-time">${shortDate(c.time)}</span></div>
            <div class="cb-msg">${escapeHTML(c.text)}</div>
            <button class="chat-del-btn" onclick="deleteRecord('chat_messages','${mid}','Message')">✕</button>
        </div>`;
    }).join('');
    wrap.scrollTop = wrap.scrollHeight;
}

function updateKPIs() {
    const txCount = State.transactions.length;
    const txConfirmed = State.transactions.filter(t => ['confirmed','completed','success'].includes(safeLower(t.status))).length;
    $('kpiTx').textContent = txCount;
    $('kpiTxSub').textContent = `${txConfirmed} confirmed`;

    const volume = State.transactions.reduce((sum, t) => sum + (parseFloat(t.total) || 0), 0);
    $('kpiVolume').textContent = fmtMoney(volume);

    const agentsApproved = State.agents.filter(a => a.approved).length;
    $('kpiAgents').textContent = State.agents.length;
    $('kpiAgentsSub').textContent = `${agentsApproved} approved`;

    const complaintsPending = State.complaints.filter(c => safeLower(c.status) === 'pending').length;
    $('kpiComplaints').textContent = State.complaints.length;
    $('kpiComplaintsSub').textContent = `${complaintsPending} pending`;

    const paybacksTotal = State.paybacks.reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);
    $('kpiPaybacks').textContent = State.paybacks.length;
    $('kpiPaybacksSub').textContent = `${fmtMoney(paybacksTotal)} total`;

    const pendingCount = State.pendingItems.filter(p => (p.status || 'pending') === 'pending').length;
    $('kpiApprovals').textContent = State.pendingItems.length;
    $('kpiApprovalsSub').textContent = `${pendingCount} pending items`;

    const allAccounts = [...State.agents, ...State.businesses, ...State.clients, ...State.users];
    const suspendedCount = allAccounts.filter(isSuspended).length;
    $('kpiSuspended').textContent = suspendedCount;
    $('kpiSuspendedSub').textContent = `${allAccounts.length} accounts total`;

    $('kpiUsers').textContent = State.users.length;
    $('kpiUsersSub').textContent = `${State.users.length} registered`;
    $('kpiSubs').textContent = State.subscribers.length;

    setBadge('badgeAgents', State.agents.filter(a => isPendingApproval('agents', a)).length);
    setBadge('badgeBusinesses', State.businesses.filter(b => isPendingApproval('businesses', b)).length);
    setBadge('badgeClients', State.clients.filter(c => isPendingApproval('clients', c)).length);
    setBadge('badgeUsers', State.users.filter(u => isSuspended(u)).length);
    setBadge('badgeComplaints', complaintsPending);
    setBadge('badgeApprovals', pendingCount);

    const approveTotal = State.agents.filter(a => isPendingApproval('agents', a)).length +
                        State.businesses.filter(b => isPendingApproval('businesses', b)).length +
                        State.clients.filter(c => isPendingApproval('clients', c)).length +
                        pendingCount;
    $('approveCount').textContent = approveTotal;
    document.getElementById('approveHeaderBtn').classList.toggle('has-activity', approveTotal > 0);
}

/* ---------- 14. DETAIL MODALS ---------- */
function showAccountDetail(type, id) {
    const rec = getAccountList(type).find(r => String(r.id) === String(id));
    if (!rec) { showToast('❌ Account not found', 'error'); return; }
    const meta = ACCOUNT_TABLES[type];
    const title = accountTitle(rec, type);
    $('modalTitle').textContent = `${meta.emoji} ${title}`;
    const fields = Object.entries(rec).filter(([k, v]) => v != null && v !== '' && k !== 'password');
    $('modalBody').innerHTML = fields.map(([k, v]) => {
        const display = typeof v === 'object' ? JSON.stringify(v) : String(v);
        return `<div class="detail-item ${isSuspended(rec) && k === 'suspension_label' ? 'danger' : ''}">
            <div class="di-label">${escapeHTML(k)}</div>
            <div class="di-value">${escapeHTML(display)}</div>
        </div>`;
    }).join('');
    $('modalActions').style.display = 'flex';
    $('modalActions').innerHTML = accountActionButtons(type, rec);
    $('detailModal').classList.add('open');
}

function showTxDetail(id) {
    const t = State.transactions.find(x => String(x.id) === String(id));
    if (!t) return;
    $('modalTitle').textContent = `💳 Transaction ${t.tx_id || ''}`;
    const fields = Object.entries(t).filter(([k, v]) => v != null && v !== '');
    $('modalBody').innerHTML = fields.map(([k, v]) => {
        const display = typeof v === 'object' ? JSON.stringify(v) : String(v);
        return `<div class="detail-item"><div class="di-label">${escapeHTML(k)}</div><div class="di-value">${escapeHTML(display)}</div></div>`;
    }).join('');
    $('modalActions').style.display = 'none';
    $('detailModal').classList.add('open');
}

function showComplaintDetail(id) {
    const c = State.complaints.find(x => String(x.id) === String(id));
    if (!c) return;
    $('modalTitle').textContent = `🚨 ${c.category || 'Complaint'}`;
    const fields = Object.entries(c).filter(([k, v]) => v != null && v !== '');
    $('modalBody').innerHTML = fields.map(([k, v]) => {
        const display = typeof v === 'object' ? JSON.stringify(v) : String(v);
        return `<div class="detail-item ${k === 'details' ? 'full' : ''}"><div class="di-label">${escapeHTML(k)}</div><div class="di-value">${escapeHTML(display)}</div></div>`;
    }).join('');
    $('modalActions').style.display = 'none';
    $('detailModal').classList.add('open');
}

async function changeComplaintStatus(id, status) {
    if (!sb) return;
    try {
        const { error } = await sb.from('complaints').update({ status }).eq('id', id);
        if (error) throw error;
        const c = State.complaints.find(x => String(x.id) === String(id));
        if (c) c.status = status;
        renderComplaints(val('searchComplaints'));
        updateKPIs();
        showToast(`✅ Status → ${status}`, 'success', 2400);
    } catch (e) { showToast('❌ Update failed: ' + e.message, 'error', 4000); }
}

/* ---------- 15. DIRECT CHAT ---------- */
const DIRECT_CHAT_CTX = { type: null, id: null };

async function openDirectChat(type, id) {
    const rec = getAccountList(type).find(r => String(r.id) === String(id));
    if (!rec) { showToast('❌ Account not found', 'error'); return; }
    const meta = ACCOUNT_TABLES[type];
    const title = accountTitle(rec, type);
    DIRECT_CHAT_CTX.type = type; DIRECT_CHAT_CTX.id = id;
    $('directChatTitle').textContent = `💬 Chat with ${title}`;
    $('directChatSubtitle').textContent = `${meta.emoji} ${meta.label} · ${rec.phone || rec.contact || 'no phone'}`;
    $('directChatInput').value = '';
    $('directChatModal').classList.add('open');
    await loadDirectChatMessages();
}

async function loadDirectChatMessages() {
    if (!sb) return;
    const { id } = DIRECT_CHAT_CTX;
    const body = $('directChatBody');
    if (!body) return;
    body.innerHTML = '<div class="empty-state"><div class="em-icon">💬</div>Loading…</div>';
    try {
        let data = null;
        try {
            const r = await sb.from('chat_messages').select('*').eq('recipient_id', id).order('created_at', { ascending: true }).limit(200);
            if (!r.error) data = r.data;
        } catch (_) {}
        if (!data) {
            try {
                const r = await sb.from('chat_messages').select('*').eq('user_id', id).order('created_at', { ascending: true }).limit(200);
                if (!r.error) data = r.data;
            } catch (_) {}
        }
        if (!data || !data.length) {
            body.innerHTML = '<div class="empty-state"><div class="em-icon">💬</div>No messages yet. Start the conversation below.</div>';
            return;
        }
        body.innerHTML = data.map(m => {
            const c = _chatCols(m);
            return `<div class="chat-bubble" style="${c.fromAdmin ? 'align-self:flex-end;background:#eef7ff;border-left-color:#27ae60;' : ''}">
                <div class="cb-name">${escapeHTML(c.sender)} <span class="cb-time">${shortDate(c.time)}</span></div>
                <div class="cb-msg">${escapeHTML(c.text)}</div>
            </div>`;
        }).join('');
        body.scrollTop = body.scrollHeight;
    } catch (e) {
        console.warn('direct chat fetch failed:', e.message);
        body.innerHTML = '<div class="empty-state"><div class="em-icon">⚠️</div>Could not load messages.</div>';
    }
}

async function sendDirectChat() {
    if (!sb) { showToast('❌ Supabase not configured', 'error'); return; }
    const input = $('directChatInput');
    const text = (input.value || '').trim();
    if (!text) return;
    const { type, id } = DIRECT_CHAT_CTX;
    if (!id) return;
    input.value = '';
    try {
        let ok = false;
        const payloads = [
            { recipient_id: id, recipient_type: type, sender: 'Admin', sender_name: 'Admin', message: text, from_admin: true },
            { user_id: id, sender: 'Admin', sender_name: 'Admin', message: text, from_admin: true },
            { recipient_id: id, sender_name: 'Admin', message: text }
        ];
        for (const payload of payloads) {
            try {
                await robustInsert('chat_messages', payload);
                ok = true;
                break;
            } catch (_) {}
        }
        if (!ok) throw new Error('All insert variants failed');
        await loadDirectChatMessages();
    } catch (e) {
        showToast('❌ Send failed: ' + e.message, 'error');
    }
}

/* ---------- 16. EDIT BIZ ---------- */
const EditBizCtx = { businessId: null, products: [] };

function populateCountrySelects() {
    const ebC = $('ebCountry');
    if (ebC && !ebC.options.length) {
        ebC.innerHTML = COUNTRY_LIST.map(c => `<option>${escapeHTML(c)}</option>`).join('');
    }
    const fb = $('editBizCountryFilter');
    if (fb && fb.options.length <= 1) {
        fb.innerHTML = '<option value="all">All Countries</option>' + COUNTRY_LIST.map(c => `<option value="${escapeHTML(c)}">${escapeHTML(c)}</option>`).join('');
    }
}

function renderProductRows() {
    const wrap = $('ebProductsList');
    if (!wrap) return;
    if (!EditBizCtx.products.length) {
        wrap.innerHTML = '<div class="pe-empty">No products yet — click ➕ Add Item</div>';
        return;
    }
    wrap.innerHTML = EditBizCtx.products.map((p, i) => `
        <div class="pe-row" data-pi="${i}">
            <input type="text" placeholder="Product name" value="${escapeHTML(p.name || '')}" oninput="EditBizCtx.products[${i}].name = this.value" />
            <input type="number" placeholder="Price" value="${escapeHTML(p.price || '')}" oninput="EditBizCtx.products[${i}].price = this.value" />
            <input type="text" placeholder="Category" value="${escapeHTML(p.category || '')}" oninput="EditBizCtx.products[${i}].category = this.value" />
            <button class="pe-del" onclick="removeProductRow(${i})">✕</button>
        </div>
    `).join('');
}
function removeProductRow(i) {
    EditBizCtx.products.splice(i, 1);
    renderProductRows();
}
function addProductRow() {
    EditBizCtx.products.push({ name: '', price: '', category: '' });
    renderProductRows();
}

function openEditBiz(id) {
    const b = State.businesses.find(x => String(x.id) === String(id));
    if (!b) { showToast('❌ Business not found', 'error'); return; }
    EditBizCtx.businessId = id;
    EditBizCtx.products = Array.isArray(b.goods) ? JSON.parse(JSON.stringify(b.goods)) : [];
    $('editBizError').style.display = 'none';
    $('ebName').value = b.name || b.business_name || '';
    $('ebContact').value = b.contact || '';
    $('ebMobileMoney').value = b.mobile_money || '';
    $('ebType').value = b.type || b.business_type || 'Other';
    $('ebIcon').value = b.icon || b.emoji || '🏪';
    $('ebCity').value = b.city || '';
    $('ebCountry').value = b.country || 'Sierra Leone';
    $('ebAddress').value = b.address || '';
    $('ebWebsite').value = b.website || '';
    $('ebPin').value = b.pin || '';
    $('ebOwnerName').value = b.owner_name || '';

    // ✅ Populate local agent dropdown
    const laSel = $('ebLocalAgent');
    if (laSel) {
        laSel.innerHTML = '<option value="">— Select local agent —</option>' +
            (State.agents || []).map(a =>
                `<option value="${escapeHTML(a.id)}">${escapeHTML(a.business_name || a.owner_name || 'Agent')} · ${escapeHTML(a.city || '')} · ${escapeHTML(a.mobile_money || '')}</option>`
            ).join('');
        laSel.value = b.local_agent_id || b.agent_id || '';
    }

    renderProductRows();
    $('editBizModalTitle').textContent = `✏️ Edit Business — ${b.name || b.business_name || ''}`;
    $('editBizModal').classList.add('open');
}
function closeEditBiz() { $('editBizModal').classList.remove('open'); }

async function saveEditBiz() {
    if (!sb) { showToast('❌ Supabase not configured', 'error'); return; }
    const id = EditBizCtx.businessId;
    if (!id) { showToast('❌ No business selected', 'error'); return; }
    const name = $('ebName').value.trim();
    const contact = $('ebContact').value.trim();
    const mobileMoney = $('ebMobileMoney').value.trim();
    const city = $('ebCity').value.trim();
    const country = $('ebCountry').value;
    if (!name || !contact || !mobileMoney || !city || !country) {
        showEditBizError('Please fill in all required fields (name, contact, mobile money, city, country).');
        return;
    }
    const payload = {
        name, contact, mobile_money: mobileMoney,
        type: $('ebType').value, icon: $('ebIcon').value || '🏪',
        city, country, address: $('ebAddress').value.trim() || null,
        website: $('ebWebsite').value.trim() || null,
        pin: $('ebPin').value || null,
        owner_name: $('ebOwnerName').value.trim() || null,
        goods: EditBizCtx.products,
        // ✅ Persist the local agent link
        local_agent_id: $('ebLocalAgent')?.value || null,
        agent_id:       $('ebLocalAgent')?.value || null
    };
    const btn = $('ebSave');
    btn.disabled = true; btn.textContent = '⏳ Saving…';
    try {
        const { error } = await sb.from('businesses').update(payload).eq('id', id);
        if (error) throw error;
        const b = State.businesses.find(x => String(x.id) === String(id));
        if (b) Object.assign(b, payload);
        renderBusinesses(val('searchBusinesses'));
        renderEditBiz(val('searchEditBiz'));
        const syncEl = $('syncIndicator');
        if (syncEl) { syncEl.textContent = '✅ Synced ' + new Date().toLocaleTimeString(); syncEl.className = 'sync-indicator ok'; }
        showToast('✅ Business saved', 'success', 3000);
        touchLastUpdated();
        closeEditBiz();
    } catch (e) {
        showEditBizError('Save failed: ' + (e.message || 'unknown error'));
    } finally {
        btn.disabled = false; btn.textContent = '💾 Save Changes';
    }
}
function showEditBizError(msg) {
    const el = $('editBizError');
    if (el) { el.textContent = msg; el.style.display = 'block'; }
}
async function deleteEditBiz() {
    const id = EditBizCtx.businessId;
    if (!id) return;
    closeEditBiz();
    await deleteAccount('businesses', id);
}

/* ---------- 17. CHAT-STYLE BROADCAST ---------- */
let BROADCAST_CTX = { audience: null, selected: false };

function openBroadcastModal() {
    $('broadcastModal').classList.add('open');
    $('broadcastMessage').value = '';
    document.querySelectorAll('input[name="broadcastAud"]').forEach(r => r.checked = false);
    document.querySelectorAll('#broadcastAudienceGrid .reason-option').forEach(o => o.classList.remove('selected'));
    BROADCAST_CTX.audience = null; BROADCAST_CTX.selected = false;
    updateBroadcastRecipientCount();
    $('sendBroadcast').disabled = true;
}
function closeBroadcastModal() { $('broadcastModal').classList.remove('open'); }
function updateBroadcastRecipientCount() {
    const el = $('broadcastRecipientCount');
    if (!el) return;
    if (!BROADCAST_CTX.audience) { el.textContent = '— recipients'; return; }
    const map = { agents: State.agents, users: State.users, businesses: State.businesses, clients: State.clients };
    let count = 0;
    if (BROADCAST_CTX.audience === 'all') count = State.agents.length + State.users.length + State.businesses.length + State.clients.length;
    else count = (map[BROADCAST_CTX.audience] || []).length;
    el.textContent = `${count} recipient${count === 1 ? '' : 's'}`;
}
async function sendChatBroadcast() {
    if (!sb) { showToast('❌ Supabase not configured', 'error'); return; }
    if (!BROADCAST_CTX.audience) return;
    const message = ($('broadcastMessage').value || '').trim();
    if (!message) return;
    const isNotif = $('broadcastAsNotification').checked;
    const btn = $('sendBroadcast');
    btn.disabled = true; btn.textContent = '⏳ Sending…';
    const map = { agents: State.agents, users: State.users, businesses: State.businesses, clients: State.clients };
    let recipients = [];
    if (BROADCAST_CTX.audience === 'all') {
        recipients = [...State.agents, ...State.users, ...State.businesses, ...State.clients];
    } else {
        recipients = map[BROADCAST_CTX.audience] || [];
    }
    let sent = 0;
    for (const r of recipients) {
        try {
            await robustInsert('chat_messages', {
                recipient_id: r.id,
                recipient_type: BROADCAST_CTX.audience === 'all' ? 'all' : BROADCAST_CTX.audience,
                sender: 'Admin',
                sender_name: 'Admin',
                message: isNotif ? '📢 ' + message : message,
                from_admin: true
            });
            sent++;
        } catch (e) { console.warn('broadcast row failed:', e.message); }
    }
    showToast(`📢 Broadcast sent to ${sent} recipient${sent === 1 ? '' : 's'}`, 'success', 3600);
    touchLastUpdated();
    btn.disabled = false; btn.textContent = '📤 Send Broadcast';
    closeBroadcastModal();
}

/* ---------- 18. SMS BROADCAST ---------- */
const SMS_CTX = { audience: null, selected: false };
let SMS_POPUP_TIMEOUT = null;

function getSmsPhone(rec) {
    if (!rec) return '';
    return rec.phone || rec.phone_number || rec.mobile || rec.mobile_money || rec.contact || rec.owner_phone || '';
}
function computeSmsRecipients(audience) {
    const map = { agents: State.agents, users: State.users, businesses: State.businesses, clients: State.clients };
    if (audience === 'all') {
        const total = (State.agents?.length||0) + (State.users?.length||0) + (State.businesses?.length||0) + (State.clients?.length||0);
        const withPhone =
            (State.agents||[]).filter(r=>getSmsPhone(r)).length +
            (State.users||[]).filter(r=>getSmsPhone(r)).length +
            (State.businesses||[]).filter(r=>getSmsPhone(r)).length +
            (State.clients||[]).filter(r=>getSmsPhone(r)).length;
        return {
            count: total, reachable: withPhone,
            breakdown: `🏢 ${State.agents?.length||0} · 🧑 ${State.users?.length||0} · 🏪 ${State.businesses?.length||0} · 👥 ${State.clients?.length||0}`
        };
    }
    const arr = map[audience] || [];
    const withPhone = arr.filter(r => getSmsPhone(r)).length;
    return { count: arr.length, reachable: withPhone, breakdown: `${withPhone} with phone · ${arr.length} total` };
}
function openSmsBroadcast() {
    const m = $('smsBroadcastModal');
    if (!m) return;
    m.classList.add('open');
    $('smsMessage').value = '';
    $('smsRecipientCount').textContent = '—';
    $('smsRecipientSub').textContent = 'Select an audience to see count';
    $('sendSmsBroadcast').disabled = true;
    document.querySelectorAll('input[name="smsAud"]').forEach(r => r.checked = false);
    document.querySelectorAll('#smsAudienceGrid .reason-option').forEach(o => o.classList.remove('selected'));
    SMS_CTX.audience = null; SMS_CTX.selected = false;
    updateSmsPreview('');
    const spp = $('sppTime');
    if (spp) spp.textContent = new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
}
function closeSmsBroadcast() {
    const m = $('smsBroadcastModal');
    if (m) m.classList.remove('open');
}
function updateSmsPreview(text) {
    const body = $('sppNotifBody');
    if (body) body.textContent = text || 'Your message will appear here…';
    const len = text.length;
    const info = $('smsCharInfo');
    if (info) info.textContent = `${len} character${len === 1 ? '' : 's'}`;
    const segs = Math.max(1, Math.ceil(len / 160));
    const segEl = $('smsSegments');
    if (segEl) segEl.textContent = `${segs} SMS`;
    const counter = $('smsCharCounter');
    if (counter) {
        counter.classList.toggle('warn', len > 160 && len <= 480);
        counter.classList.toggle('danger', len > 480);
    }
    const btn = $('sendSmsBroadcast');
    if (btn) btn.disabled = !(SMS_CTX.selected && text.trim().length > 0 && SMS_CTX.audience);
}
async function sendSmsBroadcast() {
    if (!sb) { showToast('❌ Supabase not configured', 'error'); return; }
    const audience = SMS_CTX.audience;
    const message = ($('smsMessage').value || '').trim();
    if (!audience || !message) return;
    const rec = computeSmsRecipients(audience);
    if (!rec.count) { showToast('❌ No recipients in that audience', 'error'); return; }
    const popup = $('smsPopupCheckbox').checked;
    const urgent = $('smsUrgentCheckbox').checked;
    const btn = $('sendSmsBroadcast');
    btn.disabled = true; btn.textContent = '⏳ Sending…';
    const payload = {
        audience, message, recipient_count: rec.count, status: 'queued',
        popup, priority: urgent ? 'urgent' : 'normal',
        sent_at: new Date().toISOString(), sent_by: 'admin'
    };
    try {
        let broadcastId = null;
        try {
            const { data, error } = await sb.from('broadcast_sms').insert(payload).select();
            if (error) throw error;
            broadcastId = data && data[0] && data[0].id;
        } catch (e) {
            console.warn('broadcast_sms insert failed, trying fallback:', e.message);
            for (const t of ['broadcasts', 'sms_messages', 'broadcast_messages', 'notifications']) {
                try {
                    const { error } = await sb.from(t).insert(payload);
                    if (!error) break;
                } catch (_) {}
            }
        }
        try {
            const rows = [];
            const pushRows = (arr, type) => {
                (arr || []).forEach(r => {
                    const phone = getSmsPhone(r);
                    if (phone) rows.push({
                        broadcast_id: broadcastId,
                        recipient_id: r.id,
                        recipient_type: type,
                        recipient_name: accountTitle(r, type + 's'),
                        phone, status: 'pending'
                    });
                });
            };
            if (audience === 'all' || audience === 'agents') pushRows(State.agents, 'agent');
            if (audience === 'all' || audience === 'users') pushRows(State.users, 'user');
            if (audience === 'all' || audience === 'businesses') pushRows(State.businesses, 'business');
            if (audience === 'all' || audience === 'clients') pushRows(State.clients, 'client');
            for (let i = 0; i < rows.length; i += 200) {
                try { await sb.from('sms_deliveries').insert(rows.slice(i, i + 200)); } catch (_) {}
            }
        } catch (e) { console.warn('delivery rows failed:', e); }
        try {
            await sb.functions.invoke('send-sms', {
                body: { broadcast_id: broadcastId, audience, message, popup, urgent, recipient_count: rec.count }
            });
        } catch (e) { console.warn('Edge Function "send-sms" not deployed:', e.message); }
        if (popup) showSmsPopupPreview(message);
        showToast(`📱 SMS queued for ${rec.count} ${audience} (${rec.reachable} with phone)`, 'success', 4000);
        touchLastUpdated();
        closeSmsBroadcast();
    } catch (e) {
        console.error('sendSmsBroadcast', e);
        showToast('❌ SMS send failed: ' + (e.message || 'unknown'), 'error', 5000);
    } finally {
        btn.disabled = false; btn.textContent = '📤 Send SMS';
    }
}
function showSmsPopupPreview(message) {
    const existing = document.querySelector('.sms-float-popup');
    if (existing) existing.remove();
    const div = document.createElement('div');
    div.className = 'sms-float-popup';
    div.innerHTML = `
        <button class="sfp-close" onclick="this.parentElement.remove()">✕</button>
        <div class="sfp-head"><span class="sfp-app-icon">AP</span><span>AfriPay · SMS</span></div>
        <div class="sfp-title">AfriPay Admin</div>
        <div class="sfp-body">${escapeHTML(message)}</div>
    `;
    document.body.appendChild(div);
    clearTimeout(SMS_POPUP_TIMEOUT);
    SMS_POPUP_TIMEOUT = setTimeout(() => div.remove(), 8000);
}

/* ---------- 19. DIAGNOSE + UTILS ---------- */
async function diagnoseUsers() {
    if (!sb) return;
    showToast('🩺 Diagnosing users table…', 'info', 4000);
    const lines = [];
    lines.push('🩺 USER SOURCE DIAGNOSTIC');
    lines.push('-----------------------------');
    const tables = ['users', ...USER_SOURCES];
    for (const t of tables) {
        const start = Date.now();
        try {
            const { data, error } = await withTimeout(sb.from(t).select('*').limit(1), 4000, t);
            const ms = Date.now() - start;
            if (error) {
                lines.push(`${t.padEnd(20)} ❌ ${error.code || ''} ${error.message || ''}`);
            } else {
                const cnt = Array.isArray(data) ? data.length : 0;
                lines.push(`${t.padEnd(20)} ✅ ${ms}ms  ${cnt > 0 ? 'has rows' : 'empty'}`);
            }
        } catch (e) {
            lines.push(`${t.padEnd(20)} ⏱ ${e.message}`);
        }
    }
    lines.push('-----------------------------');
    lines.push(`Resolved source: ${USER_RESOLVED_SOURCE || 'none'}`);
    showDetailModal('🩺 User Source Diagnostic', `<pre class="diag-block">${escapeHTML(lines.join('\n'))}</pre>`);
}
async function diagnoseChat() {
    if (!sb) return;
    const lines = ['🩺 CHAT DIAGNOSTIC', '-----------------------------'];
    try {
        const start = Date.now();
        const { data, error } = await sb.from('chat_messages').select('*').limit(1);
        const ms = Date.now() - start;
        if (error) lines.push(`chat_messages   ❌ ${error.message}`);
        else lines.push(`chat_messages   ✅ ${ms}ms  ${Array.isArray(data) ? data.length : 0} row(s) sampled`);
    } catch (e) { lines.push(`chat_messages   ⏱ ${e.message}`); }
    lines.push(`Realtime connected: ${State.realtimeConnected ? '✅ yes' : '❌ no'}`);
    showDetailModal('🩺 Chat Diagnostic', `<pre class="diag-block">${escapeHTML(lines.join('\n'))}</pre>`);
}
function showUserSource() {
    const el = $('userSourceInfo');
    if (!el) return;
    showToast(`🔎 Source: ${USER_RESOLVED_SOURCE || 'unresolved'}`, 'info', 4000);
}
function showViolationLog() {
    const all = [];
    ['agents', 'businesses', 'clients', 'users'].forEach(t => {
        getAccountList(t).forEach(r => {
            if (isSuspended(r) && r.suspension_label) {
                all.push({ type: t, name: accountTitle(r, t), reason: r.suspension_label, notes: r.suspension_notes, at: r.suspended_at });
            }
        });
    });
    if (!all.length) { showToast('📋 No violations logged', 'info', 3000); return; }
    const body = all.map(v => `
        <div class="susp-history-item">
            <strong>${escapeHTML(v.name)}</strong> · ${escapeHTML(v.reason)}
            ${v.notes ? `<div>${escapeHTML(v.notes)}</div>` : ''}
            <div class="sh-meta">${escapeHTML(v.type)} · ${shortDate(v.at)}</div>
        </div>`).join('');
    showDetailModal('📋 Violation Log', body);
}
function showDetailModal(title, html) {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = `<div class="detail-item full">${html}</div>`;
    $('modalActions').style.display = 'none';
    $('detailModal').classList.add('open');
}

/* ---------- 20. CSV EXPORT ---------- */
function exportCSV(rows, filename) {
    if (!rows || !rows.length) { showToast('⚠️ No data to export', 'warn'); return; }
    const headers = Object.keys(rows[0]);
    const csv = [headers.join(',')].concat(rows.map(r => headers.map(h => {
        const v = r[h] == null ? '' : String(r[h]);
        return v.includes(',') || v.includes('"') || v.includes('\n') ? '"' + v.replace(/"/g, '""') + '"' : v;
    }).join(','))).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(`⬇️ Exported ${rows.length} rows`, 'success', 2400);
}

/* ---------- 21. REALTIME ---------- */
function subscribeRealtime() {
    if (!sb) return;
    try {
        const chatChannel = sb.channel('chat_live')
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, payload => {
                State.chat.push(payload.new);
                if (State.chat.length > 500) State.chat = State.chat.slice(-500);
                renderChat();
            })
            .subscribe(status => {
                State.realtimeConnected = status === 'SUBSCRIBED';
                const el = $('chatRealtimeStatus');
                if (el) el.textContent = status === 'SUBSCRIBED' ? '📡 realtime connected' : '📴 realtime ' + status;
                setConnection(status === 'SUBSCRIBED' ? 'online' : 'offline');
            });
        State.channels.push(chatChannel);

        const bizChannel = sb.channel('admin_businesses_live')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'businesses' }, async () => {
                State.businesses = await fetchBusinesses();
                renderBusinesses(val('searchBusinesses'));
                renderEditBiz(val('searchEditBiz'));
                updateKPIs();
                touchLastUpdated();
            })
            .subscribe();
        State.channels.push(bizChannel);

        const pendingChannel = sb.channel('admin_pending_live')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'pending_items' }, async () => {
                State.pendingItems = await fetchPendingItems();
                renderPending(val('searchPending'));
                updateKPIs();
            })
            .subscribe();
        State.channels.push(pendingChannel);

        const smsChannel = sb.channel('sms_live')
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'broadcast_sms' }, payload => {
                const b = payload.new;
                if (b && b.popup) showSmsPopupPreview(`[${b.audience}] ${b.message}`);
            })
            .subscribe();
        State.channels.push(smsChannel);
    } catch (e) {
        console.warn('realtime subscribe failed:', e.message);
    }
}

/* ---------- 22. LOADERS ---------- */
async function loadAll() {
    setConnection('online');
    try {
        const [tx, agents, businesses, clients, users, complaints, paybacks, subs, chat, pending, agentClients] = await Promise.all([
            fetchTransactions(), fetchAgents(), fetchBusinesses(), fetchClients(), fetchUsers(),
            fetchComplaints(), fetchPaybacks(), fetchSubscribers(), fetchChat(), fetchPendingItems(), fetchAgentClients()
        ]);
        State.transactions = tx || [];
        State.agents = agents || [];
        State.businesses = businesses || [];
        State.clients = clients || [];
        State.users = users || [];
        State.complaints = complaints || [];
        State.paybacks = paybacks || [];
        State.subscribers = subs || [];
        State.chat = chat || [];
        State.pendingItems = pending || [];
        State.agentClients = agentClients || [];

        renderTransactions(val('searchTx'));
        renderAgents(val('searchAgents'));
        renderBusinesses(val('searchBusinesses'));
        renderEditBiz(val('searchEditBiz'));
        renderClients(val('searchClients'));
        renderUsers(val('searchUsers'));
        renderComplaints(val('searchComplaints'));
        renderPending(val('searchPending'));
        renderAgentClients(val('searchAgentClients'));
        renderPaybacks(val('searchPaybacks'));
        renderSubs(val('searchSubs'));
        renderChat();
        updateKPIs();
        touchLastUpdated();
        markBootComplete();
    } catch (e) {
        console.error('loadAll failed:', e);
    }
}
async function refreshAll() {
    showToast('🔄 Refreshing all data…', 'info', 2000);
    await loadAll();
    showToast('✅ All data refreshed', 'success', 2400);
}

/* ---------- 23. TAB SWITCHING ---------- */
function switchTab(tab) {
    State.activeTab = tab;
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === 'panel-' + tab));
}

/* ---------- 24. EVENT WIRING ---------- */
function wireEvents() {
    document.querySelectorAll('.tab-btn').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));

    on('closeModal', 'click', () => $('detailModal').classList.remove('open'));
    on('closeReasonModal', 'click', closeReasonModal);
    on('cancelReason', 'click', closeReasonModal);
    on('confirmReason', 'click', confirmSuspendFromModal);
    on('closeEditBizModal', 'click', closeEditBiz);
    on('ebCancel', 'click', closeEditBiz);
    on('closeDirectChat', 'click', () => $('directChatModal').classList.remove('open'));
    on('closeBroadcast', 'click', closeBroadcastModal);
    on('cancelBroadcast', 'click', closeBroadcastModal);
    on('closeSmsBroadcast', 'click', closeSmsBroadcast);
    on('cancelSmsBroadcast', 'click', closeSmsBroadcast);

    on('globalRefreshBtn', 'click', refreshAll);
    on('diagnoseUsers', 'click', diagnoseUsers);
    on('approveHeaderBtn', 'click', () => switchTab('approvals'));

    const bcMenu = $('headerBroadcastMenu');
    on('headerBroadcastBtn', 'click', e => { e.stopPropagation(); bcMenu.classList.toggle('open'); });
    document.addEventListener('click', e => { if (bcMenu && !bcMenu.contains(e.target) && e.target !== $('headerBroadcastBtn')) bcMenu.classList.remove('open'); });
    document.querySelectorAll('.hbm-item').forEach(item => {
        item.addEventListener('click', () => {
            bcMenu.classList.remove('open');
            openBroadcastModal();
            const aud = item.dataset.aud;
            const radio = document.querySelector(`#broadcastAudienceGrid input[value="${aud}"]`);
            if (radio) { radio.checked = true; radio.closest('.reason-option').classList.add('selected'); BROADCAST_CTX.audience = aud; BROADCAST_CTX.selected = true; updateBroadcastRecipientCount(); $('sendBroadcast').disabled = false; }
        });
    });

    on('headerSmsBtn', 'click', openSmsBroadcast);

    on('refreshTx', 'click', async () => { setTxLoadStatus('Loading…'); State.transactions = await fetchTransactions(); renderTransactions(val('searchTx')); updateKPIs(); touchLastUpdated(); });
    on('refreshAgents', 'click', async () => { State.agents = await fetchAgents(); renderAgents(val('searchAgents')); updateKPIs(); touchLastUpdated(); });
    on('refreshBusinesses', 'click', async () => { State.businesses = await fetchBusinesses(); renderBusinesses(val('searchBusinesses')); renderEditBiz(val('searchEditBiz')); updateKPIs(); touchLastUpdated(); });
    on('refreshEditBiz', 'click', async () => { State.businesses = await fetchBusinesses(); renderEditBiz(val('searchEditBiz')); touchLastUpdated(); });
    on('refreshClients', 'click', async () => { State.clients = await fetchClients(); renderClients(val('searchClients')); updateKPIs(); touchLastUpdated(); });
    on('refreshUsers', 'click', async () => { State.users = await fetchUsers(); renderUsers(val('searchUsers')); updateKPIs(); touchLastUpdated(); });
    on('refreshComplaints', 'click', async () => { State.complaints = await fetchComplaints(); renderComplaints(val('searchComplaints')); updateKPIs(); touchLastUpdated(); });
    on('refreshPending', 'click', async () => { State.pendingItems = await fetchPendingItems(); renderPending(val('searchPending')); updateKPIs(); touchLastUpdated(); });
    on('refreshAgentClients', 'click', async () => { State.agentClients = await fetchAgentClients(); renderAgentClients(val('searchAgentClients')); touchLastUpdated(); });
    on('refreshPaybacks', 'click', async () => { State.paybacks = await fetchPaybacks(); renderPaybacks(val('searchPaybacks')); updateKPIs(); touchLastUpdated(); });
    on('refreshSubs', 'click', async () => { State.subscribers = await fetchSubscribers(); renderSubs(val('searchSubs')); updateKPIs(); touchLastUpdated(); });
    on('refreshChat', 'click', async () => { const c = await fetchChat(); if (c) State.chat = c; renderChat(); touchLastUpdated(); });

    on('searchTx', 'input', e => renderTransactions(e.target.value));
    on('searchAgents', 'input', e => renderAgents(e.target.value));
    on('agentStatusFilter', 'change', () => renderAgents(val('searchAgents')));
    on('searchBusinesses', 'input', e => renderBusinesses(e.target.value));
    on('businessStatusFilter', 'change', () => renderBusinesses(val('searchBusinesses')));
    on('searchEditBiz', 'input', e => renderEditBiz(e.target.value));
    on('editBizCountryFilter', 'change', () => renderEditBiz(val('searchEditBiz')));
    on('searchClients', 'input', e => renderClients(e.target.value));
    on('clientStatusFilter', 'change', () => renderClients(val('searchClients')));
    on('searchUsers', 'input', e => renderUsers(e.target.value));
    on('userStatusFilter', 'change', () => renderUsers(val('searchUsers')));
    on('userRoleFilter', 'change', () => renderUsers(val('searchUsers')));
    on('searchComplaints', 'input', e => renderComplaints(e.target.value));
    on('searchPending', 'input', e => renderPending(e.target.value));
    on('pendingTypeFilter', 'change', () => renderPending(val('searchPending')));
    on('searchAgentClients', 'input', e => renderAgentClients(e.target.value));
    on('searchPaybacks', 'input', e => renderPaybacks(e.target.value));
    on('searchSubs', 'input', e => renderSubs(e.target.value));

    on('toggleReviewed', 'click', () => {
        State.showReviewed = !State.showReviewed;
        $('toggleReviewed').textContent = State.showReviewed ? '🙈 Hide Reviewed' : '👁️ Show Reviewed';
        renderPending(val('searchPending'));
    });

    on('showUserSource', 'click', showUserSource);
    on('showViolationLog', 'click', showViolationLog);

    on('exportTx', 'click', () => exportCSV(State.transactions, 'transactions.csv'));
    on('exportAgents', 'click', () => exportCSV(State.agents, 'agents.csv'));
    on('exportBusinesses', 'click', () => exportCSV(State.businesses, 'businesses.csv'));
    on('exportClients', 'click', () => exportCSV(State.clients, 'clients.csv'));
    on('exportUsers', 'click', () => exportCSV(State.users, 'users.csv'));
    on('exportPaybacks', 'click', () => exportCSV(State.paybacks, 'paybacks.csv'));
    on('exportSubs', 'click', () => exportCSV(State.subscribers, 'subscribers.csv'));

    on('diagnoseChat', 'click', diagnoseChat);
    on('clearChatView', 'click', () => { State.chat = []; renderChat(); });

    on('directChatSend', 'click', sendDirectChat);
    on('directChatInput', 'keydown', e => { if (e.key === 'Enter') { e.preventDefault(); sendDirectChat(); } });

    on('sendBroadcast', 'click', sendChatBroadcast);
    on('broadcastMessage', 'input', e => { $('sendBroadcast').disabled = !(BROADCAST_CTX.audience && e.target.value.trim()); });
    document.querySelectorAll('#broadcastAudienceGrid .reason-option').forEach(opt => {
        opt.addEventListener('click', () => {
            document.querySelectorAll('#broadcastAudienceGrid .reason-option').forEach(o => o.classList.remove('selected'));
            opt.classList.add('selected');
            const radio = opt.querySelector('input[type="radio"]');
            if (radio) radio.checked = true;
            BROADCAST_CTX.audience = opt.dataset.aud;
            BROADCAST_CTX.selected = true;
            updateBroadcastRecipientCount();
            $('sendBroadcast').disabled = !($('broadcastMessage').value.trim());
        });
    });

    document.querySelectorAll('#smsAudienceGrid .reason-option').forEach(opt => {
        opt.addEventListener('click', () => {
            document.querySelectorAll('#smsAudienceGrid .reason-option').forEach(o => o.classList.remove('selected'));
            opt.classList.add('selected');
            const radio = opt.querySelector('input[type="radio"]');
            if (radio) radio.checked = true;
            SMS_CTX.audience = opt.dataset.aud;
            SMS_CTX.selected = true;
            const rec = computeSmsRecipients(SMS_CTX.audience);
            $('smsRecipientCount').textContent = `${rec.count} recipient${rec.count === 1 ? '' : 's'}`;
            $('smsRecipientSub').textContent = rec.breakdown;
            updateSmsPreview($('smsMessage').value);
        });
    });
    on('smsMessage', 'input', e => updateSmsPreview(e.target.value));
    on('sendSmsBroadcast', 'click', sendSmsBroadcast);
    document.querySelectorAll('.sms-toggle input[type="checkbox"]').forEach(cb => {
        cb.addEventListener('change', () => {
            cb.closest('.sms-toggle').classList.toggle('on', cb.checked);
            if (cb.id === 'smsPreviewCheckbox') {
                const phone = $('smsPreviewPhone');
                if (phone) phone.style.display = cb.checked ? 'block' : 'none';
            }
        });
    });

    // ✅ Edit Biz product actions + agent selector
    on('ebAddProduct', 'click', addProductRow);
    on('ebSave', 'click', saveEditBiz);
    on('ebDelete', 'click', deleteEditBiz);
    on('ebReload', 'click', () => location.reload());
}

/* ---------- 25. BOOT ---------- */
(async function boot() {
    try {
        if (!window.supabase || typeof window.supabase.createClient !== 'function') {
            await ensureSupabaseSDK();
        }
        if (window.supabase && typeof window.supabase.createClient === 'function') {
            sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
        } else {
            window.__afripayFlagBoot && window.__afripayFlagBoot('Supabase SDK failed to load', 'Check your internet connection.');
            return;
        }
        populateCountrySelects();
        wireEvents();
        await loadAll();
        subscribeRealtime();
        markBootComplete();
    } catch (e) {
        console.error('boot failed:', e);
        window.__afripayFlagBoot && window.__afripayFlagBoot('Boot failed', e.message || String(e));
    }
})();
