/* Used by tools/test.ps1 through runner.html?plan=<file>.
   Reads the list of tests (a plan file written by test.ps1), shows each page in a frame of
   the wanted size, waits for the probe in that page to finish, and keeps all the answers
   in window.__results, where test.ps1 reads them.

   Three kinds of test:
     (default)  the page runs probe.js and reports its own checks
     nojs       the page is shown with JavaScript switched off, and is inspected from here
     framing    tries to show the site inside a frame, to see whether the browser refuses */
(function () {
  'use strict';

  var stage = document.getElementById('stage');
  var results = [];
  var PER_TEST_LIMIT = 45000;
  var planFile = new URLSearchParams(location.search).get('plan') || 'plan.json';
  var WA = 'https://wa.me/923117464641?text=';

  function finish(error) {
    window.__results = JSON.stringify({ error: error || '', results: results });
    document.title = 'done';
    console.log('__RUNNER_DONE__');
  }

  function address(job) {
    var parts = job.path.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
    var query = new URLSearchParams(parts[2] || '');
    query.set('__t', job.t);
    query.set('__run', job.id);
    query.set('__v', job.v || 'plain');
    if (job.seed) query.set('__seed', job.seed);
    if (job.x) query.set('__x', job.x);
    return parts[1] + '?' + query.toString() + (parts[3] || '');
  }

  function newFrame(job) {
    var frame = document.createElement('iframe');
    frame.setAttribute('width', job.w);
    frame.setAttribute('height', job.h);
    frame.title = job.id;
    return frame;
  }

  /* ---------- a page that reports its own checks ---------- */

  function ordinary(job, done) {
    var frame = newFrame(job);
    frame.src = address(job);
    stage.appendChild(frame);
    var started = Date.now();
    var timer = setInterval(function () {
      var answer = null;
      try { answer = frame.contentWindow.__probeDone || null; } catch (error) { /* between two pages */ }
      var late = Date.now() - started > PER_TEST_LIMIT;
      if (!answer && !late) return;
      clearInterval(timer);
      var note = '';
      if (!answer) {
        try { note = 'stopped at ' + frame.contentWindow.location.href; } catch (error) { note = 'the page went somewhere this test cannot see'; }
      }
      stage.removeChild(frame);
      done(answer || { checks: [{ name: 'the test finished in time', ok: false, detail: note }], info: {} });
    }, 60);
  }

  /* ---------- JavaScript switched off ---------- */

  function text(node) { return node ? (node.textContent || '').replace(/\s+/g, ' ').trim() : ''; }

  function inspectWithoutScripts(win, job) {
    var doc = win.document;
    var checks = [];
    var check = function (name, ok, detail) { checks.push({ name: name, ok: !!ok, detail: ok || detail === undefined ? '' : String(detail) }); };
    var all = function (selector) { return Array.prototype.slice.call(doc.querySelectorAll(selector)); };
    var shown = function (node) { return !!node && node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }); };
    var phone = job.w < 900;

    check('JavaScript really is off in this test', !win.MZ && !win.__probe && !!doc.querySelector('noscript link[href*="nojs.css"]'));
    check('the no-JavaScript styles are loaded', all('link[rel="stylesheet"]').some(function (link) { return /nojs\.css/.test(link.href) && !!link.sheet; }));

    var links = all('#site-nav a:not(.btn)');
    check('the menu links are all showing' + (phone ? ' (as a plain row, since the menu button needs JavaScript)' : ''), links.length === 4 && links.every(shown), links.filter(shown).map(text).join(', '));
    if (phone) check('the menu button, which cannot work, is hidden', !shown(doc.getElementById('nav-toggle')));
    check('nothing sticks out past the side of the screen', doc.documentElement.scrollWidth <= doc.documentElement.clientWidth, doc.documentElement.scrollWidth + ' > ' + doc.documentElement.clientWidth);

    var wa = all('a[href*="wa.me"]');
    var wrong = wa.filter(function (link) { return link.href.indexOf(WA) !== 0; });
    check('WhatsApp links are ready-made in the page and go to the shop\'s number', wa.length >= 3 && wrong.length === 0, wa.length + ' links, ' + wrong.length + ' wrong');
    check('the floating WhatsApp button is showing', shown(doc.querySelector('.float')));
    check('"Privacy preferences", which needs JavaScript, is hidden; the policy links stay', !shown(doc.querySelector('[data-privacy-open]')) && all('.site-footer__legal a').filter(shown).length === 4);
    check('no advertisement and no privacy bar can appear', all('.ad-slot').every(function (slot) { return !shown(slot); }) && !doc.querySelector('.consent'));
    var eager = all('img').filter(function (img) { return shown(img) && img.getAttribute('loading') !== 'lazy'; });
    check('pictures on the first screen load', eager.length > 0 && eager.every(function (img) { return img.complete && img.naturalWidth > 0; }));

    if (job.path === '/shop/') {
      var cards = all('.shopfloor .product');
      var orders = all('.shopfloor [data-order]');
      check('every design is listed, with a link to its own page', cards.length >= 4 && cards.every(function (card) { return !!card.querySelector('.product__name a[href]') && shown(card.querySelector('.product__name a')); }), cards.length + ' cards');
      check('each design with one price has a ready-made order link that names the design', orders.length >= 1 && orders.every(function (link) {
        return link.href.indexOf(WA) === 0 && /Design%3A%20[A-Z][a-z]/.test(link.href) && !/Design%3A%20\d/.test(link.href) && shown(link);
      }), orders.length + ' order links');
      check('every card has one button showing: order it, or choose its size', cards.every(function (card) { return shown(card.querySelector('.product__actions a')); }));
      check('every card shows its price', cards.every(function (card) { return /Rs\. \d|Price on WhatsApp/.test(text(card.querySelector('.product__price'))); }));
      check('the size guide is there to read', all('.sizes .size').length === 4 && all('.sizes .size').every(shown));
      var jumps = all('.shopnav__list a');
      check('the list of ranges still jumps to each range (plain links)', jumps.length >= 2 && jumps.every(function (link) { return shown(link) && !!doc.getElementById(link.getAttribute('href').slice(1)); }));
      check('the search box, the filters and the page buttons, which need JavaScript, are hidden',
        ['#shop-search', '#range-pick', '#filter-colour', '#filter-bed', '#filter-price', '#shop-more', '#shop-clear', '#shop-status', '#shop-pages', '#shop-empty'].every(function (selector) { return !!doc.querySelector(selector) && !shown(doc.querySelector(selector)); }));
      check('every range and every design is showing, since nothing can choose between them', all('.shopfloor .range').length >= 1 && all('.shopfloor .range').every(shown) && cards.every(shown));
    }
    if (/^\/shop\/.+/.test(job.path)) {
      var photos = all('.pd__stage img');
      var sized = !!doc.querySelector('.pd .product__pick');
      check('every photo of the design is shown, one under the other', photos.length >= 1 && photos.every(shown), photos.filter(shown).length + ' of ' + photos.length);
      check('the small picture buttons, which cannot work, are hidden', all('.pd__thumb').every(function (node) { return !shown(node); }));
      check('the order link works', shown(doc.querySelector('.pd__order')) && doc.querySelector('.pd__order').href.indexOf(WA) === 0);
      check('the message that will be sent is written on the page, with the name of the design', shown(doc.querySelector('.chat__text')) && /Design: [A-Z][a-z]/.test(text(doc.querySelector('.chat__text'))));
      check('the quantity buttons, which cannot change the message, are hidden', !shown(doc.querySelector('.pd .qty')));
      var save = doc.querySelector('.pd [data-share]');
      check('"Save the photo" is a plain link to the photo, so it still works', !!save && shown(save) && save.hasAttribute('download') && /\/images\/[^\/]+\.jpg$/.test(save.href) && text(save) === 'Save the photo');
      if (sized) {
        check('the size table is there to read', all('.pd__details tbody tr').length === 4 && shown(doc.querySelector('.pd__details table')));
        check('the size buttons are hidden', !shown(doc.querySelector('.pd .product__pick')));
      } else {
        check('the price is on the page', /Rs\. \d|Price on WhatsApp/.test(text(doc.querySelector('.pd__price'))) && shown(doc.querySelector('.pd__price')));
      }
    }
    if (job.path === '/contact/') {
      var hint = all('#wa-form noscript a')[0];
      check('the form says it needs JavaScript and offers a direct WhatsApp link', !!hint && shown(hint) && hint.href.indexOf(WA) === 0);
      var ways = all('.contact__ways .way');
      check('the WhatsApp card and the card that says where the shop is are showing', shown(doc.querySelector('.way a.btn')) && ways.length === 2 && ways.every(shown) && /Pakistan/.test(text(ways[1])));
      check('the questions can still be opened (they do not need JavaScript)', all('.faq__list details').length >= 5);
    }
    if (/^\/blog\/.+/.test(job.path)) {
      check('the article text is all there', text(doc.querySelector('.prose')).length > 1500 && shown(doc.querySelector('.prose')));
    }
    return { checks: checks, info: {} };
  }

  function withoutScripts(job, done) {
    var frame = newFrame(job);
    frame.setAttribute('sandbox', 'allow-same-origin');   // no "allow-scripts": the page runs no JavaScript at all
    var finished = false;
    var report = function () {
      if (finished) return;
      finished = true;
      var answer;
      try { answer = inspectWithoutScripts(frame.contentWindow, job); }
      catch (error) { answer = { checks: [{ name: 'the page could be inspected', ok: false, detail: String(error) }], info: {} }; }
      stage.removeChild(frame);
      done(answer);
    };
    frame.addEventListener('load', function () { setTimeout(report, 400); });
    setTimeout(report, PER_TEST_LIMIT);
    frame.src = job.path;
    stage.appendChild(frame);
  }

  /* ---------- can another page put the site in a frame? ---------- */

  function framing(job, done) {
    var frame = newFrame(job);
    var finished = false;
    var report = function () {
      if (finished) return;
      finished = true;
      var visible = false;
      try { visible = !!frame.contentDocument && !!frame.contentDocument.querySelector('main'); } catch (error) { visible = false; }
      stage.removeChild(frame);
      var want = job.x === 'allowed';
      done({
        checks: [{
          name: want ? 'the test server lets the test page frame the site (needed for these tests only)' : 'the browser refuses to show the site inside a frame on another page',
          ok: visible === want,
          detail: visible ? 'the page was shown inside the frame' : 'the frame stayed empty'
        }],
        info: { framed: visible }
      });
    };
    frame.addEventListener('load', function () { setTimeout(report, 300); });
    setTimeout(report, 5000);
    frame.src = job.path;
    stage.appendChild(frame);
  }

  /* ---------- one after another ---------- */

  function runAll(plan) {
    var index = 0;
    function next() {
      if (index >= plan.length) return finish();
      var job = plan[index++];
      document.title = 'running ' + index + ' of ' + plan.length;
      console.log('__JOB__ ' + job.id);
      var kind = job.t === 'nojs' ? withoutScripts : job.t === 'framing' ? framing : ordinary;
      var started = Date.now();
      kind(job, function (answer) {
        results.push({ id: job.id, path: job.path, t: job.t, w: job.w, x: job.x || '', seed: job.seed || '', ms: Date.now() - started, out: answer });
        setTimeout(next, 40);
      });
    }
    next();
  }

  fetch('/__test/' + planFile, { cache: 'no-store' })
    .then(function (response) { return response.json(); })
    .then(runAll)
    .catch(function (error) { finish('could not read the plan: ' + error.message); });
})();
