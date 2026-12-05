/* Valor's UI reads Gymdesk's public widget response. This is an undocumented
   widget endpoint, not a promised public API. Validate it and fall back to the
   original calendar if the response changes. Never execute downloaded markup. */
(() => {
  'use strict';
  const ORIGIN = 'https://app.gymdesk.com';
  const GYM = 'AEQWL';
  const ACADEMY = '11060';
  const FORM = 'lNJ4j';
  const REFRESH_MS = 60000;
  const $ = (s, root = document) => root.querySelector(s);
  const all = (s, root = document) => [...root.querySelectorAll(s)];
  const node = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const addDays = (date, n) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dateLabel = (date, opts) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...opts }).format(new Date(date + 'T12:00:00Z'));
  const clock = (minutes) => { const m = minutes % 1440; return `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, '0')} ${m < 720 ? 'am' : 'pm'}`; };
  const category = (title) => /kids/i.test(title) ? 'kids' : /women/i.test(title) ? 'womens' : /open mat/i.test(title) ? 'openmat' : 'adults';
  const isClosed = e => /^closed$/i.test(e.title.trim());
  const positiveFlag = value => value === true || value === 1 || value === '1';
  async function readWeek(date, signal) {
    const url = new URL('/widgets/schedule/getevents', ORIGIN);
    url.search = new URLSearchParams({ id: ACADEMY, date, schedule_id: 'all', _: String(Date.now()) });
    const response = await fetch(url, { credentials: 'omit', signal, cache: 'no-store' });
    if (!response.ok) throw new Error('Schedule unavailable');
    return parseWeek(await response.json());
  }

  function parseWeek(payload) {
    if (!payload || payload.success !== true || typeof payload.header !== 'string' || typeof payload.events !== 'string' || payload.events.length > 1000000) throw new Error('Schedule response changed');
    const parser = new DOMParser();
    const head = parser.parseFromString(payload.header, 'text/html');
    const days = all('.day-header[attr-date]', head).map(el => el.getAttribute('attr-date'));
    if (days.length !== 7 || days.some((d, i) => !iso.test(d) || (i && addDays(days[0], i) !== d))) throw new Error('Schedule dates changed');
    const markup = parser.parseFromString(payload.events, 'text/html');
    const rows = all('.schedule-event[data-event-info]', markup);
    if (!rows.length && markup.querySelector('.schedule-event')) throw new Error('Schedule fields changed');
    const seen = new Set();
    const events = rows.map(el => {
      const data = JSON.parse(el.getAttribute('data-event-info'));
      if (!data || !Number.isFinite(Number(data.id)) || !days.includes(data.date) || !/^\d{2}:\d{2}(?::\d{2})?$/.test(data.start) || typeof data.title !== 'string' || data.title.length > 250 || !Number.isFinite(Number(data.duration)) || Number(data.duration) <= 0 || Number(data.duration) > 1440) throw new Error('Schedule fields changed');
      const [h, m] = data.start.split(':').map(Number);
      if (h > 23 || m > 59) throw new Error('Invalid class time');
      const key = data.date + ':' + data.id;
      if (seen.has(key)) return null;
      seen.add(key);
      return { id: String(data.id), date: data.date, title: data.title, start: h * 60 + m, duration: Number(data.duration), group: (el.getAttribute('attr-program') || '').split(',').includes('130532') ? 'kids' : category(data.title), cancelled: positiveFlag(data.cancelled) || positiveFlag(data.canceled) || el.classList.contains('cancelled') || el.classList.contains('canceled') };
    }).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
    return { days, events };
  }

  function initSchedule(root) {
    root.dataset.nativeStarted = 'true';
    const surface = $('#native-schedule', root);
    const status = $('#native-schedule-status', root);
    const tabs = $('#native-days', root);
    const agenda = $('#native-agenda', root);
    const desktop = matchMedia('(min-width: 1100px)');
    let week, selected = today(), filter = 'all', mode = desktop.matches ? 'week' : 'day', controller;
    let followingToday = true, modeChosen = false, lastStarted = 0, fetching = false;
    try { const saved = sessionStorage.getItem('valor:class-filter'); if (['adults', 'kids', 'womens', 'openmat'].includes(saved)) filter = saved; sessionStorage.removeItem('valor:class-filter'); } catch {}
    const emit = () => { root.dispatchEvent(new CustomEvent('valor:schedule-ready', { detail: { days: week.days, events: week.events.length } })); };
    const renderAgenda = (animate = true) => {
      const selectedTab = $(`#valor-day-${selected}`, tabs);
      const targetDays = mode === 'week' ? week.days.filter(date => week.events.some(e => e.date === date && !isClosed(e)) || !week.events.some(e => e.date === date && isClosed(e))) : [selected];
      const closures = mode === 'week' ? week.days.filter(date => !targetDays.includes(date)) : [];
      all('[role="tab"]', tabs).forEach(t => { t.setAttribute('aria-selected', String(t.dataset.date === selected)); t.tabIndex = t.dataset.date === selected ? 0 : -1; });
      all('[data-native-filter]', root).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.nativeFilter === filter)));
      $('#native-filter-select', root).value = filter;
      all('[data-native-mode]', root).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.nativeMode === mode)));
      tabs.hidden = mode !== 'day';
      agenda.setAttribute('role', mode === 'day' ? 'tabpanel' : 'region');
      if (mode === 'day' && selectedTab) { agenda.setAttribute('aria-labelledby', selectedTab.id); agenda.removeAttribute('aria-label'); }
      else { agenda.removeAttribute('aria-labelledby'); agenda.setAttribute('aria-label', 'Classes for the week'); }
      const content = document.createDocumentFragment();
      const count = week.events.filter(e => !isClosed(e) && !e.cancelled && (filter === 'all' || e.group === filter) && (mode === 'week' || e.date === selected)).length;
      $('#native-summary', root).textContent = `${count} ${count === 1 ? 'class' : 'classes'} ${mode === 'week' ? 'this week' : 'on ' + dateLabel(selected, { weekday: 'long' })}${filter === 'all' ? '' : ' · ' + ({ adults: 'Adults', kids: 'Kids', womens: "Women’s", openmat: 'Open Mat' })[filter]}`;
      targetDays.forEach(date => {
        const block = node('section', 'native-day');
        const heading = node('h2', 'native-day__title', dateLabel(date, { weekday: 'long' }));
        heading.append(node('span', '', dateLabel(date, { month: 'short', day: 'numeric' })));
        block.append(heading);
        if (date === today()) block.dataset.today = 'true';
        const events = week.events.filter(e => e.date === date && !isClosed(e) && (filter === 'all' || e.group === filter));
        if (!events.length) {
          const closed = week.events.some(e => e.date === date && isClosed(e));
          block.append(node('p', 'native-empty', closed ? 'The gym is closed.' : filter === 'all' ? 'No classes scheduled.' : 'No matching classes.'));
        }
        const list = node('ul', 'native-events');
        events.forEach(e => {
          const li = node('li', 'native-event');
          if (e.cancelled) li.dataset.cancelled = 'true';
          const time = node('div', 'native-event__time');
          time.append(node('span', '', clock(e.start)), node('span', 'native-event__end', 'to ' + clock(e.start + e.duration)));
          const start = clock(e.start), end = clock(e.start + e.duration);
          time.append(node('span', 'native-event__range', (start.slice(-2) === end.slice(-2) ? start.replace(/ (am|pm)$/, '') : start) + '–' + end));
          const detail = node('div', 'native-event__detail');
          detail.append(node('h3', 'native-event__title', e.title));
          detail.append(node('p', 'native-event__meta', e.cancelled ? 'Cancelled' : e.group === 'kids' ? 'Kids' : e.group === 'womens' ? "Women's self-defense" : e.group === 'openmat' ? 'Gi and No-Gi' : 'Adults'));
          const format = /no.?gi/i.test(e.title) ? 'No-Gi' : /\bgi\b/i.test(e.title) ? 'Gi' : /conditioning/i.test(e.title) ? 'Fitness' : e.group === 'openmat' ? 'Open Mat' : e.group === 'womens' ? 'Self-Defense' : 'Training';
          li.append(time, detail, node('span', 'native-event__format', format));
          list.append(li);
        });
        block.append(list); content.append(block);
      });
      agenda.replaceChildren(content);
      agenda.dataset.view = mode;
      agenda.style.setProperty('--week-columns', String(Math.max(1, targetDays.length)));
      const closureNote = $('#native-closures', root);
      closureNote.textContent = closures.map(date => `${dateLabel(date, { weekday: 'long', month: 'short', day: 'numeric' })}: closed`).join(' · ');
      closureNote.hidden = !closures.length;
      if (animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) agenda.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.22,1,.36,1)' });
    };
    const renderTabs = () => {
      tabs.replaceChildren(...week.days.map(date => {
        const b = node('button', 'native-day-tab');
        b.type = 'button'; b.id = 'valor-day-' + date; b.dataset.date = date;
        b.setAttribute('role', 'tab'); b.setAttribute('aria-controls', 'native-agenda');
        if (date === today()) b.setAttribute('aria-current', 'date');
        // Name = the visible words first ("Sun 29"), then the month for screen readers (WCAG 2.5.3, label in name).
        b.append(node('span', '', dateLabel(date, { weekday: 'short' })), ' ', node('b', '', String(Number(date.slice(-2)))), node('span', 'sr-only', ' ' + dateLabel(date, { month: 'long' })));
        return b;
      }));
    };
    const fallback = () => {
      surface.hidden = true;
      $('#native-fallback-note', root).hidden = false;
      root.dataset.mode = 'embed';
      window.dispatchEvent(new Event('valor:schedule-embed'));
    };
    async function load(date, background = false) {
      if (controller) controller.abort();
      controller = new AbortController();
      const pending = controller;
      fetching = true;
      lastStarted = Date.now();
      const timeout = setTimeout(() => pending.abort(), 12000);
      if (!background) { status.textContent = 'Loading classes…'; root.setAttribute('aria-busy', 'true'); all('[data-week-shift]', root).forEach(b => { b.disabled = true; }); }
      try {
        const parsed = await readWeek(date, pending.signal);
        if (controller !== pending) return;
        const datesChanged = !week || JSON.stringify(week.days) !== JSON.stringify(parsed.days);
        const changed = !week || JSON.stringify(week.events) !== JSON.stringify(parsed.events) || datesChanged;
        const previousSelection = selected;
        week = parsed;
        selected = week.days.includes(date) ? date : week.days[0];
        $('#native-range', root).textContent = `${dateLabel(week.days[0], { month: 'short', day: 'numeric' })} – ${dateLabel(week.days[6], { month: 'short', day: 'numeric', year: 'numeric' })}`;
        if (datesChanged) renderTabs();
        if (changed || previousSelection !== selected || !background) renderAgenda(false);
        const checked = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }).format(new Date());
        status.textContent = 'From Gymdesk · Checked ' + checked + ' · Pasadena time';
        root.dataset.lastChecked = String(Date.now());
        root.dataset.mode = 'native'; root.dataset.state = 'native'; surface.hidden = false;
        $('#native-fallback-note', root).hidden = true;
        emit();
      } catch (e) { if (controller === pending) fallback(); }
      finally { clearTimeout(timeout); if (controller === pending) { fetching = false; root.removeAttribute('aria-busy'); all('[data-week-shift]', root).forEach(b => { b.disabled = false; }); } }
    }
    tabs.addEventListener('click', e => { const b = e.target.closest('[data-date]'); if (b) { selected = b.dataset.date; followingToday = selected === today(); renderAgenda(); } });
    $('#native-filter-select', root).addEventListener('change', e => { filter = e.target.value; if (week) renderAgenda(); });
    tabs.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault(); const index = week.days.indexOf(selected);
      selected = week.days[e.key === 'Home' ? 0 : e.key === 'End' ? 6 : (index + (e.key === 'ArrowRight' ? 1 : 6)) % 7];
      followingToday = selected === today();
      renderAgenda(); $(`#valor-day-${selected}`, tabs).focus();
    });
    root.addEventListener('click', e => {
      const chip = e.target.closest('[data-native-filter]'); if (chip && week) { filter = chip.dataset.nativeFilter; renderAgenda(); }
      const view = e.target.closest('[data-native-mode]'); if (view && week) { mode = view.dataset.nativeMode; modeChosen = true; renderAgenda(); }
      const shift = e.target.closest('[data-week-shift]'); if (shift && week) { followingToday = shift.dataset.weekShift === 'today'; load(followingToday ? today() : addDays(selected, Number(shift.dataset.weekShift))); }
      const path = e.target.closest('a[data-filter]'); if (path && week) { filter = path.dataset.filter; renderAgenda(); }
    });
    const initial = () => load(today());
    if ('IntersectionObserver' in window) { const observer = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { observer.disconnect(); initial(); } }); observer.observe(root); }
    else initial();
    const refresh = () => { if (document.visibilityState === 'visible' && lastStarted && !fetching && root.getClientRects().length && Date.now() - lastStarted > 1000) load(followingToday ? today() : selected, true); };
    setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('pageshow', e => { if (e.persisted) refresh(); });
    desktop.addEventListener('change', () => { if (!modeChosen && week) { mode = desktop.matches ? 'week' : 'day'; renderAgenda(false); } });
    document.addEventListener('valor:class-filter', e => { if (['adults', 'kids', 'womens', 'openmat'].includes(e.detail)) { filter = e.detail; if (week) renderAgenda(); } });
  }

  function initClassCount(count) {
    let lastStarted = 0;
    async function refresh() {
      if (document.visibilityState !== 'visible' || !count.getClientRects().length || Date.now() - lastStarted < 1000) return;
      lastStarted = Date.now();
      try {
        const week = await readWeek(today(), AbortSignal.timeout(12000));
        count.textContent = String(week.events.filter(e => !isClosed(e) && !e.cancelled).length);
        $('[data-live-class-label]').textContent = 'classes this week';
      } catch { count.textContent = 'Weekly'; $('[data-live-class-label]').textContent = 'classes for every level'; }
    }
    if ('IntersectionObserver' in window) { const observer = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { observer.disconnect(); refresh(); } }); observer.observe(count); } else refresh();
    setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh); window.addEventListener('focus', refresh); window.addEventListener('online', refresh);
  }

  /* Use the actual lead form's public configuration. Build only known controls;
     preserve required fields and hidden identifiers. Signup/waiver/payment stay
     on Gymdesk. This optional inquiry never claims to reserve a class. */
  function initInquiry(details) {
    const holder = $('#native-inquiry', details);
    let loaded = false;
    async function load() {
      if (!details.open || loaded) return;
      loaded = true;
      try {
        const res = await fetch(`${ORIGIN}/widgets/forms/render/ref/${FORM}/gym/${GYM}?_=${Date.now()}`, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(12000) });
        if (!res.ok) throw new Error('Form unavailable');
        const html = await res.text();
        // This JSON object is the publisher's own popup bridge payload. Parse it
        // as data only; no eval, scripts, inline handlers or foreign HTML insertion.
        const match = html.match(/window\.parent\.postMessage\(\['maonrails-popup',([\s\S]*?)\],'\*'\);/);
        if (!match) throw new Error('Form response changed');
        const payload = JSON.parse(match[1]);
        if (payload.has_captcha) throw new Error('Use Gymdesk captcha form');
        const doc = new DOMParser().parseFromString(payload.html, 'text/html');
        const source = $('form', doc);
        if (!source || source.getAttribute('action') !== `${ORIGIN}/contact/form`) throw new Error('Form destination changed');
        const controls = all('input,textarea,select', source);
        const allowed = ['form_id', 'external', 'gym', 'post_submit_redirect_url', 'name', 'dob', 'email', 'phone', 'comment'];
        if (controls.some(c => !allowed.includes(c.name) || c.tagName === 'SELECT' || !['hidden', 'text', 'email', 'tel', 'textarea'].includes(c.type)) || new Set(controls.map(c => c.name)).size !== controls.length || !controls.some(c => c.name === 'name' && c.required) || !controls.some(c => c.name === 'email') || $('input[name="form_id"]', source)?.value !== FORM || $('input[name="gym"]', source)?.value !== GYM) throw new Error('Form fields changed');
        const form = node('form', 'native-form'); form.method = 'post'; form.action = `${ORIGIN}/contact/form`; form.noValidate = true;
        form.append(node('p', 'native-form__intro', 'Send a question to the gym. This does not reserve a class or complete your waiver.'));
        form.append(node('p', 'native-form__required', 'Fields marked * are required.'));
        const fields = node('div', 'native-form__fields');
        const labels = { name: 'Your Name', dob: 'Date of Birth', email: 'Email', phone: 'Phone', comment: 'Your Question' };
        controls.forEach(original => {
          const input = node(original.tagName === 'TEXTAREA' ? 'textarea' : 'input'); input.name = original.name;
          if (original.type === 'hidden') { input.type = 'hidden'; input.value = original.name === 'post_submit_redirect_url' ? '' : original.value; form.append(input); return; }
          const label = node('label', 'native-field'); input.id = 'valor-inquiry-' + original.name;
          label.dataset.field = original.name;
          const caption = node('span', '', labels[original.name] + (original.required ? '' : ' (optional)'));
          if (original.required) { const mark = node('span', 'native-field__required', ' *'); mark.setAttribute('aria-hidden', 'true'); caption.append(mark); }
          label.htmlFor = input.id; label.append(caption);
          input.required = original.required;
          if (original.maxLength > 0) input.maxLength = original.maxLength;
          if (original.tagName === 'TEXTAREA') input.rows = 3;
          else {
            input.type = original.name === 'email' ? 'email' : original.name === 'phone' ? 'tel' : 'text';
            input.autocomplete = { name: 'name', dob: 'bday', email: 'email', phone: 'tel' }[original.name] || 'off';
            if (original.name === 'dob') { input.placeholder = 'MM/DD/YYYY'; input.inputMode = 'numeric'; input.pattern = '(0[1-9]|1[0-2])/(0[1-9]|[12][0-9]|3[01])/[0-9]{4}'; }
          }
          const error = node('span', 'native-field__error'); error.id = input.id + '-error';
          input.setAttribute('aria-describedby', error.id); label.append(input, error); fields.append(label);
          input.addEventListener('input', () => { input.setCustomValidity(''); input.removeAttribute('aria-invalid'); error.textContent = ''; });
          if (original.name === 'dob') input.addEventListener('input', () => {
            const digits = input.value.replace(/\D/g, '').slice(0, 8);
            input.value = digits.slice(0, 2) + (digits.length > 2 ? '/' + digits.slice(2, 4) : '') + (digits.length > 4 ? '/' + digits.slice(4) : '');
          });
        });
        form.append(fields);
        const privacy = node('p', 'native-form__privacy', 'Your details go directly to Valor’s Gymdesk account. ');
        const privacyLink = node('a', '', 'Gymdesk Privacy Policy'); privacyLink.href = 'https://gymdesk.com/privacy'; privacyLink.target = '_blank'; privacyLink.rel = 'noopener'; privacy.append(privacyLink); form.append(privacy);
        const message = node('p', 'native-form__message'); message.setAttribute('role', 'alert');
        const submit = node('button', 'btn btn--primary', 'Send My Question'); submit.type = 'submit';
        const notice = node('p', 'native-form__intro', 'By sending, you agree the gym may call, text or email you about your question. Message and data rates may apply; reply STOP to stop texts.');
        form.append(message, notice, submit);
        form.addEventListener('submit', async e => {
          e.preventDefault();
          if (submit.disabled) return;
          const visibleFields = all('input:not([type="hidden"]),textarea', form);
          message.textContent = '';
          visibleFields.forEach(input => { input.setCustomValidity(''); input.removeAttribute('aria-invalid'); $('#' + input.id + '-error', form).textContent = ''; });
          const birth = visibleFields.find(input => input.name === 'dob');
          if (birth?.value) {
            const [month, day, year] = birth.value.split('/').map(Number);
            const date = new Date(Date.UTC(year, month - 1, day));
            const key = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
            if (!birth.validity.patternMismatch && (year < 1900 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || key > today())) birth.setCustomValidity('Enter a real date of birth in the past.');
          }
          const invalid = visibleFields.filter(input => !input.validity.valid);
          if (invalid.length) {
            invalid.forEach(input => { input.setAttribute('aria-invalid', 'true'); $('#' + input.id + '-error', form).textContent = input.validity.valueMissing ? 'Please fill in this field.' : input.name === 'dob' ? 'Enter a real date of birth as MM/DD/YYYY.' : input.validity.typeMismatch ? 'Enter a valid email address.' : input.validationMessage; });
            message.textContent = 'Please check the highlighted fields.'; invalid[0].focus(); return;
          }
          submit.disabled = true; submit.textContent = 'Sending…'; message.textContent = '';
          form.setAttribute('aria-busy', 'true');
          try {
            const response = await fetch(form.action, { method: 'POST', credentials: 'omit', body: new URLSearchParams(new FormData(form)), signal: AbortSignal.timeout(15000) });
            if (!response.ok) throw new Error('Delivery failed');
            const result = await response.json();
            if (result.success === true) {
              const confirmation = node('div', 'native-form__success'); confirmation.setAttribute('role', 'status'); confirmation.tabIndex = -1;
              confirmation.append(node('h3', 'h3', 'Your Question Is With the Gym.'), node('p', '', 'We’ll get in touch by the next day. To arrange your first class, complete the signup and waiver.'));
              const next = node('a', 'link', 'Complete Free-Class Signup'); next.href = $('#book-go').href; confirmation.append(next);
              holder.replaceChildren(confirmation); holder.dataset.state = 'sent'; confirmation.focus();
              window.dispatchEvent(new CustomEvent('gymdesk:conversion', { detail: { kind: 'form', gym: GYM, form: FORM } }));
            } else {
              if (!result || typeof result !== 'object') throw new Error('Unrecognized response');
              let hasFieldError = false;
              if (result.errors && typeof result.errors === 'object') Object.entries(result.errors).forEach(([name, error]) => {
                const input = all('input,textarea', form).find(c => c.name === name);
                if (!input || input.type === 'hidden') return;
                input.setAttribute('aria-invalid', 'true'); $('#' + input.id + '-error', form).textContent = typeof error === 'string' ? error : Array.isArray(error) ? error.filter(value => typeof value === 'string').join(' ') || 'Please check this field.' : 'Please check this field.'; hasFieldError = true;
              });
              message.textContent = hasFieldError ? 'Please check the highlighted fields.' : 'Your message wasn’t confirmed. Please call (626) 345-5348 before trying again.';
              $('[aria-invalid="true"]', form)?.focus();
            }
          } catch { message.textContent = 'We couldn’t confirm delivery. Please call (626) 345-5348 before trying again.'; }
          finally { submit.disabled = false; submit.textContent = 'Send My Question'; form.removeAttribute('aria-busy'); }
        });
        holder.replaceChildren(form);
        holder.dataset.state = 'ready';
      } catch {
        const fallback = node('div', 'native-form__fallback');
        fallback.append(node('p', '', 'The question form is unavailable right now. You can still reach the gym.'));
        const call = node('a', 'link', 'Call (626) 345-5348'); call.href = 'tel:+16263455348';
        const email = node('a', 'link', 'Email the Gym'); email.href = 'mailto:thevalorjiujitsu@gmail.com';
        const retry = node('button', 'btn btn--secondary', 'Try Loading the Form Again'); retry.type = 'button';
        retry.addEventListener('click', () => { loaded = false; holder.replaceChildren(node('p', 'native-form__intro', 'Loading the gym’s inquiry form…')); load(); });
        fallback.append(call, email, retry); holder.replaceChildren(fallback);
        holder.dataset.state = 'failed';
      }
    }
    details.addEventListener('toggle', load);
    if (location.hash === '#inquiry') details.open = true;
  }
  document.addEventListener('click', e => { const link = e.target.closest('a[data-filter]'); if (link) { try { sessionStorage.setItem('valor:class-filter', link.dataset.filter); } catch {} document.dispatchEvent(new CustomEvent('valor:class-filter', { detail: link.dataset.filter })); } }, true);
  const schedule = $('#sched[data-mode="native"]'); if (schedule) initSchedule(schedule);
  const inquiry = $('#inquiry'); if (inquiry) initInquiry(inquiry);
  const count = $('[data-live-class-count]'); if (count) initClassCount(count);
})();
