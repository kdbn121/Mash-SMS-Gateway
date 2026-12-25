// MASH-SMS-GATEAWAY dashboard. Vanilla JS, no build step. Credit: MASHWOOD CREATIONS
'use strict';
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'medium' }) : '');
  const ago = (iso) => {
    if (!iso) return 'never';
    const s = Math.round((Date.now() - new Date(iso)) / 1000);
    if (s < 60) return `${s}s ago`; if (s < 3600) return `${Math.round(s / 60)}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`; return `${Math.round(s / 86400)}d ago`;
  };
  const pct = (x) => (x === null || x === undefined ? 'n/a' : `${Math.round(x * 1000) / 10}%`);

  const state = { csrf: '', me: null, numbers: [], messages: new Map(), view: 'overview', es: null };

  async function call(method, url, body) {
    const res = await fetch(url, {
      method, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrf },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (res.status === 401 && url !== '/api/auth/login') { showPublic(); throw new Error('Session expired'); }
    if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
    if (json.csrf) state.csrf = json.csrf;
    return json;
  }

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600);
  }

  function busy(form, on) { $$('button', form).forEach((b) => { b.disabled = on; }); }

  function modal(html) { delete $('#modalBody').dataset.num; $('#modalBody').innerHTML = html; $('#modal').showModal(); }
  $('#modalClose').addEventListener('click', () => $('#modal').close());

  // ---------- Auth ----------
  let authMode = 'login';
  function openAuth(mode) {
    authMode = mode;
    const reg = mode === 'register';
    $('#authTitle').textContent = reg ? 'Create your account' : 'Log in';
    $('#authSubmit').textContent = reg ? 'Create account' : 'Log in';
    $('#authSwitch').textContent = reg ? 'Have an account? Log in' : 'Need an account? Register';
    $$('.reg-only').forEach((e) => { e.hidden = !reg; });
    $('#authForm [name=password]').autocomplete = reg ? 'new-password' : 'current-password';
    $('#authError').textContent = '';
    $('#authDialog').showModal();
  }
  $$('[data-open]').forEach((b) => b.addEventListener('click', () => openAuth(b.dataset.open)));
  $('#authSwitch').addEventListener('click', (e) => { e.preventDefault(); openAuth(authMode === 'login' ? 'register' : 'login'); });
  $('#authCancel').addEventListener('click', () => $('#authDialog').close());
  $('#authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = { email: f.get('email'), password: f.get('password') };
    if (authMode === 'register') Object.assign(body, { name: f.get('name'), consent: f.get('consent') === 'on' });
    busy(e.target, true);
    try {
      await call('POST', authMode === 'register' ? '/api/auth/register' : '/api/auth/login', body);
      $('#authDialog').close(); e.target.reset();
      await boot();
    } catch (err) { $('#authError').textContent = err.message; } finally { busy(e.target, false); }
  });
  $('#logout').addEventListener('click', async () => { await call('POST', '/api/auth/logout').catch(() => {}); state.es?.close(); showPublic(); });

  function showPublic() { $('#app').hidden = true; $('#public').hidden = false; document.title = 'MASH-SMS-GATEAWAY | Your SIMs, your SMS gateway'; }

  // ---------- Navigation ----------
  function go(view) {
    state.view = view;
    $$('.side nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    $$('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== view; });
    history.replaceState(null, '', `#${view}`);
    ({ overview: loadOverview, numbers: loadNumbers, messages: loadMessages, keys: loadKeys, settings: loadSettings, admin: loadAdmin }[view] || (() => {}))();
  }
  $$('.side nav button').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));

  // ---------- Live events ----------
  function connectLive() {
    state.es?.close();
    const es = new EventSource('/api/events');
    state.es = es;
    es.addEventListener('ready', () => { $('#liveDot').classList.add('on'); $('#liveText').textContent = 'live'; });
    es.onerror = () => { $('#liveDot').classList.remove('on'); $('#liveText').textContent = 'reconnecting'; };
    const feed = (txt, status) => {
      const li = document.createElement('li');
      li.innerHTML = `<span>${esc(txt)}</span><span class="pill ${esc(status)}">${esc(status)}</span>`;
      $('#feed').prepend(li);
      while ($('#feed').children.length > 60) $('#feed').lastChild.remove();
    };
    const onMsg = (e) => {
      const m = JSON.parse(e.data);
      state.messages.set(m.id, m);
      feed(`${m.direction === 'inbound' ? 'From' : 'To'} ${m.direction === 'inbound' ? m.from : m.to} via ${m.channel}`, m.status);
      if (state.view === 'messages') renderMessages();
    };
    es.addEventListener('message.created', onMsg);
    es.addEventListener('message.status', onMsg);
    es.addEventListener('sms.inbound', (e) => { const m = JSON.parse(e.data); feed(`Inbound from ${m.from}${m.otp ? ` (code detected)` : ''}`, 'received'); if (state.view === 'messages') loadMessages(); });
    es.addEventListener('verification.updated', (e) => { const v = JSON.parse(e.data); feed(`Verification ${v.to}`, v.status); });
    es.addEventListener('number.updated', (e) => {
      const n = JSON.parse(e.data);
      const i = state.numbers.findIndex((x) => x.id === n.id);
      if (i >= 0) state.numbers[i] = n; else state.numbers.push(n);
      if (state.view === 'numbers') renderNumbers();
      if (n.status === 'active' && $('#modal').open && $('#modalBody').dataset.num === n.id) { $('#modal').close(); toast('Number verified and active'); }
    });
    es.addEventListener('number.removed', (e) => { const { id } = JSON.parse(e.data); state.numbers = state.numbers.filter((n) => n.id !== id); if (state.view === 'numbers') renderNumbers(); });
  }

  // ---------- Overview ----------
  async function loadOverview() {
    const a = await call('GET', `/api/analytics?days=${$('#rangeSel').value}`);
    const online = state.numbers.filter((n) => n.online && !n.system).length;
    const k = [
      ['Messages', a.total], ['Delivered', a.delivered], ['Delivery rate', pct(a.delivery_rate)],
      ['Avg delivery', a.avg_delivery_ms ? `${(a.avg_delivery_ms / 1000).toFixed(1)}s` : 'n/a'],
      ['2FA approved', `${a.verification.approved}/${a.verification.total}`], ['SIMs online', online],
    ];
    $('#kpis').innerHTML = k.map(([l, v]) => `<div class="kpi"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`).join('');
    drawChart(a.by_day, Number($('#rangeSel').value));
    $('#perNumber tbody').innerHTML = a.per_number.map((n) => `<tr><td>${esc(n.label || 'Unnamed')} <span class="muted">${esc(n.phone)}</span></td><td>${n.total}</td><td>${n.delivered || 0}</td><td>${n.failed || 0}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No endpoints yet</td></tr>';
  }
  $('#rangeSel').addEventListener('change', loadOverview);

  function drawChart(rows, days) {
    const map = new Map(rows.map((r) => [r.day, r]));
    const data = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
      const r = map.get(d) || {};
      data.push({ d, o: r.outbound || 0, dl: r.delivered || 0, f: r.failed || 0, i: r.inbound || 0 });
    }
    const W = 600; const H = 200; const pad = 24;
    const max = Math.max(1, ...data.map((x) => Math.max(x.o, x.i)));
    const bw = (W - pad * 2) / data.length;
    let bars = '';
    data.forEach((x, idx) => {
      const X = pad + idx * bw;
      const h = (v) => ((H - pad * 2) * v) / max;
      bars += `<rect x="${X + bw * 0.1}" y="${H - pad - h(x.o)}" width="${bw * 0.38}" height="${h(x.o)}" rx="2" class="b-o"><title>${x.d} outbound ${x.o}</title></rect>`;
      bars += `<rect x="${X + bw * 0.1}" y="${H - pad - h(x.dl)}" width="${bw * 0.38}" height="${h(x.dl)}" rx="2" class="b-d"><title>${x.d} delivered ${x.dl}</title></rect>`;
      bars += `<rect x="${X + bw * 0.52}" y="${H - pad - h(x.i)}" width="${bw * 0.38}" height="${h(x.i)}" rx="2" class="b-i"><title>${x.d} inbound ${x.i}</title></rect>`;
      if (x.f) bars += `<circle cx="${X + bw / 2}" cy="${H - pad - h(x.o) - 6}" r="3" class="b-f"><title>${x.d} failed ${x.f}</title></circle>`;
      if (idx % Math.ceil(data.length / 7) === 0) bars += `<text x="${X + bw / 2}" y="${H - 6}" class="b-t" font-size="10" text-anchor="middle">${x.d.slice(5)}</text>`;
    });
    $('#chart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Messages per day"><line x1="${pad}" x2="${W - pad}" y1="${H - pad}" y2="${H - pad}" class="b-l"/><text x="${pad}" y="12" class="b-t" font-size="10">max ${max}</text>${bars}</svg>
      <div class="legend"><span><i class="sw o"></i>Outbound</span><span><i class="sw d"></i>Delivered</span><span><i class="sw i"></i>Inbound</span><span><i class="sw f"></i>Failed</span></div>`;
  }

  // ---------- Numbers ----------
  async function loadNumbers() { state.numbers = (await call('GET', '/api/numbers')).data; renderNumbers(); }

  function renderNumbers() {
    const opts = (cur, self) => '<option value="">No forwarding</option>' + state.numbers.filter((n) => n.id !== self && !n.system)
      .map((n) => `<option value="${esc(n.id)}" ${cur === n.id ? 'selected' : ''}>${esc(n.label || n.phone)}</option>`).join('');
    $('#numberList').innerHTML = state.numbers.map((n) => `
      <article class="card num" data-id="${esc(n.id)}">
        <div class="top"><strong>${esc(n.label || 'Unnamed')}</strong>
          <span class="row"><span class="pill ${esc(n.status)}">${esc(n.status)}</span><span class="pill ${n.online ? 'online' : 'offline'}">${n.online ? 'online' : 'offline'}</span></span></div>
        <div class="phone">${esc(n.phone)} ${n.system ? '' : '<button class="btn ghost sm" data-act="reveal">Show</button>'}</div>
        <div class="meta"><span>${esc(n.channel === 'whatsapp' ? 'WhatsApp Cloud API' : 'SIM gateway')}</span>
          ${n.system ? `<span>System endpoint (${esc(state.me.whatsapp.mode)})</span>` : `<span>Seen ${ago(n.last_seen_at)}</span>${n.battery != null ? `<span>Battery ${n.battery}%</span>` : ''}<span>Limit ${n.daily_limit}/day</span>`}</div>
        ${n.system ? '' : `
        <div class="row">
          <label class="check"><input type="checkbox" data-act="enabled" ${n.enabled ? 'checked' : ''}> Enabled</label>
          <label class="check"><input type="checkbox" data-act="forward_webhook" ${n.forward_webhook ? 'checked' : ''}> Forward inbound to webhook</label>
        </div>
        <label>Forward inbound SMS to<select data-act="forward_to">${opts(n.forward_to_number_id, n.id)}</select></label>
        <div class="row">
          ${n.status === 'pending' ? '<button class="btn sm" data-act="pair">Show pairing code</button>' : ''}
          ${n.status === 'paired' ? '<button class="btn sm" data-act="confirm">Enter ownership code</button>' : ''}
          ${n.status !== 'pending' ? '<button class="btn ghost sm" data-act="pair">Re-pair device</button>' : ''}
          <button class="btn danger sm" data-act="delete">Remove</button>
        </div>`}
      </article>`).join('');
  }

  function showPairing(id, code) {
    modal(`<h2>Pair your phone</h2><p>Open the MASH gateway app on the phone with this SIM and enter:</p><div class="code-big">${esc(code)}</div>
      <p class="hint">Valid for 15 minutes. After pairing, the phone texts itself an ownership code. This window closes automatically when the number is verified.</p>
      <p class="hint">Server URL for the app: <code>${esc(location.origin)}</code></p>`);
    $('#modalBody').dataset.num = id;
  }

  $('#numberList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b || b.tagName === 'INPUT' || b.tagName === 'SELECT') return;
    const id = b.closest('[data-id]').dataset.id;
    try {
      if (b.dataset.act === 'pair') { const r = await call('POST', `/api/numbers/${id}/pairing-code`); showPairing(id, r.pairing_code); loadNumbers(); }
      if (b.dataset.act === 'reveal') { const r = await call('POST', `/api/numbers/${id}/reveal`); b.parentElement.firstChild.textContent = r.phone + ' '; b.remove(); }
      if (b.dataset.act === 'delete' && confirm('Remove this number? Its device will be unpaired and stored data for it deleted.')) { await call('DELETE', `/api/numbers/${id}`); toast('Number removed'); }
      if (b.dataset.act === 'confirm') {
        const code = prompt('Enter the 6 digit ownership code the phone received');
        if (code) { await call('POST', `/api/numbers/${id}/confirm`, { code }); toast('Number verified'); loadNumbers(); }
      }
    } catch (err) { toast(err.message); }
  });
  $('#numberList').addEventListener('change', async (e) => {
    const el = e.target; const id = el.closest('[data-id]')?.dataset.id; if (!id) return;
    const patch = el.dataset.act === 'forward_to' ? { forward_to_number_id: el.value || null } : { [el.dataset.act]: el.checked };
    try { await call('PATCH', `/api/numbers/${id}`, patch); toast('Saved'); } catch (err) { toast(err.message); loadNumbers(); }
  });

  $('#addNumber').addEventListener('submit', async (e) => {
    e.preventDefault(); const f = new FormData(e.target); $('#numError').textContent = ''; busy(e.target, true);
    try {
      const r = await call('POST', '/api/numbers', { phone: f.get('phone'), label: f.get('label'), daily_limit: Number(f.get('daily_limit')) });
      e.target.reset(); await loadNumbers(); showPairing(r.number.id, r.pairing_code);
      if (r.warning) toast(r.warning);
    } catch (err) { $('#numError').textContent = err.message; } finally { busy(e.target, false); }
  });

  // ---------- Messages ----------
  async function loadMessages() {
    const q = new URLSearchParams({ limit: 100 });
    if ($('#msgDir').value) q.set('direction', $('#msgDir').value);
    if ($('#msgStatus').value) q.set('status', $('#msgStatus').value);
    const r = await call('GET', `/api/messages?${q}`);
    state.messages = new Map(r.data.map((m) => [m.id, m]));
    renderMessages();
  }
  function renderMessages() {
    const dir = $('#msgDir').value; const st = $('#msgStatus').value;
    const rows = [...state.messages.values()].filter((m) => (!dir || m.direction === dir) && (!st || m.status === st))
      .sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 200);
    $('#msgTable tbody').innerHTML = rows.map((m) => `<tr data-id="${esc(m.id)}"><td>${fmtTime(m.created_at)}</td><td>${m.direction === 'inbound' ? 'In' : 'Out'}</td>
      <td>${esc(m.direction === 'inbound' ? m.from : m.to)}</td><td>${esc(m.channel)}${m.verification_id ? ' <span class="pill">2FA</span>' : ''}</td>
      <td><span class="pill ${esc(m.status)}">${esc(m.status)}</span></td><td>${m.attempts}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No messages yet</td></tr>';
  }
  $('#msgDir').addEventListener('change', loadMessages); $('#msgStatus').addEventListener('change', loadMessages);
  $('#msgTable').addEventListener('click', async (e) => {
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    const m = await call('GET', `/api/messages/${tr.dataset.id}`);
    modal(`<h2>Message</h2><p><span class="pill ${esc(m.status)}">${esc(m.status)}</span> <code>${esc(m.id)}</code></p>
      <p class="small muted">${esc(m.direction)} | ${esc(m.channel)} | ${esc(m.direction === 'inbound' ? m.from : m.to)}</p>
      ${m.body ? `<pre class="out">${esc(m.body)}</pre>` : '<p class="hint">Body removed by retention policy.</p>'}
      ${m.error ? `<p class="error">${esc(m.error)}</p>` : ''}
      <ul class="events">${m.events.map((ev) => `<li><strong>${esc(ev.status)}</strong> <span class="muted">${fmtTime(ev.at)}</span>${ev.detail ? `<br><span class="small muted">${esc(ev.detail)}</span>` : ''}</li>`).join('')}</ul>`);
  });
  $('#testSend').addEventListener('submit', async (e) => {
    e.preventDefault(); const f = new FormData(e.target); $('#sendError').textContent = ''; busy(e.target, true);
    try { const m = await call('POST', '/api/messages/test', Object.fromEntries(f)); state.messages.set(m.id, m); renderMessages(); toast(`Queued ${m.id}`); }
    catch (err) { $('#sendError').textContent = err.message; } finally { busy(e.target, false); }
  });

  // ---------- Verify playground ----------
  $('#verStart').addEventListener('submit', async (e) => {
    e.preventDefault(); const f = new FormData(e.target); busy(e.target, true);
    try { const v = await call('POST', '/api/verify/test', Object.fromEntries(f)); $('#verOut').textContent = JSON.stringify(v, null, 2); $('#verCheck [name=id]').value = v.id; }
    catch (err) { $('#verOut').textContent = err.message; } finally { busy(e.target, false); }
  });
  $('#verCheck').addEventListener('submit', async (e) => {
    e.preventDefault(); const f = new FormData(e.target); busy(e.target, true);
    try { $('#verCheckOut').textContent = JSON.stringify(await call('POST', '/api/verify/test/check', Object.fromEntries(f)), null, 2); }
    catch (err) { $('#verCheckOut').textContent = err.message; } finally { busy(e.target, false); }
  });

  // ---------- API keys ----------
  async function loadKeys() {
    $('#scopeBoxes').innerHTML = state.me.scopes.map((s) => `<label><input type="checkbox" name="scopes" value="${esc(s)}" checked> ${esc(s)}</label>`).join('');
    const r = await call('GET', '/api/keys');
    $('#keyTable tbody').innerHTML = r.data.map((k) => `<tr><td>${esc(k.name)}</td><td><code>${esc(k.id)}</code></td><td class="small">${esc(k.scopes.join(', '))}${k.ip_allowlist ? `<br><span class="muted">IPs ${esc(k.ip_allowlist)}</span>` : ''}</td>
      <td>${k.revoked ? '<span class="pill failed">revoked</span>' : esc(ago(k.last_used_at && new Date(k.last_used_at).toISOString()))}</td>
      <td>${k.revoked ? '' : `<button class="btn danger sm" data-revoke="${esc(k.id)}">Revoke</button>`}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No keys yet</td></tr>';
  }
  $('#addKey').addEventListener('submit', async (e) => {
    e.preventDefault(); const f = new FormData(e.target); busy(e.target, true);
    try {
      const k = await call('POST', '/api/keys', { name: f.get('name'), scopes: f.getAll('scopes'), ip_allowlist: f.get('ip_allowlist') });
      const box = $('#newKey'); box.hidden = false;
      box.innerHTML = `<strong>Copy your secret now. It will not be shown again.</strong><p>Key ID <code>${esc(k.id)}</code></p><p>Secret <code>${esc(k.secret)}</code></p>
        <p class="small muted">Authorization: Bearer ${esc(k.id)}:${esc(k.secret)}</p><button class="btn sm" id="copyKey">Copy header</button>`;
      $('#copyKey').addEventListener('click', () => navigator.clipboard.writeText(`Bearer ${k.id}:${k.secret}`).then(() => toast('Copied')));
      e.target.reset(); loadKeys();
    } catch (err) { toast(err.message); } finally { busy(e.target, false); }
  });
  $('#keyTable').addEventListener('click', async (e) => {
    const id = e.target.dataset.revoke; if (!id || !confirm('Revoke this key? Requests using it will fail immediately.')) return;
    await call('DELETE', `/api/keys/${id}`); toast('Key revoked'); loadKeys();
  });

  // ---------- Settings ----------
  async function loadSettings() {
    const me = await call('GET', '/api/me'); state.me = me;
    $('#hookForm [name=webhook_url]').value = me.user.webhook_url || '';
    $('#hookSecret').textContent = me.user.webhook_secret;
    const a = await call('GET', '/api/audit');
    $('#auditList').innerHTML = a.data.slice(0, 30).map((x) => `<li><span>${esc(x.action)}</span><span class="muted small">${fmtTime(x.at)}</span></li>`).join('');
  }
  $('#hookForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await call('PATCH', '/api/settings', { webhook_url: new FormData(e.target).get('webhook_url') }); toast('Webhook saved'); } catch (err) { toast(err.message); }
  });
  $('#rotateSecret').addEventListener('click', async () => { if (!confirm('Rotate signing secret? Update your receiver afterwards.')) return; const r = await call('POST', '/api/settings/webhook-secret'); $('#hookSecret').textContent = r.webhook_secret; });
  $('#pwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await call('POST', '/api/settings/password', Object.fromEntries(new FormData(e.target))); toast('Password changed. Please log in again.'); showPublic(); }
    catch (err) { toast(err.message); }
  });
  $('#deleteAcct').addEventListener('click', async () => {
    const pw = prompt('This permanently erases your account, numbers and messages. Enter your password to confirm.');
    if (!pw) return;
    try { await call('POST', '/api/privacy/delete-account', { password: pw }); state.es?.close(); showPublic(); toast('Account deleted'); } catch (err) { toast(err.message); }
  });

  // ---------- Admin ----------
  async function loadAdmin() {
    const r = await call('GET', '/api/admin/users');
    $('#userTable tbody').innerHTML = r.data.map((u) => `<tr><td>${esc(u.email)}</td><td>${esc(u.role)}</td><td>${u.numbers}</td><td>${u.messages}</td><td>${fmtTime(new Date(u.created_at).toISOString())}</td></tr>`).join('');
  }

  // ---------- Boot ----------
  async function boot() {
    try {
      const me = await call('GET', '/api/me');
      state.me = me; state.csrf = me.csrf;
    } catch { showPublic(); return; }
    $('#public').hidden = true; $('#app').hidden = false;
    document.title = 'Dashboard | MASH-SMS-GATEAWAY';
    $('#whoami').textContent = state.me.user.email;
    $$('.admin-only').forEach((e) => { e.hidden = state.me.user.role !== 'admin'; });
    await loadNumbers();
    connectLive();
    const v = location.hash.slice(1);
    go(['overview', 'numbers', 'messages', 'verify', 'keys', 'settings', 'admin'].includes(v) ? v : 'overview');
  }
  boot();
})();
