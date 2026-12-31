/* MZ Bedding Store: page behaviour.
   Every page is complete without this file. It adds the size picker, the quantity
   buttons, the message preview, sending the photo, the WhatsApp order form and
   the phone menu.
   Shop details, sizes and prices come from js/data.js, which the build writes. */
(function () {
  'use strict';

  var MZ = window.MZ;
  if (!MZ) return;

  var NO_PRICE = 'Price on WhatsApp';
  var NO_SIZE = 'Choose a size to see what is in the pack.';
  var NAME_MAX = 60;
  var NOTE_MAX = 500;
  var QUANTITY_MAX = 20;

  // Where the site starts, worked out from where this file sits (<site>/js/site.js).
  var script = document.currentScript;
  var ROOT = script ? new URL('..', script.src).href : new URL('./', location.href).href;

  var calm = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false;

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

  // The range a design belongs to: its fabric and what is sold together.
  function rangeOf(product) {
    return findById(MZ.ranges, product.range);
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

  /* ---------- The order message ----------
     The build writes the same lines into each page (Get-OrderLines in tools/build.ps1),
     so the message is right before this file has run. */

  function orderMessage(order) {
    var product = order.product;
    var price = null;
    var lines = [MZ.messages.orderIntro, ''];

    lines.push('Design: ' + (product ? product.name : 'not sure yet'));
    if (product && !product.sized) {
      // One price for the whole range: say what the item is, there is no size to choose.
      lines.push('Item: ' + rangeOf(product).unit);
      price = product.price;
    } else {
      lines.push('Size: ' + (order.size ? order.size.name + ', ' + order.size.sheet : 'not sure yet'));
      if (product && order.size) price = product.prices[order.size.id];
    }
    if (order.quantity) lines.push('Quantity: ' + order.quantity);
    if (hasPrice(price)) lines.push('Price: ' + rupees(price) + (order.quantity > 1 ? ' each' : ''));
    if (order.name) lines.push('Name: ' + order.name);
    if (order.note) lines.push('Message: ' + order.note);
    if (order.url) lines.push('', order.url);

    return lines.join('\n');
  }

  function priceLabel(product, size) {
    if (!product.sized) return hasPrice(product.price) ? rupees(product.price) : NO_PRICE;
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

  /* ---------- A design: its card in a list, or its own page ----------
     A card orders the design as it is. The design's page adds the size (for the
     printed sets) and the quantity, and shows the message as it will be sent. */

  var floating = document.querySelector('.float');

  function chosenSize(root) {
    var checked = root.querySelector('.chip input:checked');
    return checked ? findById(MZ.sizes, checked.value) : null;
  }

  function chosenQuantity(root) {
    var field = root.querySelector('[data-qty]');
    if (!field) return 1;
    return Math.min(QUANTITY_MAX, Math.max(1, parseInt(field.value, 10) || 1));
  }

  // What the customer has picked so far. The quantity is only written when it is more than one.
  function currentOrder(root, product) {
    var quantity = chosenQuantity(root);
    return { product: product, size: chosenSize(root), quantity: quantity > 1 ? quantity : 0 };
  }

  function bindProduct(root, product) {
    var priceEl = root.querySelector('[data-price]');
    var packEl = root.querySelector('[data-pack]');
    var orderEl = root.querySelector('[data-order]');
    var messageEl = root.querySelector('[data-message]');
    var bubbleEl = root.querySelector('[data-bubble]');
    var quantityEl = root.querySelector('[data-qty]');
    var isPage = root.classList.contains('pd');

    function update() {
      var order = currentOrder(root, product);

      if (priceEl) priceEl.textContent = priceLabel(product, order.size);
      if (packEl) {
        packEl.textContent = order.size
          ? 'In the pack: ' + order.size.pack + '. Flat sheet ' + times(order.size.sheet) + '.'
          : NO_SIZE;
      }

      // The preview shows the words. The page address is added to the link only: WhatsApp turns it into the photo.
      var text = orderMessage(order);
      if (messageEl && messageEl.textContent !== text) {
        messageEl.textContent = text;
        if (bubbleEl && !calm) {
          bubbleEl.classList.remove('is-changed');
          void bubbleEl.offsetWidth;
          bubbleEl.classList.add('is-changed');
        }
      }

      order.url = publicUrl(product.path);
      var href = waLink(orderMessage(order));
      if (orderEl) orderEl.href = href;
      // On a design's own page the round button orders that design too.
      if (isPage && floating) floating.href = href;
    }

    root.addEventListener('change', function (event) {
      if (event.target.matches('.chip input')) update();
    });

    if (quantityEl) {
      root.addEventListener('click', function (event) {
        var step = event.target.closest('[data-step]');
        if (!step) return;
        quantityEl.value = Math.min(QUANTITY_MAX, Math.max(1, chosenQuantity(root) + Number(step.getAttribute('data-step'))));
        update();
      });
      // While a number is being typed it is left alone. It is tidied once the field is left.
      quantityEl.addEventListener('input', update);
      quantityEl.addEventListener('change', function () {
        quantityEl.value = chosenQuantity(root);
        update();
      });
    }

    update();
  }

  document.querySelectorAll('[data-product]').forEach(function (root) {
    var product = findById(MZ.products, root.getAttribute('data-product'));
    if (product && root.querySelector('[data-order]')) bindProduct(root, product);
  });

  /* ---------- Design page: photo gallery and sending the photo ---------- */

  var detail = document.querySelector('.pd[data-product]');
  var viewed = detail ? findById(MZ.products, detail.getAttribute('data-product')) : null;

  if (detail) {
    var slides = detail.querySelectorAll('[data-slide]');
    var thumbs = detail.querySelectorAll('.pd__thumb');
    var stage = detail.querySelector('.pd__stage');

    detail.addEventListener('click', function (event) {
      var thumb = event.target.closest('.pd__thumb');
      if (!thumb) return;
      var index = thumb.getAttribute('data-index');
      if (stage) stage.classList.add('is-swapped');
      slides.forEach(function (slide) { slide.hidden = slide.getAttribute('data-slide') !== index; });
      thumbs.forEach(function (t) { t.setAttribute('aria-current', t === thumb ? 'true' : 'false'); });
    });

    if (viewed) track('view_item', { items: [{ item_id: viewed.id, item_name: viewed.name }] });
  }

  /* A WhatsApp link can only carry words. On a phone that can pass a file to another app,
     the second button hands the photo itself to WhatsApp, with the order as its caption.
     Everywhere else that button stays what the page already is: a link that saves the photo. */

  var shareButton = detail ? detail.querySelector('[data-share]') : null;

  function canSendFiles() {
    if (!navigator.share || !navigator.canShare) return false;
    if (!window.matchMedia || !window.matchMedia('(pointer: coarse)').matches) return false;
    try {
      return navigator.canShare({ files: [new File([''], 'photo.jpg', { type: 'image/jpeg' })] });
    } catch (error) {
      return false;
    }
  }

  if (shareButton && viewed && viewed.photo && canSendFiles()) {
    var SHARE_LABEL = 'Send with the photo attached';
    var shareNote = detail.querySelector('[data-share-note]');
    var plainLabel = shareButton.textContent;
    var plainNote = shareNote ? shareNote.textContent : '';
    var photoFile = null;
    var fetching = false;
    var sharing = true;

    shareButton.textContent = SHARE_LABEL;
    shareButton.setAttribute('role', 'button');
    if (shareNote) shareNote.textContent = 'Best after your first message to us. Choose WhatsApp, then our chat. Your message is copied too, in case WhatsApp leaves it out.';

    var sendPhoto = function (text) {
      var data = { files: [photoFile], text: text };
      if (!navigator.canShare(data)) data = { files: [photoFile] };
      navigator.share(data).then(function () {
        shareButton.textContent = SHARE_LABEL;
      }).catch(function (error) {
        // Some phones want a fresh tap once the photo has loaded. Closing the share list is not an error.
        shareButton.textContent = error && error.name === 'NotAllowedError' ? 'Photo ready. Tap to send' : SHARE_LABEL;
      });
    };

    shareButton.addEventListener('click', function (event) {
      if (!sharing) return;
      event.preventDefault();
      if (fetching) return;

      var text = orderMessage(currentOrder(detail, viewed));
      if (navigator.clipboard && navigator.clipboard.writeText) {
        try { navigator.clipboard.writeText(text).catch(function () {}); } catch (error) { /* the message is still in the share */ }
      }
      if (photoFile) {
        sendPhoto(text);
        return;
      }

      fetching = true;
      shareButton.setAttribute('aria-busy', 'true');
      shareButton.textContent = 'Getting the photo…';
      fetch(ROOT + viewed.photo).then(function (response) {
        if (!response.ok) throw new Error('photo');
        return response.blob();
      }).then(function (blob) {
        photoFile = new File([blob], viewed.path.replace(/^shop\/|\/$/g, '') + '.jpg', { type: 'image/jpeg' });
        fetching = false;
        shareButton.removeAttribute('aria-busy');
        sendPhoto(text);
      }).catch(function () {
        // The photo could not be fetched: the button goes back to saving it.
        fetching = false;
        sharing = false;
        shareButton.removeAttribute('aria-busy');
        shareButton.removeAttribute('role');
        shareButton.textContent = plainLabel;
        if (shareNote) shareNote.textContent = plainNote;
      });
    });
  }

  /* ---------- Shop page: ranges, search, filters and pages ----------
     The ranges are listed to the left of the designs; on a phone the list is the "Range" box.
     Choosing a range shows that range alone, and "All designs" shows every range again.
     The search box looks through each design's name, what its photo shows, its range and its price.
     The three filters narrow the designs by main colour, by bed size and by price.
     All of these work together: a design is shown when it passes every one of them.
     Twelve designs are shown at a time, with the page buttons underneath. A last page that would
     hold three designs or fewer is joined to the page before it.
     The page address keeps the range (shop/#range-...), and the browser's history keeps the words
     searched, the filters and the page, so a visitor who opens a design and comes back finds the
     same designs. */

  var shop = document.querySelector('.shopfloor');
  if (shop) {
    var PER_PAGE = 12;
    var SPARE = 3;
    var rangeLinks = Array.prototype.slice.call(shop.querySelectorAll('.shopnav__list a[href^="#"]'));
    var rangeParts = Array.prototype.slice.call(shop.querySelectorAll('.range'));
    var rangePick = $('range-pick');
    var searchBox = $('shop-search');
    var filterPicks = { colour: $('filter-colour'), bed: $('filter-bed'), price: $('filter-price') };
    var filterNames = Object.keys(filterPicks);
    var moreButton = $('shop-more');
    var filterBox = $('shop-filters');
    var clearButton = $('shop-clear');
    var shopStatus = $('shop-status');
    var emptyNote = $('shop-empty');
    var emptyText = $('shop-empty-text');
    var everyRange = $('shop-every-range');
    var startAgain = $('shop-start-again');
    var pager = $('shop-pages');
    var shopResults = shop.querySelector('.shopfloor__results');
    var masthead = document.querySelector('.site-header');
    var view = { range: '', query: '', colour: '', bed: '', price: '', page: 1 };

    // Words are compared in small letters and without punctuation, so "2500" finds "Rs. 2,500"
    // and "7 piece" finds "7-piece".
    var plain = function (words) {
      return String(words).toLowerCase().replace(/(\d),(?=\d)/g, '$1').replace(/[\s.,;:!?'"()\/+\-]+/g, ' ').trim();
    };

    // Every design in the shop: the words it can be found by, and what the filters go by.
    var designs = [];
    rangeParts.forEach(function (part) {
      var heading = part.querySelector('h2');
      var rangePrice = part.querySelector('.range__price');
      Array.prototype.forEach.call(part.querySelectorAll('.product'), function (card) {
        var photo = card.querySelector('img');
        var words = [card.querySelector('.product__name'), heading, card.querySelector('.product__price'), rangePrice].map(function (node) { return node ? node.textContent : ''; });
        designs.push({
          card: card,
          part: part,
          words: ' ' + plain(words.concat(photo ? photo.alt : '').join(' ')),
          colour: card.getAttribute('data-colour') || '',
          beds: ' ' + (card.getAttribute('data-beds') || '') + ' ',
          price: +card.getAttribute('data-lowest') || 0
        });
      });
    });

    // The name of each range as the "Range" box shows it, without the number after it.
    var pickNames = {};
    if (rangePick) {
      Array.prototype.forEach.call(rangePick.options, function (option) { pickNames[option.value] = option.textContent.replace(/\s*\(\d+\)\s*$/, ''); });
    }

    // The range named in the page address, or '' when it names none ("All designs").
    var rangeInAddress = function () {
      var id = location.hash.slice(1);
      return rangeParts.some(function (part) { return part.id === id; }) ? id : '';
    };

    var pageButton = function (label, page, name) {
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('data-page', page);
      if (name) button.setAttribute('aria-label', name);
      pager.appendChild(button);
      return button;
    };

    // Shows what the range, the words searched, the filters and the page call for, and brings every count up to date.
    var draw = function () {
      var asked = plain(view.query).split(' ').filter(Boolean);
      var cap = +view.price || 0;
      var found = {};
      var everywhere = 0;
      var list = [];
      designs.forEach(function (design) {
        var hit = asked.every(function (word) { return design.words.indexOf(' ' + word) >= 0; }) &&
          (!view.colour || design.colour === view.colour) &&
          (!view.bed || design.beds.indexOf(' ' + view.bed + ' ') >= 0) &&
          (!cap || (design.price > 0 && design.price <= cap));
        if (hit) {
          found[design.part.id] = (found[design.part.id] || 0) + 1;
          everywhere++;
          if (!view.range || design.part.id === view.range) list.push(design);
        }
        design.on = false;
      });

      // A last page with only a few designs on it is not worth a page of its own: they go on the page before.
      var pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
      if (pages > 1 && list.length - (pages - 1) * PER_PAGE <= SPARE) pages--;
      view.page = Math.min(Math.max(1, view.page), pages);
      var first = (view.page - 1) * PER_PAGE;
      var last = view.page === pages ? list.length : first + PER_PAGE;
      list.slice(first, last).forEach(function (design) { design.on = true; });
      designs.forEach(function (design) { design.card.hidden = !design.on; });
      rangeParts.forEach(function (part) {
        part.hidden = !designs.some(function (design) { return design.part === part && design.on; });
      });

      // The list on the left and the "Range" box: which one is chosen, and how many designs each holds now.
      rangeLinks.forEach(function (link) {
        var id = link.getAttribute('href').slice(1);
        var count = id === shop.id ? everywhere : (found[id] || 0);
        var number = link.querySelector('.shopnav__count');
        if (number && number.firstChild && number.lastChild !== number.firstChild) {
          number.firstChild.nodeValue = count;
          number.lastChild.textContent = count === 1 ? ' design' : ' designs';
        }
        link.classList.toggle('is-empty', count === 0);
        if (id === (view.range || shop.id)) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      });
      if (rangePick) {
        Array.prototype.forEach.call(rangePick.options, function (option) {
          option.textContent = pickNames[option.value] + ' (' + (option.value ? (found[option.value] || 0) : everywhere) + ')';
        });
        rangePick.value = view.range;
      }

      // The boxes say what is chosen. On a phone the "Filters" button says how many filters are on.
      var filtersOn = 0;
      filterNames.forEach(function (name) {
        if (filterPicks[name]) filterPicks[name].value = view[name];
        if (view[name]) filtersOn++;
      });
      if (moreButton) moreButton.textContent = filtersOn ? 'Filters (' + filtersOn + ')' : 'Filters';
      if (clearButton) clearButton.hidden = !(filtersOn || asked.length);

      // The page buttons, when there is more than one page.
      if (pager) {
        var held = pager.contains(document.activeElement);
        while (pager.firstChild) pager.removeChild(pager.firstChild);
        pager.hidden = pages < 2;
        if (pages > 1) {
          pageButton('Previous', view.page - 1, 'Previous page').disabled = view.page === 1;
          for (var number = 1; number <= pages; number++) {
            var button = pageButton(number, number, 'Page ' + number);
            if (number === view.page) {
              button.setAttribute('aria-current', 'page');
              if (held) button.focus({ preventScroll: true });
            }
          }
          pageButton('Next', view.page + 1, 'Next page').disabled = view.page === pages;
        }
      }

      // When nothing is left to show, the page says why and offers the ways out.
      if (emptyNote) {
        emptyNote.hidden = list.length > 0;
        if (!list.length) {
          var typed = view.query.trim();
          var what = typed ? 'matches "' + typed + '"' + (filtersOn ? ' with these filters' : '') : 'matches these filters';
          if (emptyText) {
            emptyText.textContent = view.range && everywhere
              ? 'No design in this range ' + what + '. ' + everywhere + (everywhere === 1 ? ' design does' : ' designs do') + ' in the other ranges.'
              : 'No design ' + what + '.';
          }
          if (everyRange) everyRange.hidden = !(view.range && everywhere);
        }
      }

      var said = !list.length ? 'No designs found'
        : pages > 1 ? 'Showing ' + (first + 1) + ' to ' + last + ' of ' + list.length + ' designs'
        : list.length + (list.length === 1 ? ' design' : ' designs');
      if (shopStatus && shopStatus.textContent !== said) shopStatus.textContent = said;
    };

    // A change made by the visitor. A new range, new words or a new filter start again at the first page.
    //   how.quiet: nothing moves at all (words being typed).
    //   how.stay:  the designs arrive with their short rise, and the page stays where it is (the boxes above the designs).
    //   how.move:  the designs are always brought up under the header (a page button, a link from higher up).
    //   otherwise: they are brought up only when their top has been scrolled out of sight (the list of ranges).
    var change = function (next, how) {
      how = how || {};
      ['range', 'query'].concat(filterNames).forEach(function (name) {
        if (next[name] !== undefined && next[name] !== view[name]) { view[name] = next[name]; view.page = 1; }
      });
      if (next.page !== undefined) view.page = next.page;
      draw();
      if (searchBox && searchBox.value !== view.query) searchBox.value = view.query;
      try {
        history.replaceState({ shop: { query: view.query, colour: view.colour, bed: view.bed, price: view.price, page: view.page } }, '',
          view.range ? '#' + view.range : location.pathname + location.search);
      } catch (error) { /* the address stays as it was */ }
      if (how.quiet) return;
      if (shopResults && !calm) {
        shopResults.classList.remove('is-changed');
        void shopResults.offsetWidth;
        shopResults.classList.add('is-changed');
      }
      if (how.stay) return;
      var top = shop.getBoundingClientRect().top;
      var line = masthead ? masthead.getBoundingClientRect().bottom : 0;
      if (how.move || top < line || top > window.innerHeight * 0.6) {
        window.scrollTo({ top: Math.max(0, window.pageYOffset + top - line), behavior: calm ? 'auto' : 'smooth' });
      }
    };

    var startOver = function (how) {
      change({ query: '', colour: '', bed: '', price: '' }, how);
    };

    if (shopResults) {
      shopResults.addEventListener('animationend', function (event) {
        if (event.target.classList && event.target.classList.contains('range')) shopResults.classList.remove('is-changed');
      });
    }

    // Any link on the page that leads to a range, or to all the designs, chooses it.
    document.addEventListener('click', function (event) {
      var link = event.target.closest ? event.target.closest('a[href^="#"]') : null;
      if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      var id = link.getAttribute('href').slice(1);
      var isRange = rangeParts.some(function (part) { return part.id === id; });
      if (!isRange && id !== shop.id) return;
      event.preventDefault();
      change({ range: isRange ? id : '' }, { move: !link.closest('.shopnav') });
    });

    if (rangePick) {
      rangePick.addEventListener('change', function () { change({ range: rangePick.value }, { stay: true }); });
    }
    filterNames.forEach(function (name) {
      var pick = filterPicks[name];
      if (!pick) return;
      pick.addEventListener('change', function () {
        var next = {};
        next[name] = pick.value;
        change(next, { stay: true });
      });
    });

    if (searchBox) {
      searchBox.addEventListener('input', function () { change({ query: searchBox.value }, { quiet: true }); });
      // "Search" on a phone's keyboard has nothing more to do: the designs are already showing. It puts the keyboard away.
      searchBox.addEventListener('keydown', function (event) { if (event.key === 'Enter') searchBox.blur(); });
    }

    // On a phone the three filters open from the "Filters" button.
    if (moreButton && filterBox) {
      moreButton.addEventListener('click', function () {
        var open = filterBox.hidden;
        filterBox.hidden = !open;
        moreButton.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
    }

    if (clearButton) {
      clearButton.addEventListener('click', function () {
        startOver({ stay: true });
        if (searchBox) searchBox.focus({ preventScroll: true });
      });
    }
    if (startAgain) {
      startAgain.addEventListener('click', function () {
        startOver();
        if (searchBox) searchBox.focus({ preventScroll: true });
      });
    }
    if (everyRange) {
      everyRange.addEventListener('click', function () { change({ range: '' }); });
    }

    if (pager) {
      pager.addEventListener('click', function (event) {
        var button = event.target.closest ? event.target.closest('button[data-page]') : null;
        if (!button || button.disabled) return;
        change({ page: +button.getAttribute('data-page') }, { move: true });
      });
    }

    // The address was changed by hand, or by going back: follow it.
    window.addEventListener('hashchange', function () {
      var id = rangeInAddress();
      if (!id && location.hash && location.hash !== '#' + shop.id) return;
      if (id === view.range) return;
      view.range = id;
      view.page = 1;
      draw();
      if (location.hash) shop.scrollIntoView();
    });

    // From here on the script decides what is shown (css/site.css does it until now, for a link that
    // names a range). A visitor coming back to the page gets the words, the filters and the page they left.
    var kept = (history.state && history.state.shop) || {};
    view.range = rangeInAddress();
    view.query = typeof kept.query === 'string' ? kept.query : '';
    filterNames.forEach(function (name) {
      var pick = filterPicks[name];
      var value = typeof kept[name] === 'string' ? kept[name] : '';
      // Only a choice the box still offers is taken up again.
      if (pick && value && Array.prototype.some.call(pick.options, function (option) { return option.value === value; })) view[name] = value;
    });
    view.page = +kept.page || 1;
    if (searchBox) searchBox.value = view.query;
    draw();
    shop.classList.add('is-live');
  }

  /* ---------- Opening a design from a card ----------
     The card that was pressed is marked, so the browser can carry its photo across to
     the design's page (css/site.css, "Moving between pages"). */

  function clearOpening() {
    document.querySelectorAll('.product.is-opening').forEach(function (card) { card.classList.remove('is-opening'); });
  }

  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('.product a[href]') : null;
    if (!link || link.target === '_blank') return;
    clearOpening();
    link.closest('.product').classList.add('is-opening');
  });
  window.addEventListener('pageshow', clearOpening);

  /* ---------- Contact page: the order form builds a WhatsApp message ---------- */

  var form = $('wa-form');
  if (form) {
    var errorBox = $('wa-form-error');
    var designField = $('f-design');
    var sizeField = $('f-size');
    var showError = function (message) {
      errorBox.textContent = message;
      errorBox.hidden = !message;
    };

    // Only the printed sets come in sizes. For any other design the size list is switched off.
    var syncSize = function () {
      var picked = findById(MZ.products, designField.value);
      sizeField.disabled = !!(picked && !picked.sized);
    };
    designField.addEventListener('change', syncSize);
    syncSize();

    form.addEventListener('submit', function (event) {
      event.preventDefault();

      var chosen = findById(MZ.products, designField.value);
      var size = chosen && !chosen.sized ? null : findById(MZ.sizes, sizeField.value);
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
        message = orderMessage({
          product: chosen, size: size, quantity: quantity, name: name, note: note,
          url: chosen ? publicUrl(chosen.path) : ''
        });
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
      var card = link.closest('[data-product]') || (link === floating ? detail : null);
      var product = card ? findById(MZ.products, card.getAttribute('data-product')) : null;
      if (product) {
        details.item_id = product.id;
        if (product.sized) {
          var size = chosenSize(card);
          details.size = size ? size.id : 'not chosen';
        }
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
