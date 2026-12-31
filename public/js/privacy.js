/* MZ Bedding Store: privacy choices, and the optional Google services that depend on them.

   Rules this file keeps:
   - Nothing here contacts Google until the visitor has said yes to that kind of cookie.
   - Analytics and advertising are separate choices. Neither is ticked in advance.
   - "Reject" is as easy to reach as "Accept", and the choice can be changed at any time
     from "Privacy preferences" at the bottom of every page.
   - If no analytics or advertising is set up in site.config.json, no banner is shown,
     because there is nothing to ask about.

   The IDs come from js/data.js, which the build writes from site.config.json. */
(function () {
  'use strict';

  var MZ = window.MZ || {};
  var cfg = MZ.config || {};
  var KEY = 'mz-consent';
  var VERSION = 1;

  var uses = {
    analytics: !!(cfg.ga4 || cfg.gtm),
    ads: !!(cfg.adsClient && cfg.adSlots && Object.keys(cfg.adSlots).length)
  };
  var anyOptional = uses.analytics || uses.ads;

  var choice = null;                 // what the visitor decided: { analytics, ads }, or null if not yet asked
  var started = { analytics: false, ads: false };
  var waiting = [];                  // actions noted before a decision; kept in memory only, never sent without a yes
  var consentSet = false;
  var banner = null;
  var dialog = null;

  /* ---------- Remembering the choice (on this device only) ---------- */

  function readChoice() {
    try {
      var saved = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!saved || saved.v !== VERSION || typeof saved.t !== 'number') return null;
      var days = (Date.now() - saved.t) / 86400000;
      if (!(days >= 0 && days < (cfg.consentDays || 180))) return null;
      // A yes counts only for something this website uses today. A choice saved while advertising
      // was switched on must not tell Google "granted" once advertising has been switched off.
      return { analytics: uses.analytics && saved.analytics === true, ads: uses.ads && saved.ads === true };
    } catch (error) {
      return null;
    }
  }

  function saveChoice(value) {
    try {
      localStorage.setItem(KEY, JSON.stringify({ v: VERSION, t: Date.now(), analytics: !!value.analytics, ads: !!value.ads }));
    } catch (error) { /* private browsing: the choice lasts for this page only */ }
  }

  /* ---------- Google tags ---------- */

  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }

  function loadScript(src, attributes) {
    var element = document.createElement('script');
    element.async = true;
    element.src = src;
    Object.keys(attributes || {}).forEach(function (name) { element.setAttribute(name, attributes[name]); });
    document.head.appendChild(element);
  }

  // Tells Google's code what it may store (Consent Mode v2). Everything starts as "denied".
  function setConsent(value) {
    if (!consentSet) {
      consentSet = true;
      gtag('consent', 'default', { analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
    }
    gtag('consent', 'update', {
      analytics_storage: value.analytics ? 'granted' : 'denied',
      ad_storage: value.ads ? 'granted' : 'denied',
      ad_user_data: value.ads ? 'granted' : 'denied',
      ad_personalization: value.ads ? 'granted' : 'denied'
    });
  }

  function send(event) {
    if (cfg.gtm) {
      var entry = { event: event.name };
      Object.keys(event.details).forEach(function (key) { entry[key] = event.details[key]; });
      window.dataLayer.push(entry);
    } else {
      gtag('event', event.name, event.details);
    }
  }

  function startAnalytics() {
    if (started.analytics || !uses.analytics) return;
    started.analytics = true;
    if (cfg.gtm) {
      window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
      loadScript('https://www.googletagmanager.com/gtm.js?id=' + encodeURIComponent(cfg.gtm));
    } else {
      gtag('js', new Date());
      gtag('config', cfg.ga4);
      loadScript('https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(cfg.ga4));
    }
    waiting.splice(0).forEach(send);
  }

  // Fills the ad placements that exist on this page. The AdSense script is loaded once,
  // and only on pages that have a placement with a slot number.
  function startAds() {
    if (started.ads || !uses.ads) return;
    started.ads = true;
    var filled = 0;
    var boxes = [];
    document.querySelectorAll('.ad-slot[data-ad]').forEach(function (box) {
      var slot = cfg.adSlots[box.getAttribute('data-ad')];
      if (!slot) return;
      boxes.push(box);
      var unit = document.createElement('ins');
      unit.className = 'adsbygoogle';
      unit.setAttribute('data-ad-client', cfg.adsClient);
      unit.setAttribute('data-ad-slot', slot);
      unit.setAttribute('data-ad-format', 'auto');
      unit.setAttribute('data-full-width-responsive', 'true');
      box.appendChild(unit);
      box.hidden = false;
      filled++;
    });
    if (!filled) return;
    keepFloatClear(boxes);
    loadScript('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + encodeURIComponent(cfg.adsClient), { crossorigin: 'anonymous' });
    window.adsbygoogle = window.adsbygoogle || [];
    for (var i = 0; i < filled; i++) window.adsbygoogle.push({});
  }

  // The floating WhatsApp button must never sit on top of an advertisement, where a tap could
  // land on the wrong thing. It steps aside for the moment an advertisement passes under it.
  function keepFloatClear(boxes) {
    var float = document.querySelector('.float');
    if (!float) return;
    var queued = false;
    var margin = 16;
    function update() {
      queued = false;
      var f = float.getBoundingClientRect();
      var over = boxes.some(function (box) {
        var b = box.getBoundingClientRect();
        return b.bottom > f.top - margin && b.top < f.bottom + margin && b.right > f.left - margin && b.left < f.right + margin;
      });
      float.classList.toggle('is-aside', over);
    }
    function request() {
      if (queued) return;
      queued = true;
      requestAnimationFrame(update);
    }
    window.addEventListener('scroll', request, { passive: true });
    window.addEventListener('resize', request);
    update();
  }

  // Used by site.js to report an action. Does nothing unless analytics has been agreed to.
  window.MZTrack = function (name, details) {
    if (!uses.analytics) return;
    var event = { name: String(name), details: details || {} };
    if (choice && choice.analytics) {
      if (started.analytics) send(event);
      else waiting.push(event);
    } else if (!choice && waiting.length < 20) {
      waiting.push(event);
    }
  };

  function removeGoogleCookies() {
    var names = document.cookie.split(';')
      .map(function (part) { return part.split('=')[0].trim(); })
      .filter(function (name) { return /^(_ga|_gid|_gat|_gcl|__gads|__gpi|__eoi|FCNEC)/.test(name); });
    var labels = location.hostname.split('.');
    names.forEach(function (name) {
      document.cookie = name + '=; Max-Age=0; path=/';
      for (var i = 0; i < labels.length; i++) {
        var domain = labels.slice(i).join('.');
        document.cookie = name + '=; Max-Age=0; path=/; domain=' + domain;
        document.cookie = name + '=; Max-Age=0; path=/; domain=.' + domain;
      }
    });
  }

  function apply(value) {
    var withdrawn = (started.analytics && !value.analytics) || (started.ads && !value.ads);
    choice = value;
    if (!anyOptional) return;
    setConsent(value);
    if (withdrawn) {
      // Google's code is already running on this page, so clear its cookies and start the page afresh.
      removeGoogleCookies();
      location.reload();
      return;
    }
    if (value.analytics) startAnalytics();
    else waiting.length = 0;
    if (value.ads) startAds();
  }

  function decide(value) {
    saveChoice(value);
    hideBanner();
    closeDialog();
    apply(value);
  }

  /* ---------- What the visitor sees ---------- */

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(label, className, onClick) {
    var node = el('button', className, label);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }

  function purposeText() {
    if (uses.analytics && uses.ads) return 'to see how the site is used and to show advertisements';
    return uses.ads ? 'to show advertisements' : 'to see how the site is used';
  }

  function policyLink() {
    var link = document.querySelector('.site-footer__legal a[href*="cookie-policy"]');
    var node = el('a', null, 'Cookie Policy');
    node.href = link ? link.getAttribute('href') : '/cookie-policy/';
    return node;
  }

  function setBannerSpace() {
    document.documentElement.style.setProperty('--consent-space', banner ? banner.offsetHeight + 'px' : '0px');
  }

  function hideBanner() {
    if (!banner) return;
    banner.remove();
    banner = null;
    setBannerSpace();
    window.removeEventListener('resize', setBannerSpace);
  }

  function showBanner() {
    if (banner) return;
    banner = el('section', 'consent dark');
    banner.setAttribute('aria-label', 'Privacy choices');

    var inner = el('div', 'wrap consent__inner');
    var text = el('p', 'consent__text', 'We would like to use cookies from Google ' + purposeText() + '. They stay off unless you agree, and the site works the same either way. ');
    text.appendChild(policyLink());

    var actions = el('div', 'consent__actions');
    actions.appendChild(button('Accept all', 'btn btn--ghost btn--sm', function () { decide({ analytics: uses.analytics, ads: uses.ads }); }));
    actions.appendChild(button('Reject non-essential', 'btn btn--ghost btn--sm', function () { decide({ analytics: false, ads: false }); }));
    actions.appendChild(button('Manage preferences', 'consent__manage', openDialog));

    inner.appendChild(text);
    inner.appendChild(actions);
    banner.appendChild(inner);
    // First in the page, so keyboard and screen reader users meet it before anything else.
    document.body.insertBefore(banner, document.body.firstChild);
    setBannerSpace();
    window.addEventListener('resize', setBannerSpace);
  }

  function option(id, title, description, checked, locked) {
    var row = el('div', 'prefs__row');
    var input = el('input');
    input.type = 'checkbox';
    input.id = id;
    input.checked = checked;
    input.disabled = !!locked;
    var label = el('label', null, title);
    label.htmlFor = id;
    var note = el('p', null, description);
    note.id = id + '-note';
    input.setAttribute('aria-describedby', note.id);
    row.appendChild(input);
    row.appendChild(label);
    row.appendChild(note);
    return row;
  }

  function buildDialog() {
    dialog = el('dialog', 'prefs');
    dialog.setAttribute('aria-labelledby', 'prefs-title');

    var title = el('h2', null, 'Privacy preferences');
    title.id = 'prefs-title';
    dialog.appendChild(title);

    var current = choice || { analytics: false, ads: false };
    dialog.appendChild(option('prefs-essential', 'Essential', 'Remembers the choice you make here, on this device. No tracking. Always on.', true, true));

    if (!anyOptional) {
      dialog.appendChild(el('p', 'prefs__none', 'This website does not use analytics or advertising cookies at the moment, so there is nothing else to switch on or off.'));
    }
    if (uses.analytics) {
      dialog.appendChild(option('prefs-analytics', 'Analytics', 'Google Analytics counts visits and shows us which pages are useful. Off unless you tick it.', current.analytics));
    }
    if (uses.ads) {
      dialog.appendChild(option('prefs-ads', 'Advertising', 'Google AdSense shows advertisements and uses cookies to choose and measure them. Off unless you tick it.', current.ads));
    }

    var actions = el('div', 'prefs__actions');
    if (anyOptional) {
      actions.appendChild(button('Save my choices', 'btn btn--sm', function () {
        var analytics = document.getElementById('prefs-analytics');
        var ads = document.getElementById('prefs-ads');
        decide({ analytics: !!(analytics && analytics.checked), ads: !!(ads && ads.checked) });
      }));
      actions.appendChild(button('Accept all', 'btn btn--line btn--sm', function () { decide({ analytics: uses.analytics, ads: uses.ads }); }));
      actions.appendChild(button('Reject non-essential', 'btn btn--line btn--sm', function () { decide({ analytics: false, ads: false }); }));
    } else {
      actions.appendChild(button('Close', 'btn btn--sm', closeDialog));
    }
    dialog.appendChild(actions);

    var more = el('p', 'prefs__more', 'More detail: ');
    more.appendChild(policyLink());
    dialog.appendChild(more);

    dialog.addEventListener('close', function () {
      dialog.remove();
      dialog = null;
    });
    document.body.appendChild(dialog);
  }

  function closeDialog() {
    if (!dialog) return;
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else {
      dialog.remove();
      dialog = null;
    }
  }

  function openDialog() {
    if (!dialog) buildDialog();
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  document.addEventListener('click', function (event) {
    var opener = event.target.closest ? event.target.closest('[data-privacy-open]') : null;
    if (opener) openDialog();
  });

  /* ---------- Start ---------- */

  choice = readChoice();
  if (!anyOptional) return;
  if (choice) apply(choice);
  else showBanner();
})();
