/* DATING LIVE: ALBA — shared script: themes, cart, forms.
   SETUP: paste your links here when you have them.
   FORM_ENDPOINT: a Formspree (formspree.io) or similar form URL. Every form, comment,
     story and order is sent there by email. Leave empty to test without sending.
   CHECKOUT_URL: optional link to a payment page (e.g. a Stripe Payment Link).
     If empty, an order is sent to FORM_ENDPOINT and you email the customer a payment link. */
var DL_CONFIG = { FORM_ENDPOINT: '', CHECKOUT_URL: '' };

(function () {
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };
  window.DL = { store: store };

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k];
      else if (k.indexOf('on') === 0) n.addEventListener(k.slice(2), attrs[k]);
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }
  DL.el = el;
  var gbp = function (n) { return '£' + n.toLocaleString('en-GB'); };

  /* send any data to the form endpoint */
  DL.send = function (type, data) {
    if (!DL_CONFIG.FORM_ENDPOINT) return Promise.resolve(true);
    var body = Object.assign({ _subject: 'DATING LIVE: ' + type, type: type, page: location.pathname }, data);
    return fetch(DL_CONFIG.FORM_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.ok; }).catch(function () { return false; });
  };

  /* themes */
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    document.querySelectorAll('[data-theme-btn]').forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-theme-btn') === t ? 'true' : 'false'); });
  }
  applyTheme(store.get('dl-theme', 'classic'));

  /* toast */
  var toastTimer;
  function toast(msg) {
    var t = document.querySelector('.toast') || document.body.appendChild(el('div', { class: 'toast', role: 'status' }));
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, 2200);
  }
  DL.toast = toast;

  /* cart */
  var cart = store.get('dl-cart', []);
  var ordered = false;
  var drawer = el('div', { class: 'drawer', role: 'dialog', 'aria-label': 'Your cart', hidden: '' });
  document.body.appendChild(drawer);

  function save() { store.set('dl-cart', cart); render(); }
  function setQty(id, q) {
    cart = q <= 0 ? cart.filter(function (c) { return c.id !== id; }) : cart.map(function (c) { return c.id === id ? Object.assign({}, c, { qty: q }) : c; });
    save();
  }
  function add(it) {
    var f = cart.filter(function (c) { return c.id === it.id; })[0];
    if (f) f.qty++; else cart.push(Object.assign({ qty: 1 }, it));
    ordered = false; save(); toast(it.name + ' added to cart');
  }
  function render() {
    var count = cart.reduce(function (a, c) { return a + c.qty; }, 0);
    var total = cart.reduce(function (a, c) { return a + c.qty * c.amount; }, 0);
    document.querySelectorAll('[data-cart-count]').forEach(function (n) { n.textContent = count; });
    document.querySelectorAll('.cart-btn').forEach(function (b) { b.setAttribute('aria-label', 'Cart, ' + count + ' items'); });
    drawer.innerHTML = '';
    drawer.appendChild(el('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:12px' }, [
      el('h2', { text: 'Your cart' }),
      el('button', { class: 'x', 'aria-label': 'Close cart', text: '×', onclick: closeCart })
    ]));
    if (ordered) drawer.appendChild(el('div', { style: 'background:#ffd6d9;border-radius:14px;padding:18px' }, [
      el('h3', { text: 'Thank you!', style: 'font-size:28px;color:#c4121f' }),
      el('p', { text: 'Your order is in. We will email you within one working day with a secure payment link and to arrange your sessions.', style: 'margin-top:6px' })
    ]));
    if (!cart.length && !ordered) drawer.appendChild(el('p', { class: 'muted', text: 'Your cart is empty. Add coaching, a course or a paid event.', style: 'color:#5b3a40' }));
    cart.forEach(function (c) {
      drawer.appendChild(el('div', { class: 'row' }, [
        el('div', {}, [el('div', { text: c.name, style: 'font-weight:700' }), el('div', { text: c.kind + ' · ' + gbp(c.amount) + ' each', style: 'font-size:13px;color:#5b3a40' })]),
        el('div', { text: gbp(c.amount * c.qty), style: 'font-weight:700;white-space:nowrap' }),
        el('div', { class: 'qty' }, [
          el('button', { 'aria-label': 'One fewer ' + c.name, text: '−', onclick: function () { setQty(c.id, c.qty - 1); } }),
          el('span', { text: String(c.qty), style: 'min-width:20px;text-align:center;font-weight:700' }),
          el('button', { 'aria-label': 'One more ' + c.name, text: '+', onclick: function () { setQty(c.id, c.qty + 1); } })
        ]),
        el('button', { class: 'remove', text: 'Remove', onclick: function () { setQty(c.id, 0); } })
      ]));
    });
    if (cart.length) {
      drawer.appendChild(el('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;margin:16px 0 4px' }, [
        el('span', { text: 'Total', style: 'font-weight:700' }),
        el('span', { text: gbp(total), style: 'font-family:Anton,Impact,sans-serif;font-size:36px;color:#c4121f' })
      ]));
      drawer.appendChild(el('p', { text: 'Coaching times are arranged by email after purchase.', style: 'font-size:13px;color:#5b3a40;margin:0 0 14px' }));
      drawer.appendChild(el('button', { class: 'pill', style: 'width:100%;background:#c4121f;color:#fff;font-size:17px', text: 'Checkout · ' + gbp(total), onclick: checkout }));
    }
  }
  function checkout() {
    if (DL_CONFIG.CHECKOUT_URL) { location.href = DL_CONFIG.CHECKOUT_URL; return; }
    var email = prompt('Your email, so we can send the payment link:');
    if (!email) return;
    var total = cart.reduce(function (a, c) { return a + c.qty * c.amount; }, 0);
    DL.send('Order', { email: email, items: cart.map(function (c) { return c.qty + ' × ' + c.name + ' (' + gbp(c.amount) + ')'; }).join('; '), total: gbp(total) });
    cart = []; ordered = true; save();
  }
  function openCart() { drawer.hidden = false; render(); var b = drawer.querySelector('.x'); if (b) b.focus(); }
  function closeCart() { drawer.hidden = true; }
  DL.openCart = openCart;

  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !drawer.hidden) closeCart(); });
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-theme-btn]');
    if (t) { var th = t.getAttribute('data-theme-btn'); store.set('dl-theme', th); applyTheme(th); return; }
    var a = e.target.closest('[data-add]');
    if (a) { add({ id: a.getAttribute('data-add'), name: a.getAttribute('data-name'), kind: a.getAttribute('data-kind'), amount: Number(a.getAttribute('data-amount')) }); return; }
    if (e.target.closest('[data-cart-open]')) { if (drawer.hidden) openCart(); else closeCart(); }
  });

  /* simple forms: <form data-form="Name"> followed by a hidden .done element */
  document.querySelectorAll('form[data-form]').forEach(function (f) {
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var data = {}; new FormData(f).forEach(function (v, k) { data[k] = v; });
      DL.send(f.getAttribute('data-form'), data);
      var done = f.parentNode.querySelector('.done');
      if (done) {
        done.querySelectorAll('[data-fill]').forEach(function (n) { n.textContent = data[n.getAttribute('data-fill')] || 'there'; });
        f.hidden = true; done.hidden = false;
      }
    });
  });
  document.querySelectorAll('[data-reset]').forEach(function (b) {
    b.addEventListener('click', function () { var box = b.closest('.done'); var f = box.parentNode.querySelector('form'); f.reset(); f.hidden = false; box.hidden = true; });
  });

  render();
})();
