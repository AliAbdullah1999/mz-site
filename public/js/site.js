/* MZ Bedding Store: page behaviour.
   Every page is complete without this file. It adds the size picker, the photo
   gallery, the WhatsApp order form and the phone menu.
   Shop details, sizes and prices come from js/data.js, which the build writes. */
(function () {
  'use strict';

  var MZ = window.MZ;
  if (!MZ) return;

  var NO_PRICE = 'Price on WhatsApp';
  var NO_SIZE = 'Choose a size to see what is in the pack.';
  var NAME_MAX = 60;
  var NOTE_MAX = 500;

  // Where the site starts, worked out from where this file sits (<site>/js/site.js).
  var script = document.currentScript;
  var ROOT = script ? new URL('..', script.src).href : new URL('./', location.href).href;

  function $(id) {
    return document.getElementById(id);
  }

  // Reports an action to analytics. Does nothing unless the visitor has agreed (see privacy.js).
  function track(name, details) {
    if (typeof window.MZTrack === 'function') window.MZTrack(name, details || {});
  }

  function times(text) {
    return text.replace(/ x /g, ' × ');
  }

  // The only place a WhatsApp link is built: always wa.me, always the shop's own number.
  function waLink(message) {
    var text;
    try {
      text = encodeURIComponent(message);
    } catch (error) {
      // Only happens when the text holds a broken character (half an emoji). Send it without those.
      text = encodeURIComponent(message.replace(/[\uD800-\uDFFF]/g, ''));
    }
    return 'https://wa.me/' + MZ.whatsapp + '?text=' + text;
  }

  function rupees(amount) {
    return 'Rs. ' + Number(amount).toLocaleString('en-US');
  }

  function hasPrice(value) {
    return typeof value === 'number' && value > 0;
  }

  function findById(list, id) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }

  // A page address to put in a WhatsApp message. Empty until the site is on the web.
  function publicUrl(path) {
    if (MZ.siteUrl) return MZ.siteUrl + '/' + path;
    return location.protocol === 'https:' ? ROOT + path : '';
  }

  // Typed text is only ever used as plain text. This removes control characters,
  // tidies the spacing and keeps it to a sensible length.
  function clean(value, max, singleLine) {
    var text = String(value || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    text = text.replace(/\r\n?/g, '\n');
    if (singleLine) text = text.replace(/\n+/g, ' ');
    text = text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
    // Cutting to length can split an emoji in two. Half an emoji cannot go in a link, so drop it.
    return text.replace(/[\uD800-\uDBFF]$/, '').trim();
  }

  // True when the text holds something shaped like a payment card number:
  // 13 to 19 digits, written together or in groups, that pass the check every card number passes.
  function hasCardNumber(text) {
    var runs = text.match(/\d(?:[ -]?\d){12,18}/g) || [];
    return runs.some(function (run) {
      // Several design numbers typed one after another are not a card number.
      var allDesigns = run.split(/[ -]/).every(function (group) {
        return MZ.products.some(function (product) { return product.number === group; });
      });
      if (allDesigns) return false;
      var digits = run.replace(/\D/g, '');
      var sum = 0;
      var doubled = false;
      for (var i = digits.length - 1; i >= 0; i--) {
        var d = Number(digits.charAt(i));
        if (doubled) {
          d *= 2;
          if (d > 9) d -= 9;
        }
        sum += d;
        doubled = !doubled;
      }
      return sum % 10 === 0;
    });
  }

  /* ---------- The order message ---------- */

  function orderMessage(order) {
    var price = order.product && order.size ? order.product.prices[order.size.id] : null;
    var lines = [MZ.messages.orderIntro, ''];

    lines.push('Design: ' + (order.product ? order.product.number + ' (' + order.product.name + ')' : 'not sure yet'));
    lines.push('Size: ' + (order.size ? order.size.name + ', ' + order.size.sheet : 'not sure yet'));
    if (order.quantity) lines.push('Quantity: ' + order.quantity);
    if (hasPrice(price)) lines.push('Price: ' + rupees(price) + (order.quantity > 1 ? ' each' : ''));
    if (order.name) lines.push('Name: ' + order.name);
    if (order.note) lines.push('Message: ' + order.note);
    if (order.url) lines.push('', order.url);

    return lines.join('\n');
  }

  function priceLabel(product, size) {
    if (size) {
      return hasPrice(product.prices[size.id]) ? rupees(product.prices[size.id]) : NO_PRICE;
    }
    var set = MZ.sizes
      .map(function (s) { return product.prices[s.id]; })
      .filter(hasPrice);
    if (!set.length) return NO_PRICE;
    var low = Math.min.apply(null, set);
    var high = Math.max.apply(null, set);
    return (set.length === MZ.sizes.length && low === high ? '' : 'From ') + rupees(low);
  }

  /* ---------- Size picker ----------
     Used by the cards on the Shop page and by each design's own page. Choosing a
     size updates the price, the "in the pack" line and the WhatsApp order link. */

  function chosenSize(root) {
    var checked = root.querySelector('.chip input:checked');
    return checked ? findById(MZ.sizes, checked.value) : null;
  }

  function bindProduct(root, product) {
    var priceEl = root.querySelector('[data-price]');
    var packEl = root.querySelector('[data-pack]');
    var orderEl = root.querySelector('[data-order]');

    function update() {
      var size = chosenSize(root);

      if (priceEl) priceEl.textContent = priceLabel(product, size);
      if (packEl) {
        packEl.textContent = size
          ? 'In the pack: ' + size.pack + '. Flat sheet ' + times(size.sheet) + '.'
          : NO_SIZE;
      }
      if (orderEl) {
        orderEl.href = waLink(orderMessage({ product: product, size: size, url: publicUrl(product.path) }));
      }
    }

    root.addEventListener('change', function (event) {
      if (event.target.matches('.chip input')) update();
    });
    update();
  }

  document.querySelectorAll('[data-product]').forEach(function (root) {
    var product = findById(MZ.products, root.getAttribute('data-product'));
    if (product && root.querySelector('.chip input')) bindProduct(root, product);
  });

  /* ---------- Design page: photo gallery ---------- */

  var detail = document.querySelector('.pd[data-product]');
  if (detail) {
    var slides = detail.querySelectorAll('[data-slide]');
    var thumbs = detail.querySelectorAll('.pd__thumb');

    detail.addEventListener('click', function (event) {
      var thumb = event.target.closest('.pd__thumb');
      if (!thumb) return;
      var index = thumb.getAttribute('data-index');
      slides.forEach(function (slide) { slide.hidden = slide.getAttribute('data-slide') !== index; });
      thumbs.forEach(function (t) { t.setAttribute('aria-current', t === thumb ? 'true' : 'false'); });
    });

    var viewed = findById(MZ.products, detail.getAttribute('data-product'));
    if (viewed) track('view_item', { items: [{ item_id: viewed.number, item_name: viewed.name }] });
  }

  /* ---------- Contact page: the order form builds a WhatsApp message ---------- */

  var form = $('wa-form');
  if (form) {
    var errorBox = $('wa-form-error');
    var showError = function (message) {
      errorBox.textContent = message;
      errorBox.hidden = !message;
    };

    form.addEventListener('submit', function (event) {
      event.preventDefault();

      var chosen = findById(MZ.products, $('f-design').value);
      var size = findById(MZ.sizes, $('f-size').value);
      var name = clean($('f-name').value, NAME_MAX, true);
      var note = clean($('f-message').value, NOTE_MAX, false);
      var quantity = Math.min(99, Math.max(1, parseInt($('f-quantity').value, 10) || 1));
      $('f-quantity').value = quantity;

      if (hasCardNumber(name + ' ' + note)) {
        showError('That looks like a card number. For your safety, please remove it. We never ask for card or bank details in this form.');
        $('f-message').focus();
        return;
      }
      showError('');

      var message;
      if (chosen || size) {
        message = orderMessage({ product: chosen, size: size, quantity: quantity, name: name, note: note });
      } else {
        // Nothing picked yet: send it as a question, not as an order.
        var lines = [MZ.messages.general];
        if (name || note) lines.push('');
        if (name) lines.push('Name: ' + name);
        if (note) lines.push('Message: ' + note);
        message = lines.join('\n');
      }

      // Only whether a design and a size were chosen is counted. Names and messages are never sent to analytics.
      track('contact_form_submit', { has_design: !!chosen, has_size: !!size });

      // Some in-app browsers block new tabs; in that case open WhatsApp in this one.
      var url = waLink(message);
      var opened = window.open(url, '_blank');
      if (opened) opened.opener = null;
      else location.href = url;
    });
  }

  /* ---------- Clicks worth counting (only with consent, see privacy.js) ---------- */

  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('a[href]') : null;
    if (!link) return;
    var url;
    try { url = new URL(link.href, location.href); } catch (error) { return; }

    if (url.hostname === 'wa.me') {
      var details = { placement: link.getAttribute('data-wa') || 'link' };
      var card = link.closest('[data-product]');
      var product = card ? findById(MZ.products, card.getAttribute('data-product')) : null;
      if (product) {
        var size = chosenSize(card);
        details.item_id = product.number;
        details.size = size ? size.id : 'not chosen';
      }
      // The message text itself is never recorded.
      track('whatsapp_click', details);
    } else if (/^https?:$/.test(url.protocol) && url.hostname !== location.hostname) {
      track('outbound_click', { link_domain: url.hostname });
    }
  });

  /* ---------- Phone menu ---------- */

  var toggle = $('nav-toggle');
  var nav = $('site-nav');
  if (toggle && nav) {
    var setOpen = function (open) {
      nav.classList.toggle('is-open', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    toggle.addEventListener('click', function () {
      setOpen(!nav.classList.contains('is-open'));
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && nav.classList.contains('is-open')) {
        setOpen(false);
        toggle.focus();
      }
    });
  }

  /* ---------- Opened straight from a folder (no web server) ----------
     A browser shows a file list for a folder address, so point each link at the page itself. */

  if (location.protocol === 'file:') {
    document.querySelectorAll('a[href]').forEach(function (link) {
      var href = link.getAttribute('href');
      if (/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(href)) return;
      var parts = href.match(/^([^#?]*)(.*)$/);
      if (/\/$/.test(parts[1])) link.setAttribute('href', parts[1] + 'index.html' + parts[2]);
    });
  }
})();
