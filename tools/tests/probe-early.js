/* Test probe, part 1 of 2.
   tools/preview.ps1 adds this file to a page only when it is started with -InjectProbe,
   which only tools/test.ps1 does. It is never part of the built website.
   It runs before any of the page's own scripts and writes down what goes wrong. */
(function () {
  'use strict';

  var query = new URLSearchParams(location.search);
  var run = query.get('__run') || 'r';
  var log = window.__probe = {
    csp: [], errors: [], failed: [], opened: [], navigated: [],
    cls: 0, shifts: [], lcp: null, guard: true, letGo: false
  };

  // Start each test from a known state: nothing saved, or a choice saved earlier.
  // Done once per test, so a page that reloads itself keeps what it saved.
  try {
    var seeded = '__seeded_' + run;
    if (!sessionStorage.getItem(seeded)) {
      sessionStorage.setItem(seeded, '1');
      var seed = query.get('__seed') || 'clear';
      localStorage.clear();
      document.cookie.split(';').forEach(function (part) {
        var name = part.split('=')[0].trim();
        if (name) document.cookie = name + '=; Max-Age=0; path=/';
      });
      var day = 86400000;
      var save = function (value) { localStorage.setItem('mz-consent', typeof value === 'string' ? value : JSON.stringify(value)); };
      if (seed === 'accept') save({ v: 1, t: Date.now(), analytics: true, ads: true });
      else if (seed === 'reject') save({ v: 1, t: Date.now(), analytics: false, ads: false });
      else if (seed === 'analytics') save({ v: 1, t: Date.now(), analytics: true, ads: false });
      else if (seed === 'expired') save({ v: 1, t: Date.now() - 400 * day, analytics: true, ads: true });
      else if (seed === 'future') save({ v: 1, t: Date.now() + 400 * day, analytics: true, ads: true });
      else if (seed === 'old-version') save({ v: 0, t: Date.now(), analytics: true, ads: true });
      else if (seed === 'not-boolean') save({ v: 1, t: Date.now(), analytics: 'yes', ads: 1 });
      else if (seed === 'broken') save('{"v":1,"t":"<img src=x onerror=window.__xss=9>","analytics":true');
    }
  } catch (error) {
    log.errors.push('could not prepare storage: ' + error.message);
  }

  document.addEventListener('securitypolicyviolation', function (event) {
    log.csp.push((event.effectiveDirective || event.violatedDirective) + ' blocked ' + (event.blockedURI || 'inline code'));
  });

  window.addEventListener('error', function (event) {
    var target = event.target;
    if (target && target !== window && target.tagName) {
      log.failed.push(target.tagName.toLowerCase() + ' ' + (target.currentSrc || target.src || target.href || ''));
    } else {
      log.errors.push(String(event.message || 'error'));
    }
  }, true);

  window.addEventListener('unhandledrejection', function (event) {
    log.errors.push('unhandled promise: ' + String(event.reason));
  });

  ['error', 'warn'].forEach(function (level) {
    var original = console[level];
    console[level] = function () {
      log.errors.push('console.' + level + ': ' + Array.prototype.slice.call(arguments).join(' '));
      return original.apply(console, arguments);
    };
  });

  // A test must never really open WhatsApp or leave the site. Note what would have happened instead.
  window.open = function (address) {
    log.opened.push(String(address));
    return query.get('__x') === 'popup-blocked' ? null : { opener: null };
  };

  window.addEventListener('click', function (event) {
    if (!log.guard) return;
    var link = event.target && event.target.closest ? event.target.closest('a[href]') : null;
    if (!link) return;
    var away = link.target === '_blank';
    try { away = away || new URL(link.href, location.href).origin !== location.origin; } catch (error) { away = true; }
    if (away) event.preventDefault();
  }, true);

  if (window.navigation && window.navigation.addEventListener) {
    window.navigation.addEventListener('navigate', function (event) {
      var to;
      try { to = new URL(event.destination.url); } catch (error) { return; }
      if (to.origin === location.origin) return;
      log.navigated.push(event.destination.url);
      if (log.letGo) return;   // one test needs to see the browser itself refuse the move
      if (event.cancelable) event.preventDefault();
    });
  }

  try {
    new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (entry) {
        log.lcp = { ms: Math.round(entry.startTime), what: entry.element ? entry.element.tagName.toLowerCase() : '', file: entry.url || '', size: entry.size };
      });
    }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (entry) {
        if (entry.hadRecentInput) return;
        log.cls += entry.value;
        if (entry.value > 0.005) {
          var biggest = (entry.sources || [])[0];
          var box = function (rect) { return rect ? [rect.x, rect.y, rect.width, rect.height].map(Math.round).join(',') : ''; };
          log.shifts.push({
            value: Math.round(entry.value * 1000) / 1000,
            at: Math.round(entry.startTime),
            moved: biggest ? box(biggest.previousRect) + ' -> ' + box(biggest.currentRect) : '',
            screen: window.innerWidth + 'x' + window.innerHeight,
            what: (entry.sources || []).slice(0, 3).map(function (source) {
              var node = source.node;
              if (!node) return '?';
              if (node.nodeType !== 1) node = node.parentElement;
              return node ? node.tagName.toLowerCase() + (node.className && typeof node.className === 'string' ? '.' + node.className.split(' ')[0] : '') : '?';
            }).join(', ')
          });
        }
      });
    }).observe({ type: 'layout-shift', buffered: true });
  } catch (error) { /* an older browser: these two measurements are skipped */ }
})();
